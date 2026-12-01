import { Cause, Clock, Cron, Duration, Effect, Match, Result, Schema } from "effect";
import { decodeJob, type Job, type JobOf, type JobTag } from "./Job.ts";
import { type ClaimedJob, JobQueue } from "./JobQueue.ts";

/** Fail a job with this error to mark it as permanently failed (no retries). */
export class NonRetryableError extends Schema.TaggedError<NonRetryableError>()(
  "NonRetryableError",
  { message: Schema.String },
) {}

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
  readonly staleAfter?: Duration.Input;
}

const isNonRetryable = (cause: Cause.Cause<unknown>): boolean =>
  cause.reasons.some(
    (reason) => Cause.isFailReason(reason) && reason.error instanceof NonRetryableError,
  );

const runClaimed = <R>(
  queue: JobQueue["Service"],
  handle: (job: Job) => Effect.Effect<void, unknown, R>,
  claimed: ClaimedJob,
) =>
  decodeJob(claimed.payload).pipe(
    Effect.matchEffect({
      onFailure: (error) => queue.fail(claimed, `Invalid payload: ${error.message}`, false),
      onSuccess: (job) =>
        handle(job).pipe(
          Effect.withSpan(`job.${job._tag}`, { attributes: { jobId: claimed.id } }),
          Effect.annotateLogs({ jobId: claimed.id, job: job._tag }),
          Effect.matchCauseEffect({
            onSuccess: () => queue.complete(claimed.id),
            onFailure: (cause) =>
              Effect.logWarning("Job failed", Cause.pretty(cause)).pipe(
                Effect.andThen(queue.fail(claimed, Cause.pretty(cause), !isNonRetryable(cause))),
              ),
          }),
        ),
    }),
  );

const workerLoop = <R>(
  handle: (job: Job) => Effect.Effect<void, unknown, R>,
  pollInterval: Duration.Input,
) =>
  Effect.gen(function* () {
    const queue = yield* JobQueue;
    const [claimed] = yield* queue.claim(1);
    if (claimed === undefined) {
      yield* Effect.sleep(pollInterval);
      return;
    }
    yield* runClaimed(queue, handle, claimed);
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logError("Worker loop error", Cause.pretty(cause)).pipe(
        Effect.andThen(Effect.sleep(pollInterval)),
      ),
    ),
    Effect.forever,
  );

const staleRecovery = (staleAfter: Duration.Input) =>
  Effect.gen(function* () {
    const queue = yield* JobQueue;
    const recovered = yield* queue.recoverStale(staleAfter);
    if (recovered > 0) {
      yield* Effect.logWarning(`Re-queued ${recovered} stale jobs`);
    }
    yield* Effect.sleep(Duration.minutes(1));
  }).pipe(
    Effect.catchCause(() => Effect.sleep(Duration.minutes(1))),
    Effect.forever,
  );

/** Runs `concurrency` independent workers that pull jobs from the queue forever. */
export const runWorker = <R>(
  handle: (job: Job) => Effect.Effect<void, unknown, R>,
  options: WorkerOptions,
): Effect.Effect<never, never, JobQueue | R> =>
  Effect.all(
    [
      staleRecovery(options.staleAfter ?? Duration.minutes(20)),
      ...Array.from({ length: Math.max(1, options.concurrency) }, () =>
        workerLoop(handle, options.pollInterval),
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
