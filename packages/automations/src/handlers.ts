import {
  answerQuestion,
  applyReviewFix,
  bundleDependencies,
  fixCi,
  generateReleaseNotes,
} from "@cucabot/agents";
import {
  billingUrlFor,
  Entitlements,
  type PlanGateError,
  toPlanErrorPayload,
} from "@cucabot/billing";
import { CodeGraph, emptyContext, renderContext } from "@cucabot/code-graph";
import {
  AppConfig,
  botLogin,
  defaultRepoConfig,
  type RepoConfig,
  resolveRepoConfig,
} from "@cucabot/config";
import { BRAND } from "@cucabot/contract";
import type { AgentRunKind, AgentRunStatus, DbError } from "@cucabot/db";
import {
  Checkout,
  GitHubApp,
  type GitHubError,
  hasMarker,
  type PullRequest,
  type RepoCoordinates,
  renderNumberedDiff,
} from "@cucabot/github";
import { Guidelines } from "@cucabot/guidelines";
import { Integrations } from "@cucabot/integrations";
import { Insights, digestText } from "@cucabot/insights";
import {
  ClaimLostError,
  CurrentJob,
  type JobHandlers,
  type JobOf,
  JobQueue,
  NonRetryableError,
} from "@cucabot/jobs";
import { Models, type ModelTier, readLlmUsage } from "@cucabot/llm";
import { Memories, renderMemories } from "@cucabot/memory";
import {
  generateSummary,
  renderSummary,
  reviewAvailabilityReason,
  Reviewer,
  ReviewStore,
} from "@cucabot/review";
import { renderComplianceReport, runComplianceScan } from "@cucabot/security";
import { Tenancy } from "@cucabot/tenancy";
import { Cause, Clock, Effect, Exit, Option, Schedule } from "effect";
import { cleanupReview, syncReviewState } from "./cleanupReview.ts";
import { loadRepoConfig } from "./repoConfig.ts";
import { pullReviewDedupeKey } from "./route.ts";
import {
  clearStatusComment,
  isAutoPullTrigger,
  planPrStatus,
  PUSH_REVIEW_DELAY,
  renderStatusNotice,
  renderWorkingStatus,
  reviewOwnsStatus,
  shouldAutoReview,
  updateReviewStatus,
  upsertStatusComment,
} from "./status.ts";

interface RepoJob {
  readonly installationId: number;
  readonly repoId: number;
  readonly owner: string;
  readonly repo: string;
}

interface RunReport {
  readonly status?: AgentRunStatus;
  readonly summary: string;
  readonly model?: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

const truncateDiff = (text: string) =>
  text.length > 120_000 ? `${text.slice(0, 120_000)}\n…` : text;

const checkGate = (
  effect: Effect.Effect<void, PlanGateError | DbError>,
): Effect.Effect<Option.Option<PlanGateError>, DbError> =>
  effect.pipe(
    Effect.as(Option.none<PlanGateError>()),
    Effect.catchTags({
      PlanFeatureError: (error) => Effect.succeed(Option.some<PlanGateError>(error)),
      PlanLimitError: (error) => Effect.succeed(Option.some<PlanGateError>(error)),
      OverRepoLimitError: (error) => Effect.succeed(Option.some<PlanGateError>(error)),
    }),
  );

const reportNonRetryableStatus = (
  client: ReturnType<GitHubApp["Service"]["forInstallation"]>,
  coordinates: RepoCoordinates,
  number: number,
  action: string,
  ownerBotLogin: string,
  reviewKey?: string,
) =>
  Effect.tapError((error: unknown) =>
    error instanceof NonRetryableError
      ? (reviewKey === undefined ? upsertStatusComment : updateReviewStatus)(
          client,
          coordinates,
          number,
          renderStatusNotice(`⚠️ Could not ${action}: ${error.message}`),
          ownerBotLogin,
          reviewKey,
        ).pipe(Effect.ignore)
      : Effect.void,
  );

/**
 * Builds the handler for every job type. Each handler loads the repository
 * context, resolves the repo config from the base branch and delegates to the
 * feature packages; every run is recorded for insights.
 */
export const makeJobHandlers = Effect.gen(function* () {
  const appConfig = yield* AppConfig;
  const ownBotLogin = botLogin(appConfig);
  const github = yield* GitHubApp;
  const checkout = yield* Checkout;
  const tenancy = yield* Tenancy;
  const entitlements = yield* Entitlements;
  const models = yield* Models;
  const reviewer = yield* Reviewer;
  const store = yield* ReviewStore;
  const graph = yield* CodeGraph;
  const guidelines = yield* Guidelines;
  const memories = yield* Memories;
  const integrations = yield* Integrations;
  const insights = yield* Insights;
  const queue = yield* JobQueue;

  const repoContext = (job: RepoJob) =>
    Effect.gen(function* () {
      const client = github.forInstallation(job.installationId);
      const coordinates: RepoCoordinates = { owner: job.owner, repo: job.repo };
      const settings = yield* tenancy.effectiveSettings(job.installationId, job.repoId);
      const enabled = yield* tenancy.isRepositoryEnabled(job.repoId);
      const config = (ref: string) => loadRepoConfig(client, coordinates, ref, settings);
      return { client, coordinates, settings, enabled, config };
    });

  const llmFor = (installationId: number, tier: ModelTier, config: RepoConfig, repoId?: number) =>
    models
      .forInstallation(
        installationId,
        tier,
        tier === "review" ? config.models.review : config.models.fast,
        repoId,
      )
      .pipe(
        Effect.catchTag("CredentialError", (error) =>
          Effect.fail(new NonRetryableError({ message: error.message })),
        ),
      );

  /** Records an agent run (success or failure) with its duration. */
  const recorded = <E, R>(
    kind: AgentRunKind,
    job: { readonly installationId: number; readonly repoId?: number; readonly number?: number },
    work: Effect.Effect<RunReport, E, R>,
  ) =>
    Effect.gen(function* () {
      const startedAt = yield* Clock.currentTimeMillis;
      const elapsed = Clock.currentTimeMillis.pipe(Effect.map((now) => now - startedAt));
      const scope = {
        installationId: job.installationId,
        ...(job.repoId === undefined ? {} : { repoId: job.repoId }),
        ...(job.number === undefined ? {} : { prNumber: job.number }),
        kind,
      };
      return yield* work.pipe(
        Effect.tap((report) =>
          elapsed.pipe(
            Effect.flatMap((durationMillis) =>
              store.recordRun({
                ...scope,
                ...report,
                status: report.status ?? "succeeded",
                durationMillis,
              }),
            ),
          ),
        ),
        Effect.tapError((error) =>
          elapsed.pipe(
            Effect.flatMap((durationMillis) =>
              store.recordRun({
                ...scope,
                status: "failed",
                summary: String(error).slice(0, 500),
                durationMillis,
              }),
            ),
            Effect.ignore,
          ),
        ),
        Effect.asVoid,
      );
    });

  const SyncInstallation = (job: JobOf<"SyncInstallation">) =>
    Effect.gen(function* () {
      const client = github.forInstallation(job.installationId);
      const repositories = yield* client.listInstallationRepositories();
      yield* tenancy.syncRepositories(
        job.installationId,
        repositories.map((repository) => ({
          id: repository.id,
          owner: repository.owner.login,
          name: repository.name,
          defaultBranch: repository.default_branch,
          private: repository.private,
        })),
      );
      const stored = yield* tenancy.listRepositories(job.installationId);
      const enabledIds = new Set(stored.filter((repo) => repo.enabled).map((repo) => repo.id));
      yield* Effect.forEach(
        repositories.filter((repository) => enabledIds.has(repository.id)),
        (repository) =>
          client
            .getBranchSha(
              { owner: repository.owner.login, repo: repository.name },
              repository.default_branch,
            )
            .pipe(
              Effect.flatMap((sha) =>
                queue.enqueue(
                  {
                    _tag: "IndexRepository",
                    installationId: job.installationId,
                    repoId: repository.id,
                    owner: repository.owner.login,
                    repo: repository.name,
                    sha,
                  },
                  { dedupeKey: `index:${repository.id}:${sha}` },
                ),
              ),
              Effect.catchTag("GitHubError", (error) =>
                Effect.logWarning(`Cannot index ${repository.full_name}: ${error.message}`),
              ),
            ),
        { discard: true, concurrency: 4 },
      );
    });

  const IndexRepository = (job: JobOf<"IndexRepository">) =>
    recorded(
      "index",
      job,
      Effect.gen(function* () {
        const context = yield* repoContext(job);
        if (!context.enabled) {
          return { status: "skipped", summary: "repository disabled" } satisfies RunReport;
        }
        const config = yield* context.config(job.sha);
        if (!config.codeGraph.enabled) {
          return { status: "skipped", summary: "code graph disabled" } satisfies RunReport;
        }
        const stats = yield* graph.index({
          target: { installationId: job.installationId, owner: job.owner, repo: job.repo },
          repoId: job.repoId,
          sha: job.sha,
          maxFileBytes: config.codeGraph.maxFileBytes,
          ...(job.changedPaths === undefined ? {} : { changedPaths: job.changedPaths }),
          ...(job.removedPaths === undefined ? {} : { removedPaths: job.removedPaths }),
        });
        yield* tenancy.markIndexed(job.repoId, job.sha, stats.unsupportedLanguages);
        return {
          summary: `${stats.parsed} files, ${stats.symbols} symbols, ${stats.edges} edges`,
          details: { ...stats, sha: job.sha },
        } satisfies RunReport;
      }),
    );

  const formatPlanNotice = (error: PlanGateError): string => {
    const url = billingUrlFor(appConfig.publicUrl, error.installationId);
    return `${error.message}\n\n[Manage plan & billing](${url})`;
  };

  const planSkipReport = (error: PlanGateError): RunReport => ({
    status: "skipped",
    summary: error.message,
    details: { planGate: toPlanErrorPayload(error, appConfig.publicUrl) },
  });

  const runReview = (
    job: JobOf<"ReviewPullRequest">,
    isCancelled: Effect.Effect<boolean, DbError>,
    ensureClaim: Effect.Effect<void, ClaimLostError | DbError>,
  ) =>
    Effect.gen(function* () {
      const cancel = (pull?: PullRequest) =>
        ensureClaim.pipe(
          Effect.andThen(
            pull === undefined
              ? queue.cancelReviews(job, Effect.void)
              : syncReviewState(
                  queue,
                  store,
                  job,
                  github.forInstallation(job.installationId),
                  pull,
                ),
          ),
        );
      if (yield* isCancelled) {
        yield* cancel();
        return;
      }
      const context = yield* repoContext(job);
      if (!context.enabled) {
        return;
      }
      const pull = yield* context.client.getPull(context.coordinates, job.number);
      if (pull.state !== "open" || pull.merged) {
        yield* cancel(pull);
        return;
      }
      const rawConfig = yield* loadRepoConfig(
        context.client,
        context.coordinates,
        pull.base.ref,
        context.settings,
        "retry",
      );
      const publishNotice = (post: Effect.Effect<unknown, GitHubError>) =>
        Effect.gen(function* () {
          const result = yield* queue.withReviewLock(
            job,
            Effect.gen(function* () {
              if (yield* isCancelled) return false;
              const latest = yield* context.client.getPull(context.coordinates, job.number);
              if (latest.state !== "open" || latest.merged) return latest;
              if (Option.isSome(reviewAvailabilityReason(latest, rawConfig.reviews.onDraft)))
                return false;
              yield* post;
              return true;
            }),
          );
          if (result !== true) {
            yield* cancel(result === false ? undefined : result);
          }
        }).pipe(
          Effect.retry({
            while: (error) =>
              error._tag === "GitHubError" &&
              (error.status === undefined || error.status === 429 || error.status >= 500),
            schedule: Schedule.exponential("500 millis"),
            times: 3,
          }),
          Effect.catchTag("GitHubError", (error) =>
            Effect.logWarning("Review notice failed", error),
          ),
        );
      const dbConfig = yield* resolveRepoConfig([
        defaultRepoConfig,
        context.settings.defaults,
      ]).pipe(Effect.orElseSucceed(() => defaultRepoConfig));
      const statusKey = job.statusKey ?? undefined;
      const ownsStatus =
        job.statusKey === undefined
          ? reviewOwnsStatus(pull, job.trigger, rawConfig, dbConfig)
          : job.statusKey !== null;
      const clearStatus = () =>
        ownsStatus
          ? clearStatusComment(
              context.client,
              context.coordinates,
              job.number,
              ownBotLogin,
              statusKey,
            )
          : Effect.void;
      if (Option.isSome(reviewAvailabilityReason(pull, rawConfig.reviews.onDraft))) {
        yield* clearStatus();
        return;
      }
      if (job.headSha !== undefined && pull.head.sha !== job.headSha) {
        yield* Effect.logInfo(
          `Review skipped: superseded by newer commit (${job.headSha.slice(0, 7)} -> ${pull.head.sha.slice(0, 7)})`,
        );
        yield* clearStatus();
        // A newer push normally cancels this job before it runs. Getting here
        // means that push's webhook is late or arrived before this one, and may
        // have been cancelled by it. Queue the current head; the dedupe key
        // makes this a no-op when its review is already waiting or running.
        if (job.trigger === "synchronize" && shouldAutoReview(job.trigger, rawConfig)) {
          yield* queue.enqueue(
            {
              _tag: "ReviewPullRequest",
              installationId: job.installationId,
              repoId: job.repoId,
              owner: job.owner,
              repo: job.repo,
              number: job.number,
              mode: job.mode,
              trigger: job.trigger,
              headSha: pull.head.sha,
              statusKey: null,
            },
            {
              dedupeKey: pullReviewDedupeKey(job.repoId, job.number, pull.head.sha),
              delay: PUSH_REVIEW_DELAY,
            },
          );
        }
        return;
      }
      if (!shouldAutoReview(job.trigger, rawConfig)) {
        yield* clearStatus();
        return;
      }
      if (job.needsEligibilityCheck && isAutoPullTrigger(job.trigger)) {
        if (planPrStatus(pull, job.trigger, rawConfig).willReview) {
          const verified = { ...job, headSha: pull.head.sha, needsEligibilityCheck: false };
          const options = { dedupeKey: pullReviewDedupeKey(job.repoId, job.number, pull.head.sha) };
          yield* job.trigger === "synchronize"
            ? queue.replaceReviews(verified, options)
            : queue.enqueue(verified, options);
        }
        return;
      }
      const gate = yield* checkGate(
        entitlements
          .requireWithinRepoLimit(job.installationId)
          .pipe(Effect.andThen(entitlements.checkQuota(job.installationId, "reviews"))),
      );
      if (Option.isSome(gate)) {
        const notice = formatPlanNotice(gate.value);
        yield* store.recordRun({
          installationId: job.installationId,
          repoId: job.repoId,
          prNumber: job.number,
          kind: "review",
          status: "skipped",
          summary: gate.value.message,
          details: { planGate: toPlanErrorPayload(gate.value, appConfig.publicUrl) },
          durationMillis: 0,
        });
        yield* publishNotice(
          job.trigger === "command"
            ? context.client.createIssueComment(context.coordinates, job.number, notice, {
                retry: false,
              })
            : context.client.createCheckRun(
                context.coordinates,
                {
                  name: BRAND.displayName,
                  headSha: pull.head.sha,
                  status: "completed",
                  conclusion: "neutral",
                  title: "Review skipped (plan limit)",
                  summary: notice,
                },
                { retry: false },
              ),
        );
        yield* clearStatus();
        return;
      }
      const config = yield* entitlements.clampReviewConfig(job.installationId, rawConfig);
      const llm = yield* llmFor(job.installationId, "review", config, job.repoId).pipe(
        Effect.tapError((error) =>
          ownsStatus && error instanceof NonRetryableError
            ? publishNotice(
                (statusKey === undefined ? upsertStatusComment : updateReviewStatus)(
                  context.client,
                  context.coordinates,
                  job.number,
                  renderStatusNotice(`⚠️ Could not review this PR: ${error.message}`),
                  ownBotLogin,
                  statusKey,
                  { retry: false },
                ),
              )
            : Effect.void,
        ),
      );
      const claim = yield* CurrentJob;
      const llmStartedAt = yield* Clock.currentTimeMillis;
      let reviewRecorded = false;
      // The reviewer records usage only for a published review. Record every
      // other attempt that spent tokens too: failures, timeouts, skips and
      // copies stopped because they lost their claim.
      const recordUnpublishedUsage = (failed: boolean) =>
        Effect.gen(function* () {
          const usage = readLlmUsage(llm);
          if (reviewRecorded || usage.calls === 0) return;
          const finishedAt = yield* Clock.currentTimeMillis;
          yield* store.recordRun({
            installationId: job.installationId,
            repoId: job.repoId,
            prNumber: job.number,
            kind: "review",
            status: failed ? "failed" : "skipped",
            model: llm.model,
            summary: failed ? "review attempt did not finish" : "review not published",
            details: {
              source: "pr",
              usage,
              ...(claim === undefined ? {} : { jobId: claim.id, attempt: claim.attempts }),
            },
            durationMillis: finishedAt - llmStartedAt,
          });
        }).pipe(Effect.ignore);
      yield* Effect.gen(function* () {
        const [allowJira, allowClickup, allowNotion] = yield* Effect.all([
          entitlements.hasFeature(job.installationId, "jiraIntegration"),
          entitlements.hasFeature(job.installationId, "clickupIntegration"),
          entitlements.hasFeature(job.installationId, "notionIntegration"),
        ]);
        const jira =
          config.integrations.jiraValidation && allowJira
            ? yield* integrations.jiraCheck(
                job.installationId,
                pull.title,
                pull.head.ref,
                job.repoId,
              )
            : { key: Option.none<string>(), section: Option.none<string>() };
        const clickup =
          config.integrations.clickupValidation && allowClickup
            ? yield* integrations.clickupCheck(
                job.installationId,
                pull.title,
                pull.head.ref,
                pull.body ?? "",
                job.repoId,
              )
            : Option.none<string>();
        const notion =
          config.integrations.notionSync && allowNotion
            ? yield* integrations.notionCheck(job.installationId, pull.body ?? "", job.repoId)
            : Option.none<string>();
        const outcome = yield* reviewer.review({
          installationId: job.installationId,
          repoId: job.repoId,
          coordinates: context.coordinates,
          number: job.number,
          mode: job.mode,
          manual: job.trigger === "command",
          expectedHeadSha: pull.head.sha,
          isCancelled,
          withPublishLock: (effect) => queue.withReviewLock(job, effect),
          // A push can interrupt this job once the review is posted, before the
          // outcome arrives here; the flag keeps its usage from being recorded twice.
          onRecorded: Effect.sync(() => {
            reviewRecorded = true;
          }),
          ...(claim === undefined
            ? {}
            : {
                prepareCheck: (headSha) => {
                  const externalId = `cucabot-review:${claim.id}:${claim.attempts}`;
                  return queue
                    .recordReviewCheck(claim, { externalId, headSha })
                    .pipe(Effect.as(externalId));
                },
              }),
          client: context.client,
          config,
          llm,
          jiraKey: Option.getOrNull(jira.key),
          publicUrl: appConfig.publicUrl,
          extraSections: [
            ...Option.toArray(jira.section),
            ...Option.toArray(clickup),
            ...Option.toArray(notion),
          ],
        });
        if (outcome._tag === "Reviewed") reviewRecorded = true;
        if (outcome._tag === "Cancelled") {
          yield* cancel(outcome.pull);
          yield* clearStatus();
          return;
        }
        if (outcome._tag !== "Reviewed") {
          yield* Effect.logInfo(`Review skipped: ${outcome.reason}`);
          if (job.trigger === "command" && ownsStatus) {
            const postNotice =
              outcome._tag === "Superseded" || job.statusKey !== undefined
                ? updateReviewStatus
                : upsertStatusComment;
            yield* publishNotice(
              postNotice(
                context.client,
                context.coordinates,
                job.number,
                renderStatusNotice(`⏭️ Skipped this review: ${outcome.reason}.`),
                ownBotLogin,
                statusKey,
                { retry: false },
              ),
            );
          } else {
            yield* clearStatus();
          }
          return;
        }
        yield* clearStatus();
      }).pipe(
        Effect.onExit((exit) =>
          // A newer push or a close cancels the job and interrupts the review.
          // That attempt was stopped, not failed.
          Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause) && claim !== undefined
            ? queue.isReviewCancelled(claim).pipe(
                Effect.orElseSucceed(() => false),
                Effect.flatMap((stopped) => recordUnpublishedUsage(!stopped)),
              )
            : recordUnpublishedUsage(Exit.isFailure(exit)),
        ),
      );
    });

  const ReviewPullRequest = (job: JobOf<"ReviewPullRequest">) =>
    Effect.gen(function* () {
      const claim = yield* CurrentJob;
      const ownsClaim = claim === undefined ? Effect.succeed(true) : queue.ownsClaim(claim);
      // True after a merge or close, and also when this copy lost its claim.
      // Every publish checks it under the review lock, where `ownsClaim` holds
      // the job row so stale recovery cannot requeue it mid-publish.
      const isCancelled = queue
        .isPullClosed(job)
        .pipe(
          Effect.flatMap((closed) =>
            closed ? Effect.succeed(true) : ownsClaim.pipe(Effect.map((owned) => !owned)),
          ),
        );
      // A copy that lost its claim stops here instead of cancelling the job or
      // clearing status for the copy that replaced it.
      const ensureClaim =
        claim === undefined
          ? Effect.void
          : ownsClaim.pipe(
              Effect.flatMap((owned) =>
                owned ? Effect.succeed(true) : queue.isReviewCancelled(claim),
              ),
              Effect.flatMap((current) =>
                current
                  ? Effect.void
                  : Effect.fail(
                      new ClaimLostError({
                        message: `Review job ${claim.id} attempt ${claim.attempts} lost its claim`,
                      }),
                    ),
              ),
            );
      const awaitCancellation = Effect.gen(function* () {
        while (true) {
          yield* Effect.sleep("1 second");
          // A transient database error should leave the review running. The
          // publication guard still requires a successful state read.
          if (yield* isCancelled.pipe(Effect.orElseSucceed(() => false))) {
            yield* ensureClaim;
            yield* queue.cancelReviews(job, Effect.void);
            return;
          }
        }
      });
      yield* Effect.raceFirst(runReview(job, isCancelled, ensureClaim), awaitCancellation);
    });

  const CleanupReview = (job: JobOf<"CleanupReview">) =>
    cleanupReview(queue, job, github.forInstallation(job.installationId), ownBotLogin);

  const SummarizePullRequest = (job: JobOf<"SummarizePullRequest">) =>
    Effect.gen(function* () {
      const context = yield* repoContext(job);
      if (!context.enabled) {
        return;
      }
      const pull = yield* context.client.getPull(context.coordinates, job.number);
      const config = yield* context.config(pull.base.ref);
      const ownsStatus = job.manual || planPrStatus(pull, "opened", config).owner !== "review";
      if (!job.manual && !config.summary.auto) {
        if (ownsStatus) {
          yield* clearStatusComment(context.client, context.coordinates, job.number, ownBotLogin);
        }
        return;
      }
      yield* recorded(
        "summary",
        job,
        Effect.gen(function* () {
          const gate = yield* checkGate(entitlements.checkQuota(job.installationId, "agentRuns"));
          if (Option.isSome(gate)) {
            if (job.manual) {
              yield* context.client
                .createIssueComment(context.coordinates, job.number, formatPlanNotice(gate.value))
                .pipe(Effect.ignore);
            }
            if (ownsStatus) {
              yield* clearStatusComment(
                context.client,
                context.coordinates,
                job.number,
                ownBotLogin,
              );
            }
            return planSkipReport(gate.value);
          }
          const llm = yield* llmFor(job.installationId, "fast", config, job.repoId).pipe(
            ownsStatus
              ? reportNonRetryableStatus(
                  context.client,
                  context.coordinates,
                  job.number,
                  "generate a summary",
                  ownBotLogin,
                )
              : (effect) => effect,
          );
          const files = yield* reviewer.changedFiles(
            context.client,
            context.coordinates,
            job.number,
          );
          const readHeadFile = (path: string) =>
            context.client.getFileContent(context.coordinates, path, pull.head.sha);
          const structured =
            reviewer.structuredContextFor !== undefined
              ? yield* reviewer
                  .structuredContextFor(job.repoId, files, readHeadFile, config)
                  .pipe(Effect.catchTag("GitHubError", () => Effect.succeed(emptyContext)))
              : emptyContext;
          const graphContext =
            reviewer.structuredContextFor !== undefined
              ? renderContext(structured)
              : yield* reviewer.contextFor(job.repoId, files, readHeadFile, config);
          const summary = yield* generateSummary(llm, {
            title: pull.title,
            description: pull.body ?? "",
            files,
            context: graphContext,
          });
          const body = renderSummary(summary, config.summary.level, files, {
            headSha: pull.head.sha,
            repoUrl: `https://github.com/${context.coordinates.owner}/${context.coordinates.repo}`,
            appSlug: appConfig.github.appSlug,
            relatedTests: structured.tests,
          });
          const key = { repoId: job.repoId, number: job.number };
          const row = yield* store.getPull(key);
          const known = Option.flatMap(row, (value) =>
            Option.fromNullishOr(value.summaryCommentId),
          );
          const existing = Option.isSome(known)
            ? known
            : Option.map(
                Option.fromNullishOr(
                  (yield* context.client.listIssueComments(context.coordinates, job.number)).find(
                    (comment) => hasMarker("summary", comment.body),
                  ),
                ),
                (comment) => comment.id,
              );
          const comment = Option.isSome(existing)
            ? yield* context.client.updateIssueComment(context.coordinates, existing.value, body)
            : yield* context.client.createIssueComment(context.coordinates, job.number, body);
          if (pull.state !== "open" || pull.merged) {
            yield* syncReviewState(queue, store, job, context.client, pull);
          } else {
            yield* store.upsertPull(job.installationId, job.repoId, pull);
          }
          yield* store.setSummaryComment(key, comment.id);
          if (ownsStatus) {
            yield* clearStatusComment(context.client, context.coordinates, job.number, ownBotLogin);
          }
          if (
            config.integrations.notionSync &&
            (yield* entitlements.hasFeature(job.installationId, "notionIntegration"))
          ) {
            yield* integrations.syncNotionSummary(
              job.installationId,
              {
                repoFullName: `${job.owner}/${job.repo}`,
                prNumber: job.number,
                prTitle: pull.title,
                prUrl: pull.html_url,
                overview: summary.overview,
              },
              job.repoId,
            );
          }
          return {
            summary: "summary posted",
            model: llm.model,
            details: { usage: readLlmUsage(llm) },
          } satisfies RunReport;
        }),
      );
    });

  const AnswerQuestion = (job: JobOf<"AnswerQuestion">) =>
    Effect.gen(function* () {
      const context = yield* repoContext(job);
      const pull = yield* context.client.getPull(context.coordinates, job.number);
      const config = yield* context.config(pull.base.ref);

      if (job.followUp === true) {
        if (!context.enabled || !config.reviews.replyToThreads) {
          return;
        }
        const allowAutoReply = yield* entitlements.hasFeature(
          job.installationId,
          "threadAutoReply",
        );
        if (!allowAutoReply) {
          return;
        }
        const reviewComments = yield* context.client.listReviewComments(
          context.coordinates,
          job.number,
        );
        const current = reviewComments.find((item) => item.id === job.commentId);
        const rootId = current?.in_reply_to_id ?? current?.id;
        const root = reviewComments.find((item) => item.id === rootId);
        const isOwnThread =
          root !== undefined &&
          (hasMarker("finding", root.body) || root.user?.login === ownBotLogin);
        if (!isOwnThread) {
          return;
        }
        yield* context.client
          .addReaction(context.coordinates, "review", job.commentId, "eyes")
          .pipe(Effect.ignore);
        yield* upsertStatusComment(
          context.client,
          context.coordinates,
          job.number,
          renderWorkingStatus("answer"),
          ownBotLogin,
        ).pipe(Effect.ignore);
      }

      yield* recorded(
        "answer",
        job,
        Effect.gen(function* () {
          const gate = yield* checkGate(entitlements.checkQuota(job.installationId, "agentRuns"));
          if (Option.isSome(gate)) {
            if (job.followUp !== true) {
              const notice = formatPlanNotice(gate.value);
              yield* (
                job.commentKind === "review"
                  ? context.client.replyToReviewComment(
                      context.coordinates,
                      job.number,
                      job.commentId,
                      notice,
                    )
                  : context.client.createIssueComment(context.coordinates, job.number, notice)
              ).pipe(Effect.ignore);
            }
            yield* clearStatusComment(context.client, context.coordinates, job.number, ownBotLogin);
            return planSkipReport(gate.value);
          }
          const llm = yield* llmFor(job.installationId, "review", config, job.repoId).pipe(
            reportNonRetryableStatus(
              context.client,
              context.coordinates,
              job.number,
              "answer your question",
              ownBotLogin,
            ),
          );
          const files = yield* reviewer.changedFiles(
            context.client,
            context.coordinates,
            job.number,
          );
          const readFile = (path: string) =>
            context.client.getFileContent(context.coordinates, path, pull.head.sha);
          const graphContext = yield* reviewer.contextFor(job.repoId, files, readFile, config);
          const learned = yield* memories.relevant(
            job.installationId,
            job.repoId,
            files.map((file) => file.path),
            job.question,
            8,
          );
          yield* answerQuestion({
            client: context.client,
            coordinates: context.coordinates,
            number: job.number,
            commentId: job.commentId,
            commentKind: job.commentKind,
            question: job.question,
            author: job.author,
            files,
            context: graphContext,
            memories: renderMemories(learned),
            llm,
          });
          yield* clearStatusComment(context.client, context.coordinates, job.number, ownBotLogin);
          return { summary: "answered question", model: llm.model } satisfies RunReport;
        }),
      );
    });

  const ApplyReviewFix = (job: JobOf<"ApplyReviewFix">) =>
    recorded(
      "review_fix",
      job,
      Effect.gen(function* () {
        const context = yield* repoContext(job);
        const pull = yield* context.client.getPull(context.coordinates, job.number);
        const config = yield* context.config(pull.base.ref);
        const gate = yield* checkGate(
          entitlements
            .requireFeature(job.installationId, "reviewFixer")
            .pipe(Effect.andThen(entitlements.checkQuota(job.installationId, "agentRuns"))),
        );
        if (Option.isSome(gate)) {
          yield* context.client
            .replyToReviewComment(
              context.coordinates,
              job.number,
              job.commentId,
              formatPlanNotice(gate.value),
            )
            .pipe(Effect.ignore);
          yield* clearStatusComment(context.client, context.coordinates, job.number, ownBotLogin);
          return planSkipReport(gate.value);
        }
        if (!config.agents.reviewFixer) {
          yield* context.client.replyToReviewComment(
            context.coordinates,
            job.number,
            job.commentId,
            "The review fixer is disabled for this repository (`agents.reviewFixer`).",
          );
          yield* clearStatusComment(context.client, context.coordinates, job.number, ownBotLogin);
          return { status: "skipped", summary: "review fixer disabled" } satisfies RunReport;
        }
        const llm = yield* llmFor(job.installationId, "review", config, job.repoId).pipe(
          reportNonRetryableStatus(
            context.client,
            context.coordinates,
            job.number,
            "apply a fix",
            ownBotLogin,
          ),
        );
        const outcome = yield* applyReviewFix({
          client: context.client,
          coordinates: context.coordinates,
          number: job.number,
          commentId: job.commentId,
          instruction: job.instruction,
          author: job.author,
          llm,
          context: "",
          loadContext: (targetPath, headSha) =>
            Effect.gen(function* () {
              const allFiles = yield* reviewer
                .changedFiles(context.client, context.coordinates, job.number)
                .pipe(Effect.orElseSucceed(() => []));
              const targetFiles = allFiles.filter((file) => file.path === targetPath);
              if (targetFiles.length === 0) {
                return { context: "", allowedAdditionalPaths: new Set<string>() };
              }
              const readFile = (path: string) =>
                context.client.getFileContent(context.coordinates, path, headSha);
              if (reviewer.structuredContextFor !== undefined) {
                const structured = yield* reviewer
                  .structuredContextFor(job.repoId, targetFiles, readFile, config)
                  .pipe(
                    Effect.orElseSucceed(() => ({
                      changedSymbols: [],
                      items: [],
                      dependents: [],
                      tests: [],
                    })),
                  );
                return {
                  context: renderContext(structured),
                  allowedAdditionalPaths: new Set(
                    structured.items.map((item) => item.path).filter((path) => path !== targetPath),
                  ),
                };
              }
              const rendered = yield* reviewer
                .contextFor(job.repoId, targetFiles, readFile, config)
                .pipe(Effect.orElseSucceed(() => ""));
              return { context: rendered, allowedAdditionalPaths: new Set<string>() };
            }),
          checkSyntax: (path, content) =>
            graph.checkSyntax?.(path, content) ?? Effect.succeed(true),
        });
        yield* clearStatusComment(context.client, context.coordinates, job.number, ownBotLogin);
        return {
          status: outcome._tag === "Committed" ? "succeeded" : "skipped",
          summary: outcome._tag === "Committed" ? `committed ${outcome.sha}` : outcome.reason,
          model: llm.model,
          details: { usage: readLlmUsage(llm) },
        } satisfies RunReport;
      }),
    );

  const GenerateReleaseNotes = (job: JobOf<"GenerateReleaseNotes">) =>
    recorded(
      "release_notes",
      job,
      Effect.gen(function* () {
        const context = yield* repoContext(job);
        const gate = yield* checkGate(
          entitlements
            .requireFeature(job.installationId, "releaseNotes")
            .pipe(Effect.andThen(entitlements.checkQuota(job.installationId, "agentRuns"))),
        );
        if (Option.isSome(gate)) {
          yield* context.client
            .createIssueComment(context.coordinates, job.number, formatPlanNotice(gate.value))
            .pipe(Effect.ignore);
          yield* clearStatusComment(context.client, context.coordinates, job.number, ownBotLogin);
          return planSkipReport(gate.value);
        }
        const pull = yield* context.client.getPull(context.coordinates, job.number);
        const config = yield* context.config(pull.base.ref);
        const llm = yield* llmFor(job.installationId, "fast", config, job.repoId).pipe(
          reportNonRetryableStatus(
            context.client,
            context.coordinates,
            job.number,
            "draft release notes",
            ownBotLogin,
          ),
        );
        yield* generateReleaseNotes({
          client: context.client,
          coordinates: context.coordinates,
          number: job.number,
          llm,
        });
        yield* clearStatusComment(context.client, context.coordinates, job.number, ownBotLogin);
        return { summary: "release notes posted", model: llm.model } satisfies RunReport;
      }),
    );

  const RunComplianceScan = (job: JobOf<"RunComplianceScan">) =>
    recorded(
      "compliance",
      job,
      Effect.gen(function* () {
        const context = yield* repoContext(job);
        const gate = yield* checkGate(
          entitlements
            .requireFeature(job.installationId, "complianceScan")
            .pipe(Effect.andThen(entitlements.checkQuota(job.installationId, "agentRuns"))),
        );
        if (Option.isSome(gate)) {
          yield* context.client
            .createIssueComment(context.coordinates, job.number, formatPlanNotice(gate.value))
            .pipe(Effect.ignore);
          yield* clearStatusComment(context.client, context.coordinates, job.number, ownBotLogin);
          return planSkipReport(gate.value);
        }
        const pull = yield* context.client.getPull(context.coordinates, job.number);
        const config = yield* context.config(pull.base.ref);
        const llm = yield* llmFor(job.installationId, "review", config, job.repoId).pipe(
          reportNonRetryableStatus(
            context.client,
            context.coordinates,
            job.number,
            "run a compliance scan",
            ownBotLogin,
          ),
        );
        const files = yield* reviewer.changedFiles(context.client, context.coordinates, job.number);
        const graphContext = yield* reviewer.contextFor(
          job.repoId,
          files,
          (path) => context.client.getFileContent(context.coordinates, path, pull.head.sha),
          config,
        );
        const report = yield* runComplianceScan(
          llm,
          truncateDiff(files.map(renderNumberedDiff).join("\n\n")),
          graphContext,
        );
        yield* context.client.createIssueComment(
          context.coordinates,
          job.number,
          renderComplianceReport(report),
        );
        yield* clearStatusComment(context.client, context.coordinates, job.number, ownBotLogin);
        return {
          summary: `${report.findings.length} compliance finding(s)`,
          model: llm.model,
        } satisfies RunReport;
      }),
    );

  const FixCi = (job: JobOf<"FixCi">) =>
    Effect.gen(function* () {
      const context = yield* repoContext(job);
      if (!context.enabled) {
        return;
      }
      const pull = yield* context.client.getPull(context.coordinates, job.number);
      const config = yield* context.config(pull.base.ref);
      const isFork = pull.head.repo === null || pull.head.repo.id !== pull.base.repo.id;
      if (
        !config.agents.ciFixer ||
        isFork ||
        pull.state !== "open" ||
        pull.head.sha !== job.headSha
      ) {
        return;
      }
      const attempts = yield* store.countRuns(job.installationId, job.repoId, job.number, "ci_fix");
      if (attempts >= config.agents.maxCiFixAttempts) {
        yield* Effect.logInfo(`CI fixer attempt limit reached for #${job.number}`);
        return;
      }
      yield* recorded(
        "ci_fix",
        job,
        Effect.gen(function* () {
          const gate = yield* checkGate(
            entitlements
              .requireFeature(job.installationId, "ciFixer")
              .pipe(Effect.andThen(entitlements.checkQuota(job.installationId, "agentRuns"))),
          );
          if (Option.isSome(gate)) {
            return planSkipReport(gate.value);
          }
          const llm = yield* llmFor(job.installationId, "review", config, job.repoId);
          const files = yield* reviewer.changedFiles(
            context.client,
            context.coordinates,
            job.number,
          );
          const outcome = yield* fixCi({
            client: context.client,
            coordinates: context.coordinates,
            runId: job.runId,
            prNumber: job.number,
            headBranch: job.headBranch,
            headSha: job.headSha,
            changedPaths: files.map((file) => file.path),
            diff: truncateDiff(files.map(renderNumberedDiff).join("\n\n")),
            checkSyntax: (path, content) =>
              graph.checkSyntax?.(path, content) ?? Effect.succeed(true),
            llm,
          });
          return {
            status: outcome._tag === "Committed" ? "succeeded" : "skipped",
            summary:
              outcome._tag === "Committed"
                ? `pushed ${outcome.sha}: ${outcome.rootCause}`
                : outcome._tag,
            model: llm.model,
            details: {
              headSha: job.headSha,
              runId: job.runId,
              outcome: outcome._tag,
              usage: readLlmUsage(llm),
            },
          } satisfies RunReport;
        }),
      );
    });

  const ExtractMemories = (job: JobOf<"ExtractMemories">) =>
    recorded(
      "memory",
      job,
      Effect.gen(function* () {
        const context = yield* repoContext(job);
        if (!context.enabled) {
          return { status: "skipped", summary: "repository disabled" } satisfies RunReport;
        }
        const repository = yield* context.client.getRepository(context.coordinates);
        const config = yield* context.config(repository.default_branch);

        if (job.threadCommentIds !== undefined && job.threadCommentIds.length > 0) {
          const wanted = new Set(job.threadCommentIds);
          const allComments = yield* context.client.listReviewComments(
            context.coordinates,
            job.number,
          );
          const threadComments = allComments
            .filter((item) => wanted.has(item.id))
            .toSorted((left, right) => left.id - right.id);
          const ownLogin = botLogin(appConfig);
          const entries = threadComments.map((item) => ({
            author: item.user?.login ?? "unknown",
            isBot: item.user?.type === "Bot" || item.user?.login === ownLogin,
            body: item.body,
          }));
          if (!entries.some((entry) => !entry.isBot && entry.body.trim() !== "")) {
            return {
              status: "skipped",
              summary: "no developer replies in resolved thread",
            } satisfies RunReport;
          }
          const root = threadComments[0];
          const llm = yield* llmFor(job.installationId, "fast", config, job.repoId);
          const learned = yield* memories.learnFromThread({
            installationId: job.installationId,
            repoId: job.repoId,
            source: `${job.owner}/${job.repo}#${job.number}`,
            path: root?.path ?? "",
            diffHunk: root?.diff_hunk ?? "",
            comments: entries,
            llm,
          });
          return {
            summary: `${learned} memories learned or reinforced from resolved thread`,
            model: llm.model,
          } satisfies RunReport;
        }

        const prFindings = yield* store.findingsFor({ repoId: job.repoId, number: job.number });
        const acted = prFindings.filter(
          (finding) => finding.status === "fixed" || finding.status === "resolved",
        );
        const dismissed = prFindings.filter((finding) => finding.status === "dismissed");
        if (acted.length === 0 && dismissed.length === 0) {
          return {
            status: "skipped",
            summary: "no acted-on or dismissed feedback",
          } satisfies RunReport;
        }
        const llm = yield* llmFor(job.installationId, "fast", config, job.repoId);
        const source = `${job.owner}/${job.repo}#${job.number}`;
        const toActed = (finding: (typeof prFindings)[number]) => ({
          path: finding.path,
          category: finding.category,
          severity: finding.severity,
          title: finding.title,
          body: finding.body,
        });
        const learnedPos =
          acted.length === 0
            ? 0
            : yield* memories.learn({
                installationId: job.installationId,
                repoId: job.repoId,
                source,
                findings: acted.map(toActed),
                llm,
              });
        const learnedNeg =
          dismissed.length === 0 || memories.learnFromDismissed === undefined
            ? 0
            : yield* memories.learnFromDismissed({
                installationId: job.installationId,
                repoId: job.repoId,
                source,
                findings: dismissed.map(toActed),
                llm,
              });
        const learned = learnedPos + learnedNeg;
        return {
          summary: `${learned} memories learned or reinforced`,
          model: llm.model,
          details: { usage: readLlmUsage(llm) },
        } satisfies RunReport;
      }),
    );

  const BundleDependencies = (job: JobOf<"BundleDependencies">) =>
    Effect.gen(function* () {
      const context = yield* repoContext(job);
      if (!context.enabled) {
        return;
      }
      const repository = yield* context.client.getRepository(context.coordinates);
      const config = yield* context.config(repository.default_branch);
      if (!config.agents.dependencyBundler) {
        return;
      }
      yield* recorded(
        "dependency_bundle",
        job,
        Effect.gen(function* () {
          const gate = yield* checkGate(
            entitlements
              .requireFeature(job.installationId, "dependencyBundler")
              .pipe(Effect.andThen(entitlements.checkQuota(job.installationId, "agentRuns"))),
          );
          if (Option.isSome(gate)) {
            return planSkipReport(gate.value);
          }
          const llm = yield* llmFor(job.installationId, "fast", config, job.repoId);
          const outcome = yield* bundleDependencies({
            checkout,
            target: { installationId: job.installationId, owner: job.owner, repo: job.repo },
            client: context.client,
            coordinates: context.coordinates,
            defaultBranch: repository.default_branch,
            llm,
          });
          return outcome._tag === "Skipped"
            ? ({ status: "skipped", summary: outcome.reason } satisfies RunReport)
            : ({
                summary: `bundled ${outcome.merged.length} PRs into #${outcome.pullNumber ?? "?"}`,
                details: { merged: outcome.merged, conflicts: outcome.conflicts },
              } satisfies RunReport);
        }),
      );
    });

  const SyncSharedRules = (job: JobOf<"SyncSharedRules">) =>
    Effect.gen(function* () {
      const settings = yield* tenancy.settings(job.installationId);
      if (settings.sharedRules === undefined) {
        return;
      }
      const allowed = yield* entitlements.hasFeature(job.installationId, "sharedRules");
      if (!allowed) {
        yield* Effect.logInfo(
          `Skipping shared rules sync for installation ${job.installationId} (plan feature locked)`,
        );
        return;
      }
      const result = yield* guidelines.syncSharedRules({
        client: github.forInstallation(job.installationId),
        installationId: job.installationId,
        repo: settings.sharedRules.repo,
        ...(settings.sharedRules.branch === undefined
          ? {}
          : { branch: settings.sharedRules.branch }),
        ...(settings.sharedRules.root === undefined ? {} : { root: settings.sharedRules.root }),
      });
      yield* Effect.logInfo(
        `Shared rules mapped: ${result.mapped}, skipped: ${result.skipped.length}`,
      );
    });

  const MaintainMemories = (job: JobOf<"MaintainMemories">) =>
    memories.maintain(job.installationId).pipe(
      Effect.tap((result) => Effect.logInfo("Memory maintenance", result)),
      Effect.asVoid,
    );

  const SendDigest = (job: JobOf<"SendDigest">) =>
    recorded(
      "digest",
      job,
      Effect.gen(function* () {
        const installation = yield* tenancy.getInstallation(job.installationId);
        if (Option.isNone(installation)) {
          return { status: "skipped", summary: "installation not found" } satisfies RunReport;
        }
        const settings = yield* tenancy.settings(job.installationId);
        const defaults = yield* resolveRepoConfig([settings.defaults ?? {}]);
        if (!defaults.integrations.slackDigest) {
          return { status: "skipped", summary: "slack digest disabled" } satisfies RunReport;
        }
        const gate = yield* checkGate(
          entitlements
            .requireFeature(job.installationId, "slackDigest")
            .pipe(Effect.andThen(entitlements.checkQuota(job.installationId, "agentRuns"))),
        );
        if (Option.isSome(gate)) {
          return planSkipReport(gate.value);
        }
        const data = yield* insights.overview(job.installationId, 7);
        const delivered = yield* integrations.postSlack(
          job.installationId,
          digestText(installation.value.accountLogin, data),
        );
        return delivered
          ? ({ summary: "digest delivered" } satisfies RunReport)
          : ({ status: "skipped", summary: "slack not configured" } satisfies RunReport);
      }),
    );

  const handlers: JobHandlers<never> = {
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
  };
  return handlers;
});
