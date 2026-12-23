import {
  buildReviewContext,
  CodeGraph,
  emptyContext,
  renderContext,
  type ReviewContext,
} from "@cucabot/code-graph";
import type { RepoConfig } from "@cucabot/config";
import type { DbError } from "@cucabot/db";
import {
  type ChangedFile,
  type GitHubClient,
  type GitHubError,
  type RepoCoordinates,
} from "@cucabot/github";
import {
  emptyBundle,
  Guidelines,
  guidelineFooter,
  selectInstructionFiles,
  selectPatternRules,
  selectRepoGuidelines,
  selectSharedRules,
} from "@cucabot/guidelines";
import { diffUsage, type LlmError, readLlmUsage } from "@cucabot/llm";
import { Memories, renderMemories } from "@cucabot/memory";
import { emptyResearch, Research } from "@cucabot/research";
import { scanSecrets } from "@cucabot/security";
import { Clock, Context, Effect, Exit, Layer, Option, Result } from "effect";
import { randomUUID } from "node:crypto";
import { findingFingerprint, matchesPriorFinding, type PriorFindingSummary } from "./finding.ts";
import {
  addedText,
  applyReviewLimits,
  filesWithoutDiff,
  removedFiles,
  reviewableFiles,
  unreviewedFiles,
} from "./plan.ts";
import { postProcess } from "./postprocess.ts";
import { assessMergeRisk, decideApproval, reviewSize } from "./policy.ts";
import { renderRoutingComment, splitSuggestion, splitThreshold } from "./routing.ts";
import { buildAgentPrompt, buildFixAllPrompt, renderReviewBody } from "./render.ts";
import { type FindingRow, ReviewStore } from "./ReviewStore.ts";
import { decideVerdict } from "./verdict.ts";
import type {
  ReviewRequest,
  LocalReviewRequest,
  LocalReviewOutcome,
  ReviewOutcome,
} from "./reviewer/types.ts";
import {
  exclusionReason,
  pullChangedFiles,
  scopeFor,
  runPasses,
  unindexedContextFor,
} from "./reviewer/passes.ts";
import { earlierFindingsFor, verifyCandidates, verifyResolvedFindings } from "./reviewer/verify.ts";
import {
  dependencyReport,
  iacFindings,
  suggestReviewers,
  syncRoutingLabels,
} from "./reviewer/extras.ts";
import {
  supersededReview,
  cancelledReview,
  cancelledForPull,
  withPublishLock,
  checkReviewTarget,
  postReview,
  resolveFixedThreads,
  startCheck,
  publishCheck,
  sanitizedFailureSummary,
  supersedeCheck,
  failCheck,
  cancelCheck,
  thumbsDownComments,
} from "./reviewer/publish.ts";

export * from "./reviewer/types.ts";
export { exclusionReason, pullChangedFiles, reviewAvailabilityReason } from "./reviewer/passes.ts";
export { sanitizedFailureSummary } from "./reviewer/publish.ts";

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

      /** How many files import the given ones (zero when the repo is not indexed). */
      const countDependents = (
        repoId: number,
        paths: ReadonlyArray<string>,
        settings: RepoConfig["codeGraph"],
      ) =>
        Effect.gen(function* () {
          if (!settings.enabled || !(yield* graph.isIndexed(repoId))) return 0;
          return (yield* graph.dependents(repoId, paths, settings.depth)).length;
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
        const { files, omitted: overLimits } = applyReviewLimits(
          reviewableFiles(scope.success.files, request.config.reviews),
          request.config.reviews,
        );
        const withoutDiff = filesWithoutDiff(scope.success.allFiles, request.config.reviews);
        const omitted = [...overLimits, ...withoutDiff];
        const allReviewable = reviewableFiles(scope.success.allFiles, request.config.reviews);
        const unreviewed = unreviewedFiles({
          files: allReviewable,
          reviewed: files,
          omitted,
          earlier: scope.success.incremental
            ? yield* store.lastOmittedFiles(request.installationId, key)
            : [],
          settings: request.config.reviews,
        });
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
          const research = yield* Effect.serviceOption(Research);
          const wantsResearch = request.config.research.mcp || request.config.research.webSearch;
          const [bundle, learned, reviewContext, dependents, dependencies, iac, researched] =
            yield* Effect.all(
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
                memories.relevant(
                  request.installationId,
                  request.repoId,
                  changedPaths,
                  diffText,
                  10,
                ),
                structuredContextFor(request.repoId, files, readFile, request.config).pipe(
                  Effect.catchTag("GitHubError", () => Effect.succeed(emptyContext)),
                ),
                // The whole pull request merges, so a small follow-up push must not lower its risk.
                countDependents(
                  request.repoId,
                  [
                    ...allReviewable.map((file) => file.path),
                    ...withoutDiff.map((file) => file.path),
                    ...deletedPaths,
                  ],
                  request.config.codeGraph,
                ),
                dependencyReport({
                  files: scope.success.allFiles,
                  config: request.config,
                  readHead: readFile,
                  readBase: (path) =>
                    request.client.getFileContent(request.coordinates, path, pull.base.sha),
                }),
                iacFindings(files, request.config, readFile),
                Option.isSome(research) && wantsResearch
                  ? research.value.gather({
                      installationId: request.installationId,
                      repoId: request.repoId,
                      settings: request.config.research,
                      title: pull.title,
                      description: pull.body ?? "",
                      paths: changedPaths,
                      llm: request.llm,
                    })
                  : Effect.succeed(emptyResearch),
              ],
              { concurrency: "unbounded" },
            );
          yield* memories.markApplied(learned.map((memory) => memory.id)).pipe(Effect.ignore);

          const memoriesText = renderMemories(learned);
          const raw = yield* runPasses(request.llm, request.config.reviews.sensitivity, files, {
            title: pull.title,
            description: pull.body ?? "",
            reviewContext,
            guidelines: bundle.applied,
            memories: memoriesText,
            research: researched.context,
            removedFiles: deletedPaths,
          });

          // Lets verification recognise a problem that was already raised, or answered, elsewhere.
          const raised =
            request.config.reviews.suppressRepeated && raw.length > 0
              ? yield* store.findingsFor(key)
              : [];
          const discussion = raised.some((item) => item.commentId !== null)
            ? yield* request.client
                .listReviewComments(request.coordinates, request.number)
                .pipe(
                  Effect.catchTag("GitHubError", (error) =>
                    Effect.logWarning(`Review replies unavailable: ${error.message}`).pipe(
                      Effect.as([]),
                    ),
                  ),
                )
            : [];

          const verified = yield* verifyCandidates({
            llm: request.llm,
            title: pull.title,
            candidates: raw,
            files,
            sensitivity: request.config.reviews.sensitivity,
            guidelines: bundle.applied,
            memories: memoriesText,
            earlier: earlierFindingsFor(raised, discussion),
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
            findings: [...verified, ...iac],
            files,
            settings: request.config.reviews,
            dismissed,
            previouslyRaised: new Set(previous.map((item) => item.fingerprint)),
            priorFindings: priorSummaries,
          });
          const secrets = request.config.agents.securityScan ? scanSecrets(files) : [];
          const dependencyFindings = dependencies.findings;
          const verdict =
            secrets.length > 0 || dependencyFindings.some((finding) => finding.blocking)
              ? "needs_changes"
              : decideVerdict(prepared);
          const risk = assessMergeRisk({
            files: scope.success.allFiles,
            findings: prepared,
            secrets: secrets.length,
            dependencyFindings,
            dependents,
            dependenciesChanged: dependencies.dependenciesChanged,
          });
          const openFindings = prepared.filter((item) => item.placement !== "suppressed");
          const fixAllPrompt =
            openFindings.length + secrets.length + dependencyFindings.length === 0
              ? undefined
              : buildFixAllPrompt({
                  repo: `${request.coordinates.owner}/${request.coordinates.repo}`,
                  number: request.number,
                  title: pull.title,
                  branch: pull.head.ref,
                  findings: openFindings,
                  secrets,
                  dependencyFindings,
                });
          // Routing runs on a pull request's first review only, so pushes don't repeat it.
          const firstReview = row.lastReviewedSha === null;
          const routed = firstReview
            ? yield* suggestReviewers({
                client: request.client,
                coordinates: request.coordinates,
                number: request.number,
                baseRef: pull.base.ref,
                author: pull.user.login,
                requested: (pull.requested_reviewers ?? []).map((user) => user.login),
                files: scope.success.allFiles,
                dependents: reviewContext.dependents,
                settings: request.config.routing,
              })
            : { reviewers: [], assigned: [] };
          const routingSection = renderRoutingComment({
            ...routed,
            split: firstReview
              ? splitSuggestion(scope.success.allFiles, splitThreshold(request.config.routing))
              : [],
            changedLines: reviewSize(scope.success.allFiles).lines,
          });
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
          // Earlier findings stay open unless this review confirmed a fix or they were dismissed,
          // whether or not this diff raised them again.
          const fixedIds = new Set(fixed.map((item) => item.id));
          const approval = decideApproval({
            settings: request.config.approval,
            verdict,
            risk,
            findings: prepared,
            priorOpen: previous.filter(
              (item) =>
                item.status === "open" &&
                !fixedIds.has(item.id) &&
                (item.commentId === null || !thumbedDownSet.has(item.commentId)),
            ),
            files: scope.success.allFiles,
            unreviewedFiles: unreviewed.length,
            author: pull.user.login,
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
            extraSections: [
              ...(request.extraSections ?? []),
              ...(routingSection === null ? [] : [routingSection]),
            ],
            model: request.llm.model,
            headSha: pull.head.sha,
            repoUrl,
            durationMillis: completedAt - startedAt,
            resolvedTitles: fixed.map((item) => item.title),
            omittedFiles: unreviewed,
            ...(detailsUrl === undefined ? {} : { detailsUrl }),
            risk,
            approval,
            dependencyFindings,
            dependencyNotes: [
              ...(dependencies.checked > 0
                ? [
                    `Looked up ${dependencies.checked} added or upgraded dependency versions in OSV.`,
                  ]
                : []),
              ...dependencies.notes,
            ],
            ...(fixAllPrompt === undefined ? {} : { fixAllPrompt }),
            contextSources: researched.sources,
            number: request.number,
          });

          // Once GitHub has the review, finish saving and recording it even if a
          // newer push or a close cancels the job meanwhile. An interruption here
          // would leave its findings unsaved, and the next review would repost them.
          return yield* Effect.uninterruptible(
            Effect.gen(function* () {
              const published = yield* Effect.result(
                postReview(request, pull, body, prepared, verdict, approval, unreviewed.length),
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
                        { risk, dependencyFindings, unreviewedFiles: unreviewed.length },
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
              if (request.config.routing.labels) {
                yield* syncRoutingLabels({
                  client: request.client,
                  coordinates: request.coordinates,
                  number: request.number,
                  currentLabels: pull.labels.map((label) => label.name),
                  files: scope.success.allFiles,
                  risk,
                });
              }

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
                  omittedFiles: unreviewed,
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
                  risk,
                  approval,
                  ...(routed.reviewers.length === 0 ? {} : { routing: routed }),
                  dependencyFindings,
                  ...(fixAllPrompt === undefined ? {} : { fixAllPrompt }),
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
                    evidence: item.evidence,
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
        const { files, omitted: overLimits } = applyReviewLimits(
          reviewableFiles(request.files, request.config.reviews),
          request.config.reviews,
        );
        const omitted = [...overLimits, ...filesWithoutDiff(request.files, request.config.reviews)];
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
        const memoriesText = renderMemories(learned);
        const raw = yield* runPasses(request.llm, request.config.reviews.sensitivity, files, {
          title: request.title,
          description: request.description,
          reviewContext,
          guidelines: applied,
          memories: memoriesText,
          removedFiles: deletedPaths,
        });
        const verified = yield* verifyCandidates({
          llm: request.llm,
          title: request.title,
          candidates: raw,
          files,
          sensitivity: request.config.reviews.sensitivity,
          guidelines: applied,
          memories: memoriesText,
          readFile,
        });
        const iac = yield* iacFindings(files, request.config, readFile);
        const prepared = postProcess({
          findings: [...verified, ...iac],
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
