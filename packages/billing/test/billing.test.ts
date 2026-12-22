import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import {
  businessProductMetadata,
  clampInsightsDays,
  clampMaxChangedLines,
  currentQuotaWindow,
  externalCustomerIdFor,
  installationIdFromSubscription,
  type InstallationBillingRow,
  matchProductToPlan,
  parseExternalCustomerId,
  parsePolarMetadata,
  PLAN_DEFINITIONS,
  planFromSubscription,
  type PolarSubscriptionMetadataSource,
  requiredPlanForFeature,
  resolveEffectivePlan,
} from "../src/catalog.ts";
import {
  OverRepoLimitError,
  PlanFeatureError,
  PlanLimitError,
  toPlanErrorPayload,
} from "../src/errors.ts";

const makeRow = (overrides: Partial<InstallationBillingRow> = {}): InstallationBillingRow => ({
  installationId: 42,
  plan: "free",
  billingInterval: null,
  status: "free",
  polarCustomerId: null,
  polarSubscriptionId: null,
  polarProductId: null,
  currentPeriodStart: null,
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  polarMetadataFeatures: {},
  polarMetadataLimits: {},
  planOverride: null,
  customFeatures: {},
  customLimits: {},
  overrideNote: null,
  overrideExpiresAt: null,
  overrideUpdatedBy: null,
  lastPolarEventAt: null,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
  ...overrides,
});

describe("billing catalog & entitlement resolution", () => {
  const now = new Date("2026-06-15T12:00:00Z");

  test("self-hosted bypass enables every feature and unlimited limits", () => {
    const resolved = resolveEffectivePlan(null, now, false);
    expect(resolved.billingMode).toBe("self_hosted");
    expect(resolved.effectivePlan).toBe("business");
    expect(resolved.features.ciFixer).toBe(true);
    expect(resolved.features.jiraIntegration).toBe(true);
    expect(resolved.limits.maxEnabledRepos).toBeNull();
    expect(resolved.limits.reviewsPerMonth).toBeNull();
  });

  test("null row defaults to Free tier when enforced", () => {
    const resolved = resolveEffectivePlan(null, now, true);
    expect(resolved.billingMode).toBe("enforced");
    expect(resolved.effectivePlan).toBe("free");
    expect(resolved.features.reviewFixer).toBe(false);
    expect(resolved.features.ciFixer).toBe(false);
    expect(resolved.limits.maxEnabledRepos).toBe(PLAN_DEFINITIONS.free.limits.maxEnabledRepos);
    expect(resolved.limits.reviewsPerMonth).toBe(PLAN_DEFINITIONS.free.limits.reviewsPerMonth);
  });

  test("past_due keeps paid tier active while canceled/revoked/unpaid drops to Free", () => {
    const pastDue = resolveEffectivePlan(
      makeRow({ plan: "pro", status: "past_due", billingInterval: "month" }),
      now,
      true,
    );
    expect(pastDue.basePlan).toBe("pro");
    expect(pastDue.effectivePlan).toBe("pro");
    expect(pastDue.features.ciFixer).toBe(true);

    for (const status of ["canceled", "revoked", "unpaid"] as const) {
      const inactive = resolveEffectivePlan(makeRow({ plan: "pro", status }), now, true);
      expect(inactive.basePlan).toBe("free");
      expect(inactive.effectivePlan).toBe("free");
      expect(inactive.features.ciFixer).toBe(false);
    }
  });

  test("precedence: tier defaults < polar metadata < operator overrides", () => {
    const resolved = resolveEffectivePlan(
      makeRow({
        plan: "plus",
        status: "active",
        polarMetadataFeatures: { ciFixer: true, jiraIntegration: true },
        polarMetadataLimits: { maxEnabledRepos: 25, reviewsPerMonth: 500 },
        planOverride: "business",
        customFeatures: { jiraIntegration: false },
        customLimits: { maxEnabledRepos: 100, reviewsPerMonth: null },
        overrideNote: "Custom annual deal",
        overrideUpdatedBy: "ops@cucabot.com",
      }),
      now,
      true,
    );

    expect(resolved.basePlan).toBe("plus");
    expect(resolved.effectivePlan).toBe("business");
    expect(resolved.features.ciFixer).toBe(true);
    expect(resolved.features.jiraIntegration).toBe(false);
    expect(resolved.limits.maxEnabledRepos).toBe(100);
    expect(resolved.limits.reviewsPerMonth).toBeNull();
    expect(resolved.override?.note).toBe("Custom annual deal");
  });

  test("expired operator overrides stop taking effect", () => {
    const resolved = resolveEffectivePlan(
      makeRow({
        plan: "free",
        status: "free",
        planOverride: "pro",
        customLimits: { maxEnabledRepos: 99 },
        overrideExpiresAt: new Date("2026-06-01T00:00:00Z"),
      }),
      now,
      true,
    );
    expect(resolved.effectivePlan).toBe("free");
    expect(resolved.limits.maxEnabledRepos).toBe(PLAN_DEFINITIONS.free.limits.maxEnabledRepos);
  });

  test("requiredPlanForFeature returns lowest tier enabling each feature", () => {
    expect(requiredPlanForFeature("reviewFixer")).toBe("plus");
    expect(requiredPlanForFeature("hostedFallbackModel")).toBe("plus");
    expect(requiredPlanForFeature("ciFixer")).toBe("pro");
    expect(requiredPlanForFeature("jiraIntegration")).toBe("pro");
  });
});

describe("quota windows, clamping & polar metadata", () => {
  test("currentQuotaWindow uses Polar billing period for active subscriptions and UTC month for Free", () => {
    const now = new Date("2026-06-15T12:00:00Z");
    const freeWindow = currentQuotaWindow(null, now);
    expect(freeWindow.start.toISOString()).toBe("2026-06-01T00:00:00.000Z");
    expect(freeWindow.end.toISOString()).toBe("2026-07-01T00:00:00.000Z");

    const paidStart = new Date("2026-06-10T08:30:00Z");
    const paidEnd = new Date("2026-07-10T08:30:00Z");
    const paidWindow = currentQuotaWindow(
      makeRow({
        plan: "plus",
        status: "active",
        currentPeriodStart: paidStart,
        currentPeriodEnd: paidEnd,
      }),
      now,
    );
    expect(paidWindow.start.toISOString()).toBe(paidStart.toISOString());
    expect(paidWindow.end.toISOString()).toBe(paidEnd.toISOString());
  });

  test("clampMaxChangedLines treats 0 as unbounded and caps to plan ceiling", () => {
    expect(clampMaxChangedLines(0, 50)).toBe(50);
    expect(clampMaxChangedLines(150, 50)).toBe(50);
    expect(clampMaxChangedLines(25, 50)).toBe(25);
    expect(clampMaxChangedLines(0, null)).toBe(0);
    expect(clampMaxChangedLines(500, null)).toBe(500);
  });

  test("clampInsightsDays caps requested days to plan window", () => {
    expect(clampInsightsDays(30, 7)).toBe(7);
    expect(clampInsightsDays(7, 30)).toBe(7);
    expect(clampInsightsDays(365, null)).toBe(365);
  });

  test("parsePolarMetadata parses installationId, plan, features, and limits including unlimited", () => {
    const parsed = parsePolarMetadata({
      installationId: "12345",
      plan: "business",
      feature_ciFixer: "true",
      slackDigest: false,
      limit_maxEnabledRepos: "200",
      reviewsPerMonth: "unlimited",
      agentRunsPerMonth: -1,
      ignoredKey: "abc",
    });
    expect(parsed.installationId).toBe(12345);
    expect(parsed.plan).toBe("business");
    expect(parsed.features).toEqual({ ciFixer: true, slackDigest: false });
    expect(parsed.limits).toEqual({
      maxEnabledRepos: 200,
      reviewsPerMonth: null,
      agentRunsPerMonth: null,
    });
  });

  test("paid plans carry their prices and a capped hosted model", () => {
    expect([PLAN_DEFINITIONS.plus.monthlyPriceUsd, PLAN_DEFINITIONS.plus.yearlyPriceUsd]).toEqual([
      49, 490,
    ]);
    expect([PLAN_DEFINITIONS.pro.monthlyPriceUsd, PLAN_DEFINITIONS.pro.yearlyPriceUsd]).toEqual([
      199, 1990,
    ]);
    expect(PLAN_DEFINITIONS.free.limits.hostedModelRunsPerMonth).toBe(0);
    expect(PLAN_DEFINITIONS.plus.limits.hostedModelRunsPerMonth).toBe(100);
    expect(PLAN_DEFINITIONS.pro.limits.hostedModelRunsPerMonth).toBe(400);
    expect(PLAN_DEFINITIONS.business.limits.hostedModelRunsPerMonth).toBeNull();
    expect(resolveEffectivePlan(null, new Date(), false).limits.hostedModelRunsPerMonth).toBeNull();
    expect(parsePolarMetadata({ limit_hostedModelRunsPerMonth: "250" }).limits).toEqual({
      hostedModelRunsPerMonth: 250,
    });
  });

  test("externalCustomerId round-trips cleanly", () => {
    const ext = externalCustomerIdFor(987654);
    expect(ext).toBe("inst_987654");
    expect(parseExternalCustomerId(ext)).toBe(987654);
    expect(parseExternalCustomerId("user_123")).toBeNull();
  });

  test("matchProductToPlan maps configured Polar product IDs", () => {
    const products = {
      plusMonthly: Option.some("prod_plus_m"),
      plusYearly: Option.some("prod_plus_y"),
      proMonthly: Option.some("prod_pro_m"),
      proYearly: Option.none(),
      businessMonthly: Option.some("prod_biz_m"),
      businessYearly: Option.none(),
    };
    expect(matchProductToPlan(products, "prod_plus_m")).toEqual({
      tier: "plus",
      interval: "month",
    });
    expect(matchProductToPlan(products, "prod_biz_m")).toEqual({
      tier: "business",
      interval: "month",
    });
    expect(matchProductToPlan(products, "unknown")).toBeNull();
  });

  test("toPlanErrorPayload formats structured 402 responses", () => {
    const featurePayload = toPlanErrorPayload(
      new PlanFeatureError({
        installationId: 7,
        feature: "ciFixer",
        currentPlan: "plus",
        requiredPlan: "pro",
        message: "CI Fixer requires Pro",
      }),
      "https://cucabot.com/",
    );
    expect(featurePayload).toEqual({
      error: "CI Fixer requires Pro",
      code: "PLAN_FEATURE_LOCKED",
      currentPlan: "plus",
      requiredPlan: "pro",
      feature: "ciFixer",
      billingUrl: "https://cucabot.com/7/billing",
    });

    const limitPayload = toPlanErrorPayload(
      new PlanLimitError({
        installationId: 7,
        limit: "reviewsPerMonth",
        current: 30,
        allowed: 30,
        currentPlan: "free",
        message: "Limit reached",
      }),
      "https://cucabot.com",
    );
    expect(limitPayload.code).toBe("PLAN_LIMIT_EXCEEDED");
    expect(limitPayload.allowed).toBe(30);

    const overPayload = toPlanErrorPayload(
      new OverRepoLimitError({
        installationId: 7,
        enabledRepos: 5,
        maxEnabledRepos: 2,
        currentPlan: "free",
        message: "Over repo limit",
      }),
      "https://cucabot.com",
    );
    expect(overPayload.code).toBe("OVER_REPO_LIMIT");
    expect(overPayload.current).toBe(5);
  });
});

// What Polar sends after someone pays through a Business checkout link: the private product
// carries the plan and installation, and the customer is new to Polar.
const businessSubscription = (
  overrides: Partial<PolarSubscriptionMetadataSource> = {},
): PolarSubscriptionMetadataSource => ({
  metadata: {},
  product_id: "prod_business_acme",
  product: {
    metadata: businessProductMetadata(77, { maxEnabledRepos: 200, reviewsPerMonth: null }),
  },
  customer: { metadata: {}, external_id: null },
  ...overrides,
});

describe("custom Business deals through Polar", () => {
  const now = new Date("2026-06-15T12:00:00Z");
  const products = {
    plusMonthly: Option.some("prod_plus_m"),
    plusYearly: Option.some("prod_plus_y"),
    proMonthly: Option.some("prod_pro_m"),
    proYearly: Option.some("prod_pro_y"),
    businessMonthly: Option.none(),
    businessYearly: Option.none(),
  };

  test("product metadata names the plan, the installation and the limits", () => {
    expect(businessProductMetadata(77, { maxEnabledRepos: 200, reviewsPerMonth: null })).toEqual({
      plan: "business",
      installationId: "77",
      limit_maxEnabledRepos: 200,
      limit_reviewsPerMonth: "unlimited",
    });
    for (const key of Object.keys(businessProductMetadata(1, PLAN_DEFINITIONS.pro.limits))) {
      expect(key.length).toBeLessThanOrEqual(40);
    }
  });

  test("a private Business product puts the right installation on Business", () => {
    const subscription = businessSubscription();
    expect(installationIdFromSubscription(subscription)).toBe(77);

    const plan = planFromSubscription(subscription, products, undefined);
    expect(plan.tier).toBe("business");
    expect(plan.limits).toEqual({ maxEnabledRepos: 200, reviewsPerMonth: null });

    const resolved = resolveEffectivePlan(
      makeRow({
        installationId: 77,
        plan: plan.tier,
        status: "active",
        billingInterval: "year",
        polarProductId: subscription.product_id,
        polarMetadataLimits: plan.limits,
        polarMetadataFeatures: plan.features,
      }),
      now,
      true,
    );
    expect(resolved.effectivePlan).toBe("business");
    expect(resolved.features.complianceScan).toBe(true);
    expect(resolved.limits.maxEnabledRepos).toBe(200);
    expect(resolved.limits.reviewsPerMonth).toBeNull();
  });

  test("subscription metadata still wins over the product", () => {
    const subscription = businessSubscription({ metadata: { installationId: "12" } });
    expect(installationIdFromSubscription(subscription)).toBe(12);
  });

  test("self-serve subscriptions resolve as before", () => {
    const subscription: PolarSubscriptionMetadataSource = {
      metadata: {},
      product_id: "prod_pro_y",
      product: { metadata: {} },
      customer: { metadata: {}, external_id: "inst_31" },
    };
    expect(installationIdFromSubscription(subscription)).toBe(31);
    expect(planFromSubscription(subscription, products, undefined).tier).toBe("pro");
    expect(planFromSubscription(subscription, undefined, "plus").tier).toBe("plus");
  });
});
