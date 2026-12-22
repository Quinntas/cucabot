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

/**
 * Pure: maps the verdict and repo settings to a GitHub review event. With an approval
 * policy (`approval.mode` on or shadow) the policy decides approvals instead of
 * `allowApprove`; shadow mode never approves. A review that left files out never approves.
 */
export const reviewEvent = (
  verdict: Verdict,
  settings: ReviewSettings,
  approval?: { readonly mode: "off" | "shadow" | "on"; readonly approve: boolean },
  unreviewedFiles = 0,
): ReviewEvent => {
  if (approval !== undefined && approval.mode !== "off") {
    if (approval.approve && unreviewedFiles === 0) {
      return "APPROVE";
    }
    return verdict === "needs_changes" && settings.requestChanges ? "REQUEST_CHANGES" : "COMMENT";
  }
  if (!settings.allowApprove) {
    return "COMMENT";
  }
  if (verdict === "ready_to_merge") {
    return unreviewedFiles === 0 ? "APPROVE" : "COMMENT";
  }
  return settings.requestChanges ? "REQUEST_CHANGES" : "COMMENT";
};
