import { Cause, Clock, Context, Cron, Duration, Effect, Match, Result, Schema } from "effect";
import { decodeJob, type Job, type JobOf, type JobTag } from "./Job.ts";
import { type ClaimedJob, JobQueue } from "./JobQueue.ts";

export const CurrentJob = Context.Reference<ClaimedJob | undefined>("@cucabot/jobs/CurrentJob", {
  defaultValue: () => undefined,
});

/** Fail a job with this error to mark it as permanently failed (no retries). */
export class NonRetryableError extends Schema.TaggedError<NonRetryableError>()(
  "NonRetryableError",
  { message: Schema.String },
) {}

/**
 * This copy of the job no longer owns its claim: stale recovery requeued it or
 * another worker claimed it. The worker stops the copy and leaves the row to
 * the current owner.
 */
export class ClaimLostError extends Schema.TaggedError<ClaimLostError>()("ClaimLostError", {
  message: Schema.String,
}) {}

/** The job ran past its time limit. It is retried with backoff like other failures. */
export class JobTimeoutError extends Schema.TaggedError<JobTimeoutError>()("JobTimeoutError", {
  message: Schema.String,
}) {}

export type JobHandlers<R> = {
  readonly [Tag in JobTag]: (job: JobOf<Tag>) => Effect.Effect<void, unknown, R>;
};

/** Builds a total handler from a record with one handler per job tag. */
export const dispatch =
  <R>(handlers: JobHandlers<R>) =>
  (job: Job): Effect.Effect<void, unknown, R> =>
    Match.valueTags(job, handlers);

export interface WorkerOptions {
  readonly concurrency: number;
  readonly pollInterval: Duration.Input;
  /** Requeue a running job whose heartbeat is older than this. */
  readonly staleAfter?: Duration.Input;
  /** How often a running job refreshes its lock. Must be well below `staleAfter`. */
  readonly heartbeatInterval?: Duration.Input;
  /** Per-kind time limits, merged over `DEFAULT_JOB_TIMEOUTS`. */
  readonly jobTimeouts?: Partial<Record<JobTag, Duration.Input>>;
}

export const DEFAULT_STALE_AFTER = Duration.minutes(5);
export const DEFAULT_HEARTBEAT_INTERVAL = Duration.seconds(30);
export const DEFAULT_JOB_TIMEOUT = Duration.minutes(30);

/** Normal reviews finish in 2–5 minutes, so 15 minutes leaves room without hanging for long. */
export const DEFAULT_JOB_TIMEOUTS: Partial<Record<JobTag, Duration.Input>> = {
  ReviewPullRequest: Duration.minutes(15),
  IndexRepository: Duration.minutes(60),
};

/** Pure: time limit for one run of a job kind. */
export const jobTimeoutFor = (
  tag: JobTag,
  overrides: Partial<Record<JobTag, Duration.Input>> = {},
): Duration.Duration =>
  Duration.fromInputUnsafe(overrides[tag] ?? DEFAULT_JOB_TIMEOUTS[tag] ?? DEFAULT_JOB_TIMEOUT);

const hasFailure = (cause: Cause.Cause<unknown>, tag: string): boolean =>
  cause.reasons.some(
    (reason) =>
      Cause.isFailReason(reason) &&
      typeof reason.error === "object" &&
      reason.error !== null &&
      "_tag" in reason.error &&
      reason.error._tag === tag,
  );

const isNonRetryable = (cause: Cause.Cause<unknown>): boolean =>
  hasFailure(cause, "NonRetryableError");

/**
 * Refreshes the claim until it is lost, then fails so the race interrupts the
 * handler. A failed heartbeat query keeps the job running: if the database
 * stays unreachable, stale recovery requeues the job and the next successful
 * heartbeat reports the claim as lost.
 */
const keepClaim = (
  queue: JobQueue["Service"],
  claimed: ClaimedJob,
  interval: Duration.Input,
): Effect.Effect<never, ClaimLostError> =>
  Effect.gen(function* () {
    while (true) {
      yield* Effect.sleep(interval);
      const state = yield* queue
        .heartbeat(claimed)
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Job heartbeat failed", Cause.pretty(cause)).pipe(
              Effect.as("owned" as const),
            ),
          ),
        );
      if (state === "lost") {
        return yield* new ClaimLostError({
          message: `Job ${claimed.id} attempt ${claimed.attempts} lost its claim`,
        });
      }
      // The handler finishes a cancelled review itself, within its time limit.
      if (state === "cancelled") return yield* Effect.never;
    }
  });

export interface RunJobOptions {
  readonly heartbeatInterval?: Duration.Input;
  readonly jobTimeouts?: Partial<Record<JobTag, Duration.Input>>;
}

/** Runs one claimed job to completion, failure, timeout or loss of its claim. */
export const runClaimedJob = <R>(
  queue: JobQueue["Service"],
  handle: (job: Job) => Effect.Effect<void, unknown, R>,
  claimed: ClaimedJob,
  options: RunJobOptions = {},
) =>
  decodeJob(claimed.payload).pipe(
    Effect.matchEffect({
      onFailure: (error) => queue.fail(claimed, `Invalid payload: ${error.message}`, false),
      onSuccess: (job) => {
        const timeout = jobTimeoutFor(job._tag, options.jobTimeouts);
        return handle(job).pipe(
          Effect.provideService(CurrentJob, claimed),
          Effect.timeoutOrElse({
            duration: timeout,
            orElse: () =>
              Effect.fail(
                new JobTimeoutError({
                  message: `${job._tag} timed out after ${Duration.format(timeout)}`,
                }),
              ),
          }),
          (run) =>
            Effect.raceFirst(
              run,
              keepClaim(queue, claimed, options.heartbeatInterval ?? DEFAULT_HEARTBEAT_INTERVAL),
            ),
          Effect.withSpan(`job.${job._tag}`, { attributes: { jobId: claimed.id } }),
          Effect.annotateLogs({ jobId: claimed.id, job: job._tag, attempt: claimed.attempts }),
          Effect.matchCauseEffect({
            onSuccess: () => queue.complete(claimed),
            onFailure: (cause) =>
              hasFailure(cause, "ClaimLostError")
                ? Effect.logWarning("Stopped a job copy that lost its claim")
                : Effect.logWarning("Job failed", Cause.pretty(cause)).pipe(
                    Effect.andThen(
                      queue.fail(claimed, Cause.pretty(cause), !isNonRetryable(cause)),
                    ),
                  ),
          }),
        );
      },
    }),
  );

const MAX_WORKER_ERROR_BACKOFF = Duration.seconds(30);

/** Pure: exponential backoff for consecutive worker loop errors, capped at 30 seconds. */
export const workerErrorBackoff = (
  consecutiveErrors: number,
  pollInterval: Duration.Input,
): Duration.Duration => {
  const baseMillis = Math.max(Duration.toMillis(pollInterval), 1_000);
  const exponent = Math.min(Math.max(0, consecutiveErrors - 1), 10);
  return Duration.min(Duration.millis(baseMillis * 2 ** exponent), MAX_WORKER_ERROR_BACKOFF);
};

const summarizeCause = (cause: Cause.Cause<unknown>): string => {
  const first = Cause.squash(cause);
  return first instanceof Error ? first.message : Cause.pretty(cause);
};

const workerLoop = <R>(
  handle: (job: Job) => Effect.Effect<void, unknown, R>,
  pollInterval: Duration.Input,
  options: RunJobOptions,
) =>
  Effect.suspend(() => {
    let consecutiveErrors = 0;
    return Effect.gen(function* () {
      const queue = yield* JobQueue;
      const [claimed] = yield* queue.claim(1);
      consecutiveErrors = 0;
      if (claimed === undefined) {
        yield* Effect.sleep(pollInterval);
        return;
      }
      yield* runClaimedJob(queue, handle, claimed, options);
    }).pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.interrupt;
        }
        consecutiveErrors += 1;
        const delay = workerErrorBackoff(consecutiveErrors, pollInterval);
        const log =
          consecutiveErrors === 1
            ? Effect.logError("Worker loop error", Cause.pretty(cause))
            : Effect.logWarning(
                `Worker loop error (#${consecutiveErrors}, retrying in ${Math.round(Duration.toSeconds(delay))}s): ${summarizeCause(cause)}`,
              );
        return log.pipe(Effect.andThen(Effect.sleep(delay)));
      }),
      Effect.forever,
    );
  });

const staleRecovery = (staleAfter: Duration.Input) =>
  Effect.gen(function* () {
    const queue = yield* JobQueue;
    const recovered = yield* queue.recoverStale(staleAfter);
    if (recovered > 0) {
      yield* Effect.logWarning(`Re-queued ${recovered} stale jobs`);
    }
    yield* Effect.sleep(Duration.minutes(1));
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.sleep(Duration.minutes(1)),
    ),
    Effect.forever,
  );

/** Runs `concurrency` independent workers that pull jobs from the queue forever. */
export const runWorker = <R>(
  handle: (job: Job) => Effect.Effect<void, unknown, R>,
  options: WorkerOptions,
): Effect.Effect<never, never, JobQueue | R> =>
  Effect.all(
    [
      staleRecovery(options.staleAfter ?? DEFAULT_STALE_AFTER),
      ...Array.from({ length: Math.max(1, options.concurrency) }, () =>
        workerLoop(handle, options.pollInterval, options),
      ),
    ],
    { concurrency: "unbounded", discard: true },
  ).pipe(Effect.andThen(Effect.never));

export interface ScheduledTask<R> {
  readonly name: string;
  readonly cron: string;
  readonly run: Effect.Effect<void, unknown, R>;
}

const runTask = <R>(task: ScheduledTask<R>, cron: Cron.Cron) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const next = Cron.next(cron, now).getTime();
    yield* Effect.sleep(Duration.millis(Math.max(0, next - now)));
    yield* task.run.pipe(
      Effect.annotateLogs({ schedule: task.name }),
      Effect.catchCause((cause) => Effect.logError("Scheduled task failed", Cause.pretty(cause))),
    );
  }).pipe(Effect.forever);

/** Runs every task at the instants described by its cron expression. */
export const runSchedules = <R>(
  tasks: ReadonlyArray<ScheduledTask<R>>,
): Effect.Effect<void, never, R> =>
  Effect.forEach(
    tasks,
    (task) => {
      const parsed = Cron.parse(task.cron);
      return Result.isSuccess(parsed)
        ? runTask(task, parsed.success)
        : Effect.logError(`Invalid cron for ${task.name}: ${task.cron}`);
    },
    { concurrency: "unbounded", discard: true },
  );
