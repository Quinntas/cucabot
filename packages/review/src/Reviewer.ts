import { buildReviewContext, CodeGraph, emptyContext, renderContext } from "@cucabot/code-graph";
import type { RepoConfig, ReviewSettings } from "@cucabot/config";
import { BRAND } from "@cucabot/contract";
import type { DbError } from "@cucabot/db";
import {
  type ChangedFile,
  type GitHubClient,
  type GitHubError,
  type PullRequest,
  type RepoCoordinates,
  toChangedFile,
} from "@cucabot/github";
import {
  emptyBundle,
  Guidelines,
  guidelineFooter,
  renderGuidelines,
  selectPatternRules,
  selectRepoGuidelines,
  selectSharedRules,
} from "@cucabot/guidelines";
import type { Llm, LlmError } from "@cucabot/llm";
import { Memories, renderMemories } from "@cucabot/memory";
import { scanSecrets } from "@cucabot/security";
import { Cause, Clock, Context, Effect, Exit, Layer, Option, Predicate, Result } from "effect";
import { randomUUID } from "node:crypto";
import { type PreparedFinding, type ReviewFinding, ReviewPassResult } from "./finding.ts";
import {
  addedText,
  applyReviewLimits,
  batchFiles,
  type OmittedFile,
  reviewableFiles,
} from "./plan.ts";
import { postProcess } from "./postprocess.ts";
import { reviewPasses, reviewPrompt, systemPrompt } from "./prompts.ts";
import { draftComments, renderReviewBody } from "./render.ts";
import { type FindingRow, type PullRequestRow, ReviewStore } from "./ReviewStore.ts";
import { decideVerdict, reviewEvent, type Verdict } from "./verdict.ts";

export type ReviewMode = "auto" | "incremental" | "full";

export interface ReviewRequest {
  readonly installationId: number;
  readonly repoId: number;
  readonly coordinates: RepoCoordinates;
  readonly number: number;
  readonly mode: ReviewMode;
  /** Manual requests (commands) bypass draft/label/user exclusions. */
  readonly manual: boolean;
  /** Expected PR head SHA from the triggering event; exits early if already superseded. */
  readonly expectedHeadSha?: string;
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
  readonly model: string;
  readonly durationMillis: number;
  /** Files left out by the review limits. */
  readonly omittedFiles: ReadonlyArray<OmittedFile>;
}

export type ReviewOutcome =
  | { readonly _tag: "Skipped"; readonly reason: string }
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
const FINDING_MARKER = new RegExp(`<!-- ${BRAND.commentMarker}:finding:([a-f0-9]+) -->`);

/** Pure: reasons an automatic review should not run. */
export const exclusionReason = (
  pull: PullRequest,
  settings: ReviewSettings,
  manual: boolean,
): Option.Option<string> => {
  if (manual) {
    return Option.none();
  }
  if (pull.state !== "open") {
    return Option.some("pull request is not open");
  }
  if (pull.draft && !settings.onDraft) {
    return Option.some("draft pull requests are skipped");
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
  readonly files: ReadonlyArray<ChangedFile>;
  readonly incremental: boolean;
  /** Paths changed since the previous review (incremental reviews only). */
  readonly touchedSinceLastReview: ReadonlySet<string>;
}

interface SharedPrompt {
  readonly title: string;
  readonly description: string;
  readonly context: string;
  readonly guidelines: string;
  readonly memories: string;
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
    const full: Scope = { files: all, incremental: false, touchedSinceLastReview: new Set() };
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
    return Result.succeed({
      files: all.filter((file) => touched.has(file.path)),
      incremental: true,
      touchedSinceLastReview: touched,
    });
  });

/** Runs every review pass over every batch; tolerates partial failures. */
const runPasses = (
  llm: Llm,
  sensitivity: ReviewSettings["sensitivity"],
  files: ReadonlyArray<ChangedFile>,
  shared: SharedPrompt,
) =>
  Effect.gen(function* () {
    const tasks = batchFiles(files, BATCH_TOKENS).flatMap((batch) =>
      reviewPasses(sensitivity).map((pass) =>
        llm
          .generateObject({
            name: `review_${pass.id}`,
            schema: ReviewPassResult,
            system: systemPrompt(pass),
            prompt: reviewPrompt({ ...shared, files: batch }),
          })
          .pipe(Effect.map((result) => result.findings)),
      ),
    );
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

const supersededReview = (reviewedSha: string, latestSha: string) =>
  ({
    _tag: "Superseded",
    reason: "superseded by newer commit",
    reviewedSha,
    latestSha,
  }) satisfies ReviewOutcome;

/** Posts the review (falling back to a body-only review on 422) and maps comment ids. */
const postReview = (
  request: ReviewRequest,
  pull: PullRequest,
  body: string,
  prepared: ReadonlyArray<PreparedFinding>,
  verdict: Verdict,
) =>
  Effect.gen(function* () {
    const comments = draftComments(prepared, {
      codeSuggestions: request.config.reviews.codeSuggestions,
    });
    const event = reviewEvent(verdict, request.config.reviews);
    const create = (withComments: boolean) =>
      Effect.gen(function* () {
        const latest = yield* request.client.getPull(request.coordinates, request.number);
        if (latest.head.sha !== pull.head.sha) {
          return yield* Effect.fail(supersededReview(pull.head.sha, latest.head.sha));
        }
        return yield* request.client.createReview(request.coordinates, request.number, {
          commitId: pull.head.sha,
          body: withComments
            ? body
            : `${body}\n\n${comments
                .map((comment) => `---\n\`${comment.path}:${comment.line}\`\n\n${comment.body}`)
                .join("\n\n")}`,
          event,
          comments: withComments ? comments : [],
        });
      });
    const reviewId = yield* create(true).pipe(
      Effect.catchIf(
        (error) => error._tag === "GitHubError" && error.status === 422 && comments.length > 0,
        () => create(false),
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

const startCheck = (request: ReviewRequest, pull: PullRequest, fileCount: number) =>
  request.client
    .createCheckRun(request.coordinates, {
      name: BRAND.displayName,
      headSha: pull.head.sha,
      status: "in_progress",
      title: "Review in progress",
      summary: `Reviewing ${fileCount} file${fileCount === 1 ? "" : "s"}...`,
    })
    .pipe(Effect.option);

const publishCheck = (
  request: ReviewRequest,
  pull: PullRequest,
  verdict: Verdict,
  findings: number,
  checkRunId: Option.Option<number>,
) => {
  const input = {
    name: BRAND.displayName,
    headSha: pull.head.sha,
    status: "completed" as const,
    conclusion: verdict === "ready_to_merge" ? ("success" as const) : ("neutral" as const),
    title: verdict === "ready_to_merge" ? "Ready to merge" : "Needs changes",
    summary: `${findings} finding(s)`,
  };
  return (
    Option.isSome(checkRunId)
      ? request.client.updateCheckRun(request.coordinates, checkRunId.value, input)
      : request.client.createCheckRun(request.coordinates, input)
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
  }
>()("@cucabot/review/Reviewer") {
  static readonly layer = Layer.effect(
    Reviewer,
    Effect.gen(function* () {
      const graph = yield* CodeGraph;
      const guidelines = yield* Guidelines;
      const memories = yield* Memories;
      const store = yield* ReviewStore;

      const contextFor = (
        repoId: number,
        files: ReadonlyArray<ChangedFile>,
        readFile: (path: string) => Effect.Effect<Option.Option<string>, GitHubError>,
        config: RepoConfig,
      ) =>
        Effect.gen(function* () {
          if (!config.codeGraph.enabled || !(yield* graph.isIndexed(repoId))) {
            return "";
          }
          const context = yield* buildReviewContext({
            repoId,
            files,
            readFile,
            depth: config.codeGraph.depth,
            budgetTokens: config.codeGraph.contextTokens,
          }).pipe(Effect.provideService(CodeGraph, graph));
          return renderContext(context);
        });

      const review = Effect.fn("Reviewer.review")(function* (request: ReviewRequest) {
        const startedAt = yield* Clock.currentTimeMillis;
        const key = { repoId: request.repoId, number: request.number };
        const pull = yield* request.client.getPull(request.coordinates, request.number);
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
        if (files.length === 0) {
          const latest = yield* request.client.getPull(request.coordinates, request.number);
          if (latest.head.sha !== pull.head.sha) {
            return supersededReview(pull.head.sha, latest.head.sha);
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

        const checkRunId = yield* startCheck(request, pull, files.length);
        let checkCompleted = false;

        const changedPaths = files.map((file) => file.path);
        const diffText = addedText(files);
        const readFile = (path: string) =>
          request.client.getFileContent(request.coordinates, path, pull.head.sha);
        return yield* Effect.gen(function* () {
          const [bundle, learned, context] = yield* Effect.all(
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
              contextFor(request.repoId, files, readFile, request.config).pipe(
                Effect.catchTag("GitHubError", () => Effect.succeed(renderContext(emptyContext))),
              ),
            ],
            { concurrency: "unbounded" },
          );

          const raw = yield* runPasses(request.llm, request.config.reviews.sensitivity, files, {
            title: pull.title,
            description: pull.body ?? "",
            context,
            guidelines: bundle.text,
            memories: renderMemories(learned),
          });

          const previous = yield* store.findingsFor(key);
          // 👎 reactions do not emit webhooks, so they are collected before each review.
          yield* store.setStatusByComments(
            yield* thumbsDownComments(request, previous),
            "dismissed",
          );
          const dismissed = yield* store.dismissedFingerprints(request.repoId);
          const prepared = postProcess({
            findings: raw,
            files,
            settings: request.config.reviews,
            dismissed,
            previouslyRaised: new Set(previous.map((finding) => finding.fingerprint)),
          });
          const secrets = request.config.agents.securityScan ? scanSecrets(files) : [];
          const verdict = secrets.length > 0 ? "needs_changes" : decideVerdict(prepared);
          const raisedNow = new Set(prepared.map((finding) => finding.fingerprint));
          const fixed = previous.filter(
            (finding) =>
              finding.status === "open" &&
              scope.success.touchedSinceLastReview.has(finding.path) &&
              !raisedNow.has(finding.fingerprint),
          );
          const reviewId = randomUUID();
          const detailsUrl =
            request.publicUrl === undefined
              ? undefined
              : `${request.publicUrl.replace(/\/+$/, "")}/${request.installationId}/reviews/${reviewId}`;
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
            durationMillis: completedAt - startedAt,
            resolvedTitles: fixed.map((finding) => finding.title),
            omittedFiles: omitted,
            ...(detailsUrl === undefined ? {} : { detailsUrl }),
          });

          const published = yield* Effect.result(
            postReview(request, pull, body, prepared, verdict),
          );
          if (Result.isFailure(published)) {
            const outcome = published.failure;
            if (outcome._tag === "GitHubError") {
              return yield* outcome;
            }
            checkCompleted = true;
            yield* supersedeCheck(request, pull, checkRunId, outcome.latestSha).pipe(
              Effect.uninterruptible,
            );
            return outcome;
          }

          const saved = published.success;
          const fresh = saved.filter(({ finding }) => finding.placement !== "suppressed");
          yield* store.saveFindings(key, pull.head.sha, fresh);

          yield* store.setStatus(
            fixed.map((finding) => finding.id),
            "fixed",
          );
          yield* markReviewed;
          yield* publishCheck(request, pull, verdict, prepared.length, checkRunId);
          checkCompleted = true;

          const finishedAt = yield* Clock.currentTimeMillis;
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
              fixed: fixed.length,
              resolvedTitles: fixed.map((finding) => finding.title),
              guidelinesApplied: bundle.footer,
              secrets: secrets.map((secret) => ({
                path: secret.path,
                line: secret.line,
                title: secret.title,
                preview: secret.preview,
              })),
              findings: prepared.map((finding) => ({
                fingerprint: finding.fingerprint,
                path: finding.path,
                line: finding.line,
                endLine: finding.endLine,
                severity: finding.severity,
                category: finding.category,
                blocker: finding.blocker,
                confidence: finding.confidence,
                title: finding.title,
                explanation: finding.explanation,
                suggestion: finding.suggestion,
                placement: finding.placement,
                commentId: commentByFingerprint.get(finding.fingerprint) ?? null,
              })),
            },
            durationMillis: finishedAt - startedAt,
          });
          return {
            _tag: "Reviewed",
            reviewId,
            verdict,
            findings: prepared.length,
            incremental: scope.success.incremental,
            files: files.length,
          } satisfies ReviewOutcome;
        }).pipe(
          Effect.onExit((exit) =>
            !checkCompleted && Exit.isFailure(exit)
              ? failCheck(request, pull, checkRunId, sanitizedFailureSummary(exit.cause))
              : Effect.void,
          ),
        );
      });

      const reviewLocalDiff = Effect.fn("Reviewer.reviewLocalDiff")(function* (
        request: LocalReviewRequest,
      ) {
        const startedAt = yield* Clock.currentTimeMillis;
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
            model: request.llm.model,
            durationMillis: finishedAt - startedAt,
            omittedFiles: omitted,
          } satisfies LocalReviewOutcome;
        }
        const changedPaths = files.map((file) => file.path);
        const diffText = addedText(files);
        const readFile = (path: string) =>
          Effect.succeed(Option.fromNullishOr(request.fileContents.get(path)));
        const [shared, custom, learned, context, dismissed] = yield* Effect.all([
          guidelines.listSharedRules(request.installationId),
          guidelines.listRepoGuidelines(request.installationId, request.repoId),
          request.repoId === undefined
            ? Effect.succeed([])
            : memories.relevant(request.installationId, request.repoId, changedPaths, diffText, 10),
          request.repoId === undefined
            ? Effect.succeed("")
            : contextFor(request.repoId, files, readFile, request.config).pipe(
                Effect.catchTag("GitHubError", () => Effect.succeed("")),
              ),
          request.repoId === undefined
            ? Effect.succeed(new Set<string>())
            : store.dismissedFingerprints(request.repoId),
        ]);
        const applied = [
          ...selectSharedRules(shared, changedPaths, diffText),
          ...selectRepoGuidelines(changedPaths, custom),
          ...selectPatternRules(changedPaths, request.config.guidelines.patterns),
        ];
        const raw = yield* runPasses(request.llm, request.config.reviews.sensitivity, files, {
          title: request.title,
          description: request.description,
          context,
          guidelines: renderGuidelines(applied),
          memories: renderMemories(learned),
        });
        const prepared = postProcess({
          findings: raw,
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
          findings: prepared.filter((finding) => finding.placement !== "suppressed"),
          secrets: secrets.map((secret) => ({
            path: secret.path,
            line: secret.line,
            title: secret.title,
            preview: secret.preview,
          })),
          guidelinesApplied: guidelineFooter(applied),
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
      });
    }),
  );
}
