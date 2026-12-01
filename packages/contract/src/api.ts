import { Schema } from "effect";
import { AccountProviderId, ApiKeyProviderId, ProviderId } from "./providers.ts";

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

export const AgentRunStatus = Schema.Literals(["succeeded", "failed", "skipped"]);
export type AgentRunStatus = typeof AgentRunStatus.Type;

export const MemoryState = Schema.Literals([
  "active",
  "aging",
  "low_confidence",
  "archived",
  "protected",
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
  indexedSha: Nullable(Schema.String),
  indexedAt: Nullable(Timestamp),
});
export type RepositoryView = typeof RepositoryView.Type;

export const ReindexResult = Schema.Struct({ queued: Schema.Boolean, sha: Schema.String });

export const CredentialView = Schema.Struct({
  id: Schema.String,
  provider: ProviderId,
  kind: Schema.Literals(["api_key", "account"]),
  label: Schema.String,
  baseUrl: Nullable(Schema.String),
  options: Schema.Record(Schema.String, Schema.String),
  reviewModel: Schema.String,
  fastModel: Nullable(Schema.String),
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
});
export type MemoryView = typeof MemoryView.Type;

export const SharedRuleView = Schema.Struct({
  path: Schema.String,
  title: Schema.String,
  content: Schema.String,
  mode: SharedRuleMode,
});
export type SharedRuleView = typeof SharedRuleView.Type;

const Distribution = Schema.Struct({
  count: Schema.Number,
  medianHours: Nullable(Schema.Number),
  p75Hours: Nullable(Schema.Number),
});
export type Distribution = typeof Distribution.Type;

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
});
export type OverviewView = typeof OverviewView.Type;

export const RunView = Schema.Struct({
  id: Schema.String,
  kind: AgentRunKind,
  status: AgentRunStatus,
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

export const ApiKeyCredentialInput = Schema.Struct({
  provider: ApiKeyProviderId,
  label: Schema.NonEmptyString,
  apiKey: Schema.optionalKey(Schema.String),
  baseUrl: Schema.optionalKey(Schema.String),
  reviewModel: Schema.NonEmptyString,
  fastModel: Schema.optionalKey(Schema.String),
  makeDefault: Schema.optionalKey(Schema.Boolean),
});
export type ApiKeyCredentialInput = typeof ApiKeyCredentialInput.Type;

export const AccountCredentialInput = Schema.Struct({
  provider: AccountProviderId,
  label: Schema.NonEmptyString,
  options: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  reviewModel: Schema.NonEmptyString,
  fastModel: Schema.optionalKey(Schema.String),
  makeDefault: Schema.optionalKey(Schema.Boolean),
});
export type AccountCredentialInput = typeof AccountCredentialInput.Type;

export const MemoryPatch = Schema.Struct({
  pattern: Schema.optionalKey(Schema.NonEmptyString),
  rationale: Schema.optionalKey(Schema.String),
  pinned: Schema.optionalKey(Schema.Boolean),
  disabled: Schema.optionalKey(Schema.Boolean),
  archived: Schema.optionalKey(Schema.Boolean),
});
export type MemoryPatch = typeof MemoryPatch.Type;

export const SecretInput = Schema.Struct({ value: Schema.NonEmptyString });
export const SharedRuleModeInput = Schema.Struct({ path: Schema.String, mode: SharedRuleMode });
export type SharedRuleModeInput = typeof SharedRuleModeInput.Type;
