import { describe, expect, test } from "bun:test";
import { AppConfig, type AppConfigShape } from "@cucabot/config";
import { Db, installations, repositories, runMigrations } from "@cucabot/db";
import { Checkout, GitError, toChangedFile } from "@cucabot/github";
import { Effect, Layer, Option, Redacted } from "effect";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildReviewContext, CodeGraph, Parser } from "../src/index.ts";

const databaseUrl = process.env["TEST_DATABASE_URL"];

const FILES: Readonly<Record<string, string>> = {
  "src/db.ts": "export function query(sql: string) {\n  return sql.length;\n}\n",
  "src/service.ts":
    'import { query } from "./db";\n\nexport const load = (id: string) => query(id);\n',
  "src/api.ts": 'import { load } from "./service";\n\nexport const handler = () => load("1");\n',
  "src/service.test.ts": 'import { load } from "./service";\n\nload("x");\n',
};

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

/** A checkout backed by a local fixture directory instead of git. */
const fixtureCheckout = (root: string) =>
  Layer.succeed(
    Checkout,
    Checkout.of({
      directory: () => root,
      withRepository: (_target, use) => use(root),
      git: () => Effect.succeed({ stdout: "", stderr: "", exitCode: 0 }),
      checkoutSha: () => Effect.succeed(root),
      listFiles: () => Effect.succeed(Object.keys(FILES)),
      readFile: (_target, path) =>
        Effect.try({
          try: () => readFileSync(join(root, path), "utf8"),
          catch: () => new GitError({ command: "read", message: path }),
        }),
    }),
  );

describe.skipIf(databaseUrl === undefined)("CodeGraph (Postgres)", () => {
  test("indexes a repository and answers graph queries", async () => {
    const root = mkdtempSync(join(tmpdir(), "cucabot-graph-"));
    for (const [path, content] of Object.entries(FILES)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    const repoId = Math.floor(Math.random() * 1_000_000_000);
    const layer = CodeGraph.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(Parser.layer, fixtureCheckout(root))),
      Layer.provideMerge(Db.layer),
      Layer.provide(AppConfig.layerFrom(config(databaseUrl ?? ""))),
    );

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        yield* runMigrations;
        const db = yield* Db;
        yield* db
          .insert(installations)
          .values({ id: repoId, accountId: 1, accountLogin: "acme", accountType: "Organization" })
          .onConflictDoNothing();
        yield* db
          .insert(repositories)
          .values({ id: repoId, installationId: repoId, owner: "acme", name: `app-${repoId}` })
          .onConflictDoNothing();
        const graph = yield* CodeGraph;
        const input = {
          target: { installationId: repoId, owner: "acme", repo: "app" },
          repoId,
          sha: "head",
          maxFileBytes: 100_000,
        };
        const stats = yield* graph.index(input);
        const rebuilt = yield* graph.index(input);
        const reindexed = yield* graph.index({ ...input, changedPaths: Object.keys(FILES) });
        const dependents = yield* graph.dependents(repoId, ["src/db.ts"], 3);
        const callers = yield* graph.callers(repoId, [{ path: "src/db.ts", name: "query" }], 10);
        const tests = yield* graph.relatedTests(repoId, ["src/service.ts"]);
        const definitions = yield* graph.definitionsFor(repoId, "src/service.ts", ["query"]);
        const context = yield* buildReviewContext({
          repoId,
          files: [
            toChangedFile({
              filename: "src/db.ts",
              status: "modified",
              additions: 1,
              deletions: 0,
              patch:
                "@@ -1,3 +1,3 @@\n export function query(sql: string) {\n-  return 0;\n+  return sql.length;\n }",
            }),
          ],
          readFile: (path) => Effect.succeed(Option.fromNullishOr(FILES[path])),
          depth: 2,
          budgetTokens: 4000,
        });
        return { stats, rebuilt, reindexed, dependents, callers, tests, definitions, context };
      }).pipe(Effect.provide(layer)),
    );

    expect(result.stats.parsed).toBe(4);
    expect(result.rebuilt.parsed).toBe(4);
    expect(result.reindexed.parsed).toBe(0);
    expect(result.reindexed.skipped).toBe(4);
    expect(result.dependents).toEqual(
      [
        { path: "src/service.test.ts", depth: 2 },
        { path: "src/service.ts", depth: 1 },
        { path: "src/api.ts", depth: 2 },
      ].toSorted((left, right) => left.depth - right.depth || left.path.localeCompare(right.path)),
    );
    expect(result.callers.map((call) => [call.path, call.toName])).toEqual([
      ["src/service.ts", "query"],
    ]);
    expect(result.tests).toEqual(["src/service.test.ts"]);
    expect(result.definitions.map((symbol) => [symbol.path, symbol.name])).toEqual([
      ["src/db.ts", "query"],
    ]);
    expect(result.context.changedSymbols.map((symbol) => symbol.name)).toEqual(["query"]);
    expect(
      result.context.items.some((item) => item.kind === "caller" && item.path === "src/service.ts"),
    ).toBe(true);
  }, 30_000);
});
