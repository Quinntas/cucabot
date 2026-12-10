import { describe, expect, test } from "bun:test";
import { Entitlements } from "@cucabot/billing";
import { CodeGraph } from "@cucabot/code-graph";
import { AppConfig } from "@cucabot/config";
import { Checkout, GitHubApp, makeGitHubClient, type PullRequest } from "@cucabot/github";
import { Guidelines } from "@cucabot/guidelines";
import { Insights } from "@cucabot/insights";
import { Integrations } from "@cucabot/integrations";
import {
  type ClaimedJob,
  CurrentJob,
  type EnqueueOptions,
  type Job,
  type JobOf,
  JobQueue,
} from "@cucabot/jobs";
import { addUsage, EMPTY_USAGE, type Llm, LlmError, type LlmUsage, Models } from "@cucabot/llm";
import { Memories } from "@cucabot/memory";
import { type AgentRunInput, Reviewer, ReviewStore } from "@cucabot/review";
import { Tenancy } from "@cucabot/tenancy";
import { Effect, Exit, Layer, Option, Redacted } from "effect";
import { Automations, makeJobHandlers, PUSH_REVIEW_DELAY } from "../src/index.ts";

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

const job: JobOf<"ReviewPullRequest"> = {
  _tag: "ReviewPullRequest",
  installationId: 1,
  repoId: 10,
  owner: "acme",
  repo: "app",
  number: 7,
  mode: "full",
  trigger: "command",
  statusKey: null,
};

const claim: ClaimedJob = { id: 42, kind: job._tag, payload: job, attempts: 2, maxAttempts: 5 };

/** An `Llm` that charges 1000 input and 100 output tokens per call. */
const meteredLlm = (): Llm => {
  let totals: LlmUsage = EMPTY_USAGE;
  const charge = Effect.sync(() => {
    totals = addUsage(totals, {
      inputTokens: 1000,
      outputTokens: 100,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      calls: 1,
      estimatedCostUsd: 0.0045,
    });
  });
  return {
    provider: "test",
    model: "metered",
    generateText: () => charge.pipe(Effect.as("")),
    generateObject: () => Effect.die("unused"),
    usage: () => totals,
  };
};

const unexpectedRequest = () => Effect.die("Unexpected GitHub request");

/**
 * `claim.owned` turns false when stale recovery requeues the job, and
 * `claim.cancelled` also turns true when a newer push or a merge cancels it.
 */
const runReviewJob = (
  review: Reviewer["Service"]["review"],
  claimState: { owned: boolean; cancelled?: boolean } = { owned: true },
  reviewJob: JobOf<"ReviewPullRequest"> = job,
  spend?: {
    readonly monthlyCapUsd: number;
    readonly spentUsd: number;
    readonly overCap: "downgrade" | "pause";
  },
) => {
  const tiers: Array<string> = [];
  const runs: Array<AgentRunInput> = [];
  const cancelled: Array<unknown> = [];
  const enqueued: Array<{ job: Job; options: EnqueueOptions | undefined }> = [];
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
      effectiveSettings: () => Effect.succeed({ defaults: { reviews: { onPush: true } } }),
      settings: () =>
        Effect.succeed(
          spend === undefined
            ? {}
            : { spend: { monthlyCapUsd: spend.monthlyCapUsd, overCap: spend.overCap } },
        ),
    }),
    Layer.mock(Entitlements, {
      requireWithinRepoLimit: () => Effect.void,
      checkQuota: () => Effect.void,
      clampReviewConfig: (_installationId, config) => Effect.succeed(config),
      hasFeature: () => Effect.succeed(false),
    }),
    Layer.mock(Models, {
      forInstallation: (_installationId, tier) =>
        Effect.sync(() => (tiers.push(tier), meteredLlm())),
    }),
    Layer.mock(Reviewer, { review }),
    Layer.mock(ReviewStore, {
      recordRun: (input) => Effect.sync(() => (runs.push(input), "run-id")),
    }),
    Layer.mock(CodeGraph, {}),
    Layer.mock(Guidelines, {}),
    Layer.mock(Memories, {}),
    Layer.mock(Integrations, {}),
    Layer.mock(Insights, { monthlySpend: () => Effect.succeed(spend?.spentUsd ?? 0) }),
    Layer.mock(Automations, {}),
    Layer.mock(JobQueue, {
      isPullClosed: () => Effect.succeed(false),
      ownsClaim: () => Effect.sync(() => claimState.owned),
      isReviewCancelled: () => Effect.sync(() => claimState.cancelled === true),
      withReviewLock: (_scope, effect) => effect,
      cancelReviews: (scope) => Effect.sync(() => (cancelled.push(scope), 1)),
      enqueue: (queued, options) =>
        Effect.sync(() => (enqueued.push({ job: queued, options }), true)),
    }),
  );
  return Effect.gen(function* () {
    const handlers = yield* makeJobHandlers;
    const exit = yield* Effect.exit(
      handlers.ReviewPullRequest(reviewJob).pipe(Effect.provideService(CurrentJob, claim)),
    );
    return { exit, runs, cancelled, enqueued, tiers };
  }).pipe(Effect.provide(layer), Effect.runPromise);
};

describe("ReviewPullRequest job", () => {
  test("records the tokens an unfinished review attempt spent", async () => {
    const { exit, runs } = await runReviewJob((request) =>
      request.llm
        .generateText({ system: "", prompt: "pass 1" })
        .pipe(
          Effect.andThen(request.llm.generateText({ system: "", prompt: "pass 2" })),
          Effect.andThen(Effect.fail(new LlmError({ model: "metered", message: "boom" }))),
        ),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      kind: "review",
      status: "failed",
      model: "metered",
      prNumber: 7,
      details: {
        source: "pr",
        jobId: 42,
        attempt: 2,
        usage: {
          calls: 2,
          inputTokens: 2000,
          outputTokens: 200,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          estimatedCostUsd: 0.009,
        },
      },
    });
  });

  test("a copy that lost its claim stops without cancelling the job it no longer owns", async () => {
    const claimState = { owned: true };
    const { exit, runs, cancelled } = await runReviewJob(
      (request) =>
        request.llm.generateText({ system: "", prompt: "pass" }).pipe(
          // Stale recovery requeues the job while this copy is mid-review.
          Effect.tap(() => Effect.sync(() => (claimState.owned = false))),
          // The reviewer checks this under the review lock before publishing.
          Effect.andThen(request.isCancelled ?? Effect.succeed(false)),
          Effect.map((stopped) =>
            stopped
              ? ({ _tag: "Cancelled", reason: "review was cancelled" } as const)
              : ({ _tag: "Skipped", reason: "unexpected" } as const),
          ),
        ),
      claimState,
    );
    expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("ClaimLostError");
    expect(cancelled).toEqual([]);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.details?.["usage"]).toMatchObject({ calls: 1 });
  });

  test("a review a newer push cancelled mid-run is recorded as stopped, not failed", async () => {
    const claimState = { owned: true, cancelled: false };
    const { exit, runs } = await runReviewJob(
      (request) =>
        request.llm.generateText({ system: "", prompt: "pass" }).pipe(
          // A push cancels the job row while the LLM is working.
          Effect.tap(() =>
            Effect.sync(() => {
              claimState.owned = false;
              claimState.cancelled = true;
            }),
          ),
          Effect.andThen(Effect.never),
        ),
      claimState,
    );
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      status: "skipped",
      summary: "review not published",
      details: { usage: { calls: 1 } },
    });
  });

  test("a review a push interrupts after it was recorded is not recorded again", async () => {
    const claimState = { owned: true, cancelled: false };
    const { exit, runs } = await runReviewJob(
      (request) =>
        // The reviewer's post-publish block: it runs to the end while the
        // cancellation loop asks to interrupt, then the interrupt fires.
        Effect.uninterruptible(
          request.llm.generateText({ system: "", prompt: "pass" }).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                claimState.owned = false;
                claimState.cancelled = true;
              }),
            ),
            Effect.andThen(Effect.sleep("1500 millis")),
            Effect.andThen(request.onRecorded ?? Effect.void),
            Effect.as({
              _tag: "Reviewed",
              reviewId: "r",
              verdict: "ready_to_merge",
              findings: 0,
              incremental: false,
              files: 1,
            } as const),
          ),
        ),
      claimState,
    );
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(runs).toEqual([]);
  });

  test("a push review whose head moved queues the current head instead", async () => {
    const { exit, runs, enqueued } = await runReviewJob(
      () => Effect.die("the stale commit must not be reviewed"),
      { owned: true },
      { ...job, mode: "auto", trigger: "synchronize", headSha: "old", statusKey: null },
    );
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(runs).toEqual([]);
    expect(enqueued).toEqual([
      {
        job: {
          _tag: "ReviewPullRequest",
          installationId: 1,
          repoId: 10,
          owner: "acme",
          repo: "app",
          number: 7,
          mode: "auto",
          trigger: "synchronize",
          headSha: "abc",
          statusKey: null,
        },
        options: { dedupeKey: "review:10:7:abc", delay: PUSH_REVIEW_DELAY },
      },
    ]);
  });

  test("a superseded manual or opened review does not queue another", async () => {
    const results = await Promise.all(
      ["command", "opened"].map((trigger) =>
        runReviewJob(
          () => Effect.die("the stale commit must not be reviewed"),
          { owned: true },
          { ...job, trigger, headSha: "old" },
        ),
      ),
    );
    expect(results.map(({ enqueued }) => enqueued)).toEqual([[], []]);
  });

  test("over the monthly spend cap, downgrade reviews on the fast model", async () => {
    const { exit, tiers } = await runReviewJob(
      () => Effect.succeed({ _tag: "Skipped", reason: "nothing to review" } as const),
      { owned: true },
      job,
      { monthlyCapUsd: 10, spentUsd: 12, overCap: "downgrade" },
    );
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(tiers).toEqual(["fast"]);
  });

  test("over the monthly spend cap, pause stops the review before any model call", async () => {
    let reviewed = false;
    const { exit, tiers } = await runReviewJob(
      () =>
        Effect.sync(() => {
          reviewed = true;
          return { _tag: "Skipped", reason: "nothing to review" } as const;
        }),
      { owned: true },
      job,
      { monthlyCapUsd: 10, spentUsd: 10, overCap: "pause" },
    );
    expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("spend cap");
    expect(tiers).toEqual([]);
    expect(reviewed).toBe(false);
  });

  test("under the cap the review tier is unchanged", async () => {
    const { tiers } = await runReviewJob(
      () => Effect.succeed({ _tag: "Skipped", reason: "nothing to review" } as const),
      { owned: true },
      job,
      { monthlyCapUsd: 10, spentUsd: 3, overCap: "pause" },
    );
    expect(tiers).toEqual(["review"]);
  });
});
