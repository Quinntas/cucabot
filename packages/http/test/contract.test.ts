import { describe, expect, test } from "bun:test";
import { OverviewView, PlanErrorPayload, ReviewDetailView, RunView } from "@cucabot/contract";
import { overview } from "@cucabot/insights";
import type { RunningJob } from "@cucabot/jobs";
import { Cause, Effect, Exit, Schema } from "effect";
import {
  allowWithinWindow,
  newlyEnabledGatedFeatures,
  respond,
  runningJobsToActivity,
  runningJobToRun,
  statusFor,
} from "../src/index.ts";

/** Simulates the wire: what the server serializes is what the dashboard decodes. */
const overTheWire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

const makeRunningJob = (
  id: number,
  payload: unknown,
  overrides: Partial<RunningJob> = {},
): RunningJob => ({
  id,
  kind:
    typeof payload === "object" && payload !== null && "_tag" in payload
      ? String(payload._tag)
      : "Unknown",
  payload,
  attempts: 1,
  maxAttempts: 5,
  createdAt: new Date("2026-12-03T12:00:00Z"),
  runAt: new Date("2026-12-03T12:00:00Z"),
  startedAt: new Date("2026-12-03T12:04:00Z"),
  ...overrides,
});

describe("API contract", () => {
  test("insights overview decodes as OverviewView", () => {
    const data = overview(
      30,
      [
        {
          number: 1,
          repoId: 1,
          author: "ada",
          state: "merged",
          openedAt: new Date("2026-11-01T00:00:00Z"),
          firstReviewAt: new Date("2026-11-01T02:00:00Z"),
          mergedAt: new Date("2026-11-01T10:00:00Z"),
        },
      ],
      [{ severity: "high", category: "bug", status: "fixed" }],
      [{ kind: "review", status: "succeeded", model: "m", durationMillis: 1200 }],
    );
    expect(Schema.decodeUnknownOption(OverviewView)(overTheWire(data))._tag).toBe("Some");
  });

  test("agent runs decode with dates as ISO strings", () => {
    const run = {
      id: "r1",
      kind: "review",
      status: "failed",
      repoId: 1,
      prNumber: 2,
      model: null,
      summary: "boom",
      durationMillis: 10,
      createdAt: new Date("2026-12-01T00:00:00Z"),
    };
    expect(Schema.decodeUnknownOption(RunView)(overTheWire(run))._tag).toBe("Some");
  });

  test("running jobs project into Activity RunView records with filtering and ordering", () => {
    const now = Date.parse("2026-12-03T12:05:00Z");

    const reviewJob = makeRunningJob(
      11,
      {
        _tag: "ReviewPullRequest",
        installationId: 7,
        repoId: 100,
        owner: "acme",
        repo: "web",
        number: 42,
        mode: "full",
        trigger: "command",
      },
      {
        createdAt: new Date("2026-12-03T12:00:00Z"),
        runAt: new Date("2026-12-03T12:00:00Z"),
        startedAt: new Date("2026-12-03T12:03:00Z"),
        attempts: 2,
      },
    );
    const indexJob = makeRunningJob(
      12,
      {
        _tag: "IndexRepository",
        installationId: 7,
        repoId: 200,
        owner: "acme",
        repo: "api",
        sha: "abcdef1234567890",
        changedPaths: ["src/index.ts"],
      },
      {
        createdAt: new Date("2026-12-03T12:02:00Z"),
        runAt: new Date("2026-12-03T12:02:00Z"),
        startedAt: new Date("2026-12-03T12:04:00Z"),
      },
    );
    const digestJob = makeRunningJob(
      13,
      { _tag: "SendDigest", installationId: 7 },
      {
        createdAt: new Date("2026-12-03T12:01:00Z"),
        runAt: new Date("2026-12-03T12:01:00Z"),
        startedAt: null,
      },
    );
    const cleanupJob = makeRunningJob(
      14,
      {
        _tag: "CleanupReview",
        installationId: 7,
        repoId: 100,
        owner: "acme",
        repo: "web",
        number: 42,
      },
      {
        startedAt: new Date("2026-12-03T12:04:30Z"),
      },
    );
    const syncJob = makeRunningJob(
      15,
      { _tag: "SyncInstallation", installationId: 7 },
      {
        startedAt: new Date("2026-12-03T12:02:30Z"),
      },
    );
    const rulesJob = makeRunningJob(
      16,
      { _tag: "SyncSharedRules", installationId: 7 },
      {
        startedAt: new Date("2026-12-03T12:02:00Z"),
      },
    );
    const invalidJob = makeRunningJob(17, { _tag: "NotARealJob" });

    // Duration measures elapsed time since claim (`startedAt`), excluding queue wait time.
    const projectedReview = runningJobToRun(reviewJob, now);
    expect(projectedReview).not.toBeNull();
    expect(projectedReview).toMatchObject({
      id: "job:11",
      kind: "review",
      status: "running",
      repoId: 100,
      prNumber: 42,
      model: null,
      summary: "reviewing pull request (full) (attempt 2/5)",
      durationMillis: 120_000,
    });
    expect(Schema.decodeUnknownOption(RunView)(overTheWire(projectedReview))._tag).toBe("Some");

    // ReviewDetailView stays terminal-only (rejects status: "running").
    expect(Schema.decodeUnknownOption(ReviewDetailView.fields.status)("running")._tag).toBe("None");

    const all = runningJobsToActivity(
      [reviewJob, indexJob, digestJob, cleanupJob, syncJob, rulesJob, invalidJob],
      now,
    );
    expect(
      all.map((run) => ({
        id: run.id,
        kind: run.kind,
        repoId: run.repoId,
        prNumber: run.prNumber,
        summary: run.summary,
      })),
    ).toEqual([
      {
        id: "job:14",
        kind: "cleanup_review",
        repoId: 100,
        prNumber: 42,
        summary: "cleaning up review status",
      },
      {
        id: "job:12",
        kind: "index",
        repoId: 200,
        prNumber: null,
        summary: "updating code graph (abcdef1)",
      },
      {
        id: "job:11",
        kind: "review",
        repoId: 100,
        prNumber: 42,
        summary: "reviewing pull request (full) (attempt 2/5)",
      },
      {
        id: "job:15",
        kind: "sync_installation",
        repoId: null,
        prNumber: null,
        summary: "syncing installation repositories",
      },
      {
        id: "job:16",
        kind: "sync_shared_rules",
        repoId: null,
        prNumber: null,
        summary: "syncing shared rules",
      },
      {
        id: "job:13",
        kind: "digest",
        repoId: null,
        prNumber: null,
        summary: "sending digest",
      },
    ]);
    expect(
      all.every((run) => Schema.decodeUnknownOption(RunView)(overTheWire(run))._tag === "Some"),
    ).toBe(true);

    expect(
      runningJobsToActivity([reviewJob, indexJob, cleanupJob], now, { kind: "review" }).map(
        (r) => r.id,
      ),
    ).toEqual(["job:11"]);
    expect(
      runningJobsToActivity([reviewJob, indexJob, cleanupJob], now, { repoId: 100 }).map(
        (r) => r.id,
      ),
    ).toEqual(["job:14", "job:11"]);
  });
});

describe("http helpers", () => {
  test("statusFor maps tagged errors", () => {
    expect(statusFor({ _tag: "ForbiddenError" })).toBe(403);
    expect(statusFor({ _tag: "UnauthorizedError" })).toBe(401);
    expect(statusFor({ _tag: "BillingWebhookError" })).toBe(401);
    expect(statusFor({ _tag: "PlanFeatureError" })).toBe(402);
    expect(statusFor({ _tag: "PlanLimitError" })).toBe(402);
    expect(statusFor({ _tag: "OverRepoLimitError" })).toBe(402);
    expect(statusFor({ _tag: "BillingError" })).toBe(400);
    expect(statusFor(new Error("x"))).toBe(500);
  });

  test("PlanErrorPayload decodes structured 402 responses", () => {
    const payload = {
      error: "CI Fixer requires Pro",
      code: "PLAN_FEATURE_LOCKED",
      currentPlan: "free",
      requiredPlan: "pro",
      feature: "ciFixer",
      billingUrl: "/42/billing",
    };
    expect(Schema.decodeUnknownOption(PlanErrorPayload)(overTheWire(payload))._tag).toBe("Some");
  });

  test("newlyEnabledGatedFeatures ignores unchanged default reviewFixer but catches newly enabled gated toggles", () => {
    expect(
      newlyEnabledGatedFeatures(
        {},
        { defaults: { reviews: { sensitivity: "high" }, agents: { reviewFixer: true } } },
      ),
    ).toEqual([]);
    expect(
      newlyEnabledGatedFeatures(
        { defaults: { agents: { reviewFixer: false } } },
        { defaults: { agents: { reviewFixer: true, ciFixer: true } } },
      ),
    ).toEqual(["reviewFixer", "ciFixer"]);
  });

  test("re-map limiter allows 3 calls per window", () => {
    const first = allowWithinWindow([], 0, 600_000, 3);
    const second = allowWithinWindow(first.history, 1, 600_000, 3);
    const third = allowWithinWindow(second.history, 2, 600_000, 3);
    expect(allowWithinWindow(third.history, 3, 600_000, 3).allowed).toBe(false);
    expect(allowWithinWindow(third.history, 700_000, 600_000, 3).allowed).toBe(true);
  });

  test("respond preserves fiber interruption instead of turning client aborts into 500s", async () => {
    const exit = await Effect.runPromiseExit(respond(Effect.interrupt));
    expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
  });
});
