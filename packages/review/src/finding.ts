import { Evidence, EVIDENCE_LEVELS } from "@cucabot/config";
import { fingerprint, similarity, tokenize } from "@cucabot/core";
import { Effect, Schema } from "effect";

const withDefault =
  <S extends Schema.Top>(value: S["Encoded"]) =>
  (self: S) =>
    self.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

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
  line: Schema.Int.annotate({ description: "New-side line number" }),
  endLine: Schema.NullOr(Schema.Int).annotate({ description: "Last line if multiline" }),
  severity: Severity,
  category: Category,
  blocker: Schema.Boolean,
  confidence: Schema.Number.annotate({ description: "0..1" }),
  title: Schema.String,
  explanation: Schema.String,
  impact: Schema.String.pipe(withDefault("")).annotate({ description: "Concrete consequence" }),
  suggestion: Schema.NullOr(Schema.String).annotate({
    description: "Exact drop-in replacement code for lines line..endLine, or null",
  }),
  evidence: Evidence.pipe(withDefault<typeof Evidence>("traced")),
});
export type ReviewFinding = typeof ReviewFinding.Type;

/** Pure: 0 for the strongest evidence (`reproduced`), higher is weaker. */
export const evidenceRank = (evidence: Evidence): number => EVIDENCE_LEVELS.indexOf(evidence);

export const ReviewPassResult = Schema.Struct({ findings: Schema.Array(ReviewFinding) });

/** What the verification pass returns: the findings to keep, with repeats marked. */
export const VerificationResult = Schema.Struct({
  findings: Schema.Array(
    Schema.Struct({
      ...ReviewFinding.fields,
      repeatOf: Schema.NullOr(Schema.Int)
        .pipe(withDefault<Schema.NullOr<typeof Schema.Int>>(null))
        .annotate({ description: "Number of the earlier finding this repeats, or null" }),
    }),
  ),
});

/** A verified finding, linked to the earlier finding on the pull request it repeats. */
export interface CandidateFinding extends ReviewFinding {
  /** Fingerprint of that earlier finding. */
  readonly repeatOf?: string;
}

export const FixedVerificationResult = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      fingerprint: Schema.String,
      fixed: Schema.Boolean,
    }),
  ),
});

/** `overflow`: an inline finding past the `maxComments` cap, listed in the review body. */
export type Placement = "inline" | "outside-diff" | "suppressed" | "overflow";

/** A finding after anchoring and filtering, ready to be posted. */
export interface PreparedFinding extends ReviewFinding {
  readonly fingerprint: string;
  readonly placement: Placement;
  /** Line the comment is attached to (may differ from `line` for outside-diff findings). */
  readonly anchorLine: number | undefined;
  /** Short diff excerpt around the finding for dashboard inspection. */
  readonly diffSnippet?: string;
}

export const SEVERITY_RANK: Readonly<Record<Severity, number>> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
  info: 0,
};

const FINGERPRINT_STOPWORDS = new Set([
  "possible",
  "potential",
  "missing",
  "avoid",
  "check",
  "issue",
  "error",
  "problem",
  "could",
  "should",
  "would",
  "when",
  "with",
  "from",
  "into",
  "that",
  "this",
  "the",
  "for",
  "and",
  "not",
  "can",
  "may",
]);

/** Pure: normalizes a finding title into sorted domain keywords so minor LLM rephrasings hash identically. */
export const normalizeFindingTitle = (title: string): string => {
  const tokens = [...tokenize(title)].filter((token) => !FINGERPRINT_STOPWORDS.has(token));
  const selected = tokens.length > 0 ? tokens : [...tokenize(title)];
  return selected.toSorted().slice(0, 6).join(" ");
};

export const findingFingerprint = (finding: Pick<ReviewFinding, "path" | "category" | "title">) =>
  fingerprint(finding.path, finding.category, normalizeFindingTitle(finding.title));

/** Legacy raw-title fingerprint kept for backwards-compatible matching against older persisted dismissals. */
export const legacyFindingFingerprint = (
  finding: Pick<ReviewFinding, "path" | "category" | "title">,
) => fingerprint(finding.path, finding.category, finding.title);

export interface PriorFindingSummary {
  readonly fingerprint: string;
  readonly path: string;
  readonly line: number | null;
  readonly category: string;
  readonly title: string;
}

/** Pure: true when two findings describe the same underlying issue despite slight wording or line drift. */
export const matchesPriorFinding = (
  finding: Pick<ReviewFinding, "path" | "line" | "category" | "title">,
  prior: PriorFindingSummary,
  fp: string,
): boolean => {
  if (prior.fingerprint === fp) {
    return true;
  }
  if (prior.path !== finding.path || prior.category !== finding.category) {
    return false;
  }
  const nearLine = prior.line !== null && Math.abs(prior.line - finding.line) <= 5;
  return nearLine
    ? similarity(prior.title, finding.title) >= 0.45
    : similarity(prior.title, finding.title) >= 0.7;
};
