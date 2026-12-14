import {
  billingUrlFor,
  Entitlements,
  type PlanGateError,
  toPlanErrorPayload,
} from "@cucabot/billing";
import { CodeGraph } from "@cucabot/code-graph";
import { AppConfig, botLogin, type RepoConfig } from "@cucabot/config";
import type { AgentRunKind, AgentRunStatus, DbError } from "@cucabot/db";
import { Checkout, GitHubApp, type RepoCoordinates } from "@cucabot/github";
import { Guidelines } from "@cucabot/guidelines";
import { Integrations } from "@cucabot/integrations";
import { Insights, spendDecision, spendStatus } from "@cucabot/insights";
import { JobQueue, NonRetryableError } from "@cucabot/jobs";
import {
  addUsage,
  EMPTY_USAGE,
  type Llm,
  Models,
  type ModelTier,
  readLlmUsage,
} from "@cucabot/llm";
import { Memories } from "@cucabot/memory";
import { Reviewer, ReviewStore } from "@cucabot/review";
import { Tenancy } from "@cucabot/tenancy";
import { Clock, Context, Effect, Option } from "effect";
import { loadRepoConfig } from "../repoConfig.ts";
import { renderStatusNotice, updateReviewStatus, upsertStatusComment } from "../status.ts";

export interface RepoJob {
  readonly installationId: number;
  readonly repoId: number;
  readonly owner: string;
  readonly repo: string;
}

/** Model handles created during one recorded run, so the run can report what it spent. */
const RunLlms = Context.Reference<Set<Llm> | undefined>("@cucabot/automations/RunLlms", {
  defaultValue: () => undefined,
});

/** Counts a model handle created before its run started toward that run's spend. */
export const trackRunLlm = (llm: Llm) =>
  RunLlms.pipe(
    Effect.map((llms) => {
      llms?.add(llm);
    }),
  );

export interface RunReport {
  readonly status?: AgentRunStatus;
  readonly summary: string;
  readonly model?: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export const truncateDiff = (text: string) =>
  text.length > 120_000 ? `${text.slice(0, 120_000)}\n…` : text;

export const checkGate = (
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

export const reportNonRetryableStatus = (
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

/** Services and helpers every job handler group shares. */
export const makeHandlerContext = Effect.gen(function* () {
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

  /**
   * Applies the org's monthly spend cap: over it, `pause` stops LLM jobs and
   * `downgrade` (the default) runs review-tier work on the fast model instead.
   */
  const spendTier = (installationId: number, tier: ModelTier) =>
    Effect.gen(function* () {
      const spend = (yield* tenancy.settings(installationId)).spend;
      if (spend === undefined) {
        return tier;
      }
      const decision = spendDecision(
        spendStatus(yield* insights.monthlySpend(installationId), spend),
        tier,
      );
      if (decision._tag === "Pause") {
        return yield* new NonRetryableError({ message: decision.message });
      }
      if (decision.tier !== tier) {
        yield* Effect.logInfo("Monthly spend cap reached: using the fast model for review work");
      }
      return decision.tier satisfies ModelTier;
    });

  const llmFor = (installationId: number, tier: ModelTier, config: RepoConfig, repoId?: number) =>
    spendTier(installationId, tier).pipe(
      Effect.flatMap((effectiveTier) =>
        models.forInstallation(
          installationId,
          effectiveTier,
          effectiveTier === "review" ? config.models.review : config.models.fast,
          repoId,
        ),
      ),
      Effect.tap(trackRunLlm),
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
      // Every model call counts toward the monthly spend, even when the handler
      // doesn't report usage itself or the run fails partway.
      const llms = new Set<Llm>();
      const spent = () => [...llms].map(readLlmUsage).reduce(addUsage, EMPTY_USAGE);
      return yield* work.pipe(
        Effect.provideService(RunLlms, llms),
        Effect.tap((report) =>
          elapsed.pipe(
            Effect.flatMap((durationMillis) => {
              const usage = spent();
              const details =
                report.details?.["usage"] !== undefined || usage.calls === 0
                  ? report.details
                  : { ...report.details, usage };
              return store.recordRun({
                ...scope,
                ...report,
                ...(details === undefined ? {} : { details }),
                status: report.status ?? "succeeded",
                durationMillis,
              });
            }),
          ),
        ),
        Effect.tapError((error) =>
          elapsed.pipe(
            Effect.flatMap((durationMillis) => {
              const usage = spent();
              return store.recordRun({
                ...scope,
                status: "failed",
                summary: String(error).slice(0, 500),
                ...(usage.calls === 0 ? {} : { details: { usage } }),
                durationMillis,
              });
            }),
            Effect.ignore,
          ),
        ),
        Effect.asVoid,
      );
    });

  const formatPlanNotice = (error: PlanGateError): string => {
    const url = billingUrlFor(appConfig.publicUrl, error.installationId);
    return `${error.message}\n\n[Manage plan & billing](${url})`;
  };

  const planSkipReport = (error: PlanGateError): RunReport => ({
    status: "skipped",
    summary: error.message,
    details: { planGate: toPlanErrorPayload(error, appConfig.publicUrl) },
  });

  return {
    appConfig,
    ownBotLogin,
    github,
    checkout,
    tenancy,
    entitlements,
    models,
    reviewer,
    store,
    graph,
    guidelines,
    memories,
    integrations,
    insights,
    queue,
    repoContext,
    spendTier,
    llmFor,
    recorded,
    formatPlanNotice,
    planSkipReport,
  };
});
