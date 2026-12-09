import { describe, expect, test } from "bun:test";
import { AppConfig, type AppConfigShape } from "@cucabot/config";
import {
  Db,
  dbError,
  installations,
  jobs,
  pullRequests,
  repositories,
  runMigrations,
} from "@cucabot/db";
import { and, eq, sql } from "drizzle-orm";
import { Deferred, Effect, Fiber, Layer, Option, Redacted } from "effect";
import { tmpdir } from "node:os";
import { decodeJob, JobQueue } from "../src/index.ts";

const databaseUrl = process.env["TEST_DATABASE_URL"];

const config = (url: string): AppConfigShape => ({
  role: "all",
  port: 0,
  publicUrl: "http://localhost",
  trustedOrigins: [],
  databaseUrl: Redacted.make(url),
  authSecret: Redacted.make("test"),
  encryptionKey: Redacted.make("test"),
  cacheDir: tmpdir(),
  github: {
    appId: "1",
    appSlug: "cucabot",
    privateKey: Redacted.make(""),
    webhookSecret: Redacted.make(""),
    clientId: "",
    clientSecret: Redacted.make(""),
    apiUrl: "https://api.github.com",
  },
  google: Option.none(),
  fallbackModel: Option.none(),
  worker: { concurrency: 1, pollIntervalMillis: 1000 },
});

describe.skipIf(databaseUrl === undefined)("JobQueue (Postgres)", () => {
  test("dedupes, claims with SKIP LOCKED, retries with backoff and completes", async () => {
    const installationId = Math.floor(Math.random() * 1_000_000_000);
    const layer = JobQueue.layer.pipe(
      Layer.provideMerge(Db.layer),
      Layer.provide(AppConfig.layerFrom(config(databaseUrl ?? ""))),
    );
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        yield* runMigrations;
        const db = yield* Db;
        yield* db.delete(jobs);
        const queue = yield* JobQueue;
        const job = { _tag: "SendDigest", installationId } as const;
        const inserted = yield* queue.enqueue(job, { dedupeKey: `digest:${installationId}` });
        const [first] = yield* queue.claim(5);
        const runningDuringFirst = yield* queue.listRunning(installationId);
        const runningForOther = yield* queue.listRunning(installationId + 1);
        const duplicate = yield* queue.enqueue(job, { dedupeKey: `digest:${installationId}` });
        const secondClaim = yield* queue.claim(5);
        if (first === undefined) {
          return yield* Effect.die("nothing claimed");
        }
        yield* queue.fail(first, "boom", true);
        const [afterFailure] = yield* db.select().from(jobs).where(eq(jobs.id, first.id));
        const claimWhileBackingOff = yield* queue.claim(5);
        yield* db
          .update(jobs)
          .set({ runAt: new Date(0) })
          .where(eq(jobs.id, first.id));
        const [retry] = yield* queue.claim(5);
        if (retry === undefined) {
          return yield* Effect.die("retry not claimed");
        }
        yield* queue.complete(retry);
        const runningAfterComplete = yield* queue.listRunning(installationId);
        const once = yield* queue.enqueue(job, {
          dedupeKey: `digest:${installationId}`,
          once: true,
        });
        const total = yield* db.select().from(jobs);
        return {
          inserted,
          duplicate,
          once,
          first,
          runningDuringFirst,
          runningForOther,
          runningAfterComplete,
          secondClaim,
          afterFailure,
          claimWhileBackingOff,
          retry,
          total,
        };
      }).pipe(Effect.provide(layer)),
    );

    expect(outcome.first.kind).toBe("SendDigest");
    expect(outcome.runningDuringFirst.map((row) => row.id)).toEqual([outcome.first.id]);
    expect(outcome.runningDuringFirst[0]?.startedAt).toBeInstanceOf(Date);
    expect(outcome.runningForOther).toEqual([]);
    expect(outcome.runningAfterComplete).toEqual([]);
    expect(outcome.inserted).toBe(true);
    expect(outcome.duplicate).toBe(false);
    expect(outcome.once).toBe(false);
    expect(outcome.secondClaim).toEqual([]);
    expect(outcome.afterFailure?.status).toBe("queued");
    expect(outcome.afterFailure?.lastError).toBe("boom");
    expect(outcome.claimWhileBackingOff).toEqual([]);
    expect(outcome.retry.attempts).toBe(2);
    expect(outcome.total.map((row) => row.status)).toEqual(["done"]);
  }, 30_000);

  test("cancels every active review on merge and blocks a concurrent late enqueue", async () => {
    const layer = JobQueue.layer.pipe(
      Layer.provideMerge(Db.layer),
      Layer.provide(AppConfig.layerFrom(config(databaseUrl ?? ""))),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* runMigrations;
        const db = yield* Db;
        const queue = yield* JobQueue;
        yield* db.delete(jobs);
        const installationId = Math.floor(Math.random() * 1_000_000_000);
        const ref = { installationId, owner: "acme", repo: `reviews-${installationId}` };
        const repoId = installationId;
        const review = {
          _tag: "ReviewPullRequest",
          ...ref,
          repoId,
          number: 10,
          mode: "full",
          trigger: "command",
        } as const;
        yield* db.insert(installations).values({
          id: installationId,
          accountId: installationId,
          accountLogin: ref.owner,
          accountType: "User",
        });
        yield* db.insert(repositories).values([
          { id: repoId, installationId, owner: ref.owner, name: ref.repo },
          { id: repoId + 1, installationId, owner: ref.owner, name: `${ref.repo}-other` },
        ]);
        yield* queue.enqueue(review);
        const [finished] = yield* queue.claim(1);
        if (finished === undefined) return yield* Effect.die("Expected a review to finish");
        yield* queue.recordReviewCheck(finished, {
          externalId: "attempt-finished-with-lost-response",
          headSha: "same-sha",
        });
        yield* queue.complete(finished);
        yield* queue.enqueue(review);
        const [retrying] = yield* queue.claim(1);
        if (retrying === undefined) return yield* Effect.die("Expected a retrying review");
        yield* queue.fail(retrying, "temporary failure", true);
        yield* queue.enqueue(review);
        const [running] = yield* queue.claim(1);
        if (running === undefined) return yield* Effect.die("Expected a running review");
        yield* queue.recordReviewCheck(running, {
          externalId: "attempt-with-lost-response",
          headSha: "same-sha",
        });
        yield* queue.enqueue(review);
        yield* queue.enqueue(review, { delay: "1 hour" });
        yield* queue.enqueue({ ...review, number: 11 });
        yield* queue.enqueue({ ...review, repoId: repoId + 1 });

        const mergeLocked = yield* Deferred.make<void>();
        const allowMerge = yield* Deferred.make<void>();
        const merge = yield* queue
          .cancelReviews(
            review,
            Effect.gen(function* () {
              yield* Deferred.succeed(mergeLocked, undefined);
              yield* Deferred.await(allowMerge);
              yield* db
                .insert(pullRequests)
                .values({
                  repoId,
                  number: 10,
                  installationId,
                  title: "Merged PR",
                  author: "octocat",
                  state: "merged",
                  headSha: "same-sha",
                  headRef: "feature",
                  baseRef: "main",
                  openedAt: new Date(),
                })
                .pipe(Effect.mapError(dbError));
            }),
          )
          .pipe(Effect.forkChild);
        yield* Deferred.await(mergeLocked);
        const enqueueStarted = yield* Deferred.make<void>();
        const late = yield* Deferred.succeed(enqueueStarted, undefined).pipe(
          Effect.andThen(queue.enqueue(review)),
          Effect.forkChild,
        );
        yield* Deferred.await(enqueueStarted);
        yield* Deferred.succeed(allowMerge, undefined);
        expect(yield* Fiber.join(merge)).toBe(4);
        expect(yield* Fiber.join(late)).toBe(false);
        yield* queue.fail(running, "late failure", true);
        yield* queue.complete(running);
        expect(yield* queue.recoverStale(0)).toBe(0);
        expect(yield* queue.enqueue({ _tag: "ExtractMemories", ...ref, repoId, number: 10 })).toBe(
          true,
        );
        const survivors = yield* queue.claim(10);
        expect(survivors.map((job) => job.kind).toSorted()).toEqual([
          "CleanupReview",
          "ExtractMemories",
          "ReviewPullRequest",
          "ReviewPullRequest",
        ]);
        const cancelled = yield* db.select().from(jobs).where(eq(jobs.status, "cancelled"));
        expect(cancelled).toHaveLength(4);
        expect(cancelled.every((job) => job.lockedAt === null && job.finishedAt !== null)).toBe(
          true,
        );
        const artifacts = yield* queue.reviewArtifactsForClosure(review);
        expect(artifacts).toContainEqual({
          cancelled: true,
          payload: {
            ...review,
            reviewChecks: [{ externalId: "attempt-with-lost-response", headSha: "same-sha" }],
          },
        });
        const closed = { ...review, number: 11 };
        let closedClaimFound = false;
        for (const survivor of survivors) {
          const payload = yield* decodeJob(survivor.payload);
          if (payload._tag !== "ReviewPullRequest" || payload.number !== closed.number) continue;
          closedClaimFound = true;
          yield* queue.cancelReviews(
            closed,
            db.insert(pullRequests).values({
              repoId,
              number: closed.number,
              installationId,
              title: "Closed PR",
              author: "octocat",
              state: "closed",
              headSha: "same-sha",
              headRef: "feature",
              baseRef: "main",
              openedAt: new Date(),
            }),
          );
          expect(yield* queue.enqueue(closed)).toBe(false);
          yield* queue.cancelReviews(
            closed,
            db
              .update(pullRequests)
              .set({ state: "open" })
              .where(and(eq(pullRequests.repoId, repoId), eq(pullRequests.number, closed.number))),
          );
          expect(yield* queue.isReviewCancelled(survivor)).toBe(true);
          expect(yield* queue.enqueue(closed)).toBe(true);
        }
        expect(closedClaimFound).toBe(true);
        const reopened = yield* queue.claim(10);
        const newReview = reopened.find(({ kind }) => kind === "ReviewPullRequest");
        if (newReview === undefined) return yield* Effect.die("Expected a reopened review");
        yield* queue.recordReviewCheck(newReview, {
          externalId: "new-review-after-reopen",
          headSha: "same-sha",
        });
        expect(yield* queue.reviewArtifactsForClosure(closed)).toHaveLength(1);
        expect(
          yield* queue.cancelReviews(
            closed,
            db
              .update(pullRequests)
              .set({ draft: true })
              .where(and(eq(pullRequests.repoId, repoId), eq(pullRequests.number, closed.number))),
            { cancelDraft: false },
          ),
        ).toBe(0);
        expect(yield* queue.cancelReviews(closed, Effect.void, { cancelDraft: true })).toBe(1);
        expect(yield* queue.isReviewCancelled(newReview)).toBe(true);
        expect((yield* queue.claim(10)).map(({ kind }) => kind)).toEqual(["CleanupReview"]);
        expect(artifacts).toContainEqual({
          cancelled: false,
          payload: {
            ...review,
            reviewChecks: [
              { externalId: "attempt-finished-with-lost-response", headSha: "same-sha" },
            ],
          },
        });
      }).pipe(Effect.provide(layer)),
    );
  }, 30_000);

  test("heartbeats keep a claim and fence a copy that stale recovery requeued", async () => {
    const layer = JobQueue.layer.pipe(
      Layer.provideMerge(Db.layer),
      Layer.provide(AppConfig.layerFrom(config(databaseUrl ?? ""))),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* runMigrations;
        const db = yield* Db;
        const queue = yield* JobQueue;
        yield* db.delete(jobs);
        const installationId = Math.floor(Math.random() * 1_000_000_000);
        const rowOf = (id: number) =>
          db
            .select()
            .from(jobs)
            .where(eq(jobs.id, id))
            .pipe(Effect.map(([row]) => row));
        const ageLock = (id: number) =>
          db
            .update(jobs)
            .set({ lockedAt: sql`now() - interval '1 hour'` })
            .where(eq(jobs.id, id));

        yield* queue.enqueue({ _tag: "SendDigest", installationId }, { maxAttempts: 2 });
        const [original] = yield* queue.claim(1);
        if (original === undefined) return yield* Effect.die("Expected a claimed job");
        expect(yield* queue.heartbeat(original)).toBe("owned");
        expect(yield* queue.ownsClaim(original)).toBe(true);

        // A slow but healthy job: its heartbeat refreshes the lock, so a lock
        // that was about to look stale is not recovered.
        yield* ageLock(original.id);
        expect(yield* queue.heartbeat(original)).toBe("owned");
        expect(yield* queue.recoverStale("5 minutes")).toBe(0);
        expect((yield* rowOf(original.id))?.status).toBe("running");

        // A hung job: no heartbeat, so recovery requeues it and the original
        // copy loses its claim even before another worker picks it up.
        yield* ageLock(original.id);
        expect(yield* queue.recoverStale("5 minutes")).toBe(1);
        expect(yield* queue.heartbeat(original)).toBe("lost");
        expect(yield* queue.ownsClaim(original)).toBe(false);

        const [replacement] = yield* queue.claim(1);
        if (replacement === undefined) return yield* Effect.die("Expected a reclaimed job");
        expect(replacement.attempts).toBe(2);
        expect(yield* queue.heartbeat(original)).toBe("lost");
        expect(yield* queue.heartbeat(replacement)).toBe("owned");
        // The stale copy's finish calls are rejected.
        yield* queue.complete(original);
        yield* queue.fail(original, "stale copy failed", false);
        expect(yield* rowOf(original.id)).toMatchObject({
          status: "running",
          attempts: 2,
          lastError: "Worker stopped sending heartbeats",
        });

        // Once every attempt is used, recovery fails the job instead of
        // requeueing a review that keeps hanging.
        yield* ageLock(replacement.id);
        expect(yield* queue.recoverStale("5 minutes")).toBe(1);
        const exhausted = yield* rowOf(replacement.id);
        expect(exhausted?.status).toBe("failed");
        expect(exhausted?.finishedAt).not.toBeNull();
        expect(yield* queue.claim(1)).toEqual([]);

        // A cancelled review reports `cancelled` so its handler can finish
        // the cancellation instead of being interrupted as a lost claim.
        const review = {
          _tag: "ReviewPullRequest",
          installationId,
          repoId: installationId,
          owner: "acme",
          repo: `stale-${installationId}`,
          number: 3,
          mode: "auto",
          trigger: "opened",
        } as const;
        yield* queue.enqueue(review);
        const [running] = yield* queue.claim(1);
        if (running === undefined) return yield* Effect.die("Expected a running review");
        yield* db.update(jobs).set({ status: "cancelled" }).where(eq(jobs.id, running.id));
        expect(yield* queue.heartbeat(running)).toBe("cancelled");
        expect(yield* queue.ownsClaim(running)).toBe(false);
      }).pipe(Effect.provide(layer)),
    );
  }, 30_000);

  test("a publish that checked its claim blocks stale recovery until it commits", async () => {
    const layer = JobQueue.layer.pipe(
      Layer.provideMerge(Db.layer),
      Layer.provide(AppConfig.layerFrom(config(databaseUrl ?? ""))),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* runMigrations;
        const db = yield* Db;
        const queue = yield* JobQueue;
        yield* db.delete(jobs);
        const installationId = Math.floor(Math.random() * 1_000_000_000);
        const scope = { repoId: installationId, number: 5 };
        yield* queue.enqueue({ _tag: "SendDigest", installationId });
        const [claimed] = yield* queue.claim(1);
        if (claimed === undefined) return yield* Effect.die("Expected a claimed job");
        // The lock already looks stale, as for a worker whose heartbeats stopped.
        yield* db
          .update(jobs)
          .set({ lockedAt: sql`now() - interval '1 hour'` })
          .where(eq(jobs.id, claimed.id));

        const checked = yield* Deferred.make<boolean>();
        const published = yield* Deferred.make<void>();
        const publish = yield* queue
          .withReviewLock(
            scope,
            Effect.gen(function* () {
              yield* Deferred.succeed(checked, yield* queue.ownsClaim(claimed));
              // Stands in for the GitHub call made after the check.
              yield* Deferred.await(published);
            }),
          )
          .pipe(Effect.forkChild);
        expect(yield* Deferred.await(checked)).toBe(true);
        const recovery = yield* queue.recoverStale("5 minutes").pipe(Effect.forkChild);
        expect(yield* Effect.timeoutOption(Fiber.join(recovery), "500 millis")).toEqual(
          Option.none(),
        );
        yield* Deferred.succeed(published, undefined);
        yield* Fiber.join(publish);
        expect(yield* Fiber.join(recovery)).toBe(1);
        expect(yield* queue.ownsClaim(claimed)).toBe(false);
      }).pipe(Effect.provide(layer)),
    );
  }, 30_000);

  test("a push cancels older automatic reviews and leaves manual ones", async () => {
    const layer = JobQueue.layer.pipe(
      Layer.provideMerge(Db.layer),
      Layer.provide(AppConfig.layerFrom(config(databaseUrl ?? ""))),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* runMigrations;
        const db = yield* Db;
        const queue = yield* JobQueue;
        yield* db.delete(jobs);
        const installationId = Math.floor(Math.random() * 1_000_000_000);
        const base = {
          _tag: "ReviewPullRequest",
          installationId,
          repoId: installationId,
          owner: "acme",
          repo: `pushes-${installationId}`,
          number: 5,
          mode: "auto",
        } as const;
        const dedupeKey = (sha: string) => `review:${installationId}:5:${sha}`;
        const options = (sha: string) => ({
          dedupeKey: dedupeKey(sha),
          delay: "30 seconds" as const,
        });
        const push = (sha: string) => ({ ...base, trigger: "synchronize", headSha: sha });
        const idOf = (sha: string) =>
          db
            .select({ id: jobs.id })
            .from(jobs)
            .where(eq(jobs.dedupeKey, dedupeKey(sha)))
            .pipe(Effect.map(([row]) => row?.id));

        yield* queue.enqueue(
          { ...base, trigger: "opened", headSha: "aaa" },
          { dedupeKey: dedupeKey("aaa") },
        );
        const [running] = yield* queue.claim(1);
        if (running === undefined) return yield* Effect.die("Expected a running review");
        yield* queue.enqueue({ ...base, mode: "full", trigger: "command" }, { delay: "1 hour" });

        const second = yield* queue.replaceReviews(push("bbb"), options("bbb"));
        expect(second).toEqual({
          inserted: true,
          superseded: [{ id: running.id, headSha: "aaa", running: true }],
        });
        expect(yield* queue.heartbeat(running)).toBe("cancelled");
        // The new review waits out its delay; the cleanup job is ready now.
        const [cleanup, ...rest] = yield* queue.claim(5);
        expect(cleanup?.kind).toBe("CleanupReview");
        expect(rest).toEqual([]);

        // A redelivery of the same push keeps the waiting review.
        expect(yield* queue.replaceReviews(push("bbb"), options("bbb"))).toEqual({
          inserted: false,
          superseded: [],
        });

        const waiting = yield* idOf("bbb");
        expect(yield* queue.replaceReviews(push("ccc"), options("ccc"))).toEqual({
          inserted: true,
          superseded: [{ id: waiting ?? -1, headSha: "bbb", running: false }],
        });

        const rows = yield* db
          .select({ status: jobs.status, payload: jobs.payload })
          .from(jobs)
          .where(sql`${jobs.payload}->>'installationId' = ${String(installationId)}`)
          .orderBy(jobs.id);
        const summary = yield* Effect.forEach(rows, (row) =>
          decodeJob(row.payload).pipe(
            Effect.map((job) =>
              job._tag === "ReviewPullRequest"
                ? `${row.status} review ${job.trigger} ${job.headSha ?? "-"}`
                : job._tag === "CleanupReview"
                  ? `${row.status} cleanup ${job.reason ?? "-"}`
                  : `${row.status} ${job._tag}`,
            ),
          ),
        );
        expect(summary).toEqual([
          "cancelled review opened aaa",
          "queued review command -",
          "running cleanup superseded",
          "cancelled review synchronize bbb",
          "queued cleanup superseded",
          "queued review synchronize ccc",
        ]);
      }).pipe(Effect.provide(layer)),
    );
  });
});
