import { describe, expect, test } from "bun:test";
import { Duration, Effect } from "effect";
import {
  backoffFor,
  decodeJob,
  dispatch,
  type JobHandlers,
  workerErrorBackoff,
} from "../src/index.ts";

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
    };
    await Effect.runPromise(dispatch(handlers)({ _tag: "SendDigest", installationId: 1 }));
    expect(seen).toEqual(["SendDigest"]);
  });
});
