import { Schema } from "effect";

const RepoScope = {
  installationId: Schema.Number,
  repoId: Schema.Number,
  owner: Schema.String,
  repo: Schema.String,
};

const PullScope = { ...RepoScope, number: Schema.Int };

export const ReviewMode = Schema.Literals(["auto", "incremental", "full"]);
export type ReviewMode = typeof ReviewMode.Type;

export const CommentKind = Schema.Literals(["issue", "review"]);
export type CommentKind = typeof CommentKind.Type;

export const SyncInstallation = Schema.TaggedStruct("SyncInstallation", {
  installationId: Schema.Number,
});

export const IndexRepository = Schema.TaggedStruct("IndexRepository", {
  ...RepoScope,
  sha: Schema.String,
  changedPaths: Schema.optionalKey(Schema.Array(Schema.String)),
  removedPaths: Schema.optionalKey(Schema.Array(Schema.String)),
});

export const ReviewPullRequest = Schema.TaggedStruct("ReviewPullRequest", {
  ...PullScope,
  mode: ReviewMode,
  trigger: Schema.String,
  headSha: Schema.optionalKey(Schema.String),
  /** Null means this delivery posted no status comment. */
  statusKey: Schema.optionalKey(Schema.NullOr(Schema.String)),
  needsEligibilityCheck: Schema.optionalKey(Schema.Boolean),
  /** Check creation intents, including attempts reclaimed by another worker. */
  reviewChecks: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        externalId: Schema.String,
        headSha: Schema.String,
      }),
    ),
  ),
});

export const CleanupReview = Schema.TaggedStruct("CleanupReview", {
  ...PullScope,
  orphanedStatusKey: Schema.optionalKey(Schema.String),
  /** Set when a newer push cancelled the reviews; missing means the PR became ineligible. */
  reason: Schema.optionalKey(Schema.Literal("superseded")),
});

export const SummarizePullRequest = Schema.TaggedStruct("SummarizePullRequest", {
  ...PullScope,
  manual: Schema.Boolean,
});

export const AnswerQuestion = Schema.TaggedStruct("AnswerQuestion", {
  ...PullScope,
  commentId: Schema.Number,
  commentKind: CommentKind,
  question: Schema.String,
  author: Schema.String,
  followUp: Schema.optionalKey(Schema.Boolean),
});

export const ApplyReviewFix = Schema.TaggedStruct("ApplyReviewFix", {
  ...PullScope,
  commentId: Schema.Number,
  commentKind: CommentKind,
  instruction: Schema.String,
  author: Schema.String,
});

export const GenerateReleaseNotes = Schema.TaggedStruct("GenerateReleaseNotes", PullScope);

export const RunComplianceScan = Schema.TaggedStruct("RunComplianceScan", PullScope);

export const FixCi = Schema.TaggedStruct("FixCi", {
  ...PullScope,
  runId: Schema.Number,
  headSha: Schema.String,
  headBranch: Schema.String,
});

export const ExtractMemories = Schema.TaggedStruct("ExtractMemories", {
  ...PullScope,
  threadCommentIds: Schema.optionalKey(Schema.Array(Schema.Number)),
});

export const BundleDependencies = Schema.TaggedStruct("BundleDependencies", RepoScope);

export const SyncSharedRules = Schema.TaggedStruct("SyncSharedRules", {
  installationId: Schema.Number,
});

export const MaintainMemories = Schema.TaggedStruct("MaintainMemories", {
  installationId: Schema.Number,
});

export const SendDigest = Schema.TaggedStruct("SendDigest", {
  installationId: Schema.Number,
});

/** Reviews a pull request without posting anything to GitHub; results show in the dashboard. */
export const DryRunReview = Schema.TaggedStruct("DryRunReview", {
  ...PullScope,
  requestedBy: Schema.optionalKey(Schema.String),
});

/** Catches up on pull request events whose webhook deliveries never arrived. */
export const ReconcileOpenPulls = Schema.TaggedStruct("ReconcileOpenPulls", {
  installationId: Schema.Number,
});

export const Job = Schema.Union([
  SyncInstallation,
  IndexRepository,
  ReviewPullRequest,
  CleanupReview,
  SummarizePullRequest,
  AnswerQuestion,
  ApplyReviewFix,
  GenerateReleaseNotes,
  RunComplianceScan,
  FixCi,
  ExtractMemories,
  BundleDependencies,
  SyncSharedRules,
  MaintainMemories,
  SendDigest,
  DryRunReview,
  ReconcileOpenPulls,
]);
export type Job = typeof Job.Type;
export type JobTag = Job["_tag"];
export type JobOf<Tag extends JobTag> = Extract<Job, { readonly _tag: Tag }>;

export const decodeJob = Schema.decodeUnknownEffect(Job);
export const encodeJob = Schema.encodeEffect(Job);
