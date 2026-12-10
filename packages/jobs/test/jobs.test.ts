import { describe, expect, test } from "bun:test";
import { Duration, Effect, Layer } from "effect";
import {
  backoffFor,
  ClaimLostError,
  type ClaimState,
  type ClaimedJob,
  decodeJob,
  dispatch,
  type Job,
  type JobHandlers,
  JobQueue,
  jobTimeoutFor,
  runClaimedJob,
  workerErrorBackoff,
} from "../src/index.ts";

const claimed: ClaimedJob = {
  id: 1,
  kind: "SendDigest",
  payload: { _tag: "SendDigest", installationId: 1 },
  attempts: 1,
  maxAttempts: 5,
};

/** Runs one claimed job against an in-memory queue that records what the worker did. */
const runWithQueue = (
  handle: (job: Job) => Effect.Effect<void, unknown>,
  heartbeats: (count: number) => ClaimState,
  options: { readonly timeout?: Duration.Input } = {},
) => {
  const calls = {
    heartbeats: 0,
    completed: 0,
    failed: [] as Array<{ error: string; retryable: boolean }>,
  };
  const layer = Layer.mock(JobQueue, {
    heartbeat: () => Effect.sync(() => heartbeats(++calls.heartbeats)),
    complete: () =>
      Effect.sync(() => {
        calls.completed += 1;
      }),
    fail: (_job, error, retryable) =>
      Effect.sync(() => void calls.failed.push({ error, retryable })),
  });
  return Effect.gen(function* () {
    const queue = yield* JobQueue;
    yield* runClaimedJob(queue, handle, claimed, {
      heartbeatInterval: "10 millis",
      ...(options.timeout === undefined ? {} : { jobTimeouts: { SendDigest: options.timeout } }),
    });
    return calls;
  }).pipe(Effect.provide(layer), Effect.runPromise);
};

describe("jobs", () => {
  test("backoff grows exponentially and is capped", () => {
    expect(Duration.toSeconds(backoffFor(1))).toBe(15);
    expect(Duration.toSeconds(backoffFor(3))).toBe(60);
    expect(Duration.toMinutes(backoffFor(20))).toBe(30);
  });

  test("workerErrorBackoff backs off on consecutive loop errors and caps at 30s", () => {
    expect(Duration.toSeconds(workerErrorBackoff(1, Duration.millis(1000)))).toBe(1);
    expect(Duration.toSeconds(workerErrorBackoff(2, Duration.millis(1000)))).toBe(2);
    expect(Duration.toSeconds(workerErrorBackoff(3, Duration.millis(1000)))).toBe(4);
    expect(Duration.toSeconds(workerErrorBackoff(6, Duration.millis(1000)))).toBe(30);
    expect(Duration.toSeconds(workerErrorBackoff(20, Duration.millis(1000)))).toBe(30);
  });

  test("stops a running copy as soon as stale recovery takes its claim", async () => {
    let interrupted = false;
    const calls = await runWithQueue(
      () => Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => (interrupted = true)))),
      (count) => (count < 3 ? "owned" : "lost"),
    );
    expect(interrupted).toBe(true);
    expect(calls.heartbeats).toBe(3);
    // The new owner keeps the row: the stale copy neither completes nor fails it.
    expect(calls.completed).toBe(0);
    expect(calls.failed).toEqual([]);
  });

  test("leaves the row alone when the handler reports a lost claim", async () => {
    const calls = await runWithQueue(
      () => Effect.fail(new ClaimLostError({ message: "lost" })),
      () => "owned",
    );
    expect(calls.completed).toBe(0);
    expect(calls.failed).toEqual([]);
  });

  test("heartbeats keep a slow but healthy job running to completion", async () => {
    const calls = await runWithQueue(
      () => Effect.sleep("150 millis"),
      () => "owned",
    );
    expect(calls.heartbeats).toBeGreaterThanOrEqual(5);
    expect(calls.completed).toBe(1);
    expect(calls.failed).toEqual([]);
  });

  test("a failed heartbeat query does not stop the job", async () => {
    let count = 0;
    const layer = Layer.mock(JobQueue, {
      heartbeat: () =>
        Effect.suspend(() =>
          ++count < 3 ? Effect.die("connection reset") : Effect.succeed("owned"),
        ),
      complete: () => Effect.void,
    });
    await Effect.gen(function* () {
      const queue = yield* JobQueue;
      yield* runClaimedJob(queue, () => Effect.sleep("80 millis"), claimed, {
        heartbeatInterval: "10 millis",
      });
    }).pipe(Effect.provide(layer), Effect.runPromise);
    expect(count).toBeGreaterThanOrEqual(3);
  });

  test("a job past its time limit fails and is retried with backoff", async () => {
    const calls = await runWithQueue(
      () => Effect.never,
      () => "owned",
      { timeout: "50 millis" },
    );
    expect(calls.completed).toBe(0);
    expect(calls.failed).toHaveLength(1);
    expect(calls.failed[0]?.retryable).toBe(true);
    expect(calls.failed[0]?.error).toContain("SendDigest timed out after");
  });

  test("reviews get a tighter time limit than the default", () => {
    expect(Duration.toMinutes(jobTimeoutFor("ReviewPullRequest"))).toBe(15);
    expect(Duration.toMinutes(jobTimeoutFor("SendDigest"))).toBe(30);
    expect(
      Duration.toMinutes(jobTimeoutFor("ReviewPullRequest", { ReviewPullRequest: "5 minutes" })),
    ).toBe(5);
  });

  test("decodeJob validates payloads", async () => {
    const job = await Effect.runPromise(decodeJob({ _tag: "SendDigest", installationId: 1 }));
    expect(job._tag).toBe("SendDigest");
    const invalid = await Effect.runPromise(
      Effect.result(decodeJob({ _tag: "SendDigest", installationId: "x" })),
    );
    expect(invalid._tag).toBe("Failure");
  });

  test("dispatch routes by tag", async () => {
    const seen: Array<string> = [];
    const record = (tag: string) => () => Effect.sync(() => void seen.push(tag));
    const handlers: JobHandlers<never> = {
      SyncInstallation: record("SyncInstallation"),
      IndexRepository: record("IndexRepository"),
      ReviewPullRequest: record("ReviewPullRequest"),
      CleanupReview: record("CleanupReview"),
      SummarizePullRequest: record("SummarizePullRequest"),
      AnswerQuestion: record("AnswerQuestion"),
      ApplyReviewFix: record("ApplyReviewFix"),
      GenerateReleaseNotes: record("GenerateReleaseNotes"),
      RunComplianceScan: record("RunComplianceScan"),
      FixCi: record("FixCi"),
      ExtractMemories: record("ExtractMemories"),
      BundleDependencies: record("BundleDependencies"),
      SyncSharedRules: record("SyncSharedRules"),
      MaintainMemories: record("MaintainMemories"),
      SendDigest: record("SendDigest"),
      DryRunReview: record("DryRunReview"),
      ReconcileOpenPulls: record("ReconcileOpenPulls"),
    };
    await Effect.runPromise(dispatch(handlers)({ _tag: "SendDigest", installationId: 1 }));
    expect(seen).toEqual(["SendDigest"]);
  });
});
