import { Schema } from "effect";

const Timestamp = Schema.String;
const Nullable = Schema.NullOr;
const LimitValue = Nullable(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)));

export const PlanTier = Schema.Literals(["free", "plus", "pro", "business"]);
export type PlanTier = typeof PlanTier.Type;

export const PaidSelfServeTier = Schema.Literals(["plus", "pro"]);
export type PaidSelfServeTier = typeof PaidSelfServeTier.Type;

export const BillingInterval = Schema.Literals(["month", "year"]);
export type BillingInterval = typeof BillingInterval.Type;

export const SubscriptionStatus = Schema.Literals([
  "free",
  "trialing",
  "active",
  "past_due",
  "canceled",
  "revoked",
  "unpaid",
]);
export type SubscriptionStatus = typeof SubscriptionStatus.Type;

export const BillingMode = Schema.Literals(["enforced", "self_hosted"]);
export type BillingMode = typeof BillingMode.Type;

export const PLAN_FEATURE_KEYS = [
  "reviewFixer",
  "releaseNotes",
  "threadAutoReply",
  "ciTokens",
  "slackDigest",
  "hostedFallbackModel",
  "ciFixer",
  "dependencyBundler",
  "complianceScan",
  "sharedRules",
  "orgMemoryNorms",
  "jiraIntegration",
  "clickupIntegration",
  "notionIntegration",
] as const;

export const PlanFeatureKey = Schema.Literals(PLAN_FEATURE_KEYS);
export type PlanFeatureKey = typeof PlanFeatureKey.Type;

export const PLAN_LIMIT_KEYS = [
  "maxEnabledRepos",
  "maxMembers",
  "reviewsPerMonth",
  "agentRunsPerMonth",
  "insightsHistoryDays",
  "maxCustomGuidelines",
  "maxChangedLinesPerReview",
  "hostedModelRunsPerMonth",
] as const;

export const PlanLimitKey = Schema.Literals(PLAN_LIMIT_KEYS);
export type PlanLimitKey = typeof PlanLimitKey.Type;

export const PlanFeatures = Schema.Struct({
  reviewFixer: Schema.Boolean,
  releaseNotes: Schema.Boolean,
  threadAutoReply: Schema.Boolean,
  ciTokens: Schema.Boolean,
  slackDigest: Schema.Boolean,
  hostedFallbackModel: Schema.Boolean,
  ciFixer: Schema.Boolean,
  dependencyBundler: Schema.Boolean,
  complianceScan: Schema.Boolean,
  sharedRules: Schema.Boolean,
  orgMemoryNorms: Schema.Boolean,
  jiraIntegration: Schema.Boolean,
  clickupIntegration: Schema.Boolean,
  notionIntegration: Schema.Boolean,
});
export type PlanFeatures = typeof PlanFeatures.Type;

export const PartialPlanFeatures = Schema.Struct({
  reviewFixer: Schema.optionalKey(Schema.Boolean),
  releaseNotes: Schema.optionalKey(Schema.Boolean),
  threadAutoReply: Schema.optionalKey(Schema.Boolean),
  ciTokens: Schema.optionalKey(Schema.Boolean),
  slackDigest: Schema.optionalKey(Schema.Boolean),
  hostedFallbackModel: Schema.optionalKey(Schema.Boolean),
  ciFixer: Schema.optionalKey(Schema.Boolean),
  dependencyBundler: Schema.optionalKey(Schema.Boolean),
  complianceScan: Schema.optionalKey(Schema.Boolean),
  sharedRules: Schema.optionalKey(Schema.Boolean),
  orgMemoryNorms: Schema.optionalKey(Schema.Boolean),
  jiraIntegration: Schema.optionalKey(Schema.Boolean),
  clickupIntegration: Schema.optionalKey(Schema.Boolean),
  notionIntegration: Schema.optionalKey(Schema.Boolean),
});
export type PartialPlanFeatures = typeof PartialPlanFeatures.Type;

export const PlanLimits = Schema.Struct({
  maxEnabledRepos: LimitValue,
  maxMembers: LimitValue,
  reviewsPerMonth: LimitValue,
  agentRunsPerMonth: LimitValue,
  insightsHistoryDays: LimitValue,
  maxCustomGuidelines: LimitValue,
  maxChangedLinesPerReview: LimitValue,
  hostedModelRunsPerMonth: LimitValue,
});
export type PlanLimits = typeof PlanLimits.Type;

export const PartialPlanLimits = Schema.Struct({
  maxEnabledRepos: Schema.optionalKey(LimitValue),
  maxMembers: Schema.optionalKey(LimitValue),
  reviewsPerMonth: Schema.optionalKey(LimitValue),
  agentRunsPerMonth: Schema.optionalKey(LimitValue),
  insightsHistoryDays: Schema.optionalKey(LimitValue),
  maxCustomGuidelines: Schema.optionalKey(LimitValue),
  maxChangedLinesPerReview: Schema.optionalKey(LimitValue),
  hostedModelRunsPerMonth: Schema.optionalKey(LimitValue),
});
export type PartialPlanLimits = typeof PartialPlanLimits.Type;

export const PlanCatalogItem = Schema.Struct({
  tier: PlanTier,
  name: Schema.String,
  tagline: Schema.String,
  monthlyPriceUsd: Nullable(Schema.Number),
  yearlyPriceUsd: Nullable(Schema.Number),
  contactSales: Schema.Boolean,
  checkoutAvailable: Schema.Struct({
    month: Schema.Boolean,
    year: Schema.Boolean,
  }),
  features: PlanFeatures,
  limits: PlanLimits,
});
export type PlanCatalogItem = typeof PlanCatalogItem.Type;

export const BillingUsageView = Schema.Struct({
  periodStart: Timestamp,
  periodEnd: Timestamp,
  reviewsUsed: Schema.Number,
  agentRunsUsed: Schema.Number,
  enabledRepos: Schema.Number,
  membersCount: Schema.Number,
  invitesCount: Schema.Number,
  customGuidelinesCount: Schema.Number,
});
export type BillingUsageView = typeof BillingUsageView.Type;

export const PlanOverrideView = Schema.Struct({
  planOverride: Nullable(PlanTier),
  customFeatures: PartialPlanFeatures,
  customLimits: PartialPlanLimits,
  note: Nullable(Schema.String),
  expiresAt: Nullable(Timestamp),
  updatedBy: Nullable(Schema.String),
});
export type PlanOverrideView = typeof PlanOverrideView.Type;

export const InstallationBillingView = Schema.Struct({
  installationId: Schema.Number,
  billingMode: BillingMode,
  basePlan: PlanTier,
  effectivePlan: PlanTier,
  status: SubscriptionStatus,
  billingInterval: Nullable(BillingInterval),
  cancelAtPeriodEnd: Schema.Boolean,
  currentPeriodStart: Nullable(Timestamp),
  currentPeriodEnd: Nullable(Timestamp),
  hasPolarCustomer: Schema.Boolean,
  overRepoLimit: Schema.Boolean,
  features: PlanFeatures,
  limits: PlanLimits,
  usage: BillingUsageView,
  override: Nullable(PlanOverrideView),
  salesUrl: Nullable(Schema.String),
  catalog: Schema.Array(PlanCatalogItem),
});
export type InstallationBillingView = typeof InstallationBillingView.Type;

export const CreateCheckoutInput = Schema.Struct({
  tier: PaidSelfServeTier,
  interval: BillingInterval,
});
export type CreateCheckoutInput = typeof CreateCheckoutInput.Type;

export const CheckoutUrlResponse = Schema.Struct({
  url: Schema.String,
});
export type CheckoutUrlResponse = typeof CheckoutUrlResponse.Type;

export const ReconcileCheckoutInput = Schema.Struct({
  checkoutId: Schema.NonEmptyString,
});
export type ReconcileCheckoutInput = typeof ReconcileCheckoutInput.Type;

export const SetPlanOverrideInput = Schema.Struct({
  planOverride: Schema.optionalKey(Nullable(PlanTier)),
  customFeatures: Schema.optionalKey(PartialPlanFeatures),
  customLimits: Schema.optionalKey(PartialPlanLimits),
  note: Schema.optionalKey(Nullable(Schema.String)),
  expiresAt: Schema.optionalKey(Nullable(Timestamp)),
});
export type SetPlanOverrideInput = typeof SetPlanOverrideInput.Type;

export const AdminInstallationBillingView = Schema.Struct({
  installationId: Schema.Number,
  accountLogin: Schema.String,
  accountType: Schema.Literals(["User", "Organization"]),
  suspended: Schema.Boolean,
  basePlan: PlanTier,
  effectivePlan: PlanTier,
  status: SubscriptionStatus,
  billingInterval: Nullable(BillingInterval),
  polarCustomerId: Nullable(Schema.String),
  polarSubscriptionId: Nullable(Schema.String),
  /** The subscription in the Polar dashboard, when it can be linked. */
  polarSubscriptionUrl: Nullable(Schema.String),
  currentPeriodEnd: Nullable(Timestamp),
  cancelAtPeriodEnd: Schema.Boolean,
  override: Nullable(PlanOverrideView),
  limits: PlanLimits,
  features: PlanFeatures,
  usage: BillingUsageView,
});
export type AdminInstallationBillingView = typeof AdminInstallationBillingView.Type;

/** A super-admin's custom Business deal for one installation, sold through Polar. */
export const CreateBusinessCheckoutInput = Schema.Struct({
  /** Whole US cents; Polar's minimum is 50. */
  priceCents: Schema.Int.check(Schema.isGreaterThanOrEqualTo(50)),
  interval: BillingInterval,
  trialDays: Nullable(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  limits: PartialPlanLimits,
});
export type CreateBusinessCheckoutInput = typeof CreateBusinessCheckoutInput.Type;

export const BusinessCheckoutView = Schema.Struct({
  url: Schema.String,
  productId: Schema.String,
  productName: Schema.String,
});
export type BusinessCheckoutView = typeof BusinessCheckoutView.Type;

export const PlanErrorCode = Schema.Literals([
  "PLAN_FEATURE_LOCKED",
  "PLAN_LIMIT_EXCEEDED",
  "OVER_REPO_LIMIT",
]);
export type PlanErrorCode = typeof PlanErrorCode.Type;

export const PlanErrorPayload = Schema.Struct({
  error: Schema.String,
  code: PlanErrorCode,
  currentPlan: PlanTier,
  requiredPlan: Schema.optionalKey(PlanTier),
  feature: Schema.optionalKey(PlanFeatureKey),
  limit: Schema.optionalKey(PlanLimitKey),
  current: Schema.optionalKey(Schema.Number),
  allowed: Schema.optionalKey(Schema.Number),
  billingUrl: Schema.optionalKey(Schema.String),
});
export type PlanErrorPayload = typeof PlanErrorPayload.Type;
