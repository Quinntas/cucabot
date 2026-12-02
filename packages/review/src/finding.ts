import { fingerprint } from "@cucabot/core";
import { Schema } from "effect";

export const Severity = Schema.Literals(["critical", "high", "medium", "low", "info"]);
export type Severity = typeof Severity.Type;

export const Category = Schema.Literals([
  "bug",
  "security",
  "performance",
  "error-handling",
  "maintainability",
  "architecture",
  "style",
  "test",
]);
export type Category = typeof Category.Type;

/** What a review pass returns per issue (structured output). */
export const ReviewFinding = Schema.Struct({
  path: Schema.String,
  line: Schema.Int.annotate({ description: "New-side line number the issue is on" }),
  endLine: Schema.NullOr(Schema.Int).annotate({ description: "Last line for multi-line issues" }),
  severity: Severity,
  category: Category,
  blocker: Schema.Boolean.annotate({ description: "True when the PR should not merge as-is" }),
  confidence: Schema.Number.annotate({
    description: "0..1 confidence that this is a real problem",
  }),
  title: Schema.String,
  explanation: Schema.String,
  suggestion: Schema.NullOr(Schema.String).annotate({
    description: "Replacement code for lines line..endLine, or null",
  }),
});
export type ReviewFinding = typeof ReviewFinding.Type;

export const ReviewPassResult = Schema.Struct({ findings: Schema.Array(ReviewFinding) });

/** `overflow`: an inline finding past the `maxComments` cap, listed in the review body. */
export type Placement = "inline" | "outside-diff" | "suppressed" | "overflow";

/** A finding after anchoring and filtering, ready to be posted. */
export interface PreparedFinding extends ReviewFinding {
  readonly fingerprint: string;
  readonly placement: Placement;
  /** Line the comment is attached to (may differ from `line` for outside-diff findings). */
  readonly anchorLine: number | undefined;
}

export const SEVERITY_RANK: Readonly<Record<Severity, number>> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
  info: 0,
};

export const findingFingerprint = (finding: Pick<ReviewFinding, "path" | "category" | "title">) =>
  fingerprint(finding.path, finding.category, finding.title);
