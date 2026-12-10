import {
  buildReviewContext,
  CodeGraph,
  emptyContext,
  extractEnclosingItems,
  filterContextForFiles,
  renderContext,
  type ReviewContext,
  sliceLines,
} from "@cucabot/code-graph";
import type { RepoConfig, ReviewSettings } from "@cucabot/config";
import { BRAND } from "@cucabot/contract";
import type { DbError } from "@cucabot/db";
import {
  type ChangedFile,
  changedLineRanges,
  type GitHubClient,
  type GitHubError,
  type PullRequest,
  renderNumberedDiff,
  type RepoCoordinates,
  toChangedFile,
} from "@cucabot/github";
import {
  emptyBundle,
  Guidelines,
  guidelineFooter,
  type InstructionFile,
  renderGuidelines,
  selectInstructionFiles,
  selectPatternRules,
  selectRepoGuidelines,
  selectSharedRules,
} from "@cucabot/guidelines";
import { diffUsage, type Llm, type LlmError, type LlmUsage, readLlmUsage } from "@cucabot/llm";
import { Memories, renderMemories } from "@cucabot/memory";
import { scanSecrets } from "@cucabot/security";
import { Cause, Clock, Context, Effect, Exit, Layer, Option, Predicate, Result } from "effect";
import { randomUUID } from "node:crypto";
import {
  findingFingerprint,
  FixedVerificationResult,
  matchesPriorFinding,
  type PreparedFinding,
  type PriorFindingSummary,
  type ReviewFinding,
  ReviewPassResult,
} from "./finding.ts";
import {
  addedText,
  applyReviewLimits,
  batchFiles,
  type OmittedFile,
  removedFiles,
  reviewableFiles,
} from "./plan.ts";
import { dedupe, passesThreshold, postProcess } from "./postprocess.ts";
import {
  FIXED_VERIFICATION_SYSTEM,
  type FixedVerificationCandidate,
  fixedVerificationPrompt,
  reviewPasses,
  reviewPrompt,
  systemPrompt,
  VERIFICATION_SYSTEM,
  verificationPrompt,
} from "./prompts.ts";
import {
  buildAgentPrompt,
  buildCheckRunOutput,
  draftComments,
  renderReviewBody,
} from "./render.ts";
import { type FindingRow, type PullRequestRow, ReviewStore } from "./ReviewStore.ts";
import { decideVerdict, reviewEvent, type Verdict } from "./verdict.ts";

export type ReviewMode = "auto" | "incremental" | "full";

export interface ReviewRequest {
  readonly installationId: number;
  readonly repoId: number;
  readonly coordinates: RepoCoordinates;
  readonly number: number;
  readonly mode: ReviewMode;
  /** Manual requests bypass label and user exclusions. */
  readonly manual: boolean;
  /** Expected PR head SHA from the triggering event; exits early if already superseded. */
  readonly expectedHeadSha?: string;
  readonly isCancelled?: Effect.Effect<boolean, DbError>;
  readonly withPublishLock?: <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, E | DbError>;
  readonly prepareCheck?: (headSha: string) => Effect.Effect<string, DbError>;
  /**
   * Runs right after the review's run is recorded, before a pending interrupt
   * can fire, so the caller knows not to record its usage again.
   */
  readonly onRecorded?: Effect.Effect<void>;
  readonly client: GitHubClient;
  readonly config: RepoConfig;
  readonly llm: Llm;
  readonly jiraKey?: string | null;
  readonly extraSections?: ReadonlyArray<string>;
  readonly publicUrl?: string;
}

export interface LocalReviewRequest {
  readonly installationId: number;
  readonly repoId?: number;
  readonly files: ReadonlyArray<ChangedFile>;
  readonly fileContents: ReadonlyMap<string, string>;
  /** Optional local instruction files (e.g. `REVIEW.md`) collected by the CLI. */
  readonly instructionFiles?: ReadonlyArray<InstructionFile>;
  /** Optional fallback reader (e.g. GitHub API) for non-changed definition/caller files. */
  readonly fallbackReadFile?: (path: string) => Effect.Effect<Option.Option<string>, GitHubError>;
  /** Extra ad-hoc guidelines (used by the Guideline Playground dry-run). */
  readonly extraGuidelines?: ReadonlyArray<{ readonly title: string; readonly content: string }>;
  readonly title: string;
  readonly description: string;
  readonly config: RepoConfig;
  readonly llm: Llm;
}

export interface LocalReviewOutcome {
  readonly verdict: Verdict;
  readonly reviewedFiles: number;
  readonly findings: ReadonlyArray<PreparedFinding>;
  readonly secrets: ReadonlyArray<{
    readonly path: string;
    readonly line: number;
    readonly title: string;
    readonly preview: string;
  }>;
  readonly guidelinesApplied: ReadonlyArray<string>;
  readonly memoriesApplied: ReadonlyArray<string>;
  readonly usage: LlmUsage;
  readonly model: string;
  readonly durationMillis: number;
  /** Files left out by the review limits. */
  readonly omittedFiles: ReadonlyArray<OmittedFile>;
}

export type ReviewOutcome =
  | { readonly _tag: "Skipped"; readonly reason: string }
  | { readonly _tag: "Cancelled"; readonly reason: string; readonly pull?: PullRequest }
  | {
      readonly _tag: "Superseded";
      readonly reason: string;
      readonly reviewedSha: string;
      readonly latestSha: string;
    }
  | {
      readonly _tag: "Reviewed";
      readonly reviewId: string;
      readonly verdict: Verdict;
      readonly findings: number;
      readonly incremental: boolean;
      readonly files: number;
    };

const BATCH_TOKENS = 24_000;
const PASS_CONCURRENCY = 3;
const MAX_REACTION_CHECKS = 30;
const VERIFY_EXCERPT_RADIUS = 25;
const FINDING_MARKER = new RegExp(`<!-- ${BRAND.commentMarker}:finding:([a-f0-9]+) -->`);

/** Pure: reasons an automatic review should not run. */
export const reviewAvailabilityReason = (
  pull: PullRequest,
  onDraft: boolean,
): Option.Option<string> => {
  if (pull.merged) return Option.some("pull request was merged");
  if (pull.state !== "open") return Option.some("pull request is not open");
  return pull.draft && !onDraft ? Option.some("draft pull requests are skipped") : Option.none();
};

export const exclusionReason = (
  pull: PullRequest,
  settings: ReviewSettings,
  manual: boolean,
): Option.Option<string> => {
  const unavailable = reviewAvailabilityReason(pull, settings.onDraft);
  if (Option.isSome(unavailable)) return unavailable;
  if (manual) {
    return Option.none();
  }
  const label = pull.labels.find((candidate) => settings.excludedLabels.includes(candidate.name));
  if (label !== undefined) {
    return Option.some(`excluded label "${label.name}"`);
  }
  return settings.excludedUsers.includes(pull.user.login)
    ? Option.some(`excluded user "${pull.user.login}"`)
    : Option.none();
};

interface Scope {
  readonly allFiles: ReadonlyArray<ChangedFile>;
  readonly files: ReadonlyArray<ChangedFile>;
  readonly incremental: boolean;
  /** Paths changed since the previous review (incremental reviews only). */
  readonly touchedSinceLastReview: ReadonlySet<string>;
  /** Paths explicitly removed since the previous review (incremental reviews only). */
  readonly removedSinceLastReview: ReadonlySet<string>;
  /** Diff patches per path from the incremental comparison, when available. */
  readonly incrementalPatches: ReadonlyMap<string, string>;
}

interface SharedPrompt {
  readonly title: string;
  readonly description: string;
  readonly reviewContext: ReviewContext;
  readonly guidelines: string;
  readonly memories: string;
  readonly removedFiles: ReadonlyArray<string>;
}

/** Changed files of a pull request, parsed into hunks. */
export const pullChangedFiles = (
  client: GitHubClient,
  coordinates: RepoCoordinates,
  number: number,
) =>
  client.listPullFiles(coordinates, number).pipe(Effect.map((files) => files.map(toChangedFile)));

/**
 * Chooses what to review: everything, or only files touched since the last
 * reviewed commit. A force-push (non-ancestor) falls back to a full review.
 */
const scopeFor = (
  request: ReviewRequest,
  pull: PullRequest,
  row: PullRequestRow,
): Effect.Effect<Result.Result<Scope, string>, GitHubError> =>
  Effect.gen(function* () {
    const all = yield* pullChangedFiles(request.client, request.coordinates, request.number);
    const full: Scope = {
      allFiles: all,
      files: all,
      incremental: false,
      touchedSinceLastReview: new Set(),
      removedSinceLastReview: new Set(),
      incrementalPatches: new Map(),
    };
    const last = row.lastReviewedSha;
    if (request.mode === "full" || last === null) {
      return Result.succeed(full);
    }
    if (last === pull.head.sha) {
      return request.manual ? Result.succeed(full) : Result.fail("head commit already reviewed");
    }
    const comparison = yield* request.client.compare(request.coordinates, last, pull.head.sha).pipe(
      Effect.catchIf(
        (error) => error.isNotFound,
        () => Effect.succeed(undefined),
      ),
    );
    if (comparison === undefined || comparison.status !== "ahead") {
      return Result.succeed(full);
    }
    const touched = new Set(comparison.files.map((file) => file.filename));
    const removedSinceLastReview = new Set(
      comparison.files.filter((file) => file.status === "removed").map((file) => file.filename),
    );
    const incrementalPatches = new Map(
      comparison.files.flatMap((file) =>
        file.patch === undefined ? [] : [[file.filename, file.patch] as const],
      ),
    );
    return Result.succeed({
      allFiles: all,
      files: all.filter((file) => touched.has(file.path)),
      incremental: true,
      touchedSinceLastReview: touched,
      removedSinceLastReview,
      incrementalPatches,
    });
  });

/** Runs every review pass over every batch (prefix-cache friendly); tolerates partial failures. */
const runPasses = (
  llm: Llm,
  sensitivity: ReviewSettings["sensitivity"],
  files: ReadonlyArray<ChangedFile>,
  shared: SharedPrompt,
) =>
  Effect.gen(function* () {
    const batches = batchFiles(files, BATCH_TOKENS);
    const passes = reviewPasses(sensitivity, files);
    const tasks = batches.flatMap((batch) => {
      const batchPaths = new Set(batch.map((file) => file.path));
      const scopedContext =
        batches.length === 1
          ? renderContext(shared.reviewContext)
          : renderContext(filterContextForFiles(shared.reviewContext, batchPaths));
      return passes.map((pass) =>
        llm
          .generateObject({
            name: `review_${pass.id}`,
            schema: ReviewPassResult,
            system: systemPrompt(pass),
            prompt: reviewPrompt({
              title: shared.title,
              description: shared.description,
              files: batch,
              context: scopedContext,
              guidelines: shared.guidelines,
              memories: shared.memories,
              removedFiles: shared.removedFiles,
              pass,
            }),
          })
          .pipe(Effect.map((result) => result.findings)),
      );
    });
    const results = yield* Effect.forEach(tasks, (task) => Effect.result(task), {
      concurrency: PASS_CONCURRENCY,
    });
    const successes = results.flatMap((result) =>
      Result.isSuccess(result) ? [result.success] : [],
    );
    const [firstFailure] = results.flatMap((result) =>
      Result.isFailure(result) ? [result.failure] : [],
    );
    if (successes.length === 0 && firstFailure !== undefined) {
      return yield* Effect.fail(firstFailure);
    }
    if (firstFailure !== undefined) {
      yield* Effect.logWarning(`Some review passes failed: ${firstFailure.message}`);
    }
    return successes.flat() satisfies ReadonlyArray<ReviewFinding>;
  });

const VERIFY_BATCH_SIZE = 12;
const MAX_VERIFY_SPAN = 60;

const chunkItems = <T>(items: ReadonlyArray<T>, size: number): ReadonlyArray<ReadonlyArray<T>> =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );

/**
 * Skeptical verification pass: checks candidate findings against actual source
 * file excerpts around each cited line to eliminate false positives, tighten
 * prose, and calibrate severity/blocker flags. Falls back cleanly on failure.
 */
const verifyCandidates = <E>(input: {
  readonly llm: Llm;
  readonly title: string;
  readonly candidates: ReadonlyArray<ReviewFinding>;
  readonly files: ReadonlyArray<ChangedFile>;
  readonly sensitivity: ReviewSettings["sensitivity"];
  readonly guidelines: string;
  readonly memories: string;
  readonly readFile: (path: string) => Effect.Effect<Option.Option<string>, E>;
}) =>
  Effect.gen(function* () {
    const filePaths = new Set(input.files.map((file) => file.path));
    const prelim = dedupe(
      input.candidates
        .filter((finding) => filePaths.has(finding.path))
        .filter((finding) => passesThreshold(finding, input.sensitivity)),
    );
    if (prelim.length === 0) {
      return prelim;
    }
    const excerptFiles = [...new Set(prelim.map((finding) => finding.path))];
    const contents = yield* Effect.forEach(
      excerptFiles,
      (path) =>
        input.readFile(path).pipe(
          Effect.map((content) => [path, Option.getOrUndefined(content)] as const),
          Effect.orElseSucceed(() => [path, undefined] as const),
        ),
      { concurrency: 4 },
    );
    const sourceByPath = new Map(contents);
    const enriched = prelim.map((finding) => {
      const source = sourceByPath.get(finding.path);
      const boundedEnd = Math.min(
        finding.line + MAX_VERIFY_SPAN,
        Math.max(finding.line, finding.endLine ?? finding.line),
      );
      const excerpt =
        source === undefined
          ? ""
          : sliceLines(
              source,
              Math.max(1, finding.line - VERIFY_EXCERPT_RADIUS),
              boundedEnd + VERIFY_EXCERPT_RADIUS,
            );
      return { finding, excerpt };
    });

    const batches = chunkItems(enriched, VERIFY_BATCH_SIZE);
    const verifiedBatches = yield* Effect.forEach(
      batches,
      (batch) =>
        input.llm
          .generateObject({
            name: "review_verify",
            schema: ReviewPassResult,
            system: VERIFICATION_SYSTEM,
            prompt: verificationPrompt({
              title: input.title,
              candidates: batch,
              guidelines: input.guidelines,
              memories: input.memories,
            }),
          })
          .pipe(
            Effect.map((result) => result.findings),
            Effect.catchTag("LlmError", (error) =>
              Effect.logWarning(
                `Verification pass failed, keeping candidates: ${error.message}`,
              ).pipe(Effect.as(batch.map((entry) => entry.finding))),
            ),
          ),
      { concurrency: PASS_CONCURRENCY },
    );
    return verifiedBatches.flat();
  });

const FIXED_EXCERPT_RADIUS = 35;

/**
 * Explicitly verifies whether previously open findings were actually fixed at the
 * new head commit. Fails safe to `[]` so unrelated edits or transient errors never
 * close still-valid GitHub review threads.
 */
const verifyResolvedFindings = <E>(input: {
  readonly llm: Llm;
  readonly title: string;
  readonly candidates: ReadonlyArray<FindingRow>;
  readonly allFiles: ReadonlyArray<ChangedFile>;
  readonly removedSinceLastReview: ReadonlySet<string>;
  readonly incrementalPatches: ReadonlyMap<string, string>;
  readonly readFile: (path: string) => Effect.Effect<Option.Option<string>, E>;
}): Effect.Effect<ReadonlyArray<FindingRow>> =>
  Effect.gen(function* () {
    if (input.candidates.length === 0) {
      return [];
    }
    type FileLookup =
      | { readonly _tag: "found"; readonly source: string }
      | { readonly _tag: "missing" }
      | { readonly _tag: "failed" };
    const fileByPath = new Map(input.allFiles.map((file) => [file.path, file] as const));
    const uniquePaths = [...new Set(input.candidates.map((item) => item.path))];
    const contents = yield* Effect.forEach(
      uniquePaths,
      (path) =>
        input.readFile(path).pipe(
          Effect.map((content): readonly [string, FileLookup] => [
            path,
            Option.match(content, {
              onNone: () => ({ _tag: "missing" }),
              onSome: (source) => ({ _tag: "found", source }),
            }),
          ]),
          Effect.orElseSucceed((): readonly [string, FileLookup] => [path, { _tag: "failed" }]),
        ),
      { concurrency: 4 },
    );
    const lookupByPath = new Map(contents);

    const verifiable: Array<FixedVerificationCandidate> = [];
    for (const item of input.candidates) {
      const file = fileByPath.get(item.path);
      const lookup = lookupByPath.get(item.path) ?? { _tag: "failed" };
      const removed = file?.status === "removed" || input.removedSinceLastReview.has(item.path);
      const source = lookup._tag === "found" ? lookup.source : undefined;
      const excerpt =
        source === undefined
          ? ""
          : item.line === null
            ? sliceLines(source, 1, FIXED_EXCERPT_RADIUS * 2)
            : sliceLines(
                source,
                Math.max(1, item.line - FIXED_EXCERPT_RADIUS),
                item.line + FIXED_EXCERPT_RADIUS,
              );
      const diff =
        input.incrementalPatches.get(item.path) ??
        (file === undefined ? "" : renderNumberedDiff(file));
      if (!removed && (lookup._tag === "failed" || (excerpt === "" && diff === ""))) {
        continue;
      }
      verifiable.push({
        fingerprint: item.fingerprint,
        path: item.path,
        line: item.line,
        category: item.category,
        title: item.title,
        body: item.body,
        removed,
        excerpt,
        diff: diff.slice(0, 4_000),
      });
    }
    if (verifiable.length === 0) {
      return [];
    }

    const batches = chunkItems(verifiable, VERIFY_BATCH_SIZE);
    const confirmedBatches = yield* Effect.forEach(
      batches,
      (batch) =>
        input.llm
          .generateObject({
            name: "review_verify_fixed",
            schema: FixedVerificationResult,
            system: FIXED_VERIFICATION_SYSTEM,
            prompt: fixedVerificationPrompt({
              title: input.title,
              candidates: batch,
            }),
          })
          .pipe(
            Effect.map((res) =>
              res.results.filter((entry) => entry.fixed).map((entry) => entry.fingerprint),
            ),
            Effect.catchTag("LlmError", (error) =>
              Effect.logWarning(
                `Fixed-finding verification failed, keeping threads open: ${error.message}`,
              ).pipe(Effect.as<ReadonlyArray<string>>([])),
            ),
          ),
      { concurrency: PASS_CONCURRENCY },
    );
    const confirmed = new Set(confirmedBatches.flat());
    return input.candidates.filter((item) => confirmed.has(item.fingerprint));
  });

const supersededReview = (reviewedSha: string, latestSha: string) =>
  ({
    _tag: "Superseded",
    reason: "superseded by newer commit",
    reviewedSha,
    latestSha,
  }) satisfies ReviewOutcome;

const cancelledReview: Extract<ReviewOutcome, { readonly _tag: "Cancelled" }> = {
  _tag: "Cancelled",
  reason: "pull request was closed or the job was cancelled",
};

const cancelledForPull = (pull: PullRequest, onDraft: boolean) =>
  reviewAvailabilityReason(pull, onDraft).pipe(
    Option.map((reason) => ({
      ...cancelledReview,
      reason,
      ...(pull.state !== "open" || pull.merged ? { pull } : {}),
    })),
  );

const withPublishLock = <A, E>(request: ReviewRequest, effect: Effect.Effect<A, E>) =>
  request.withPublishLock === undefined ? effect : request.withPublishLock(effect);

const checkReviewTarget = (request: ReviewRequest, expectedSha: string) =>
  Effect.gen(function* () {
    if (yield* request.isCancelled ?? Effect.succeed(false)) {
      return yield* Effect.fail(cancelledReview);
    }
    const latest = yield* request.client.getPull(request.coordinates, request.number);
    const cancelled = cancelledForPull(latest, request.config.reviews.onDraft);
    if (Option.isSome(cancelled)) return yield* Effect.fail(cancelled.value);
    if (latest.head.sha !== expectedSha) {
      return yield* Effect.fail(supersededReview(expectedSha, latest.head.sha));
    }
  });

/** Posts the review (retrying single-line anchors then body-only on 422) and maps comment ids. */
const postReview = (
  request: ReviewRequest,
  pull: PullRequest,
  body: string,
  prepared: ReadonlyArray<PreparedFinding>,
  verdict: Verdict,
) =>
  Effect.gen(function* () {
    const renderOptions = {
      codeSuggestions: request.config.reviews.codeSuggestions,
      reviewFixer: request.config.agents.reviewFixer,
    };
    const comments = draftComments(prepared, renderOptions);
    const singleLineComments = draftComments(
      prepared.map((finding) =>
        finding.endLine !== null &&
        finding.anchorLine !== undefined &&
        finding.endLine > finding.anchorLine
          ? { ...finding, endLine: null, suggestion: null }
          : finding,
      ),
      renderOptions,
    );
    const event = reviewEvent(verdict, request.config.reviews);
    const create = (mode: "full" | "single-line" | "body-only") =>
      withPublishLock(
        request,
        Effect.gen(function* () {
          yield* checkReviewTarget(request, pull.head.sha);
          const selectedComments =
            mode === "body-only" ? [] : mode === "single-line" ? singleLineComments : comments;
          return yield* request.client.createReview(request.coordinates, request.number, {
            commitId: pull.head.sha,
            body:
              mode === "body-only"
                ? `${body}\n\n${comments
                    .map((comment) => `---\n\`${comment.path}:${comment.line}\`\n\n${comment.body}`)
                    .join("\n\n")}`
                : body,
            event,
            comments: selectedComments,
          });
        }),
      );

    const hasMultiLine = comments.some((comment) => comment.startLine !== undefined);
    const reviewId = yield* create("full").pipe(
      Effect.catchIf(
        (error) => error._tag === "GitHubError" && error.status === 422 && comments.length > 0,
        () =>
          hasMultiLine
            ? create("single-line").pipe(
                Effect.catchIf(
                  (error) => error._tag === "GitHubError" && error.status === 422,
                  () => create("body-only"),
                ),
              )
            : create("body-only"),
      ),
    );
    const posted = yield* request.client
      .listReviewCommentsForReview(request.coordinates, request.number, reviewId)
      .pipe(Effect.orElseSucceed(() => []));
    const commentIds = new Map(
      posted.flatMap((comment) => {
        const match = FINDING_MARKER.exec(comment.body);
        return match?.[1] === undefined ? [] : [[match[1], comment.id] as const];
      }),
    );
    return prepared.map((finding) => ({
      finding,
      commentId: commentIds.get(finding.fingerprint) ?? null,
    }));
  });

/** Best-effort auto-resolution of GitHub review threads for findings confirmed fixed in this review. */
const resolveFixedThreads = (
  request: ReviewRequest,
  fixed: ReadonlyArray<FindingRow>,
  headSha: string,
) => {
  const shortSha = headSha.slice(0, 7);
  const withComments = fixed.filter(
    (finding): finding is FindingRow & { readonly commentId: number } => finding.commentId !== null,
  );
  if (withComments.length === 0) {
    return Effect.void;
  }
  return Effect.forEach(
    withComments,
    (finding) =>
      request.client
        .replyToReviewComment(
          request.coordinates,
          request.number,
          finding.commentId,
          `✅ Fixed in \`${shortSha}\`.`,
        )
        .pipe(Effect.ignore),
    { concurrency: 4, discard: true },
  ).pipe(
    Effect.andThen(
      request.client
        .resolveReviewThreadsByCommentIds(
          request.coordinates,
          request.number,
          withComments.map((finding) => finding.commentId),
        )
        .pipe(Effect.ignore),
    ),
  );
};

const startCheck = (
  request: ReviewRequest,
  pull: PullRequest,
  fileCount: number,
  externalId?: string,
) =>
  request.client
    .createCheckRun(
      request.coordinates,
      {
        name: BRAND.displayName,
        headSha: pull.head.sha,
        status: "in_progress",
        ...(externalId === undefined ? {} : { externalId }),
        title: "Review in progress",
        summary: `Reviewing ${fileCount} file${fileCount === 1 ? "" : "s"}...`,
      },
      { retry: false },
    )
    .pipe(Effect.option);

const publishCheck = (
  request: ReviewRequest,
  pull: PullRequest,
  verdict: Verdict,
  prepared: ReadonlyArray<PreparedFinding>,
  secrets: ReadonlyArray<{
    readonly path: string;
    readonly line: number;
    readonly ruleId: string;
    readonly title: string;
    readonly preview: string;
  }>,
  reviewedFiles: number,
  checkRunId: Option.Option<number>,
  detailsUrl?: string,
) => {
  const output = buildCheckRunOutput({
    verdict,
    findings: prepared,
    secrets,
    reviewedFiles,
    ...(detailsUrl === undefined ? {} : { detailsUrl }),
  });
  const input = {
    name: BRAND.displayName,
    headSha: pull.head.sha,
    status: "completed" as const,
    conclusion: verdict === "ready_to_merge" ? ("success" as const) : ("neutral" as const),
    ...(detailsUrl === undefined ? {} : { detailsUrl }),
    title: output.title,
    summary: output.summary,
    ...(output.text === "" ? {} : { text: output.text }),
    ...(output.annotations.length === 0 ? {} : { annotations: output.annotations }),
  };
  return (
    Option.isSome(checkRunId)
      ? request.client.updateCheckRun(request.coordinates, checkRunId.value, input)
      : request.client.createCheckRun(request.coordinates, input, { retry: false })
  ).pipe(Effect.ignore);
};

/** Pure: sanitized failure summary for GitHub Check Runs so internal errors never leak. */
export const sanitizedFailureSummary = (cause: Cause.Cause<unknown>): string => {
  if (Cause.hasInterruptsOnly(cause)) {
    return "The review was interrupted before completion.";
  }
  const error = Cause.squash(cause);
  const tag =
    Predicate.hasProperty(error, "_tag") && Predicate.isString(error._tag) ? error._tag : undefined;
  if (tag === "LlmError") {
    return "The review could not be completed due to an LLM provider error.";
  }
  if (tag === "GitHubError") {
    return "The review could not be completed due to a GitHub API error.";
  }
  return "The review could not be completed due to an internal error.";
};

const supersedeCheck = (
  request: ReviewRequest,
  pull: PullRequest,
  checkRunId: Option.Option<number>,
  latestSha: string,
) =>
  Option.isSome(checkRunId)
    ? request.client
        .updateCheckRun(request.coordinates, checkRunId.value, {
          name: BRAND.displayName,
          headSha: pull.head.sha,
          status: "completed",
          conclusion: "neutral",
          title: "Review superseded",
          summary: `A newer commit (\`${latestSha.slice(0, 7)}\`) was pushed while this review was in progress.`,
        })
        .pipe(Effect.ignore)
    : Effect.void;

const failCheck = (
  request: ReviewRequest,
  pull: PullRequest,
  checkRunId: Option.Option<number>,
  summary: string,
) =>
  Option.isSome(checkRunId)
    ? request.client
        .updateCheckRun(request.coordinates, checkRunId.value, {
          name: BRAND.displayName,
          headSha: pull.head.sha,
          status: "completed",
          conclusion: "neutral",
          title: "Review failed",
          summary,
        })
        .pipe(Effect.ignore)
    : Effect.void;

const cancelCheck = (
  request: ReviewRequest,
  pull: PullRequest,
  checkRunId: Option.Option<number>,
  reason = cancelledReview.reason,
) =>
  Option.isSome(checkRunId)
    ? request.client
        .updateCheckRun(request.coordinates, checkRunId.value, {
          name: BRAND.displayName,
          headSha: pull.head.sha,
          status: "completed",
          conclusion: "cancelled",
          title: "Review cancelled",
          summary: `Review stopped (${reason}).`,
        })
        .pipe(Effect.ignore)
    : Effect.void;

/** Comment ids of open findings that a human reacted to with 👎. */
const thumbsDownComments = (request: ReviewRequest, previous: ReadonlyArray<FindingRow>) =>
  Effect.forEach(
    previous
      .flatMap((finding) =>
        finding.status === "open" && finding.commentId !== null ? [finding.commentId] : [],
      )
      .slice(0, MAX_REACTION_CHECKS),
    (commentId) =>
      request.client.listReactions(request.coordinates, "review", commentId).pipe(
        Effect.map((reactions): ReadonlyArray<number> =>
          reactions.some((reaction) => reaction.content === "-1" && reaction.user?.type !== "Bot")
            ? [commentId]
            : [],
        ),
        Effect.orElseSucceed((): ReadonlyArray<number> => []),
      ),
    { concurrency: 4 },
  ).pipe(Effect.map((ids) => ids.flat()));

/** Builds lightweight file-header context even when the repository code graph is not indexed. */
const unindexedContextFor = <E>(
  files: ReadonlyArray<ChangedFile>,
  readFile: (path: string) => Effect.Effect<Option.Option<string>, E>,
): Effect.Effect<ReviewContext, E> =>
  Effect.forEach(
    files.filter((file) => file.hunks.length > 0).slice(0, 15),
    (file) =>
      readFile(file.path).pipe(
        Effect.map((content) =>
          Option.match(content, {
            onNone: () => [],
            onSome: (source) =>
              extractEnclosingItems(file.path, source, changedLineRanges(file), []),
          }),
        ),
      ),
    { concurrency: 4 },
  ).pipe(
    Effect.map((nested): ReviewContext => ({
      changedSymbols: [],
      items: nested.flat(),
      dependents: [],
      tests: [],
    })),
  );

export class Reviewer extends Context.Service<
  Reviewer,
  {
    review(request: ReviewRequest): Effect.Effect<ReviewOutcome, DbError | GitHubError | LlmError>;
    /** Reviews a local diff supplied by the CLI without posting to GitHub. */
    reviewLocalDiff(
      request: LocalReviewRequest,
    ): Effect.Effect<LocalReviewOutcome, DbError | LlmError>;
    /** Changed files of a PR, for agents that need the diff (summary, compliance, Q&A). */
    changedFiles(
      client: GitHubClient,
      coordinates: RepoCoordinates,
      number: number,
    ): Effect.Effect<ReadonlyArray<ChangedFile>, GitHubError>;
    /** Graph context for a set of changed files (empty when the repo is not indexed). */
    contextFor(
      repoId: number,
      files: ReadonlyArray<ChangedFile>,
      readFile: (path: string) => Effect.Effect<Option.Option<string>, GitHubError>,
      config: RepoConfig,
    ): Effect.Effect<string, DbError | GitHubError>;
    /** Structured graph context (including related tests & dependents) for summaries & reviews. */
    structuredContextFor?(
      repoId: number,
      files: ReadonlyArray<ChangedFile>,
      readFile: (path: string) => Effect.Effect<Option.Option<string>, GitHubError>,
      config: RepoConfig,
    ): Effect.Effect<ReviewContext, DbError | GitHubError>;
  }
>()("@cucabot/review/Reviewer") {
  static readonly layer = Layer.effect(
    Reviewer,
    Effect.gen(function* () {
      const graph = yield* CodeGraph;
      const guidelines = yield* Guidelines;
      const memories = yield* Memories;
      const store = yield* ReviewStore;

      const structuredContextFor = (
        repoId: number,
        files: ReadonlyArray<ChangedFile>,
        readFile: (path: string) => Effect.Effect<Option.Option<string>, GitHubError>,
        config: RepoConfig,
      ): Effect.Effect<ReviewContext, DbError | GitHubError> =>
        Effect.gen(function* () {
          if (!config.codeGraph.enabled || !(yield* graph.isIndexed(repoId))) {
            return yield* unindexedContextFor(files, readFile);
          }
          return yield* buildReviewContext({
            repoId,
            files,
            readFile,
            depth: config.codeGraph.depth,
            budgetTokens: config.codeGraph.contextTokens,
          }).pipe(Effect.provideService(CodeGraph, graph));
        });

      const contextFor = (
        repoId: number,
        files: ReadonlyArray<ChangedFile>,
        readFile: (path: string) => Effect.Effect<Option.Option<string>, GitHubError>,
        config: RepoConfig,
      ) => structuredContextFor(repoId, files, readFile, config).pipe(Effect.map(renderContext));

      const review = Effect.fn("Reviewer.review")(function* (request: ReviewRequest) {
        const startedAt = yield* Clock.currentTimeMillis;
        const usageBefore = readLlmUsage(request.llm);
        const key = { repoId: request.repoId, number: request.number };
        // A finding fixed in a later push is a positive signal for the memories it matches.
        const reinforceMemories = (fixed: ReadonlyArray<FindingRow>) =>
          memories.reinforce(request.installationId, request.repoId, fixed).pipe(Effect.ignore);
        const pull = yield* request.client.getPull(request.coordinates, request.number);
        const cancelled = cancelledForPull(pull, request.config.reviews.onDraft);
        if (Option.isSome(cancelled)) return cancelled.value;
        if (yield* request.isCancelled ?? Effect.succeed(false)) {
          return cancelledReview;
        }
        if (request.expectedHeadSha !== undefined && pull.head.sha !== request.expectedHeadSha) {
          return supersededReview(request.expectedHeadSha, pull.head.sha);
        }
        const row = yield* store.upsertPull(
          request.installationId,
          request.repoId,
          pull,
          request.jiraKey ?? null,
        );
        const markReviewed = Effect.gen(function* () {
          let previousSha = row.lastReviewedSha;
          while (!(yield* store.markReviewed(key, pull.head.sha, previousSha))) {
            const tracked = yield* store.getPull(key);
            const latest = yield* request.client.getPull(request.coordinates, request.number);
            if (Option.isNone(tracked) || latest.head.sha !== pull.head.sha) {
              yield* Effect.logInfo(
                "Review head moved or tracking row was removed before marking reviewed",
              );
              return;
            }
            previousSha = tracked.value.lastReviewedSha;
          }
        });
        const excluded = exclusionReason(pull, request.config.reviews, request.manual);
        if (Option.isSome(excluded)) {
          return { _tag: "Skipped", reason: excluded.value } satisfies ReviewOutcome;
        }
        const scope = yield* scopeFor(request, pull, row);
        if (Result.isFailure(scope)) {
          return { _tag: "Skipped", reason: scope.failure } satisfies ReviewOutcome;
        }
        const { files, omitted } = applyReviewLimits(
          reviewableFiles(scope.success.files, request.config.reviews),
          request.config.reviews,
        );
        const deletedPaths = removedFiles(scope.success.allFiles, request.config.reviews);
        const fileCache = new Map<string, Option.Option<string>>();
        const readFile = (path: string): Effect.Effect<Option.Option<string>, GitHubError> => {
          const cached = fileCache.get(path);
          if (cached !== undefined) {
            return Effect.succeed(cached);
          }
          return request.client
            .getFileContent(request.coordinates, path, pull.head.sha)
            .pipe(Effect.tap((content) => Effect.sync(() => fileCache.set(path, content))));
        };
        if (files.length === 0) {
          const target = yield* Effect.result(checkReviewTarget(request, pull.head.sha));
          if (Result.isFailure(target)) {
            if (target.failure._tag === "Cancelled" || target.failure._tag === "Superseded") {
              return target.failure;
            }
            return yield* target.failure;
          }
          const emptyFixedScope = scope.success.incremental
            ? scope.success.touchedSinceLastReview
            : new Set(deletedPaths);
          if (emptyFixedScope.size > 0) {
            const previous = yield* store.findingsFor(key);
            const thumbedDown = yield* thumbsDownComments(request, previous);
            yield* store.setStatusByComments(thumbedDown, "dismissed");
            const thumbedDownSet = new Set(thumbedDown);
            const fixedCandidates = previous.filter(
              (item) =>
                item.status === "open" &&
                (item.commentId === null || !thumbedDownSet.has(item.commentId)) &&
                emptyFixedScope.has(item.path),
            );
            if (fixedCandidates.length > 0) {
              const fixed = yield* verifyResolvedFindings({
                llm: request.llm,
                title: pull.title,
                candidates: fixedCandidates,
                allFiles: scope.success.allFiles,
                removedSinceLastReview: scope.success.removedSinceLastReview,
                incrementalPatches: scope.success.incrementalPatches,
                readFile,
              });
              if (fixed.length > 0) {
                const resolved = yield* Effect.result(
                  withPublishLock(
                    request,
                    checkReviewTarget(request, pull.head.sha).pipe(
                      Effect.andThen(store.markFixed(fixed.map((item) => item.id))),
                      Effect.tap((updated) => reinforceMemories(updated)),
                      Effect.flatMap((updated) =>
                        resolveFixedThreads(request, updated, pull.head.sha),
                      ),
                    ),
                  ),
                );
                if (Result.isFailure(resolved)) {
                  if (
                    resolved.failure._tag === "Cancelled" ||
                    resolved.failure._tag === "Superseded"
                  ) {
                    return resolved.failure;
                  }
                  return yield* resolved.failure;
                }
              }
            }
          }
          yield* markReviewed;
          return {
            _tag: "Skipped",
            reason:
              omitted.length === 0
                ? "no reviewable changes"
                : `all ${omitted.length} changed file(s) exceed the review limits`,
          } satisfies ReviewOutcome;
        }

        let checkRunId = Option.none<number>();
        let checkCompleted = false;

        const changedPaths = files.map((file) => file.path);
        const diffText = addedText(files);

        return yield* Effect.gen(function* () {
          const externalId = yield* (
            request.prepareCheck?.(pull.head.sha) ?? Effect.succeed(undefined)
          );
          // Capture the ID before allowing interruption so cancellation can finish the check.
          const starting = yield* Effect.result(
            withPublishLock(
              request,
              Effect.gen(function* () {
                yield* checkReviewTarget(request, pull.head.sha);
                yield* startCheck(request, pull, files.length, externalId).pipe(
                  Effect.tap((id) =>
                    Effect.sync(() => {
                      checkRunId = id;
                    }),
                  ),
                  Effect.uninterruptible,
                );
              }),
            ),
          );
          if (Result.isFailure(starting)) {
            if (starting.failure._tag === "Cancelled" || starting.failure._tag === "Superseded") {
              return starting.failure;
            }
            return yield* starting.failure;
          }
          const [bundle, learned, reviewContext] = yield* Effect.all(
            [
              guidelines
                .load({
                  client: request.client,
                  coordinates: request.coordinates,
                  baseRef: pull.base.ref,
                  installationId: request.installationId,
                  repoId: request.repoId,
                  config: request.config,
                  changedPaths,
                  diffText,
                })
                .pipe(
                  Effect.catchTag("GitHubError", (error) =>
                    Effect.logWarning(`Guidelines unavailable: ${error.message}`).pipe(
                      Effect.as(emptyBundle),
                    ),
                  ),
                ),
              memories.relevant(request.installationId, request.repoId, changedPaths, diffText, 10),
              structuredContextFor(request.repoId, files, readFile, request.config).pipe(
                Effect.catchTag("GitHubError", () => Effect.succeed(emptyContext)),
              ),
            ],
            { concurrency: "unbounded" },
          );

          const memoriesText = renderMemories(learned);
          const raw = yield* runPasses(request.llm, request.config.reviews.sensitivity, files, {
            title: pull.title,
            description: pull.body ?? "",
            reviewContext,
            guidelines: bundle.text,
            memories: memoriesText,
            removedFiles: deletedPaths,
          });

          const verified = yield* verifyCandidates({
            llm: request.llm,
            title: pull.title,
            candidates: raw,
            files,
            sensitivity: request.config.reviews.sensitivity,
            guidelines: bundle.text,
            memories: memoriesText,
            readFile,
          });

          // Fetch prior findings fresh after LLM passes so concurrent dismissals are not overwritten.
          const previous = yield* store.findingsFor(key);
          // 👎 reactions do not emit webhooks, so they are collected before each review.
          const thumbedDown = yield* thumbsDownComments(request, previous);
          yield* store.setStatusByComments(thumbedDown, "dismissed");
          const dismissed = yield* store.dismissedFingerprints(request.repoId);
          const priorSummaries: ReadonlyArray<PriorFindingSummary> = previous.map((item) => ({
            fingerprint: item.fingerprint,
            path: item.path,
            line: item.line,
            category: item.category,
            title: item.title,
          }));
          const prepared = postProcess({
            findings: verified,
            files,
            settings: request.config.reviews,
            dismissed,
            previouslyRaised: new Set(previous.map((item) => item.fingerprint)),
            priorFindings: priorSummaries,
          });
          const secrets = request.config.agents.securityScan ? scanSecrets(files) : [];
          const verdict = secrets.length > 0 ? "needs_changes" : decideVerdict(prepared);
          const reviewedPathSet = new Set([...changedPaths, ...deletedPaths]);
          const fixedCheckScope = scope.success.incremental
            ? scope.success.touchedSinceLastReview
            : reviewedPathSet;
          const thumbedDownSet = new Set(thumbedDown);
          const fixedCandidates = previous.filter(
            (item) =>
              item.status === "open" &&
              (item.commentId === null || !thumbedDownSet.has(item.commentId)) &&
              fixedCheckScope.has(item.path) &&
              !prepared.some((current) =>
                matchesPriorFinding(
                  current,
                  {
                    fingerprint: item.fingerprint,
                    path: item.path,
                    line: item.line,
                    category: item.category,
                    title: item.title,
                  },
                  current.fingerprint,
                ),
              ),
          );
          const fixed = yield* verifyResolvedFindings({
            llm: request.llm,
            title: pull.title,
            candidates: fixedCandidates,
            allFiles: scope.success.allFiles,
            removedSinceLastReview: scope.success.removedSinceLastReview,
            incrementalPatches: scope.success.incrementalPatches,
            readFile,
          });
          const reviewId = randomUUID();
          const detailsUrl =
            request.publicUrl === undefined
              ? undefined
              : `${request.publicUrl.replace(/\/+$/, "")}/${request.installationId}/reviews/${reviewId}`;
          const repoUrl = `https://github.com/${request.coordinates.owner}/${request.coordinates.repo}`;
          const completedAt = yield* Clock.currentTimeMillis;
          const body = renderReviewBody({
            verdict,
            findings: prepared,
            secrets,
            reviewedFiles: files.length,
            incremental: scope.success.incremental,
            guidelineFooter: bundle.footer,
            extraSections: request.extraSections ?? [],
            model: request.llm.model,
            headSha: pull.head.sha,
            repoUrl,
            durationMillis: completedAt - startedAt,
            resolvedTitles: fixed.map((item) => item.title),
            omittedFiles: omitted,
            ...(detailsUrl === undefined ? {} : { detailsUrl }),
          });

          // Once GitHub has the review, finish saving and recording it even if a
          // newer push or a close cancels the job meanwhile. An interruption here
          // would leave its findings unsaved, and the next review would repost them.
          return yield* Effect.uninterruptible(
            Effect.gen(function* () {
              const published = yield* Effect.result(
                postReview(request, pull, body, prepared, verdict),
              );
              if (Result.isFailure(published)) {
                const outcome = published.failure;
                if (outcome._tag === "GitHubError" || outcome._tag === "DbError") {
                  return yield* outcome;
                }
                yield* (
                  outcome._tag === "Cancelled"
                    ? cancelCheck(request, pull, checkRunId, outcome.reason)
                    : supersedeCheck(request, pull, checkRunId, outcome.latestSha)
                ).pipe(Effect.uninterruptible);
                checkCompleted = true;
                return outcome;
              }

              const saved = published.success;
              const fresh = saved.filter(({ finding }) => finding.placement !== "suppressed");
              yield* store.saveFindings(key, pull.head.sha, fresh);

              const updated = yield* store.markFixed(fixed.map((item) => item.id));
              yield* reinforceMemories(updated);
              const completion = yield* Effect.result(
                withPublishLock(
                  request,
                  checkReviewTarget(request, pull.head.sha).pipe(
                    Effect.andThen(resolveFixedThreads(request, updated, pull.head.sha)),
                    Effect.andThen(
                      Option.isNone(checkRunId) ||
                        updated.some((finding) => finding.commentId !== null)
                        ? checkReviewTarget(request, pull.head.sha)
                        : Effect.void,
                    ),
                    Effect.andThen(
                      publishCheck(
                        request,
                        pull,
                        verdict,
                        prepared,
                        secrets,
                        files.length,
                        checkRunId,
                        detailsUrl,
                      ),
                    ),
                  ),
                ),
              );
              if (Result.isFailure(completion)) {
                if (completion.failure._tag === "Cancelled") {
                  // The review is already posted, so it is still recorded below.
                  yield* cancelCheck(request, pull, checkRunId, completion.failure.reason);
                } else if (completion.failure._tag === "Superseded") {
                  yield* supersedeCheck(request, pull, checkRunId, completion.failure.latestSha);
                } else {
                  yield* failCheck(
                    request,
                    pull,
                    checkRunId,
                    "The final check update could not be verified.",
                  );
                }
              }
              checkCompleted = true;
              yield* markReviewed;

              const finishedAt = yield* Clock.currentTimeMillis;
              const usage = diffUsage(usageBefore, readLlmUsage(request.llm));
              const commentByFingerprint = new Map(
                saved
                  .filter((entry) => entry.commentId !== null)
                  .map((entry) => [entry.finding.fingerprint, entry.commentId]),
              );
              yield* store.recordRun({
                id: reviewId,
                installationId: request.installationId,
                repoId: request.repoId,
                prNumber: request.number,
                kind: "review",
                status: "succeeded",
                model: request.llm.model,
                summary: `${verdict}: ${prepared.length} finding(s)`,
                details: {
                  source: "pr",
                  title: pull.title,
                  author: pull.user.login,
                  headSha: pull.head.sha,
                  headRef: pull.head.ref,
                  baseRef: pull.base.ref,
                  verdict,
                  incremental: scope.success.incremental,
                  sensitivity: request.config.reviews.sensitivity,
                  reviewedFiles: files.length,
                  filePaths: files.map((file) => file.path),
                  omittedFiles: omitted,
                  additions: files.reduce((sum, file) => sum + file.additions, 0),
                  deletions: files.reduce((sum, file) => sum + file.deletions, 0),
                  fixed: updated.length,
                  resolvedTitles: updated.map((item) => item.title),
                  guidelinesApplied: bundle.footer,
                  memoriesApplied: learned.map(
                    (memory) =>
                      `[${memory.category}${memory.repoId === null ? ", org norm" : ""}] ${memory.pattern}`,
                  ),
                  contextSummary: {
                    changedSymbols: reviewContext.changedSymbols.length,
                    relatedItems: reviewContext.items.length,
                    dependents: reviewContext.dependents.length,
                    tests: reviewContext.tests.length,
                  },
                  usage,
                  secrets: secrets.map((secret) => ({
                    path: secret.path,
                    line: secret.line,
                    title: secret.title,
                    preview: secret.preview,
                  })),
                  findings: prepared.map((item) => ({
                    fingerprint: item.fingerprint,
                    path: item.path,
                    line: item.line,
                    endLine: item.endLine,
                    severity: item.severity,
                    category: item.category,
                    blocker: item.blocker,
                    confidence: item.confidence,
                    title: item.title,
                    explanation: item.explanation,
                    impact: item.impact,
                    suggestion: item.suggestion,
                    diffSnippet: item.diffSnippet ?? null,
                    agentPrompt: buildAgentPrompt(item),
                    placement: item.placement,
                    commentId: commentByFingerprint.get(item.fingerprint) ?? null,
                  })),
                },
                durationMillis: finishedAt - startedAt,
              });
              yield* request.onRecorded ?? Effect.void;
              return {
                _tag: "Reviewed",
                reviewId,
                verdict,
                findings: prepared.length,
                incremental: scope.success.incremental,
                files: files.length,
              } satisfies ReviewOutcome;
            }),
          );
        }).pipe(
          Effect.onExit((exit) =>
            !checkCompleted && Exit.isFailure(exit)
              ? (request.isCancelled ?? Effect.succeed(false)).pipe(
                  Effect.orElseSucceed(() => false),
                  Effect.flatMap((merged) =>
                    merged
                      ? cancelCheck(request, pull, checkRunId)
                      : failCheck(request, pull, checkRunId, sanitizedFailureSummary(exit.cause)),
                  ),
                )
              : Effect.void,
          ),
        );
      });

      const reviewLocalDiff = Effect.fn("Reviewer.reviewLocalDiff")(function* (
        request: LocalReviewRequest,
      ) {
        const startedAt = yield* Clock.currentTimeMillis;
        const usageBefore = readLlmUsage(request.llm);
        const { files, omitted } = applyReviewLimits(
          reviewableFiles(request.files, request.config.reviews),
          request.config.reviews,
        );
        if (files.length === 0) {
          const finishedAt = yield* Clock.currentTimeMillis;
          return {
            verdict: "ready_to_merge",
            reviewedFiles: 0,
            findings: [],
            secrets: [],
            guidelinesApplied: [],
            memoriesApplied: [],
            usage: diffUsage(usageBefore, readLlmUsage(request.llm)),
            model: request.llm.model,
            durationMillis: finishedAt - startedAt,
            omittedFiles: omitted,
          } satisfies LocalReviewOutcome;
        }
        const changedPaths = files.map((file) => file.path);
        const deletedPaths = removedFiles(request.files, request.config.reviews);
        const diffText = addedText(files);
        const fallbackCache = new Map<string, Option.Option<string>>();
        const readFile = (path: string): Effect.Effect<Option.Option<string>, GitHubError> =>
          Effect.suspend(() => {
            const local = request.fileContents.get(path);
            if (local !== undefined) {
              return Effect.succeed(Option.some(local));
            }
            const cached = fallbackCache.get(path);
            if (cached !== undefined) {
              return Effect.succeed(cached);
            }
            return request.fallbackReadFile !== undefined
              ? request
                  .fallbackReadFile(path)
                  .pipe(
                    Effect.tap((content) => Effect.sync(() => fallbackCache.set(path, content))),
                  )
              : Effect.succeed(Option.none());
          });
        const [shared, custom, learned, reviewContext, dismissed] = yield* Effect.all([
          guidelines.listSharedRules(request.installationId),
          guidelines.listRepoGuidelines(request.installationId, request.repoId),
          request.repoId === undefined
            ? Effect.succeed([])
            : memories.relevant(request.installationId, request.repoId, changedPaths, diffText, 10),
          request.repoId === undefined
            ? unindexedContextFor(files, readFile).pipe(
                Effect.catchTag("GitHubError", () => Effect.succeed(emptyContext)),
              )
            : structuredContextFor(request.repoId, files, readFile, request.config).pipe(
                Effect.catchTag("GitHubError", () => Effect.succeed(emptyContext)),
              ),
          request.repoId === undefined
            ? Effect.succeed(new Set<string>())
            : store.dismissedFingerprints(request.repoId),
        ]);
        const applied = [
          ...selectSharedRules(shared, changedPaths, diffText),
          ...selectRepoGuidelines(changedPaths, custom),
          ...selectInstructionFiles(changedPaths, request.instructionFiles ?? []),
          ...selectPatternRules(changedPaths, request.config.guidelines.patterns),
          ...(request.extraGuidelines ?? []).map((extra) => ({
            label: "Test guideline",
            title: extra.title,
            content: extra.content,
            priority: 200,
          })),
        ];
        const guidelinesText = renderGuidelines(applied);
        const memoriesText = renderMemories(learned);
        const raw = yield* runPasses(request.llm, request.config.reviews.sensitivity, files, {
          title: request.title,
          description: request.description,
          reviewContext,
          guidelines: guidelinesText,
          memories: memoriesText,
          removedFiles: deletedPaths,
        });
        const verified = yield* verifyCandidates({
          llm: request.llm,
          title: request.title,
          candidates: raw,
          files,
          sensitivity: request.config.reviews.sensitivity,
          guidelines: guidelinesText,
          memories: memoriesText,
          readFile,
        });
        const prepared = postProcess({
          findings: verified,
          files,
          settings: request.config.reviews,
          dismissed,
          previouslyRaised: new Set(),
        });
        const secrets = request.config.agents.securityScan ? scanSecrets(files) : [];
        const verdict = secrets.length > 0 ? "needs_changes" : decideVerdict(prepared);
        const finishedAt = yield* Clock.currentTimeMillis;
        return {
          verdict,
          reviewedFiles: files.length,
          findings: prepared.filter((item) => item.placement !== "suppressed"),
          secrets: secrets.map((secret) => ({
            path: secret.path,
            line: secret.line,
            title: secret.title,
            preview: secret.preview,
          })),
          guidelinesApplied: guidelineFooter(applied),
          memoriesApplied: learned.map(
            (memory) =>
              `[${memory.category}${memory.repoId === null ? ", org norm" : ""}] ${memory.pattern}`,
          ),
          usage: diffUsage(usageBefore, readLlmUsage(request.llm)),
          model: request.llm.model,
          durationMillis: finishedAt - startedAt,
          omittedFiles: omitted,
        } satisfies LocalReviewOutcome;
      });

      return Reviewer.of({
        review,
        reviewLocalDiff,
        changedFiles: pullChangedFiles,
        contextFor,
        structuredContextFor,
      });
    }),
  );
}

export { findingFingerprint };
