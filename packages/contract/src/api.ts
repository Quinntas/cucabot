import { Schema } from "effect";
import { AccountProviderId, ApiKeyProviderId, ConnectProviderId, ProviderId } from "./providers.ts";
import { ModelVariants } from "./modelVariants.ts";
import { InstallationSettings, SecretName } from "./settings.ts";

/** Timestamps travel as ISO-8601 strings. */
const Timestamp = Schema.String;
const Nullable = Schema.NullOr;

export const MemberRole = Schema.Literals(["admin", "member"]);
export type MemberRole = typeof MemberRole.Type;

export const AgentRunKind = Schema.Literals([
  "review",
  "summary",
  "ci_fix",
  "review_fix",
  "dependency_bundle",
  "release_notes",
  "compliance",
  "answer",
  "index",
  "memory",
  "digest",
]);
export type AgentRunKind = typeof AgentRunKind.Type;

export const ActivityRunKind = Schema.Literals([
  ...AgentRunKind.literals,
  "sync_installation",
  "cleanup_review",
  "sync_shared_rules",
]);
export type ActivityRunKind = typeof ActivityRunKind.Type;

export const AgentRunStatus = Schema.Literals(["succeeded", "failed", "skipped"]);
export type AgentRunStatus = typeof AgentRunStatus.Type;

export const ActivityRunStatus = Schema.Literals(["running", ...AgentRunStatus.literals]);
export type ActivityRunStatus = typeof ActivityRunStatus.Type;

export const MemoryState = Schema.Literals([
  "active",
  "aging",
  "low_confidence",
  "archived",
  "protected",
  "pending",
]);
export type MemoryState = typeof MemoryState.Type;

export const SharedRuleMode = Schema.Literals(["pick", "owner", "excluded"]);
export type SharedRuleMode = typeof SharedRuleMode.Type;

// ── Responses ──────────────────────────────────────────────────────────────

export const Membership = Schema.Struct({ installationId: Schema.Number, role: MemberRole });
export type Membership = typeof Membership.Type;

export const Me = Schema.Struct({
  userId: Schema.String,
  email: Schema.String,
  name: Schema.String,
  isSuperAdmin: Schema.optionalKey(Schema.Boolean),
  githubAppSlug: Schema.optionalKey(Schema.String),
  linkedAccounts: Schema.Array(
    Schema.Struct({ provider: Schema.String, scope: Nullable(Schema.String) }),
  ),
  memberships: Schema.Array(Membership),
});
export type Me = typeof Me.Type;

export const SyncResult = Schema.Struct({ memberships: Schema.Array(Membership) });

export const InstallationSummary = Schema.Struct({
  id: Schema.Number,
  account: Schema.String,
  type: Schema.Literals(["User", "Organization"]),
  suspended: Schema.Boolean,
  role: MemberRole,
});
export type InstallationSummary = typeof InstallationSummary.Type;

export const RepositoryView = Schema.Struct({
  id: Schema.Number,
  installationId: Schema.Number,
  owner: Schema.String,
  name: Schema.String,
  defaultBranch: Schema.String,
  private: Schema.Boolean,
  enabled: Schema.Boolean,
  indexedSha: Nullable(Schema.String),
  indexedAt: Nullable(Timestamp),
});
export type RepositoryView = typeof RepositoryView.Type;

export const ReindexResult = Schema.Struct({ queued: Schema.Boolean, sha: Schema.String });

export const ScopedSettingsView = Schema.Struct({
  /** Raw settings saved at the requested scope (org, or repo override). */
  settings: InstallationSettings,
  /** Effective merged settings (org + repo override when `repoId` is given). */
  effective: InstallationSettings,
  /** Secret names saved directly at this scope. */
  configuredSecrets: Schema.Array(SecretName),
  /** Secret names inherited from the org when viewing a repo scope. */
  inheritedSecrets: Schema.Array(SecretName),
});
export type ScopedSettingsView = typeof ScopedSettingsView.Type;

export const CredentialView = Schema.Struct({
  id: Schema.String,
  repoId: Nullable(Schema.Number),
  provider: ProviderId,
  kind: Schema.Literals(["api_key", "account"]),
  label: Schema.String,
  baseUrl: Nullable(Schema.String),
  options: Schema.Record(Schema.String, Schema.String),
  reviewModel: Schema.String,
  fastModel: Nullable(Schema.String),
  variants: ModelVariants,
  isDefault: Schema.Boolean,
  createdAt: Timestamp,
});
export type CredentialView = typeof CredentialView.Type;

export const Created = Schema.Struct({ id: Schema.String });

export const MemoryView = Schema.Struct({
  id: Schema.String,
  repoId: Nullable(Schema.Number),
  category: Schema.String,
  pattern: Schema.String,
  rationale: Schema.String,
  pathGlob: Nullable(Schema.String),
  confidence: Schema.Number,
  observations: Schema.Number,
  state: MemoryState,
  pinned: Schema.Boolean,
  edited: Schema.Boolean,
  disabled: Schema.Boolean,
  lastSeenAt: Timestamp,
  source: Schema.optionalKey(Nullable(Schema.String)),
  /** Reviews that used the rule. */
  appliedCount: Schema.optionalKey(Schema.Number),
  /** Fixes and lessons that backed it up. */
  reinforcedCount: Schema.optionalKey(Schema.Number),
  /** Dismissed findings that went against it. */
  weakenedCount: Schema.optionalKey(Schema.Number),
});
export type MemoryView = typeof MemoryView.Type;

export const SharedRuleView = Schema.Struct({
  path: Schema.String,
  title: Schema.String,
  content: Schema.String,
  mode: SharedRuleMode,
});
export type SharedRuleView = typeof SharedRuleView.Type;

export const GuidelineView = Schema.Struct({
  id: Schema.String,
  repoId: Nullable(Schema.Number),
  title: Schema.String,
  pathGlob: Nullable(Schema.String),
  content: Schema.String,
  enabled: Schema.Boolean,
  updatedAt: Timestamp,
});
export type GuidelineView = typeof GuidelineView.Type;

export const MemberView = Schema.Struct({
  userId: Schema.String,
  name: Schema.String,
  email: Schema.String,
  role: MemberRole,
  createdAt: Timestamp,
});
export type MemberView = typeof MemberView.Type;

export const InviteView = Schema.Struct({
  id: Schema.String,
  email: Schema.String,
  role: MemberRole,
  createdAt: Timestamp,
});
export type InviteView = typeof InviteView.Type;

export const MembersResponse = Schema.Struct({
  members: Schema.Array(MemberView),
  invites: Schema.Array(InviteView),
});
export type MembersResponse = typeof MembersResponse.Type;

export const CopyCountResult = Schema.Struct({ copied: Schema.Number });
export type CopyCountResult = typeof CopyCountResult.Type;

const Distribution = Schema.Struct({
  count: Schema.Number,
  medianHours: Nullable(Schema.Number),
  p75Hours: Nullable(Schema.Number),
});
export type Distribution = typeof Distribution.Type;

export const LlmUsageView = Schema.Struct({
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  cachedInputTokens: Schema.Number,
  cacheWriteTokens: Schema.optionalKey(Schema.Number),
  calls: Schema.optionalKey(Schema.Number),
  estimatedCostUsd: Schema.Number,
});
export type LlmUsageView = typeof LlmUsageView.Type;

export const TrendBucketView = Schema.Struct({
  bucket: Schema.String,
  reviews: Schema.Number,
  findings: Schema.Number,
  actedOn: Schema.Number,
  dismissed: Schema.Number,
});
export type TrendBucketView = typeof TrendBucketView.Type;

export const CategoryAcceptanceView = Schema.Struct({
  category: Schema.String,
  total: Schema.Number,
  actedOn: Schema.Number,
  dismissed: Schema.Number,
  acceptanceRate: Nullable(Schema.Number),
});
export type CategoryAcceptanceView = typeof CategoryAcceptanceView.Type;

export const SeverityAcceptanceView = Schema.Struct({
  severity: Schema.String,
  total: Schema.Number,
  actedOn: Schema.Number,
  dismissed: Schema.Number,
  acceptanceRate: Nullable(Schema.Number),
});
export type SeverityAcceptanceView = typeof SeverityAcceptanceView.Type;

export const CalibrationSuggestionView = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("mute_category"),
    category: Schema.String,
    reason: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literals(["lower_sensitivity", "raise_sensitivity"]),
    reason: Schema.String,
  }),
]);
export type CalibrationSuggestionView = typeof CalibrationSuggestionView.Type;

export const OverviewView = Schema.Struct({
  sinceDays: Schema.Number,
  pulls: Schema.Struct({ opened: Schema.Number, merged: Schema.Number, open: Schema.Number }),
  cycleTime: Schema.Struct({
    timeToFirstReview: Distribution,
    reviewToMerge: Distribution,
    timeToMerge: Distribution,
  }),
  findings: Schema.Struct({
    total: Schema.Number,
    bySeverity: Schema.Record(Schema.String, Schema.Number),
    byCategory: Schema.Record(Schema.String, Schema.Number),
    acceptanceRate: Nullable(Schema.Number),
  }),
  contributors: Schema.Array(
    Schema.Struct({
      author: Schema.String,
      opened: Schema.Number,
      merged: Schema.Number,
      medianHoursToMerge: Nullable(Schema.Number),
    }),
  ),
  agents: Schema.Array(
    Schema.Struct({
      kind: Schema.String,
      runs: Schema.Number,
      succeeded: Schema.Number,
      failed: Schema.Number,
      averageSeconds: Schema.Number,
    }),
  ),
  models: Schema.Record(Schema.String, Schema.Number),
  usage: Schema.optionalKey(LlmUsageView),
  trends: Schema.optionalKey(Schema.Array(TrendBucketView)),
  categoryAcceptance: Schema.optionalKey(Schema.Array(CategoryAcceptanceView)),
  severityAcceptance: Schema.optionalKey(Schema.Array(SeverityAcceptanceView)),
  calibration: Schema.optionalKey(Schema.Array(CalibrationSuggestionView)),
});
export type OverviewView = typeof OverviewView.Type;

const ImpactBucket = Schema.Struct({
  key: Schema.String,
  total: Schema.Number,
  fixed: Schema.Number,
  resolutionRate: Nullable(Schema.Number),
});

/** Whether review findings were acted on: fixed, dismissed, or shipped unaddressed. */
export const ImpactView = Schema.Struct({
  sinceDays: Schema.Number,
  totals: Schema.Struct({
    findings: Schema.Number,
    fixed: Schema.Number,
    dismissed: Schema.Number,
    unaddressed: Schema.Number,
    open: Schema.Number,
    blockersCaught: Schema.Number,
    blockersFixed: Schema.Number,
  }),
  resolutionRate: Nullable(Schema.Number),
  bySeverity: Schema.Array(ImpactBucket),
  byCategory: Schema.Array(ImpactBucket),
  weekly: Schema.Array(
    Schema.Struct({ week: Schema.String, found: Schema.Number, fixed: Schema.Number }),
  ),
  recentFixes: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      repoId: Schema.Number,
      repo: Schema.String,
      prNumber: Schema.Number,
      title: Schema.String,
      path: Schema.String,
      blocker: Schema.Boolean,
      severity: Schema.String,
      category: Schema.String,
      status: Schema.String,
      updatedAt: Timestamp,
    }),
  ),
  topRules: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      pattern: Schema.String,
      category: Schema.String,
      state: Schema.String,
      appliedCount: Schema.Number,
      reinforcedCount: Schema.Number,
      weakenedCount: Schema.Number,
      hitRate: Nullable(Schema.Number),
    }),
  ),
});
export type ImpactView = typeof ImpactView.Type;

export const RunView = Schema.Struct({
  id: Schema.String,
  kind: ActivityRunKind,
  status: ActivityRunStatus,
  repoId: Nullable(Schema.Number),
  prNumber: Nullable(Schema.Number),
  model: Nullable(Schema.String),
  summary: Nullable(Schema.String),
  durationMillis: Schema.Number,
  createdAt: Timestamp,
});
export type RunView = typeof RunView.Type;

export const ApiError = Schema.Struct({ error: Schema.String });

// ── Requests ───────────────────────────────────────────────────────────────

export const SetRepositoryEnabledInput = Schema.Struct({
  enabled: Schema.Boolean,
});
export type SetRepositoryEnabledInput = typeof SetRepositoryEnabledInput.Type;

/** Reviews a pull request (open or closed) without posting anything to GitHub. */
export const DryRunReviewInput = Schema.Struct({
  number: Schema.Int.check(Schema.isGreaterThan(0)),
});
export type DryRunReviewInput = typeof DryRunReviewInput.Type;

export const DryRunReviewResult = Schema.Struct({
  /** False when a dry run of this pull request is already queued or running. */
  queued: Schema.Boolean,
  prNumber: Schema.Int,
});
export type DryRunReviewResult = typeof DryRunReviewResult.Type;

// ── Operations ─────────────────────────────────────────────────────────────

/** Who changed which setting, secret, credential, member, or repository, and when. */
export const AuditEntryView = Schema.Struct({
  id: Schema.String,
  repoId: Nullable(Schema.Number),
  actorName: Schema.String,
  action: Schema.String,
  target: Nullable(Schema.String),
  details: Schema.Record(Schema.String, Schema.Unknown),
  createdAt: Timestamp,
});
export type AuditEntryView = typeof AuditEntryView.Type;

export const AuditLogPage = Schema.Struct({
  entries: Schema.Array(AuditEntryView),
  /** Opaque cursor: pass as `before` to load older entries; null on the last page. */
  nextBefore: Nullable(Schema.String),
});
export type AuditLogPage = typeof AuditLogPage.Type;

/** One recent delivery of the GitHub App webhook for this installation. */
export const WebhookDeliveryView = Schema.Struct({
  id: Schema.Number,
  guid: Schema.String,
  deliveredAt: Timestamp,
  redelivery: Schema.Boolean,
  /** GitHub's status text, e.g. `OK` or `Invalid HTTP Response: 503`. */
  status: Schema.String,
  statusCode: Schema.Number,
  ok: Schema.Boolean,
  event: Schema.String,
  action: Nullable(Schema.String),
  repositoryId: Nullable(Schema.Number),
  durationSeconds: Schema.Number,
});
export type WebhookDeliveryView = typeof WebhookDeliveryView.Type;

export const RedeliverResult = Schema.Struct({ redelivered: Schema.Boolean });
export type RedeliverResult = typeof RedeliverResult.Type;

/** This month's estimated LLM spend against the installation's cap. */
export const SpendStatusView = Schema.Struct({
  state: Schema.Literals(["uncapped", "ok", "warning", "over"]),
  spentUsd: Schema.Number,
  capUsd: Nullable(Schema.Number),
  warnPercent: Schema.Number,
  overCap: Schema.Literals(["downgrade", "pause"]),
  ratio: Nullable(Schema.Number),
  /** Start of the current UTC month, when the spend resets. */
  since: Timestamp,
});
export type SpendStatusView = typeof SpendStatusView.Type;

export const ApiKeyCredentialInput = Schema.Struct({
  repoId: Schema.optionalKey(Nullable(Schema.Number)),
  provider: ApiKeyProviderId,
  label: Schema.NonEmptyString,
  apiKey: Schema.optionalKey(Schema.String),
  baseUrl: Schema.optionalKey(Schema.String),
  reviewModel: Schema.NonEmptyString,
  fastModel: Schema.optionalKey(Schema.String),
  variants: Schema.optionalKey(ModelVariants),
  makeDefault: Schema.optionalKey(Schema.Boolean),
});
export type ApiKeyCredentialInput = typeof ApiKeyCredentialInput.Type;

export const AccountCredentialInput = Schema.Struct({
  repoId: Schema.optionalKey(Nullable(Schema.Number)),
  provider: AccountProviderId,
  label: Schema.NonEmptyString,
  options: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  reviewModel: Schema.NonEmptyString,
  fastModel: Schema.optionalKey(Schema.String),
  variants: Schema.optionalKey(ModelVariants),
  makeDefault: Schema.optionalKey(Schema.Boolean),
});
export type AccountCredentialInput = typeof AccountCredentialInput.Type;

/**
 * Edits a stored credential's label, models and model variants. `fastModel:
 * null` clears the fast model so jobs fall back to the review model;
 * `variants` replaces the stored variants.
 */
export const CredentialPatch = Schema.Struct({
  label: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(100))),
  reviewModel: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(200))),
  fastModel: Schema.optionalKey(Nullable(Schema.String.check(Schema.isMaxLength(200)))),
  variants: Schema.optionalKey(ModelVariants),
});
export type CredentialPatch = typeof CredentialPatch.Type;

const BoundedString = (max: number) => Schema.String.check(Schema.isMaxLength(max));

/**
 * Starts an OAuth connect flow for the credential described here. The provider
 * sends the browser back to `/api/connect/callback/:provider`, which stores
 * the credential and redirects to the Models page.
 */
export const ConnectStartInput = Schema.Struct({
  provider: ConnectProviderId,
  repoId: Schema.optionalKey(Nullable(Schema.Number)),
  // Bounded because the sealed session (with these fields) travels in a cookie.
  label: Schema.NonEmptyString.check(Schema.isMaxLength(100)),
  reviewModel: Schema.NonEmptyString.check(Schema.isMaxLength(200)),
  fastModel: Schema.optionalKey(BoundedString(200)),
  variants: Schema.optionalKey(ModelVariants),
  makeDefault: Schema.optionalKey(Schema.Boolean),
});
export type ConnectStartInput = typeof ConnectStartInput.Type;

/**
 * `session` is an opaque, encrypted, short-lived token (also set as an HttpOnly
 * cookie). `returnsToApp` is false only for ChatGPT without the loopback relay:
 * the user then pastes the redirected URL into `completeConnect`.
 */
export const ConnectStartView = Schema.Struct({
  authorizeUrl: Schema.String,
  session: Schema.String,
  returnsToApp: Schema.Boolean,
});
export type ConnectStartView = typeof ConnectStartView.Type;

/** Finishes a connect flow with the URL the provider redirected the browser to. */
export const ConnectCompleteInput = Schema.Struct({
  provider: ConnectProviderId,
  session: Schema.NonEmptyString,
  redirectUrl: Schema.NonEmptyString,
});
export type ConnectCompleteInput = typeof ConnectCompleteInput.Type;

/** Removes the credentials a connect flow created in one scope (omit `repoId` for the org). */
export const ConnectDisconnectInput = Schema.Struct({
  provider: ConnectProviderId,
  repoId: Schema.optionalKey(Nullable(Schema.Number)),
});
export type ConnectDisconnectInput = typeof ConnectDisconnectInput.Type;

export const Disconnected = Schema.Struct({ removed: Schema.Number });
export type Disconnected = typeof Disconnected.Type;

export const MemoryPatch = Schema.Struct({
  pattern: Schema.optionalKey(Schema.NonEmptyString),
  rationale: Schema.optionalKey(Schema.String),
  pinned: Schema.optionalKey(Schema.Boolean),
  disabled: Schema.optionalKey(Schema.Boolean),
  archived: Schema.optionalKey(Schema.Boolean),
  /** Approve (`true`) or reject (`false`) a pending rule. */
  approved: Schema.optionalKey(Schema.Boolean),
});
export type MemoryPatch = typeof MemoryPatch.Type;

export const CreateMemoryInput = Schema.Struct({
  repoId: Nullable(Schema.Number),
  category: Schema.Literals(["bug", "security", "error-handling", "performance", "convention"]),
  pattern: Schema.NonEmptyString,
  rationale: Schema.String,
  pathGlob: Schema.optionalKey(Nullable(Schema.String)),
  pinned: Schema.optionalKey(Schema.Boolean),
  source: Schema.optionalKey(Schema.String),
});
export type CreateMemoryInput = typeof CreateMemoryInput.Type;

export const UpdateFindingStatusInput = Schema.Struct({
  status: Schema.Literals(["open", "fixed", "resolved", "dismissed"]),
});
export type UpdateFindingStatusInput = typeof UpdateFindingStatusInput.Type;

export const RerunReviewMode = Schema.Literals(["incremental", "full"]);
export type RerunReviewMode = typeof RerunReviewMode.Type;

export const RerunReviewInput = Schema.Struct({
  mode: RerunReviewMode,
});
export type RerunReviewInput = typeof RerunReviewInput.Type;

export const RerunReviewResult = Schema.Struct({
  /** False when a dashboard rerun for this pull request is already queued or running. */
  queued: Schema.Boolean,
  mode: RerunReviewMode,
  prNumber: Schema.Int,
});
export type RerunReviewResult = typeof RerunReviewResult.Type;

export const TestGuidelineInput = Schema.Struct({
  repoId: Schema.optionalKey(Nullable(Schema.Number)),
  title: Schema.NonEmptyString,
  content: Schema.NonEmptyString,
  diff: Schema.NonEmptyString,
  sensitivity: Schema.optionalKey(Schema.Literals(["low", "medium", "high"])),
});
export type TestGuidelineInput = typeof TestGuidelineInput.Type;

export const CopyTargetInput = Schema.Struct({
  targetRepoId: Nullable(Schema.Number),
});
export type CopyTargetInput = typeof CopyTargetInput.Type;

export const CopyBulkInput = Schema.Struct({
  sourceRepoId: Nullable(Schema.Number),
  targetRepoId: Nullable(Schema.Number),
});
export type CopyBulkInput = typeof CopyBulkInput.Type;

export const CreateGuidelineInput = Schema.Struct({
  repoId: Schema.optionalKey(Nullable(Schema.Number)),
  title: Schema.NonEmptyString,
  pathGlob: Schema.optionalKey(Nullable(Schema.String)),
  content: Schema.NonEmptyString,
  enabled: Schema.optionalKey(Schema.Boolean),
});
export type CreateGuidelineInput = typeof CreateGuidelineInput.Type;

export const UpdateGuidelineInput = Schema.Struct({
  title: Schema.optionalKey(Schema.NonEmptyString),
  pathGlob: Schema.optionalKey(Nullable(Schema.String)),
  content: Schema.optionalKey(Schema.NonEmptyString),
  enabled: Schema.optionalKey(Schema.Boolean),
});
export type UpdateGuidelineInput = typeof UpdateGuidelineInput.Type;

export const AddMemberInput = Schema.Struct({
  email: Schema.NonEmptyString,
  role: MemberRole,
});
export type AddMemberInput = typeof AddMemberInput.Type;

export const UpdateMemberRoleInput = Schema.Struct({
  role: MemberRole,
});
export type UpdateMemberRoleInput = typeof UpdateMemberRoleInput.Type;

export const SecretInput = Schema.Struct({ value: Schema.NonEmptyString });
export const SharedRuleModeInput = Schema.Struct({ path: Schema.String, mode: SharedRuleMode });
export type SharedRuleModeInput = typeof SharedRuleModeInput.Type;

// ── Review Details ─────────────────────────────────────────────────────────

export const ReviewFindingDetail = Schema.Struct({
  fingerprint: Schema.String,
  path: Schema.String,
  line: Nullable(Schema.Number),
  endLine: Nullable(Schema.Number),
  severity: Schema.String,
  category: Schema.String,
  blocker: Schema.Boolean,
  confidence: Schema.Number,
  title: Schema.String,
  explanation: Schema.String,
  impact: Schema.optionalKey(Schema.String),
  suggestion: Nullable(Schema.String),
  diffSnippet: Schema.optionalKey(Nullable(Schema.String)),
  agentPrompt: Schema.optionalKey(Nullable(Schema.String)),
  placement: Schema.Literals(["inline", "outside-diff", "suppressed", "overflow"]),
  status: Schema.Literals(["open", "fixed", "dismissed", "resolved", "unaddressed"]),
  /** How the reviewer backed the finding: `reproduced`, `traced`, `likely`, `possible`, `speculative`. */
  evidence: Schema.optionalKey(Schema.String),
  commentId: Nullable(Schema.Number),
});
export type ReviewFindingDetail = typeof ReviewFindingDetail.Type;

export const TestGuidelineResponse = Schema.Struct({
  verdict: Schema.Literals(["ready_to_merge", "needs_changes"]),
  reviewedFiles: Schema.Number,
  /** Files left out by the review limits (absent from older servers). */
  unreviewedFiles: Schema.optionalKey(Schema.Number),
  model: Schema.String,
  durationMillis: Schema.Number,
  findings: Schema.Array(ReviewFindingDetail),
});
export type TestGuidelineResponse = typeof TestGuidelineResponse.Type;

export const ReviewSecretDetail = Schema.Struct({
  path: Schema.String,
  line: Schema.Number,
  title: Schema.String,
  preview: Schema.String,
});
export type ReviewSecretDetail = typeof ReviewSecretDetail.Type;

export const ReviewOmittedFile = Schema.Struct({
  path: Schema.String,
  changes: Schema.Number,
  reason: Schema.Literals(["max-files", "max-file-lines", "max-total-lines", "no-diff"]),
});
export type ReviewOmittedFile = typeof ReviewOmittedFile.Type;

export const ReviewCategoryCount = Schema.Struct({
  category: Schema.String,
  count: Schema.Number,
});

export const MergeRiskView = Schema.Struct({
  level: Schema.Literals(["low", "medium", "high"]),
  score: Schema.Number,
  factors: Schema.Array(Schema.String),
});
export type MergeRiskView = typeof MergeRiskView.Type;

export const ApprovalDecisionView = Schema.Struct({
  mode: Schema.Literals(["off", "shadow", "on"]),
  eligible: Schema.Boolean,
  approve: Schema.Boolean,
  reasons: Schema.Array(Schema.String),
});
export type ApprovalDecisionView = typeof ApprovalDecisionView.Type;

export const DependencyFindingView = Schema.Struct({
  kind: Schema.String,
  severity: Schema.String,
  blocking: Schema.Boolean,
  ecosystem: Schema.String,
  package: Schema.String,
  version: Schema.String,
  path: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  advisoryId: Schema.optionalKey(Schema.String),
  fixedIn: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
});
export type DependencyFindingView = typeof DependencyFindingView.Type;

export const ReviewDetailView = Schema.Struct({
  id: Schema.String,
  installationId: Schema.Number,
  repoId: Nullable(Schema.Number),
  repoFullName: Nullable(Schema.String),
  prNumber: Nullable(Schema.Int),
  prUrl: Nullable(Schema.String),
  /** `dry_run`: a dashboard review of a pull request that posted nothing to GitHub. */
  source: Schema.Literals(["pr", "cli", "dry_run"]),
  status: AgentRunStatus,
  verdict: Schema.Literals(["ready_to_merge", "needs_changes"]),
  title: Schema.String,
  author: Nullable(Schema.String),
  headSha: Nullable(Schema.String),
  headRef: Nullable(Schema.String),
  baseRef: Nullable(Schema.String),
  incremental: Schema.Boolean,
  sensitivity: Nullable(Schema.String),
  model: Nullable(Schema.String),
  summary: Nullable(Schema.String),
  durationMillis: Schema.Number,
  createdAt: Timestamp,
  metrics: Schema.Struct({
    reviewedFiles: Schema.Number,
    additions: Schema.Number,
    deletions: Schema.Number,
    totalFindings: Schema.Number,
    blockerCount: Schema.Number,
    secretCount: Schema.Number,
    resolvedSinceLastCount: Schema.Number,
    avgConfidence: Schema.Number,
    bySeverity: Schema.Struct({
      critical: Schema.Number,
      high: Schema.Number,
      medium: Schema.Number,
      low: Schema.Number,
      info: Schema.Number,
    }),
    byCategory: Schema.Array(ReviewCategoryCount),
    byStatus: Schema.Struct({
      open: Schema.Number,
      fixed: Schema.Number,
      dismissed: Schema.Number,
      unaddressed: Schema.optionalKey(Schema.Number),
    }),
  }),
  filePaths: Schema.Array(Schema.String),
  omittedFiles: Schema.Array(ReviewOmittedFile),
  guidelinesApplied: Schema.Array(Schema.String),
  memoriesApplied: Schema.optionalKey(Schema.Array(Schema.String)),
  contextSummary: Schema.optionalKey(
    Schema.Struct({
      changedSymbols: Schema.Number,
      relatedItems: Schema.Number,
      dependents: Schema.Number,
      tests: Schema.Number,
    }),
  ),
  usage: Schema.optionalKey(LlmUsageView),
  resolvedTitles: Schema.Array(Schema.String),
  secrets: Schema.Array(ReviewSecretDetail),
  findings: Schema.Array(ReviewFindingDetail),
  risk: Schema.optionalKey(MergeRiskView),
  approval: Schema.optionalKey(ApprovalDecisionView),
  dependencyFindings: Schema.optionalKey(Schema.Array(DependencyFindingView)),
  /** One prompt that hands every open finding to a coding agent. */
  fixAllPrompt: Schema.optionalKey(Schema.String),
});
export type ReviewDetailView = typeof ReviewDetailView.Type;

// ── Code Graph Visualization ───────────────────────────────────────────────

export const CodeGraphSymbolView = Schema.Struct({
  name: Schema.String,
  kind: Schema.Literals(["function", "class", "method", "interface", "type", "variable"]),
  startLine: Schema.Number,
  endLine: Schema.Number,
  exported: Schema.Boolean,
  signature: Schema.String,
  matched: Schema.Boolean,
});
export type CodeGraphSymbolView = typeof CodeGraphSymbolView.Type;

export const CodeGraphNodeView = Schema.Struct({
  path: Schema.String,
  language: Schema.String,
  size: Schema.Number,
  symbolCount: Schema.Number,
  inDegree: Schema.Number,
  outDegree: Schema.Number,
  matched: Schema.Boolean,
  symbols: Schema.Array(CodeGraphSymbolView),
});
export type CodeGraphNodeView = typeof CodeGraphNodeView.Type;

export const CodeGraphEdgeKind = Schema.Literals(["import", "call", "extends", "test"]);
export type CodeGraphEdgeKind = typeof CodeGraphEdgeKind.Type;

export const CodeGraphEdgeView = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  kind: CodeGraphEdgeKind,
  count: Schema.Number,
  samples: Schema.Array(
    Schema.Struct({
      fromSymbol: Nullable(Schema.String),
      toName: Schema.String,
      line: Schema.Number,
    }),
  ),
});
export type CodeGraphEdgeView = typeof CodeGraphEdgeView.Type;

export const CodeGraphView = Schema.Struct({
  repoId: Schema.Number,
  owner: Schema.String,
  name: Schema.String,
  indexed: Schema.Boolean,
  indexedSha: Nullable(Schema.String),
  indexedAt: Nullable(Timestamp),
  totalFiles: Schema.Number,
  totalSymbols: Schema.Number,
  totalEdges: Schema.Number,
  truncated: Schema.Boolean,
  languages: Schema.Array(Schema.Struct({ language: Schema.String, count: Schema.Number })),
  /** Source files in languages the code graph can't parse yet; reviewed without graph context. */
  unsupportedLanguages: Schema.optionalKey(
    Schema.Array(Schema.Struct({ language: Schema.String, count: Schema.Number })),
  ),
  nodes: Schema.Array(CodeGraphNodeView),
  edges: Schema.Array(CodeGraphEdgeView),
});
export type CodeGraphView = typeof CodeGraphView.Type;
