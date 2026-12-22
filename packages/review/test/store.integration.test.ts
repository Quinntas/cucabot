import { describe, expect, test } from "bun:test";
import { AppConfig, type AppConfigShape } from "@cucabot/config";
import { agentRuns, Db, runMigrations } from "@cucabot/db";
import { eq } from "drizzle-orm";
import { Effect, Layer, Option, Redacted } from "effect";
import { tmpdir } from "node:os";
import { type OmittedFile, ReviewStore } from "../src/index.ts";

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

const omitted = (path: string): ReadonlyArray<OmittedFile> => [
  { path, changes: 5, reason: "max-files" },
];

describe.skipIf(databaseUrl === undefined)("ReviewStore (Postgres)", () => {
  test("reads what the latest posted review left out, ignoring dry runs and other PRs", async () => {
    const installationId = Math.floor(Math.random() * 1_000_000_000);
    const layer = ReviewStore.layer.pipe(
      Layer.provideMerge(Db.layer),
      Layer.provide(AppConfig.layerFrom(config(databaseUrl ?? ""))),
    );
    const run = (minute: number, prNumber: number, details: Readonly<Record<string, unknown>>) => ({
      installationId,
      repoId: installationId,
      prNumber,
      kind: "review" as const,
      status: "succeeded" as const,
      details,
      createdAt: new Date(Date.UTC(2026, 11, 1, 0, minute)),
    });
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        yield* runMigrations;
        const db = yield* Db;
        const store = yield* ReviewStore;
        yield* db
          .insert(agentRuns)
          .values([
            run(1, 7, { source: "pr", omittedFiles: omitted("older.ts") }),
            run(2, 7, { source: "pr", omittedFiles: omitted("latest.ts") }),
            run(3, 7, { source: "dry_run", omittedFiles: omitted("dry.ts") }),
            run(4, 8, { source: "pr" }),
          ]);
        const read = (number: number) =>
          store.lastOmittedFiles(installationId, { repoId: installationId, number });
        const result = { latest: yield* read(7), missing: yield* read(8), none: yield* read(9) };
        yield* db.delete(agentRuns).where(eq(agentRuns.installationId, installationId));
        return result;
      }).pipe(Effect.provide(layer)),
    );
    expect(outcome).toEqual({ latest: [...omitted("latest.ts")], missing: [], none: [] });
  });
});
