import { Schema } from "effect";
import { PlanTier } from "./plans.ts";

const Timestamp = Schema.String;
const Nullable = Schema.NullOr;
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
/** A change between two periods as a ratio (0.25 = +25%); null when the earlier period was 0. */
const Growth = Nullable(Schema.Number);

/** Days in each comparison window (this window vs the one before it). */
export const ADMIN_METRICS_WINDOW_DAYS = 30;
/** Weeks in the growth series, the current (partial) week included. */
export const ADMIN_METRICS_WEEKS = 12;

export const AdminUserMetrics = Schema.Struct({
  total: Count,
  new30d: Count,
  newPrev30d: Count,
  newGrowth: Growth,
  /** Distinct users with a session active in the last day / week / 30 days. */
  active1d: Count,
  active7d: Count,
  active30d: Count,
  /** Daily over monthly actives; null with no monthly actives. */
  stickiness: Nullable(Schema.Number),
});
export type AdminUserMetrics = typeof AdminUserMetrics.Type;

export const AdminInstallationMetrics = Schema.Struct({
  total: Count,
  organizations: Count,
  personal: Count,
  suspended: Count,
  new30d: Count,
  newPrev30d: Count,
  newGrowth: Growth,
  /** Installations with at least one agent run in the window. */
  active30d: Count,
  activePrev30d: Count,
  activeGrowth: Growth,
  /** Active over all installations; null with none. */
  activationRate: Nullable(Schema.Number),
  members: Count,
  avgMembers: Nullable(Schema.Number),
  repositories: Count,
  enabledRepositories: Count,
  indexedRepositories: Count,
});
export type AdminInstallationMetrics = typeof AdminInstallationMetrics.Type;

export const AdminTierRevenue = Schema.Struct({
  tier: PlanTier,
  /** Installations on this effective plan, overrides included. */
  installations: Count,
  /**
   * Of those installations, the ones Polar is charging (active or past due), whatever tier they
   * pay for: a paying customer moved to another tier by an override counts on the tier they are on.
   */
  paying: Count,
  /** MRR from this tier's installations. */
  mrrUsd: Schema.Number,
});
export type AdminTierRevenue = typeof AdminTierRevenue.Type;

export const AdminRevenueMetrics = Schema.Struct({
  billingEnabled: Schema.Boolean,
  /** List-price MRR of self-serve subscriptions; yearly plans count as a twelfth. */
  mrrUsd: Schema.Number,
  arrUsd: Schema.Number,
  /** MRR per paying self-serve installation; null with none. */
  arpaUsd: Nullable(Schema.Number),
  paying: Count,
  trialing: Count,
  pastDue: Count,
  cancelingAtPeriodEnd: Count,
  /** Business subscriptions: custom-priced in Polar, so left out of MRR. */
  businessSubscriptions: Count,
  /** Installations with an operator override (plan, limits, features or note). */
  overrides: Count,
  /** Paying over all installations; null with none. */
  conversionRate: Nullable(Schema.Number),
  byTier: Schema.Array(AdminTierRevenue),
});
export type AdminRevenueMetrics = typeof AdminRevenueMetrics.Type;

export const AdminUsageMetrics = Schema.Struct({
  reviews30d: Count,
  reviewsPrev30d: Count,
  reviewsGrowth: Growth,
  pullRequestsReviewed30d: Count,
  findings30d: Count,
  findingsActedOn30d: Count,
  /** Of findings raised in the window and since closed: fixed or resolved over that plus dismissed. */
  actedOnRate: Nullable(Schema.Number),
  agentRuns30d: Count,
  failedRuns30d: Count,
  failureRate: Nullable(Schema.Number),
  avgReviewSeconds: Nullable(Schema.Number),
  inputTokens30d: Schema.Number,
  outputTokens30d: Schema.Number,
  llmCost30dUsd: Schema.Number,
  llmCostPrev30dUsd: Schema.Number,
  llmCostGrowth: Growth,
  llmCostMonthUsd: Schema.Number,
  /** LLM spend over succeeded reviews in the window; null with none. */
  costPerReviewUsd: Nullable(Schema.Number),
});
export type AdminUsageMetrics = typeof AdminUsageMetrics.Type;

export const AdminWeeklyPoint = Schema.Struct({
  /** The week's Monday, `YYYY-MM-DD` (UTC). */
  week: Schema.String,
  newUsers: Count,
  totalUsers: Count,
  newInstallations: Count,
  totalInstallations: Count,
  activeInstallations: Count,
  reviews: Count,
  agentRuns: Count,
  llmCostUsd: Schema.Number,
});
export type AdminWeeklyPoint = typeof AdminWeeklyPoint.Type;

export const AdminTopInstallation = Schema.Struct({
  installationId: Schema.Number,
  accountLogin: Schema.String,
  plan: PlanTier,
  reviews30d: Count,
  agentRuns30d: Count,
  llmCost30dUsd: Schema.Number,
  lastActiveAt: Nullable(Timestamp),
});
export type AdminTopInstallation = typeof AdminTopInstallation.Type;

export const AdminServiceMetrics = Schema.Struct({
  status: Schema.Literals(["ok", "degraded", "down"]),
  databaseLatencyMs: Schema.Number,
  queueReady: Count,
  queueRunning: Count,
  oldestReadySeconds: Nullable(Schema.Number),
  failedJobs24h: Count,
  runs24h: Count,
  failedRuns24h: Count,
  llmErrors24h: Count,
});
export type AdminServiceMetrics = typeof AdminServiceMetrics.Type;

/** Company-wide KPIs for super-admins: growth, revenue, usage and service health. */
export const AdminMetricsView = Schema.Struct({
  generatedAt: Timestamp,
  windowDays: Schema.Number,
  users: AdminUserMetrics,
  installations: AdminInstallationMetrics,
  revenue: AdminRevenueMetrics,
  usage: AdminUsageMetrics,
  weekly: Schema.Array(AdminWeeklyPoint),
  topInstallations: Schema.Array(AdminTopInstallation),
  service: AdminServiceMetrics,
});
export type AdminMetricsView = typeof AdminMetricsView.Type;
