import { type DbError, Db, dbError, jobs, pullRequests } from "@cucabot/db";
import { truncate } from "@cucabot/core";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { Context, Duration, Effect, Layer } from "effect";
import { SqlError } from "effect/sql";
import { encodeJob, type Job, type JobOf } from "./Job.ts";

export interface EnqueueOptions {
  readonly dedupeKey?: string;
  readonly delay?: Duration.Input;
  readonly maxAttempts?: number;
  /** When true the job is skipped if any job (in any status) has the same dedupe key. */
  readonly once?: boolean;
}

export interface ClaimedJob {
  readonly id: number;
  readonly kind: string;
  readonly payload: unknown;
  readonly attempts: number;
  readonly maxAttempts: number;
}

export interface RunningJob {
  readonly id: number;
  readonly kind: string;
  readonly payload: unknown;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly createdAt: Date;
  readonly runAt: Date;
  readonly startedAt: Date | null;
}

interface ReviewScope {
  readonly repoId: number;
  readonly number: number;
}

type ReviewCleanupScope = Omit<JobOf<"CleanupReview">, "_tag">;

/** A queued or running review that a newer push cancelled. */
export interface SupersededReview {
  readonly id: number;
  readonly headSha: string | null;
  /** True when a worker had already started the review. */
  readonly running: boolean;
}

export interface ReplaceReviewsResult {
  /** Whether a new job was inserted. False when the PR is closed or the job is a duplicate. */
  readonly inserted: boolean;
  readonly superseded: ReadonlyArray<SupersededReview>;
}

/**
 * Triggers of automatic reviews, which a newer push may replace. Manual and
 * after-CI reviews are left alone: they are only dropped at publish time.
 */
const SUPERSEDABLE_TRIGGERS = ["opened", "reopened", "ready_for_review", "synchronize"];

/**
 * Result of a heartbeat. `cancelled` means a merge or close cancelled the job,
 * which its handler finishes itself. `lost` means stale recovery requeued the
 * job or another worker claimed it, so this copy must stop.
 */
export type ClaimState = "owned" | "cancelled" | "lost";

const reviewJobsFor = (scope: ReviewScope) =>
  and(
    eq(jobs.kind, "ReviewPullRequest"),
    sql`${jobs.payload}->>'repoId' = ${String(scope.repoId)}`,
    sql`${jobs.payload}->>'number' = ${String(scope.number)}`,
  );

const hasReviewArtifacts = sql<boolean>`${jobs.status} = 'cancelled' or (
  ${jobs.status} in ('done', 'failed') and ${jobs.payload} ? 'reviewChecks'
)`;

const currentClaim = (job: ClaimedJob) =>
  and(eq(jobs.id, job.id), eq(jobs.status, "running"), eq(jobs.attempts, job.attempts));

const BASE_BACKOFF = Duration.seconds(15);
const MAX_BACKOFF = Duration.minutes(30);

/** Exponential backoff for the n-th attempt (1-based), capped at 30 minutes. */
export const backoffFor = (attempt: number): Duration.Duration =>
  Duration.min(Duration.times(BASE_BACKOFF, 2 ** Math.max(0, attempt - 1)), MAX_BACKOFF);

export class JobQueue extends Context.Service<
  JobQueue,
  {
    /** Returns whether this call inserted a new job. */
    enqueue(job: Job, options?: EnqueueOptions): Effect.Effect<boolean, DbError>;
    /**
     * Cancels the PR's queued and running automatic reviews of other commits,
     * then enqueues `job`, all under the review lock. Running copies notice
     * the cancellation and stop; a cleanup job closes their checks and
     * status comments.
     */
    replaceReviews(
      job: JobOf<"ReviewPullRequest">,
      options?: EnqueueOptions,
    ): Effect.Effect<ReplaceReviewsResult, DbError>;
    claim(limit: number): Effect.Effect<ReadonlyArray<ClaimedJob>, DbError>;
    complete(job: ClaimedJob): Effect.Effect<void, DbError>;
    fail(job: ClaimedJob, error: string, retryable: boolean): Effect.Effect<void, DbError>;
    /** Refreshes `locked_at` while this claim is still current. */
    heartbeat(job: ClaimedJob): Effect.Effect<ClaimState, DbError>;
    /**
     * Whether this claim is still current. Inside `withReviewLock` it also
     * blocks stale recovery until the transaction commits, so a publish
     * checked by it cannot race with a reclaim.
     */
    ownsClaim(job: ClaimedJob): Effect.Effect<boolean, DbError>;
    listRunning(installationId: number): Effect.Effect<ReadonlyArray<RunningJob>, DbError>;
    recoverStale(olderThan: Duration.Input): Effect.Effect<number, DbError>;
    isPullClosed(scope: ReviewScope): Effect.Effect<boolean, DbError>;
    isReviewCancelled(job: ClaimedJob): Effect.Effect<boolean, DbError>;
    cancelReviews<E>(
      scope: ReviewCleanupScope,
      trackPull: Effect.Effect<unknown, E>,
      options?: { readonly cancelDraft?: boolean },
    ): Effect.Effect<number, DbError | E>;
    reviewArtifactsForClosure(
      scope: ReviewScope,
    ): Effect.Effect<
      ReadonlyArray<{ readonly payload: unknown; readonly cancelled: boolean }>,
      DbError
    >;
    recordReviewCheck(
      job: ClaimedJob,
      check: { readonly externalId: string; readonly headSha: string },
    ): Effect.Effect<void, DbError>;
    withReviewLock<A, E>(
      scope: ReviewScope,
      effect: Effect.Effect<A, E>,
    ): Effect.Effect<A, E | DbError>;
  }
>()("@cucabot/jobs/JobQueue") {
  static readonly layer = Layer.effect(
    JobQueue,
    Effect.gen(function* () {
      const db = yield* Db;

      // The lock also covers a PR that has no tracking row yet. Take it before
      // reading state so enqueue and publication see a committed merge.
      const withReviewLock = <A, E>(scope: ReviewScope, effect: Effect.Effect<A, E>) =>
        db
          .transaction(() =>
            db
              .execute(sql`select pg_advisory_xact_lock(hashtextextended(
              ${`cucabot-review:${scope.repoId}:${scope.number}`}, 0))`)
              .pipe(Effect.mapError(dbError), Effect.andThen(effect)),
          )
          .pipe(
            Effect.mapError((error) =>
              error instanceof SqlError.SqlError ? dbError(error) : error,
            ),
          );

      const isPullUnavailable = (scope: ReviewScope, cancelDraft: boolean) =>
        db
          .select({ number: pullRequests.number })
          .from(pullRequests)
          .where(
            and(
              eq(pullRequests.repoId, scope.repoId),
              eq(pullRequests.number, scope.number),
              cancelDraft
                ? sql`(${pullRequests.state} <> 'open' or ${pullRequests.draft})`
                : inArray(pullRequests.state, ["closed", "merged"]),
            ),
          )
          .limit(1)
          .pipe(
            Effect.map((rows) => rows.length > 0),
            Effect.mapError(dbError),
          );
      const isPullClosed = (scope: ReviewScope) => isPullUnavailable(scope, false);

      const exists = (dedupeKey: string) =>
        db
          .select({ id: jobs.id })
          .from(jobs)
          .where(eq(jobs.dedupeKey, dedupeKey))
          .limit(1)
          .pipe(Effect.map((rows) => rows.length > 0));

      const insert = Effect.fn("JobQueue.enqueue")(function* (
        job: Job,
        options: EnqueueOptions = {},
      ) {
        const { dedupeKey, once = false } = options;
        if (once && dedupeKey !== undefined && (yield* exists(dedupeKey))) {
          return false;
        }
        const payload = yield* encodeJob(job).pipe(Effect.orDie);
        const runAt = new Date(Date.now() + Duration.toMillis(options.delay ?? Duration.zero));
        const inserted = yield* db
          .insert(jobs)
          .values({
            kind: job._tag,
            payload,
            runAt,
            dedupeKey: dedupeKey ?? null,
            maxAttempts: options.maxAttempts ?? 5,
          })
          .onConflictDoNothing()
          .returning({ id: jobs.id });
        return inserted.length > 0;
      }, Effect.mapError(dbError));

      const enqueue = (job: Job, options?: EnqueueOptions) =>
        job._tag === "ReviewPullRequest"
          ? withReviewLock(
              job,
              Effect.gen(function* () {
                return (yield* isPullClosed(job)) ? false : yield* insert(job, options);
              }),
            )
          : insert(job, options);

      const replaceReviews = (job: JobOf<"ReviewPullRequest">, options?: EnqueueOptions) =>
        withReviewLock(
          job,
          Effect.gen(function* () {
            if (yield* isPullClosed(job)) {
              return { inserted: false, superseded: [] } satisfies ReplaceReviewsResult;
            }
            const superseded: ReadonlyArray<SupersededReview> =
              job.headSha === undefined
                ? []
                : yield* db
                    .update(jobs)
                    .set({ status: "cancelled", finishedAt: new Date(), lockedAt: null })
                    .where(
                      and(
                        reviewJobsFor(job),
                        inArray(jobs.status, ["queued", "running"]),
                        inArray(sql`${jobs.payload}->>'trigger'`, SUPERSEDABLE_TRIGGERS),
                        sql`${jobs.payload}->>'headSha' is distinct from ${job.headSha}`,
                      ),
                    )
                    .returning({
                      id: jobs.id,
                      headSha: sql<string | null>`${jobs.payload}->>'headSha'`,
                      // Claiming sets `started_at`; a retry or stale requeue clears it.
                      running: sql<boolean>`${jobs.startedAt} is not null`,
                    })
                    .pipe(Effect.mapError(dbError));
            if (superseded.length > 0) {
              const latest = Math.max(...superseded.map((entry) => entry.id));
              yield* insert(
                {
                  _tag: "CleanupReview",
                  repoId: job.repoId,
                  number: job.number,
                  installationId: job.installationId,
                  owner: job.owner,
                  repo: job.repo,
                  reason: "superseded",
                },
                { dedupeKey: `cleanup-review:${job.repoId}:${job.number}:${latest}` },
              );
            }
            const inserted = yield* insert(job, options);
            return { inserted, superseded } satisfies ReplaceReviewsResult;
          }),
        );

      const reviewArtifactsForClosure = (scope: ReviewScope) =>
        db
          .select({
            payload: jobs.payload,
            cancelled: sql<boolean>`${jobs.status} = 'cancelled'`,
          })
          .from(jobs)
          .where(and(reviewJobsFor(scope), hasReviewArtifacts))
          .pipe(Effect.mapError(dbError));

      const isReviewCancelled = (job: ClaimedJob) =>
        db
          .select({ id: jobs.id })
          .from(jobs)
          .where(and(eq(jobs.id, job.id), eq(jobs.status, "cancelled")))
          .pipe(
            Effect.map((rows) => rows.length > 0),
            Effect.mapError(dbError),
          );

      const cancelReviews = <E>(
        scope: ReviewCleanupScope,
        trackPull: Effect.Effect<unknown, E>,
        options?: { readonly cancelDraft?: boolean },
      ) =>
        withReviewLock(
          scope,
          Effect.gen(function* () {
            yield* trackPull;
            if (!(yield* isPullUnavailable(scope, options?.cancelDraft === true))) return 0;
            const cancelled = yield* db
              .update(jobs)
              .set({ status: "cancelled", finishedAt: new Date(), lockedAt: null })
              .where(and(reviewJobsFor(scope), inArray(jobs.status, ["queued", "running"])))
              .returning({ id: jobs.id })
              .pipe(Effect.mapError(dbError));
            const [latestArtifact] = yield* db
              .select({ id: jobs.id })
              .from(jobs)
              .where(and(reviewJobsFor(scope), hasReviewArtifacts))
              .orderBy(desc(jobs.id))
              .limit(1)
              .pipe(Effect.mapError(dbError));
            if (latestArtifact !== undefined) {
              yield* insert(
                {
                  _tag: "CleanupReview",
                  repoId: scope.repoId,
                  number: scope.number,
                  installationId: scope.installationId,
                  owner: scope.owner,
                  repo: scope.repo,
                },
                {
                  dedupeKey: `cleanup-review:${scope.repoId}:${scope.number}:${latestArtifact.id}`,
                },
              );
            }
            return cancelled.length;
          }),
        );

      // Record intent before calling GitHub so cleanup can find a check even
      // when GitHub accepted the request and the worker lost the response.
      const recordReviewCheck = (job: ClaimedJob, check: { externalId: string; headSha: string }) =>
        db
          .update(jobs)
          .set({
            payload: sql`jsonb_set(${jobs.payload}, '{reviewChecks}',
              coalesce(${jobs.payload}->'reviewChecks', '[]'::jsonb) ||
              ${JSON.stringify([check])}::jsonb)`,
          })
          .where(eq(jobs.id, job.id))
          .pipe(Effect.asVoid, Effect.mapError(dbError));

      const claim = Effect.fn("JobQueue.claim")(function* (limit: number) {
        const rows = yield* db.execute<{
          id: number | string;
          kind: string;
          payload: unknown;
          attempts: number;
          max_attempts: number;
        }>(
          sql`update ${jobs} set status = 'running', started_at = now(), locked_at = now(), attempts = attempts + 1
              where id in (
                select id from ${jobs}
                where status = 'queued' and run_at <= now()
                order by run_at
                limit ${limit}
                for update skip locked
              )
              returning id, kind, payload, attempts, max_attempts`,
          "objects",
        );
        return rows.map((row): ClaimedJob => ({
          id: Number(row.id),
          kind: row.kind,
          payload: row.payload,
          attempts: row.attempts,
          maxAttempts: row.max_attempts,
        }));
      }, Effect.mapError(dbError));

      const complete = (job: ClaimedJob) =>
        db
          .update(jobs)
          .set({ status: "done", finishedAt: new Date(), lockedAt: null })
          .where(currentClaim(job))
          .pipe(Effect.asVoid, Effect.mapError(dbError));

      const fail = (job: ClaimedJob, error: string, retryable: boolean) => {
        const willRetry = retryable && job.attempts < job.maxAttempts;
        const runAt = new Date(Date.now() + Duration.toMillis(backoffFor(job.attempts)));
        return db
          .update(jobs)
          .set(
            willRetry
              ? {
                  status: "queued",
                  runAt,
                  startedAt: null,
                  lockedAt: null,
                  lastError: truncate(error, 4000),
                }
              : {
                  status: "failed",
                  finishedAt: new Date(),
                  lockedAt: null,
                  lastError: truncate(error, 4000),
                },
          )
          .where(currentClaim(job))
          .pipe(Effect.asVoid, Effect.mapError(dbError));
      };

      const heartbeat = Effect.fn("JobQueue.heartbeat")(function* (job: ClaimedJob) {
        const [row] = yield* db.execute<{ state: ClaimState }>(
          sql`with touched as (
                update ${jobs} set locked_at = now()
                where id = ${job.id} and status = 'running' and attempts = ${job.attempts}
                returning id
              )
              select case
                when exists (select 1 from touched) then 'owned'
                when exists (
                  select 1 from ${jobs} where id = ${job.id} and status = 'cancelled'
                ) then 'cancelled'
                else 'lost'
              end as state`,
          "objects",
        );
        return row?.state ?? "lost";
      }, Effect.mapError(dbError));

      const ownsClaim = (job: ClaimedJob) =>
        db
          .execute<{ id: number | string }>(
            sql`select id from ${jobs}
                where id = ${job.id} and status = 'running' and attempts = ${job.attempts}
                for share`,
            "objects",
          )
          .pipe(
            Effect.map((rows) => rows.length > 0),
            Effect.mapError(dbError),
          );

      const listRunning = (installationId: number) =>
        db
          .select({
            id: jobs.id,
            kind: jobs.kind,
            payload: jobs.payload,
            attempts: jobs.attempts,
            maxAttempts: jobs.maxAttempts,
            createdAt: jobs.createdAt,
            runAt: jobs.runAt,
            startedAt: jobs.startedAt,
          })
          .from(jobs)
          .where(
            and(
              eq(jobs.status, "running"),
              sql`${jobs.payload}->>'installationId' = ${String(installationId)}`,
            ),
          )
          .orderBy(desc(jobs.startedAt), desc(jobs.runAt), desc(jobs.createdAt))
          .pipe(Effect.mapError(dbError));

      // A running job keeps `locked_at` fresh through heartbeats, so a stale
      // lock means its worker died or hung. Claiming increments `attempts`, so
      // the old copy loses its claim even if it is still alive. A job that has
      // used every attempt fails here; otherwise a review that always hangs
      // would be requeued forever.
      const recoverStale = (olderThan: Duration.Input) =>
        db
          .execute<{ id: number | string }>(
            sql`update ${jobs} set
                  status = case when attempts >= max_attempts then 'failed' else 'queued' end,
                  finished_at = case when attempts >= max_attempts then now() else null end,
                  started_at = case when attempts >= max_attempts then started_at else null end,
                  run_at = now(),
                  locked_at = null,
                  last_error = 'Worker stopped sending heartbeats'
                where status = 'running'
                  and locked_at < now() - ${Duration.toMillis(olderThan)} * interval '1 millisecond'
                returning id`,
            "objects",
          )
          .pipe(
            Effect.map((rows) => rows.length),
            Effect.mapError(dbError),
          );

      return JobQueue.of({
        enqueue,
        replaceReviews,
        claim,
        complete,
        fail,
        heartbeat,
        ownsClaim,
        listRunning,
        recoverStale,
        isPullClosed,
        isReviewCancelled,
        cancelReviews,
        reviewArtifactsForClosure,
        recordReviewCheck,
        withReviewLock,
      });
    }),
  );
}
