import { describe, expect, test } from "bun:test";
import { AppConfig, type AppConfigShape } from "@cucabot/config";
import { Db, jobs, runMigrations } from "@cucabot/db";
import { eq } from "drizzle-orm";
import { Effect, Layer, Option, Redacted } from "effect";
import { tmpdir } from "node:os";
import { JobQueue } from "../src/index.ts";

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
        yield* queue.complete(retry.id);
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
});
