import type { PolarProductIds } from "@cucabot/config";
import {
  type BillingInterval,
  type BillingMode,
  PLAN_FEATURE_KEYS,
  PLAN_LIMIT_KEYS,
  type PartialPlanFeatures,
  type PartialPlanLimits,
  type PlanCatalogItem,
  type PlanFeatureKey,
  type PlanFeatures,
  type PlanLimitKey,
  type PlanLimits,
  type PlanOverrideView,
  type PlanTier,
  type SubscriptionStatus,
} from "@cucabot/contract";
import type { installationBilling } from "@cucabot/db";
import { Option, Predicate } from "effect";

export type InstallationBillingRow = typeof installationBilling.$inferSelect;

export interface PlanDefinition {
  readonly tier: PlanTier;
  readonly name: string;
  readonly tagline: string;
  readonly monthlyPriceUsd: number | null;
  readonly yearlyPriceUsd: number | null;
  readonly contactSales: boolean;
  readonly features: PlanFeatures;
  readonly limits: PlanLimits;
}

export const ALL_FEATURES_ENABLED: PlanFeatures = {
  reviewFixer: true,
  releaseNotes: true,
  threadAutoReply: true,
  ciTokens: true,
  slackDigest: true,
  hostedFallbackModel: true,
  ciFixer: true,
  dependencyBundler: true,
  complianceScan: true,
  sharedRules: true,
  orgMemoryNorms: true,
  jiraIntegration: true,
  clickupIntegration: true,
  notionIntegration: true,
};

export const UNLIMITED_LIMITS: PlanLimits = {
  maxEnabledRepos: null,
  maxMembers: null,
  reviewsPerMonth: null,
  agentRunsPerMonth: null,
  insightsHistoryDays: null,
  maxCustomGuidelines: null,
  maxChangedLinesPerReview: null,
  hostedModelRunsPerMonth: null,
};

/**
 * Single source of truth for tier pricing labels, feature flags, and default limits.
 * Adjust numbers here to tune tier packaging without touching enforcement code.
 */
export const PLAN_DEFINITIONS: Readonly<Record<PlanTier, PlanDefinition>> = {
  free: {
    tier: "free",
    name: "Free",
    tagline: "Core AI code reviews, code graph, memory, and local CLI for small projects.",
    monthlyPriceUsd: 0,
    yearlyPriceUsd: 0,
    contactSales: false,
    features: {
      reviewFixer: false,
      releaseNotes: false,
      threadAutoReply: false,
      ciTokens: false,
      slackDigest: false,
      hostedFallbackModel: false,
      ciFixer: false,
      dependencyBundler: false,
      complianceScan: false,
      sharedRules: false,
      orgMemoryNorms: false,
      jiraIntegration: false,
      clickupIntegration: false,
      notionIntegration: false,
    },
    limits: {
      maxEnabledRepos: 2,
      maxMembers: 2,
      reviewsPerMonth: 30,
      agentRunsPerMonth: 20,
      insightsHistoryDays: 7,
      maxCustomGuidelines: 5,
      maxChangedLinesPerReview: 20_000,
      hostedModelRunsPerMonth: 0,
    },
  },
  plus: {
    tier: "plus",
    name: "Plus",
    tagline: "Interactive PR agents, headless CI tokens, Slack digests, and higher limits.",
    monthlyPriceUsd: 49,
    yearlyPriceUsd: 490,
    contactSales: false,
    features: {
      reviewFixer: true,
      releaseNotes: true,
      threadAutoReply: true,
      ciTokens: true,
      slackDigest: true,
      hostedFallbackModel: true,
      ciFixer: false,
      dependencyBundler: false,
      complianceScan: false,
      sharedRules: false,
      orgMemoryNorms: false,
      jiraIntegration: false,
      clickupIntegration: false,
      notionIntegration: false,
    },
    limits: {
      maxEnabledRepos: 10,
      maxMembers: 10,
      reviewsPerMonth: 250,
      agentRunsPerMonth: 150,
      insightsHistoryDays: 30,
      maxCustomGuidelines: 25,
      maxChangedLinesPerReview: 50_000,
      hostedModelRunsPerMonth: 100,
    },
  },
  pro: {
    tier: "pro",
    name: "Pro",
    tagline:
      "Full automation suite with CI fixer, compliance scans, shared rules, and integrations.",
    monthlyPriceUsd: 199,
    yearlyPriceUsd: 1990,
    contactSales: false,
    features: {
      reviewFixer: true,
      releaseNotes: true,
      threadAutoReply: true,
      ciTokens: true,
      slackDigest: true,
      hostedFallbackModel: true,
      ciFixer: true,
      dependencyBundler: true,
      complianceScan: true,
      sharedRules: true,
      orgMemoryNorms: true,
      jiraIntegration: true,
      clickupIntegration: true,
      notionIntegration: true,
    },
    limits: {
      maxEnabledRepos: 50,
      maxMembers: 50,
      reviewsPerMonth: 1500,
      agentRunsPerMonth: 1000,
      insightsHistoryDays: 90,
      maxCustomGuidelines: 100,
      maxChangedLinesPerReview: 100_000,
      hostedModelRunsPerMonth: 400,
    },
  },
  business: {
    tier: "business",
    name: "Business",
    tagline: "Custom limits, bespoke entitlements, and dedicated onboarding for larger orgs.",
    monthlyPriceUsd: null,
    yearlyPriceUsd: null,
    contactSales: true,
    features: { ...ALL_FEATURES_ENABLED },
    limits: {
      maxEnabledRepos: null,
      maxMembers: null,
      reviewsPerMonth: null,
      agentRunsPerMonth: null,
      insightsHistoryDays: 365,
      maxCustomGuidelines: null,
      maxChangedLinesPerReview: null,
      hostedModelRunsPerMonth: null,
    },
  },
};

export const PLAN_TIERS: ReadonlyArray<PlanTier> = ["free", "plus", "pro", "business"];

export const FEATURE_LABELS: Readonly<Record<PlanFeatureKey, string>> = {
  reviewFixer: "Review Fixer (`fix this`)",
  releaseNotes: "Release Notes generator",
  threadAutoReply: "Automatic review thread replies",
  ciTokens: "Headless CI tokens",
  slackDigest: "Weekly Slack digest",
  hostedFallbackModel: "Hosted fallback model",
  ciFixer: "CI Fixer agent",
  dependencyBundler: "Dependency Bundler agent",
  complianceScan: "SOC 2 Compliance scan",
  sharedRules: "Shared rules repository sync",
  orgMemoryNorms: "Organization-wide memory norms",
  jiraIntegration: "Jira issue validation",
  clickupIntegration: "ClickUp task validation",
  notionIntegration: "Notion summary sync",
};

export const LIMIT_LABELS: Readonly<Record<PlanLimitKey, string>> = {
  maxEnabledRepos: "Enabled repositories",
  maxMembers: "Organization members",
  reviewsPerMonth: "Reviews per billing period",
  agentRunsPerMonth: "Agent runs per billing period",
  insightsHistoryDays: "Insights history window",
  maxCustomGuidelines: "Custom guidelines",
  maxChangedLinesPerReview: "Max changed lines per review",
  hostedModelRunsPerMonth: "Hosted model runs per billing period",
};

export const requiredPlanForFeature = (feature: PlanFeatureKey): PlanTier => {
  for (const tier of PLAN_TIERS) {
    if (PLAN_DEFINITIONS[tier].features[feature]) {
      return tier;
    }
  }
  return "business";
};

/** Paid access stays active during active, trialing, and Polar past_due dunning retries. */
export const isPaidStatusActive = (status: SubscriptionStatus): boolean =>
  status === "active" || status === "trialing" || status === "past_due";

export const externalCustomerIdFor = (installationId: number): string => `inst_${installationId}`;

export const parseExternalCustomerId = (value: string | null | undefined): number | null => {
  if (typeof value !== "string") {
    return null;
  }
  const match = /^inst_(\d+)$/.exec(value.trim());
  if (match?.[1] === undefined) {
    return null;
  }
  const parsed = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
};

export const parsePlanTier = (value: unknown): PlanTier | null =>
  value === "free" || value === "plus" || value === "pro" || value === "business" ? value : null;

const findFeatureKey = (raw: string): PlanFeatureKey | undefined =>
  PLAN_FEATURE_KEYS.find((key) => key === raw);
const findLimitKey = (raw: string): PlanLimitKey | undefined =>
  PLAN_LIMIT_KEYS.find((key) => key === raw);

const parseBooleanLike = (value: unknown): boolean | undefined => {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") {
      return true;
    }
    if (normalized === "false" || normalized === "0") {
      return false;
    }
  }
  return undefined;
};

const parseLimitLike = (value: unknown): number | null | undefined => {
  if (value === null) {
    return null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value < 0) {
      return null;
    }
    return Math.floor(value);
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "unlimited" || normalized === "null" || normalized === "-1") {
      return null;
    }
    const parsed = Number.parseInt(normalized, 10);
    if (Number.isSafeInteger(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return undefined;
};

export const sanitizePartialFeatures = (raw: unknown): PartialPlanFeatures => {
  if (!Predicate.isObject(raw) || Array.isArray(raw)) {
    return {};
  }
  const record = raw as Readonly<Record<string, unknown>>;
  const out: Partial<Record<PlanFeatureKey, boolean>> = {};
  for (const key of PLAN_FEATURE_KEYS) {
    const direct = parseBooleanLike(record[key]);
    if (direct !== undefined) {
      out[key] = direct;
    }
  }
  return out;
};

export const sanitizePartialLimits = (raw: unknown): PartialPlanLimits => {
  if (!Predicate.isObject(raw) || Array.isArray(raw)) {
    return {};
  }
  const record = raw as Readonly<Record<string, unknown>>;
  const out: Partial<Record<PlanLimitKey, number | null>> = {};
  for (const key of PLAN_LIMIT_KEYS) {
    if (Object.hasOwn(record, key)) {
      const parsed = parseLimitLike(record[key]);
      if (parsed !== undefined) {
        out[key] = parsed;
      }
    }
  }
  return out;
};

export interface ParsedPolarMetadata {
  readonly installationId: number | null;
  readonly plan: PlanTier | null;
  readonly features: PartialPlanFeatures;
  readonly limits: PartialPlanLimits;
}

/**
 * Extracts optional installation id, plan tier, and custom feature/limit overrides
 * from Polar product or subscription metadata.
 *
 * Supported keys:
 * - `installationId` or `installation_id`
 * - `plan` or `tier` (`free` | `plus` | `pro` | `business`)
 * - `<featureKey>` or `feature_<featureKey>` (boolean or `"true"`/`"false"`)
 * - `<limitKey>` or `limit_<limitKey>` (non-negative int, `-1`, or `"unlimited"`)
 */
export const parsePolarMetadata = (
  metadata: Readonly<Record<string, unknown>> | null | undefined,
): ParsedPolarMetadata => {
  if (metadata === null || metadata === undefined) {
    return { installationId: null, plan: null, features: {}, limits: {} };
  }
  const rawInst = metadata["installationId"] ?? metadata["installation_id"];
  let installationId: number | null = null;
  if (typeof rawInst === "number" && Number.isSafeInteger(rawInst) && rawInst > 0) {
    installationId = rawInst;
  } else if (typeof rawInst === "string" && /^\d+$/.test(rawInst.trim())) {
    const parsed = Number.parseInt(rawInst.trim(), 10);
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      installationId = parsed;
    }
  }

  const plan = parsePlanTier(metadata["plan"] ?? metadata["tier"]);
  const features: Partial<Record<PlanFeatureKey, boolean>> = {};
  const limits: Partial<Record<PlanLimitKey, number | null>> = {};

  for (const [rawKey, value] of Object.entries(metadata)) {
    const featureKey = findFeatureKey(
      rawKey.startsWith("feature_") ? rawKey.slice("feature_".length) : rawKey,
    );
    if (featureKey !== undefined) {
      const parsed = parseBooleanLike(value);
      if (parsed !== undefined) {
        features[featureKey] = parsed;
      }
      continue;
    }
    const limitKey = findLimitKey(
      rawKey.startsWith("limit_") ? rawKey.slice("limit_".length) : rawKey,
    );
    if (limitKey !== undefined) {
      const parsed = parseLimitLike(value);
      if (parsed !== undefined) {
        limits[limitKey] = parsed;
      }
    }
  }

  return {
    installationId,
    plan,
    features,
    limits,
  };
};

/** The parts of a Polar subscription the webhook reads metadata from. */
export interface PolarSubscriptionMetadataSource {
  readonly metadata: Readonly<Record<string, unknown>> | null | undefined;
  readonly product_id: string;
  readonly product: { readonly metadata: Readonly<Record<string, unknown>> | null | undefined };
  readonly customer: {
    readonly metadata: Readonly<Record<string, unknown>> | null | undefined;
    readonly external_id?: string | null | undefined;
  };
}

/**
 * Pure: the installation a subscription belongs to, from metadata alone. Checked in order:
 * subscription metadata, product metadata (private Business products carry it), customer
 * metadata, then a customer `external_id` of the form `inst_<id>`.
 */
export const installationIdFromSubscription = (
  subscription: PolarSubscriptionMetadataSource,
): number | null =>
  parsePolarMetadata(subscription.metadata).installationId ??
  parsePolarMetadata(subscription.product.metadata).installationId ??
  parsePolarMetadata(subscription.customer.metadata).installationId ??
  parseExternalCustomerId(subscription.customer.external_id);

export interface SubscriptionPlan {
  readonly tier: PlanTier;
  readonly features: PartialPlanFeatures;
  readonly limits: PartialPlanLimits;
}

/** Pure: tier and metadata overrides for a subscription; subscription metadata wins over product. */
export const planFromSubscription = (
  subscription: PolarSubscriptionMetadataSource,
  products: PolarProductIds | undefined,
  existingPlan: PlanTier | undefined,
): SubscriptionPlan => {
  const productMeta = parsePolarMetadata(subscription.product.metadata);
  const subMeta = parsePolarMetadata(subscription.metadata);
  const matched = matchProductToPlan(products, subscription.product_id);
  return {
    tier: subMeta.plan ?? productMeta.plan ?? matched?.tier ?? existingPlan ?? "plus",
    features: { ...productMeta.features, ...subMeta.features },
    limits: { ...productMeta.limits, ...subMeta.limits },
  };
};

/**
 * Pure: metadata for a private Business product sold to one installation. Polar keys are at most
 * 40 characters, and values are strings or numbers, so "unlimited" stands for `null`.
 */
export const businessProductMetadata = (
  installationId: number,
  limits: PartialPlanLimits,
): Readonly<Record<string, string | number>> => {
  const out: Record<string, string | number> = {
    plan: "business",
    installationId: String(installationId),
  };
  for (const key of PLAN_LIMIT_KEYS) {
    const value = limits[key];
    if (value !== undefined) {
      out[`limit_${key}`] = value === null ? "unlimited" : value;
    }
  }
  return out;
};

export interface ResolvedPlanState {
  readonly billingMode: BillingMode;
  readonly basePlan: PlanTier;
  readonly effectivePlan: PlanTier;
  readonly status: SubscriptionStatus;
  readonly billingInterval: BillingInterval | null;
  readonly cancelAtPeriodEnd: boolean;
  readonly currentPeriodStart: Date | null;
  readonly currentPeriodEnd: Date | null;
  readonly hasPolarCustomer: boolean;
  readonly features: PlanFeatures;
  readonly limits: PlanLimits;
  readonly override: PlanOverrideView | null;
}

const isOverrideActive = (row: InstallationBillingRow, now: Date): boolean =>
  row.overrideExpiresAt === null || row.overrideExpiresAt.getTime() > now.getTime();

const hasAnyOverride = (row: InstallationBillingRow): boolean =>
  row.planOverride !== null ||
  Object.keys(sanitizePartialFeatures(row.customFeatures)).length > 0 ||
  Object.keys(sanitizePartialLimits(row.customLimits)).length > 0 ||
  row.overrideNote !== null;

export const resolveEffectivePlan = (
  row: InstallationBillingRow | null,
  now: Date,
  billingEnabled: boolean,
): ResolvedPlanState => {
  if (!billingEnabled) {
    return {
      billingMode: "self_hosted",
      basePlan: "business",
      effectivePlan: "business",
      status: "active",
      billingInterval: null,
      cancelAtPeriodEnd: false,
      currentPeriodStart: null,
      currentPeriodEnd: null,
      hasPolarCustomer: false,
      features: { ...ALL_FEATURES_ENABLED },
      limits: { ...UNLIMITED_LIMITS },
      override: null,
    };
  }

  if (row === null) {
    const def = PLAN_DEFINITIONS.free;
    return {
      billingMode: "enforced",
      basePlan: "free",
      effectivePlan: "free",
      status: "free",
      billingInterval: null,
      cancelAtPeriodEnd: false,
      currentPeriodStart: null,
      currentPeriodEnd: null,
      hasPolarCustomer: false,
      features: { ...def.features },
      limits: { ...def.limits },
      override: null,
    };
  }

  const paidActive = isPaidStatusActive(row.status);
  const basePlan: PlanTier = paidActive ? row.plan : "free";
  const overrideActive = isOverrideActive(row, now);
  const effectivePlan: PlanTier =
    overrideActive && row.planOverride !== null ? row.planOverride : basePlan;

  const baseDef = PLAN_DEFINITIONS[effectivePlan];
  const polarFeatures = paidActive ? sanitizePartialFeatures(row.polarMetadataFeatures) : {};
  const polarLimits = paidActive ? sanitizePartialLimits(row.polarMetadataLimits) : {};
  const opFeatures = overrideActive ? sanitizePartialFeatures(row.customFeatures) : {};
  const opLimits = overrideActive ? sanitizePartialLimits(row.customLimits) : {};

  const features: PlanFeatures = {
    ...baseDef.features,
    ...polarFeatures,
    ...opFeatures,
  };
  const limits: PlanLimits = {
    ...baseDef.limits,
    ...polarLimits,
    ...opLimits,
  };

  const override: PlanOverrideView | null = hasAnyOverride(row)
    ? {
        planOverride: row.planOverride,
        customFeatures: sanitizePartialFeatures(row.customFeatures),
        customLimits: sanitizePartialLimits(row.customLimits),
        note: row.overrideNote,
        expiresAt: row.overrideExpiresAt?.toISOString() ?? null,
        updatedBy: row.overrideUpdatedBy,
      }
    : null;

  return {
    billingMode: "enforced",
    basePlan,
    effectivePlan,
    status: row.status,
    billingInterval: row.billingInterval,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    currentPeriodStart: row.currentPeriodStart,
    currentPeriodEnd: row.currentPeriodEnd,
    hasPolarCustomer: row.polarCustomerId !== null,
    features,
    limits,
    override,
  };
};

export interface QuotaWindow {
  readonly start: Date;
  readonly end: Date;
}

/**
 * Paid subscriptions reset on Polar's billing cycle (`currentPeriodStart..currentPeriodEnd`);
 * Free installations (or rows without a valid period) reset on the 1st of each calendar month UTC.
 */
export const currentQuotaWindow = (row: InstallationBillingRow | null, now: Date): QuotaWindow => {
  if (
    row !== null &&
    isPaidStatusActive(row.status) &&
    row.currentPeriodStart !== null &&
    row.currentPeriodEnd !== null &&
    row.currentPeriodEnd.getTime() > row.currentPeriodStart.getTime() &&
    now.getTime() < row.currentPeriodEnd.getTime()
  ) {
    return { start: row.currentPeriodStart, end: row.currentPeriodEnd };
  }
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0, 0));
  return { start, end };
};

/** Clamps `config.reviews.maxTotalLines` to the plan ceiling; `0` means unlimited in RepoConfig. */
export const clampMaxChangedLines = (requested: number, planCap: number | null): number => {
  if (planCap === null) {
    return requested;
  }
  if (requested === 0) {
    return planCap;
  }
  return Math.min(requested, planCap);
};

export const clampInsightsDays = (requestedDays: number, planCap: number | null): number =>
  planCap === null ? requestedDays : Math.min(requestedDays, planCap);

export const productIdFor = (
  products: PolarProductIds | undefined,
  tier: "plus" | "pro",
  interval: BillingInterval,
): Option.Option<string> => {
  if (products === undefined) {
    return Option.none();
  }
  if (tier === "plus") {
    return interval === "month" ? products.plusMonthly : products.plusYearly;
  }
  return interval === "month" ? products.proMonthly : products.proYearly;
};

export const matchProductToPlan = (
  products: PolarProductIds | undefined,
  productId: string,
): { readonly tier: PlanTier; readonly interval: BillingInterval } | null => {
  if (products === undefined) {
    return null;
  }
  const pairs: ReadonlyArray<readonly [Option.Option<string>, PlanTier, BillingInterval]> = [
    [products.plusMonthly, "plus", "month"],
    [products.plusYearly, "plus", "year"],
    [products.proMonthly, "pro", "month"],
    [products.proYearly, "pro", "year"],
    [products.businessMonthly, "business", "month"],
    [products.businessYearly, "business", "year"],
  ];
  for (const [configured, tier, interval] of pairs) {
    if (Option.isSome(configured) && configured.value === productId) {
      return { tier, interval };
    }
  }
  return null;
};

export const buildCatalogItems = (
  products: PolarProductIds | undefined,
): ReadonlyArray<PlanCatalogItem> =>
  PLAN_TIERS.map((tier) => {
    const def = PLAN_DEFINITIONS[tier];
    const checkoutAvailable =
      tier === "plus" || tier === "pro"
        ? {
            month: Option.isSome(productIdFor(products, tier, "month")),
            year: Option.isSome(productIdFor(products, tier, "year")),
          }
        : { month: false, year: false };
    return {
      tier: def.tier,
      name: def.name,
      tagline: def.tagline,
      monthlyPriceUsd: def.monthlyPriceUsd,
      yearlyPriceUsd: def.yearlyPriceUsd,
      contactSales: def.contactSales,
      checkoutAvailable,
      features: def.features,
      limits: def.limits,
    };
  });
