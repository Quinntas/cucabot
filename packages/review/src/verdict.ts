import type { ReviewSettings } from "@cucabot/config";
import type { ReviewEvent } from "@cucabot/github";
import type { PreparedFinding } from "./finding.ts";

export type Verdict = "ready_to_merge" | "needs_changes";

const BLOCKER_CONFIDENCE = 0.6;

export const isBlocking = (finding: PreparedFinding): boolean =>
  finding.placement !== "suppressed" &&
  finding.confidence >= BLOCKER_CONFIDENCE &&
  (finding.blocker || finding.severity === "critical");

/** Pure: the merge recommendation for a set of findings. */
export const decideVerdict = (findings: ReadonlyArray<PreparedFinding>): Verdict =>
  findings.some(isBlocking) ? "needs_changes" : "ready_to_merge";

/** Pure: maps the verdict and repo settings to a GitHub review event. */
export const reviewEvent = (verdict: Verdict, settings: ReviewSettings): ReviewEvent => {
  if (!settings.allowApprove) {
    return "COMMENT";
  }
  if (verdict === "ready_to_merge") {
    return "APPROVE";
  }
  return settings.requestChanges ? "REQUEST_CHANGES" : "COMMENT";
};
