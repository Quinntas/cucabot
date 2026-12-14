import { describe, expect, test } from "bun:test";
import { Entitlements } from "@cucabot/billing";
import { CodeGraph, emptyContext } from "@cucabot/code-graph";
import { AppConfig } from "@cucabot/config";
import { CredentialError } from "@cucabot/credentials";
import { Checkout, GitHubApp, makeGitHubClient, type PullRequest } from "@cucabot/github";
import { Guidelines } from "@cucabot/guidelines";
import { Insights } from "@cucabot/insights";
import { Integrations } from "@cucabot/integrations";
import { type JobOf, JobQueue } from "@cucabot/jobs";
import { addUsage, EMPTY_USAGE, type Llm, LlmError, type LlmUsage, Models } from "@cucabot/llm";
import { Memories } from "@cucabot/memory";
import { type AgentRunInput, Reviewer, ReviewStore } from "@cucabot/review";
import { Tenancy } from "@cucabot/tenancy";
import { Effect, Exit, Layer, Option, Redacted } from "effect";
import { Automations, makeJobHandlers } from "../src/index.ts";

const user = { login: "ada", id: 1, type: "User" };
const pull = {
  number: 7,
  title: "Add login",
  body: null,
  state: "open",
  draft: false,
  merged: false,
  merged_at: null,
  closed_at: null,
  created_at: "2026-12-01T00:00:00Z",
  html_url: "https://github.com/acme/app/pull/7",
  user,
  labels: [],
  head: { sha: "abc", ref: "feature", repo: { id: 10, full_name: "acme/app" } },
  base: { sha: "def", ref: "main", repo: { id: 10, full_name: "acme/app" } },
  additions: 1,
  deletions: 0,
  changed_files: 1,
} satisfies PullRequest;

const job: JobOf<"SummarizePullRequest"> = {
  _tag: "SummarizePullRequest",
  installationId: 1,
  repoId: 10,
  owner: "acme",
  repo: "app",
  number: 7,
  manual: true,
};

/** An `Llm` whose summary call charges 1000 input and 100 output tokens, then fails. */
const failingLlm = (): Llm => {
  let totals: LlmUsage = EMPTY_USAGE;
  return {
    provider: "test",
    model: "metered",
    generateText: () => Effect.die("unused"),
    generateObject: () =>
      Effect.sync(() => {
        totals = addUsage(totals, {
          inputTokens: 1000,
          outputTokens: 100,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          calls: 1,
          estimatedCostUsd: 0.0045,
        });
      }).pipe(Effect.andThen(Effect.fail(new LlmError({ model: "metered", message: "boom" })))),
    usage: () => totals,
  };
};

const unexpectedRequest = () => Effect.die("Unexpected GitHub request");

const runSummaryJob = (model: Effect.Effect<Llm, CredentialError>) => {
  const runs: Array<AgentRunInput> = [];
  const comments: Array<string> = [];
  const client = {
    ...makeGitHubClient({
      request: unexpectedRequest,
      json: unexpectedRequest,
      text: unexpectedRequest,
      noContent: unexpectedRequest,
      paginate: unexpectedRequest,
    }),
    getPull: () => Effect.succeed(pull),
    getFileContent: () => Effect.succeed(Option.none<string>()),
    listIssueComments: () => Effect.succeed([]),
    createIssueComment: (_coordinates: unknown, _number: number, body: string) =>
      Effect.sync(() => {
        comments.push(body);
        return { id: comments.length, html_url: "https://github.com/acme/app/pull/7" };
      }),
  };
  const layer = Layer.mergeAll(
    AppConfig.layerFrom({
      role: "all",
      port: 0,
      publicUrl: "http://localhost",
      trustedOrigins: [],
      databaseUrl: Redacted.make(""),
      authSecret: Redacted.make(""),
      encryptionKey: Redacted.make(""),
      cacheDir: "",
      google: Option.none(),
      fallbackModel: Option.none(),
      github: {
        appId: "1",
        appSlug: "cucabot",
        privateKey: Redacted.make(""),
        webhookSecret: Redacted.make(""),
        clientId: "",
        clientSecret: Redacted.make(""),
        apiUrl: "https://api.github.com",
      },
      worker: { concurrency: 1, pollIntervalMillis: 1 },
    }),
    Layer.mock(GitHubApp, {
      app: client,
      forInstallation: () => client,
      forUser: () => client,
    }),
    Layer.mock(Checkout, { directory: () => "" }),
    Layer.mock(Tenancy, {
      isRepositoryEnabled: () => Effect.succeed(true),
      effectiveSettings: () => Effect.succeed({ defaults: {} }),
      settings: () => Effect.succeed({}),
    }),
    Layer.mock(Entitlements, {
      checkQuota: () => Effect.void,
      hasFeature: () => Effect.succeed(false),
    }),
    Layer.mock(Models, { forInstallation: () => model }),
    Layer.mock(Reviewer, {
      changedFiles: () => Effect.succeed([]),
      structuredContextFor: () => Effect.succeed(emptyContext),
    }),
    Layer.mock(ReviewStore, {
      recordRun: (input) => Effect.sync(() => (runs.push(input), "run-id")),
    }),
    Layer.mock(CodeGraph, {}),
    Layer.mock(Guidelines, {}),
    Layer.mock(Memories, {}),
    Layer.mock(Integrations, {}),
    Layer.mock(Insights, { monthlySpend: () => Effect.succeed(0) }),
    Layer.mock(Automations, {}),
    Layer.mock(JobQueue, {}),
  );
  return Effect.gen(function* () {
    const handlers = yield* makeJobHandlers;
    const exit = yield* Effect.exit(handlers.SummarizePullRequest(job));
    return { exit, runs, comments };
  }).pipe(Effect.provide(layer), Effect.runPromise);
};

describe("SummarizePullRequest job", () => {
  test("with no model configured, no summary run starts and the PR gets a notice", async () => {
    const { exit, runs, comments } = await runSummaryJob(
      Effect.fail(
        new CredentialError({
          message: "No model credential configured. Add one in Models or set CUCABOT_MODEL.",
        }),
      ),
    );
    expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("NonRetryableError");
    expect(runs).toEqual([]);
    expect(comments).toHaveLength(1);
    expect(comments[0]).toContain("Could not generate a summary: No model credential configured");
  });

  test("a summary that fails after a model call records the tokens it spent", async () => {
    const { exit, runs } = await runSummaryJob(Effect.sync(failingLlm));
    expect(Exit.isFailure(exit)).toBe(true);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      kind: "summary",
      status: "failed",
      prNumber: 7,
      details: { usage: { calls: 1, inputTokens: 1000, outputTokens: 100 } },
    });
  });
});
