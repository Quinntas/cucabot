import { Schema } from "effect";
import { Sensitivity } from "./repoConfig.ts";

const Timestamp = Schema.String;
const Nullable = Schema.NullOr;

// ── CLI Tokens ─────────────────────────────────────────────────────────────

export const CliTokenKind = Schema.Literals(["personal", "ci"]);
export type CliTokenKind = typeof CliTokenKind.Type;

export const CliTokenView = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  prefix: Schema.String,
  kind: Schema.optionalKey(CliTokenKind),
  installationId: Schema.optionalKey(Nullable(Schema.Number)),
  expiresAt: Timestamp,
  lastUsedAt: Nullable(Timestamp),
  createdAt: Timestamp,
});
export type CliTokenView = typeof CliTokenView.Type;

export const CreatedCliTokenView = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  prefix: Schema.String,
  kind: Schema.optionalKey(CliTokenKind),
  installationId: Schema.optionalKey(Nullable(Schema.Number)),
  token: Schema.String,
  expiresAt: Timestamp,
  lastUsedAt: Nullable(Timestamp),
  createdAt: Timestamp,
});
export type CreatedCliTokenView = typeof CreatedCliTokenView.Type;

export const CreateCliTokenInput = Schema.Struct({
  label: Schema.NonEmptyString,
  ttlDays: Schema.optionalKey(Schema.Int),
  kind: Schema.optionalKey(CliTokenKind),
  installationId: Schema.optionalKey(Schema.Number),
});
export type CreateCliTokenInput = typeof CreateCliTokenInput.Type;

// ── Repo resolution ────────────────────────────────────────────────────────

export const CliResolveRepoInput = Schema.Struct({
  owner: Schema.NonEmptyString,
  repo: Schema.NonEmptyString,
});
export type CliResolveRepoInput = typeof CliResolveRepoInput.Type;

export const CliResolvedRepoView = Schema.Struct({
  installationId: Schema.Number,
  account: Schema.String,
  repoId: Schema.Number,
  owner: Schema.String,
  name: Schema.String,
  defaultBranch: Schema.String,
  enabled: Schema.Boolean,
  indexedSha: Nullable(Schema.String),
});
export type CliResolvedRepoView = typeof CliResolvedRepoView.Type;

// ── Local Diff Review / Summary / Compliance / Ask / Graph ─────────────────

export const CliFileSnapshot = Schema.Struct({
  path: Schema.String,
  content: Schema.String,
});
export type CliFileSnapshot = typeof CliFileSnapshot.Type;

export const CliReviewInput = Schema.Struct({
  installationId: Schema.Number,
  repoId: Schema.optionalKey(Schema.Number),
  diff: Schema.NonEmptyString,
  files: Schema.optionalKey(Schema.Array(CliFileSnapshot)),
  instructionFiles: Schema.optionalKey(Schema.Array(CliFileSnapshot)),
  title: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  sensitivity: Schema.optionalKey(Sensitivity),
});
export type CliReviewInput = typeof CliReviewInput.Type;

export const CliFindingView = Schema.Struct({
  path: Schema.String,
  line: Schema.Number,
  endLine: Nullable(Schema.Number),
  severity: Schema.Literals(["critical", "high", "medium", "low", "info"]),
  category: Schema.String,
  blocker: Schema.Boolean,
  confidence: Schema.Number,
  title: Schema.String,
  explanation: Schema.String,
  impact: Schema.optionalKey(Schema.String),
  suggestion: Nullable(Schema.String),
});
export type CliFindingView = typeof CliFindingView.Type;

export const CliSecretView = Schema.Struct({
  path: Schema.String,
  line: Schema.Number,
  title: Schema.String,
  preview: Schema.String,
});
export type CliSecretView = typeof CliSecretView.Type;

export const CliOmittedFile = Schema.Struct({
  path: Schema.String,
  changes: Schema.Number,
  reason: Schema.Literals(["max-files", "max-file-lines", "max-total-lines", "no-diff"]),
});
export type CliOmittedFile = typeof CliOmittedFile.Type;

export const CliReviewResponse = Schema.Struct({
  reviewId: Schema.optionalKey(Schema.String),
  reportUrl: Schema.optionalKey(Schema.String),
  verdict: Schema.Literals(["ready_to_merge", "needs_changes"]),
  reviewedFiles: Schema.Number,
  /** Files left out by the review limits (absent from older servers). */
  omittedFiles: Schema.optionalKey(Schema.Array(CliOmittedFile)),
  findings: Schema.Array(CliFindingView),
  secrets: Schema.Array(CliSecretView),
  guidelinesApplied: Schema.Array(Schema.String),
  model: Schema.String,
  durationMillis: Schema.Number,
});
export type CliReviewResponse = typeof CliReviewResponse.Type;

export const CliSummaryInput = Schema.Struct({
  installationId: Schema.Number,
  repoId: Schema.optionalKey(Schema.Number),
  diff: Schema.NonEmptyString,
  files: Schema.optionalKey(Schema.Array(CliFileSnapshot)),
  title: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
});
export type CliSummaryInput = typeof CliSummaryInput.Type;

export const CliSummaryResponse = Schema.Struct({
  overview: Schema.String,
  markdown: Schema.String,
  model: Schema.String,
});
export type CliSummaryResponse = typeof CliSummaryResponse.Type;

export const CliComplianceInput = Schema.Struct({
  installationId: Schema.Number,
  repoId: Schema.optionalKey(Schema.Number),
  diff: Schema.NonEmptyString,
  files: Schema.optionalKey(Schema.Array(CliFileSnapshot)),
});
export type CliComplianceInput = typeof CliComplianceInput.Type;

export const CliComplianceResponse = Schema.Struct({
  secrets: Schema.Array(CliSecretView),
  markdown: Schema.String,
  findingsCount: Schema.Number,
  model: Schema.String,
});
export type CliComplianceResponse = typeof CliComplianceResponse.Type;

export const CliAskInput = Schema.Struct({
  installationId: Schema.Number,
  repoId: Schema.optionalKey(Schema.Number),
  question: Schema.NonEmptyString,
  diff: Schema.optionalKey(Schema.String),
  files: Schema.optionalKey(Schema.Array(CliFileSnapshot)),
});
export type CliAskInput = typeof CliAskInput.Type;

export const CliAskResponse = Schema.Struct({
  answer: Schema.String,
  model: Schema.String,
});
export type CliAskResponse = typeof CliAskResponse.Type;

export const CliGraphImpactInput = Schema.Struct({
  installationId: Schema.Number,
  repoId: Schema.Number,
  paths: Schema.Array(Schema.String),
  files: Schema.optionalKey(Schema.Array(CliFileSnapshot)),
});
export type CliGraphImpactInput = typeof CliGraphImpactInput.Type;

export const CliGraphImpactResponse = Schema.Struct({
  indexed: Schema.Boolean,
  context: Schema.String,
  paths: Schema.Array(Schema.String),
});
export type CliGraphImpactResponse = typeof CliGraphImpactResponse.Type;

export const CliPrAction = Schema.Literals(["review", "summary", "release-notes", "compliance"]);
export type CliPrAction = typeof CliPrAction.Type;

export const CliPrActionInput = Schema.Struct({
  installationId: Schema.Number,
  repoId: Schema.Number,
  prNumber: Schema.Int,
  action: CliPrAction,
  full: Schema.optionalKey(Schema.Boolean),
});
export type CliPrActionInput = typeof CliPrActionInput.Type;

export const CliPrActionResponse = Schema.Struct({
  queued: Schema.Boolean,
  action: CliPrAction,
  prNumber: Schema.Int,
});
export type CliPrActionResponse = typeof CliPrActionResponse.Type;

export const CliPrPromptInput = Schema.Struct({
  installationId: Schema.Number,
  repoId: Schema.Number,
  prNumber: Schema.Int,
});
export type CliPrPromptInput = typeof CliPrPromptInput.Type;

/** One prompt that hands a pull request's open findings to a coding agent. */
export const CliPrPromptResponse = Schema.Struct({
  prNumber: Schema.Int,
  openFindings: Schema.Number,
  /** Null when nothing is open. */
  prompt: Schema.NullOr(Schema.String),
});
export type CliPrPromptResponse = typeof CliPrPromptResponse.Type;
