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
import { and, eq } from "drizzle-orm";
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
          secondClaim,
          afterFailure,
          claimWhileBackingOff,
          retry,
          total,
        };
      }).pipe(Effect.provide(layer)),
    );

    expect(outcome.first.kind).toBe("SendDigest");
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
});
