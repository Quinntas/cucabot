import { type DbError, Db, dbError, jobs } from "@cucabot/db";
import { truncate } from "@cucabot/core";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { Context, Duration, Effect, Layer } from "effect";
import { encodeJob, type Job } from "./Job.ts";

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
    claim(limit: number): Effect.Effect<ReadonlyArray<ClaimedJob>, DbError>;
    complete(id: number): Effect.Effect<void, DbError>;
    fail(job: ClaimedJob, error: string, retryable: boolean): Effect.Effect<void, DbError>;
    recoverStale(olderThan: Duration.Input): Effect.Effect<number, DbError>;
  }
>()("@cucabot/jobs/JobQueue") {
  static readonly layer = Layer.effect(
    JobQueue,
    Effect.gen(function* () {
      const db = yield* Db;

      const exists = (dedupeKey: string) =>
        db
          .select({ id: jobs.id })
          .from(jobs)
          .where(eq(jobs.dedupeKey, dedupeKey))
          .limit(1)
          .pipe(Effect.map((rows) => rows.length > 0));

      const enqueue = Effect.fn("JobQueue.enqueue")(function* (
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

      const claim = Effect.fn("JobQueue.claim")(function* (limit: number) {
        const rows = yield* db.execute<{
          id: number | string;
          kind: string;
          payload: unknown;
          attempts: number;
          max_attempts: number;
        }>(
          sql`update ${jobs} set status = 'running', locked_at = now(), attempts = attempts + 1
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

      const complete = (id: number) =>
        db
          .update(jobs)
          .set({ status: "done", finishedAt: new Date(), lockedAt: null })
          .where(eq(jobs.id, id))
          .pipe(Effect.asVoid, Effect.mapError(dbError));

      const fail = (job: ClaimedJob, error: string, retryable: boolean) => {
        const willRetry = retryable && job.attempts < job.maxAttempts;
        const runAt = new Date(Date.now() + Duration.toMillis(backoffFor(job.attempts)));
        return db
          .update(jobs)
          .set(
            willRetry
              ? { status: "queued", runAt, lockedAt: null, lastError: truncate(error, 4000) }
              : {
                  status: "failed",
                  finishedAt: new Date(),
                  lockedAt: null,
                  lastError: truncate(error, 4000),
                },
          )
          .where(eq(jobs.id, job.id))
          .pipe(Effect.asVoid, Effect.mapError(dbError));
      };

      const recoverStale = (olderThan: Duration.Input) =>
        db
          .update(jobs)
          .set({ status: "queued", lockedAt: null })
          .where(
            and(
              inArray(jobs.status, ["running"]),
              lt(jobs.lockedAt, new Date(Date.now() - Duration.toMillis(olderThan))),
            ),
          )
          .returning({ id: jobs.id })
          .pipe(
            Effect.map((rows) => rows.length),
            Effect.mapError(dbError),
          );

      return JobQueue.of({ enqueue, claim, complete, fail, recoverStale });
    }),
  );
}
