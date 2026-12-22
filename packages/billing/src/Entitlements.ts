import { AppConfig, isBillingEnabled, type RepoConfig } from "@cucabot/config";
import type { BillingUsageView, PlanFeatureKey, PlanLimitKey, PlanTier } from "@cucabot/contract";
import {
  agentRuns,
  type AgentRunKind,
  Db,
  dbError,
  type DbError,
  installationBilling,
  installationInvites,
  installationMembers,
  repoGuidelines,
  repositories,
} from "@cucabot/db";
import { and, count, eq, gte, inArray, lt } from "drizzle-orm";
import { Clock, Context, Effect, Layer } from "effect";
import {
  clampInsightsDays as clampInsightsDaysPure,
  clampMaxChangedLines,
  currentQuotaWindow,
  FEATURE_LABELS,
  type InstallationBillingRow,
  LIMIT_LABELS,
  PLAN_DEFINITIONS,
  requiredPlanForFeature,
  resolveEffectivePlan,
  type ResolvedPlanState,
} from "./catalog.ts";
import { OverRepoLimitError, PlanFeatureError, PlanLimitError } from "./errors.ts";

export const AGENT_RUN_QUOTA_KINDS: ReadonlyArray<AgentRunKind> = [
  "summary",
  "ci_fix",
  "review_fix",
  "dependency_bundle",
  "release_notes",
  "compliance",
  "answer",
  "digest",
];

/**
 * `hostedModel` counts every review and agent run in the window. It is only checked when the
 * operator's fallback model is about to be used, i.e. for installations without their own key,
 * where every run in the period went through the hosted model.
 */
export type QuotaBucket = "reviews" | "agentRuns" | "hostedModel";

const QUOTA_LIMIT_KEYS = {
  reviews: "reviewsPerMonth",
  agentRuns: "agentRunsPerMonth",
  hostedModel: "hostedModelRunsPerMonth",
} as const satisfies Record<QuotaBucket, PlanLimitKey>;

const QUOTA_KINDS: Readonly<Record<QuotaBucket, ReadonlyArray<AgentRunKind>>> = {
  reviews: ["review"],
  agentRuns: AGENT_RUN_QUOTA_KINDS,
  hostedModel: ["review", ...AGENT_RUN_QUOTA_KINDS],
};

export interface InstallationEntitlements {
  readonly installationId: number;
  readonly row: InstallationBillingRow | null;
  readonly resolved: ResolvedPlanState;
  readonly usage: BillingUsageView;
  readonly overRepoLimit: boolean;
}

const tierName = (tier: PlanTier): string => PLAN_DEFINITIONS[tier].name;

const countRows = (
  query: Effect.Effect<ReadonlyArray<{ readonly total: number }>, DbError>,
): Effect.Effect<number, DbError> => query.pipe(Effect.map((rows) => rows[0]?.total ?? 0));

export class Entitlements extends Context.Service<
  Entitlements,
  {
    get(installationId: number): Effect.Effect<InstallationEntitlements, DbError>;
    getState(installationId: number): Effect.Effect<ResolvedPlanState, DbError>;
    hasFeature(installationId: number, feature: PlanFeatureKey): Effect.Effect<boolean, DbError>;
    requireFeature(
      installationId: number,
      feature: PlanFeatureKey,
    ): Effect.Effect<void, PlanFeatureError | DbError>;
    checkRepoLimit(installationId: number): Effect.Effect<void, PlanLimitError | DbError>;
    requireWithinRepoLimit(
      installationId: number,
    ): Effect.Effect<void, OverRepoLimitError | DbError>;
    checkMemberLimit(installationId: number): Effect.Effect<void, PlanLimitError | DbError>;
    checkGuidelineLimit(installationId: number): Effect.Effect<void, PlanLimitError | DbError>;
    checkQuota(
      installationId: number,
      bucket: QuotaBucket,
    ): Effect.Effect<void, PlanLimitError | DbError>;
    clampReviewConfig(
      installationId: number,
      config: RepoConfig,
    ): Effect.Effect<RepoConfig, DbError>;
    clampInsightsDays(
      installationId: number,
      requestedDays: number,
    ): Effect.Effect<{ readonly days: number; readonly maxDays: number | null }, DbError>;
  }
>()("@cucabot/billing/Entitlements") {
  static readonly layer = Layer.effect(
    Entitlements,
    Effect.gen(function* () {
      const db = yield* Db;
      const appConfig = yield* AppConfig;
      const billingEnabled = isBillingEnabled(appConfig);

      const loadRow = (
        installationId: number,
      ): Effect.Effect<InstallationBillingRow | null, DbError> =>
        db
          .select()
          .from(installationBilling)
          .where(eq(installationBilling.installationId, installationId))
          .limit(1)
          .pipe(
            Effect.map((rows) => rows[0] ?? null),
            Effect.mapError(dbError),
          );

      const nowDate = Clock.currentTimeMillis.pipe(Effect.map((millis) => new Date(millis)));

      const countEnabledRepos = (installationId: number) =>
        countRows(
          db
            .select({ total: count() })
            .from(repositories)
            .where(
              and(eq(repositories.installationId, installationId), eq(repositories.enabled, true)),
            )
            .pipe(Effect.mapError(dbError)),
        );

      const countMembers = (installationId: number) =>
        countRows(
          db
            .select({ total: count() })
            .from(installationMembers)
            .where(eq(installationMembers.installationId, installationId))
            .pipe(Effect.mapError(dbError)),
        );

      const countInvites = (installationId: number) =>
        countRows(
          db
            .select({ total: count() })
            .from(installationInvites)
            .where(eq(installationInvites.installationId, installationId))
            .pipe(Effect.mapError(dbError)),
        );

      const countGuidelines = (installationId: number) =>
        countRows(
          db
            .select({ total: count() })
            .from(repoGuidelines)
            .where(eq(repoGuidelines.installationId, installationId))
            .pipe(Effect.mapError(dbError)),
        );

      const countQuotaRuns = (
        installationId: number,
        kinds: ReadonlyArray<AgentRunKind>,
        start: Date,
        end: Date,
      ) =>
        countRows(
          db
            .select({ total: count() })
            .from(agentRuns)
            .where(
              and(
                eq(agentRuns.installationId, installationId),
                eq(agentRuns.status, "succeeded"),
                inArray(agentRuns.kind, [...kinds]),
                gte(agentRuns.createdAt, start),
                lt(agentRuns.createdAt, end),
              ),
            )
            .pipe(Effect.mapError(dbError)),
        );

      const getState = (installationId: number) =>
        Effect.gen(function* () {
          const [row, now] = yield* Effect.all([loadRow(installationId), nowDate]);
          return resolveEffectivePlan(row, now, billingEnabled);
        });

      const get = (installationId: number) =>
        Effect.gen(function* () {
          const [row, now] = yield* Effect.all([loadRow(installationId), nowDate]);
          const resolved = resolveEffectivePlan(row, now, billingEnabled);
          const window = currentQuotaWindow(row, now);
          const [
            reviewsUsed,
            agentRunsUsed,
            enabledRepos,
            membersCount,
            invitesCount,
            customGuidelinesCount,
          ] = yield* Effect.all([
            countQuotaRuns(installationId, ["review"], window.start, window.end),
            countQuotaRuns(installationId, AGENT_RUN_QUOTA_KINDS, window.start, window.end),
            countEnabledRepos(installationId),
            countMembers(installationId),
            countInvites(installationId),
            countGuidelines(installationId),
          ]);
          const overRepoLimit =
            billingEnabled &&
            resolved.limits.maxEnabledRepos !== null &&
            enabledRepos > resolved.limits.maxEnabledRepos;
          const usage: BillingUsageView = {
            periodStart: window.start.toISOString(),
            periodEnd: window.end.toISOString(),
            reviewsUsed,
            agentRunsUsed,
            enabledRepos,
            membersCount,
            invitesCount,
            customGuidelinesCount,
          };
          return {
            installationId,
            row,
            resolved,
            usage,
            overRepoLimit,
          } satisfies InstallationEntitlements;
        });

      const hasFeature = (installationId: number, feature: PlanFeatureKey) =>
        billingEnabled
          ? getState(installationId).pipe(Effect.map((state) => state.features[feature]))
          : Effect.succeed(true);

      const requireFeature = (installationId: number, feature: PlanFeatureKey) =>
        Effect.gen(function* () {
          if (!billingEnabled) {
            return;
          }
          const state = yield* getState(installationId);
          if (state.features[feature]) {
            return;
          }
          const requiredPlan = requiredPlanForFeature(feature);
          return yield* new PlanFeatureError({
            installationId,
            feature,
            currentPlan: state.effectivePlan,
            requiredPlan,
            message: `${FEATURE_LABELS[feature]} requires the ${tierName(requiredPlan)} plan or higher (current plan: ${tierName(state.effectivePlan)}).`,
          });
        });

      const checkRepoLimit = (installationId: number) =>
        Effect.gen(function* () {
          if (!billingEnabled) {
            return;
          }
          const [state, enabledRepos] = yield* Effect.all([
            getState(installationId),
            countEnabledRepos(installationId),
          ]);
          const allowed = state.limits.maxEnabledRepos;
          if (allowed !== null && enabledRepos >= allowed) {
            return yield* new PlanLimitError({
              installationId,
              limit: "maxEnabledRepos",
              current: enabledRepos,
              allowed,
              currentPlan: state.effectivePlan,
              message: `${LIMIT_LABELS.maxEnabledRepos} limit reached (${enabledRepos}/${allowed}) on the ${tierName(state.effectivePlan)} plan. Upgrade to enable more repositories.`,
            });
          }
        });

      const requireWithinRepoLimit = (installationId: number) =>
        Effect.gen(function* () {
          if (!billingEnabled) {
            return;
          }
          const [state, enabledRepos] = yield* Effect.all([
            getState(installationId),
            countEnabledRepos(installationId),
          ]);
          const allowed = state.limits.maxEnabledRepos;
          if (allowed !== null && enabledRepos > allowed) {
            return yield* new OverRepoLimitError({
              installationId,
              enabledRepos,
              maxEnabledRepos: allowed,
              currentPlan: state.effectivePlan,
              message: `This installation has ${enabledRepos} enabled repositories, exceeding the ${tierName(state.effectivePlan)} plan limit of ${allowed}. Disable excess repositories or upgrade your plan to resume reviews.`,
            });
          }
        });

      const checkMemberLimit = (installationId: number) =>
        Effect.gen(function* () {
          if (!billingEnabled) {
            return;
          }
          const [state, membersCount, invitesCount] = yield* Effect.all([
            getState(installationId),
            countMembers(installationId),
            countInvites(installationId),
          ]);
          const allowed = state.limits.maxMembers;
          const total = membersCount + invitesCount;
          if (allowed !== null && total >= allowed) {
            return yield* new PlanLimitError({
              installationId,
              limit: "maxMembers",
              current: total,
              allowed,
              currentPlan: state.effectivePlan,
              message: `${LIMIT_LABELS.maxMembers} limit reached (${total}/${allowed}, including pending invites) on the ${tierName(state.effectivePlan)} plan. Upgrade to add more members.`,
            });
          }
        });

      const checkGuidelineLimit = (installationId: number) =>
        Effect.gen(function* () {
          if (!billingEnabled) {
            return;
          }
          const [state, total] = yield* Effect.all([
            getState(installationId),
            countGuidelines(installationId),
          ]);
          const allowed = state.limits.maxCustomGuidelines;
          if (allowed !== null && total >= allowed) {
            return yield* new PlanLimitError({
              installationId,
              limit: "maxCustomGuidelines",
              current: total,
              allowed,
              currentPlan: state.effectivePlan,
              message: `${LIMIT_LABELS.maxCustomGuidelines} limit reached (${total}/${allowed}) on the ${tierName(state.effectivePlan)} plan. Upgrade to add more guidelines.`,
            });
          }
        });

      const checkQuota = (installationId: number, bucket: QuotaBucket) =>
        Effect.gen(function* () {
          if (!billingEnabled) {
            return;
          }
          const [row, now] = yield* Effect.all([loadRow(installationId), nowDate]);
          const state = resolveEffectivePlan(row, now, billingEnabled);
          const limitKey = QUOTA_LIMIT_KEYS[bucket];
          const allowed = state.limits[limitKey];
          if (allowed === null) {
            return;
          }
          const window = currentQuotaWindow(row, now);
          const used = yield* countQuotaRuns(
            installationId,
            QUOTA_KINDS[bucket],
            window.start,
            window.end,
          );
          if (used >= allowed) {
            return yield* new PlanLimitError({
              installationId,
              limit: limitKey,
              current: used,
              allowed,
              currentPlan: state.effectivePlan,
              message: `${LIMIT_LABELS[limitKey]} limit reached (${used}/${allowed}) on the ${tierName(state.effectivePlan)} plan. Upgrade your plan or wait until ${window.end.toISOString().slice(0, 10)}.`,
            });
          }
        });

      const clampReviewConfig = (installationId: number, config: RepoConfig) =>
        Effect.gen(function* () {
          if (!billingEnabled) {
            return config;
          }
          const state = yield* getState(installationId);
          const maxTotalLines = clampMaxChangedLines(
            config.reviews.maxTotalLines,
            state.limits.maxChangedLinesPerReview,
          );
          if (maxTotalLines === config.reviews.maxTotalLines) {
            return config;
          }
          return {
            ...config,
            reviews: { ...config.reviews, maxTotalLines },
          };
        });

      const clampInsightsDays = (installationId: number, requestedDays: number) =>
        Effect.gen(function* () {
          if (!billingEnabled) {
            return { days: requestedDays, maxDays: null };
          }
          const state = yield* getState(installationId);
          const maxDays = state.limits.insightsHistoryDays;
          return {
            days: clampInsightsDaysPure(requestedDays, maxDays),
            maxDays,
          };
        });

      return Entitlements.of({
        get,
        getState,
        hasFeature,
        requireFeature,
        checkRepoLimit,
        requireWithinRepoLimit,
        checkMemberLimit,
        checkGuidelineLimit,
        checkQuota,
        clampReviewConfig,
        clampInsightsDays,
      });
    }),
  );
}
