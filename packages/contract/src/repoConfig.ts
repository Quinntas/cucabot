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

export const RepoConfig = Schema.Struct({
  reviews: ReviewSettings.pipe(withDefault({})),
  summary: SummarySettings.pipe(withDefault({})),
  guidelines: GuidelineSettings.pipe(withDefault({})),
  models: ModelSettings.pipe(withDefault({})),
  agents: AgentSettings.pipe(withDefault({})),
  codeGraph: CodeGraphSettings.pipe(withDefault({})),
  integrations: IntegrationSettings.pipe(withDefault({})),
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
