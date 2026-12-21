import { Effect, Predicate, Schema } from "effect";
import { BRAND } from "./brand.ts";

const withDefault =
  <S extends Schema.Top>(value: S["Encoded"]) =>
  (self: S) =>
    self.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

const Strings = Schema.Array(Schema.String);

/** A non-negative limit; `0` disables it. */
const Limit = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const Sensitivity = Schema.Literals(["low", "medium", "high"]);
export type Sensitivity = typeof Sensitivity.Type;

export const SummaryLevel = Schema.Literals(["basic", "detailed"]);
export type SummaryLevel = typeof SummaryLevel.Type;

/** How strongly a finding is backed by the code, strongest first. */
export const EVIDENCE_LEVELS = [
  "reproduced",
  "traced",
  "likely",
  "possible",
  "speculative",
] as const;
export const Evidence = Schema.Literals(EVIDENCE_LEVELS);
export type Evidence = typeof Evidence.Type;

export const BlockingEvidence = Schema.Literals(["reproduced", "traced", "likely"]);
export type BlockingEvidence = typeof BlockingEvidence.Type;

export const RiskLevel = Schema.Literals(["low", "medium", "high"]);
export type RiskLevel = typeof RiskLevel.Type;

export const FindingSeverity = Schema.Literals(["critical", "high", "medium", "low", "info"]);
export type FindingSeverity = typeof FindingSeverity.Type;

export const PatternInstruction = Schema.Struct({
  pattern: Schema.String,
  instructions: Schema.String,
});
export type PatternInstruction = typeof PatternInstruction.Type;

export const ReviewSettings = Schema.Struct({
  auto: Schema.Boolean.pipe(withDefault(true)),
  onPush: Schema.Boolean.pipe(withDefault(false)),
  onDraft: Schema.Boolean.pipe(withDefault(false)),
  afterWorkflow: Schema.Boolean.pipe(withDefault(false)),
  allowApprove: Schema.Boolean.pipe(withDefault(false)),
  requestChanges: Schema.Boolean.pipe(withDefault(false)),
  codeSuggestions: Schema.Boolean.pipe(withDefault(true)),
  outsideDiffComments: Schema.Boolean.pipe(withDefault(false)),
  suppressRepeated: Schema.Boolean.pipe(withDefault(true)),
  replyToThreads: Schema.Boolean.pipe(withDefault(false)),
  sensitivity: Sensitivity.pipe(withDefault<typeof Sensitivity>("medium")),
  skipFiles: Strings.pipe(withDefault<typeof Strings>([])),
  excludedLabels: Strings.pipe(withDefault<typeof Strings>([])),
  excludedUsers: Strings.pipe(withDefault<typeof Strings>([])),
  /** Finding categories never posted (blockers still are), e.g. after calibration shows they're noise. */
  mutedCategories: Strings.pipe(withDefault<typeof Strings>([])),
  /** Most files reviewed per pass; the rest are listed as not reviewed. `0` = no limit. */
  maxFiles: Limit.pipe(withDefault(150)),
  /** Files with more changed lines than this are skipped (usually generated). `0` = no limit. */
  maxFileLines: Limit.pipe(withDefault(2_000)),
  /** Total changed lines reviewed per pass; files past the budget are skipped. `0` = no limit. */
  maxTotalLines: Limit.pipe(withDefault(15_000)),
  /** Most inline comments posted; the rest are listed in the review body. `0` = no limit. */
  maxComments: Limit.pipe(withDefault(10)),
  /**
   * Weakest evidence a finding needs to block a merge. Weaker blockers are posted as
   * regular findings. `reproduced` > `traced` > `likely`.
   */
  blockingEvidence: BlockingEvidence.pipe(withDefault<typeof BlockingEvidence>("traced")),
});
export type ReviewSettings = typeof ReviewSettings.Type;

export const SummarySettings = Schema.Struct({
  auto: Schema.Boolean.pipe(withDefault(true)),
  level: SummaryLevel.pipe(withDefault<typeof SummaryLevel>("basic")),
});

const Patterns = Schema.Array(PatternInstruction);

export const GuidelineSettings = Schema.Struct({
  files: Strings.pipe(withDefault<typeof Strings>([])),
  autoDetect: Strings.pipe(withDefault<typeof Strings>(["**/REVIEW.md"])),
  patterns: Patterns.pipe(withDefault<typeof Patterns>([])),
  /**
   * Also read instruction files written for other AI tools (`AGENTS.md`, `CLAUDE.md`,
   * `GEMINI.md`, `.cursorrules`, Cursor/Claude rules, Copilot instructions).
   */
  agentInstructions: Schema.Boolean.pipe(withDefault(true)),
});

export const ModelSettings = Schema.Struct({
  review: Schema.optionalKey(Schema.String),
  fast: Schema.optionalKey(Schema.String),
});

export const AgentSettings = Schema.Struct({
  ciFixer: Schema.Boolean.pipe(withDefault(false)),
  reviewFixer: Schema.Boolean.pipe(withDefault(true)),
  dependencyBundler: Schema.Boolean.pipe(withDefault(false)),
  securityScan: Schema.Boolean.pipe(withDefault(true)),
  maxCiFixAttempts: Schema.Int.pipe(withDefault(2)),
});

export const CodeGraphSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(withDefault(true)),
  depth: Schema.Int.pipe(withDefault(2)),
  contextTokens: Schema.Int.pipe(withDefault(12_000)),
  maxFileBytes: Schema.Int.pipe(withDefault(400_000)),
});

export const IntegrationSettings = Schema.Struct({
  jiraValidation: Schema.Boolean.pipe(withDefault(false)),
  slackDigest: Schema.Boolean.pipe(withDefault(false)),
  clickupValidation: Schema.Boolean.pipe(withDefault(false)),
  notionSync: Schema.Boolean.pipe(withDefault(false)),
});

/** Paths auto-approval never touches unless a person reviews them. */
export const DEFAULT_NEVER_APPROVE_PATHS = [
  "**/auth/**",
  "**/*auth*.*",
  "**/security/**",
  "**/billing/**",
  "**/payments/**",
  "**/migrations/**",
  "**/*.sql",
  ".github/workflows/**",
  "**/Dockerfile",
  "**/*.tf",
] as const;

export const ApprovalMode = Schema.Literals(["off", "shadow", "on"]);
export type ApprovalMode = typeof ApprovalMode.Type;

/**
 * Policy-driven approvals. `shadow` records what the policy would do without approving;
 * `on` approves pull requests that pass it. Leaves `reviews.allowApprove` alone when `off`.
 */
export const ApprovalSettings = Schema.Struct({
  mode: ApprovalMode.pipe(withDefault<typeof ApprovalMode>("off")),
  /** Highest merge risk that can still be approved automatically. */
  maxRisk: RiskLevel.pipe(withDefault<typeof RiskLevel>("low")),
  /** Any open finding at or above this severity prevents approval. */
  minBlockingSeverity: FindingSeverity.pipe(withDefault<typeof FindingSeverity>("medium")),
  neverApprovePaths: Strings.pipe(withDefault<typeof Strings>([...DEFAULT_NEVER_APPROVE_PATHS])),
  /** Authors whose PRs are never approved (globs, e.g. `*[bot]`). */
  neverApproveAuthors: Strings.pipe(withDefault<typeof Strings>(["*[bot]"])),
  /** Most changed lines an auto-approved PR may have. `0` = no limit. */
  maxChangedLines: Limit.pipe(withDefault(400)),
});
export type ApprovalSettings = typeof ApprovalSettings.Type;

export const ReviewerRouting = Schema.Literals(["off", "suggest", "assign"]);
export type ReviewerRouting = typeof ReviewerRouting.Type;

/** Labels, reviewer routing, and nudges. */
export const RoutingSettings = Schema.Struct({
  /** Add `size/*` and `risk/*` labels to reviewed pull requests. */
  labels: Schema.Boolean.pipe(withDefault(false)),
  /** Suggest (comment) or request reviewers who know the changed code. */
  reviewers: ReviewerRouting.pipe(withDefault<typeof ReviewerRouting>("off")),
  maxReviewers: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).pipe(withDefault(2)),
  /** Suggest splitting large PRs into smaller ones on their first review. */
  splitNudge: Schema.Boolean.pipe(withDefault(true)),
  /** Suggest splitting PRs with more changed lines than this. `0` = off. */
  splitNudgeLines: Limit.pipe(withDefault(1_000)),
});
export type RoutingSettings = typeof RoutingSettings.Type;

export const VulnerabilitySeverity = Schema.Literals(["critical", "high", "medium", "low"]);
export type VulnerabilitySeverity = typeof VulnerabilitySeverity.Type;

/** Dependency, supply-chain, license, and infrastructure-as-code checks. */
export const SecuritySettings = Schema.Struct({
  /** Look up added or upgraded dependencies in OSV (vulnerabilities and known malware). */
  dependencies: Schema.Boolean.pipe(withDefault(true)),
  /** Flag install scripts and likely typosquats in newly added packages. */
  supplyChain: Schema.Boolean.pipe(withDefault(true)),
  /** Rule-based checks for Dockerfiles, Kubernetes, Terraform, and GitHub Actions. */
  iac: Schema.Boolean.pipe(withDefault(true)),
  /** Vulnerabilities at or above this severity block the merge. */
  blockOn: VulnerabilitySeverity.pipe(withDefault<typeof VulnerabilitySeverity>("critical")),
  /** SPDX ids (or prefixes) that block the merge when a new direct dependency uses them. */
  licenseDeny: Strings.pipe(withDefault<typeof Strings>(["AGPL", "SSPL", "BUSL"])),
  /** When set, only these SPDX ids (or prefixes) are allowed for new direct dependencies. */
  licenseAllow: Strings.pipe(withDefault<typeof Strings>([])),
});
export type SecuritySettings = typeof SecuritySettings.Type;

/** Extra context gathered before a review from MCP servers and web search. */
export const ResearchSettings = Schema.Struct({
  /** Call allowed tools on the MCP servers configured on the Integrations page. */
  mcp: Schema.Boolean.pipe(withDefault(false)),
  /** Search the web (provider configured on the Integrations page). */
  webSearch: Schema.Boolean.pipe(withDefault(false)),
  /** Most tool calls per review. */
  maxCalls: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(10)).pipe(
    withDefault(4),
  ),
});
export type ResearchSettings = typeof ResearchSettings.Type;

/** How learned review memory is governed. */
export const MemorySettings = Schema.Struct({
  /** New learned rules wait in a queue until an admin approves them. */
  requireApproval: Schema.Boolean.pipe(withDefault(false)),
  /** Observations a lesson from a CODEOWNERS owner counts as. */
  codeOwnerWeight: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(5),
  ).pipe(withDefault(2)),
  /** Learn rules from issues human reviewers caught that the bot missed. */
  learnFromMissed: Schema.Boolean.pipe(withDefault(true)),
});
export type MemorySettings = typeof MemorySettings.Type;

export const RepoConfig = Schema.Struct({
  reviews: ReviewSettings.pipe(withDefault({})),
  summary: SummarySettings.pipe(withDefault({})),
  guidelines: GuidelineSettings.pipe(withDefault({})),
  models: ModelSettings.pipe(withDefault({})),
  agents: AgentSettings.pipe(withDefault({})),
  codeGraph: CodeGraphSettings.pipe(withDefault({})),
  integrations: IntegrationSettings.pipe(withDefault({})),
  approval: ApprovalSettings.pipe(withDefault({})),
  routing: RoutingSettings.pipe(withDefault({})),
  security: SecuritySettings.pipe(withDefault({})),
  research: ResearchSettings.pipe(withDefault({})),
  memory: MemorySettings.pipe(withDefault({})),
});
export type RepoConfig = typeof RepoConfig.Type;

export class InvalidRepoConfigError extends Schema.TaggedError<InvalidRepoConfigError>()(
  "InvalidRepoConfigError",
  { message: Schema.String },
) {}

/** Deep merges JSON-like layers; later layers win, arrays are replaced. */
export const mergeLayers = (layers: ReadonlyArray<unknown>): unknown =>
  layers.reduce<unknown>((acc, layer) => mergeTwo(acc, layer), {});

const isPlainObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  Predicate.isObject(value) && !Array.isArray(value);

const mergeTwo = (left: unknown, right: unknown): unknown => {
  if (right === undefined) {
    return left;
  }
  if (!isPlainObject(left) || !isPlainObject(right)) {
    return right;
  }
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return Object.fromEntries([...keys].map((key) => [key, mergeTwo(left[key], right[key])]));
};

const decodeRepoConfig = Schema.decodeUnknownEffect(RepoConfig);

/** Resolves defaults ← org settings ← repository `.cucabot.json` into a full config. */
export const resolveRepoConfig = (layers: ReadonlyArray<unknown>) =>
  decodeRepoConfig(mergeLayers(layers)).pipe(
    Effect.mapError((error) => new InvalidRepoConfigError({ message: error.message })),
  );

export const defaultRepoConfig: RepoConfig = Schema.decodeUnknownSync(RepoConfig)({});

export const REPO_CONFIG_PATH = BRAND.repoConfigFile;
