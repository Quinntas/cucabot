import type { AdminRevenueMetrics, AdminTierRevenue, PlanTier } from "@cucabot/contract";
import {
  type InstallationBillingRow,
  PLAN_DEFINITIONS,
  PLAN_TIERS,
  resolveEffectivePlan,
} from "./catalog.ts";

const round2 = (value: number): number => Math.round(value * 100) / 100;

/** Pure: list-price monthly revenue of one self-serve subscription (Business is custom-priced). */
export const monthlyListPriceUsd = (
  tier: PlanTier,
  interval: InstallationBillingRow["billingInterval"],
): number => {
  const def = PLAN_DEFINITIONS[tier];
  if (interval === "year") {
    return def.yearlyPriceUsd === null ? 0 : def.yearlyPriceUsd / 12;
  }
  return def.monthlyPriceUsd ?? 0;
};

/**
 * Pure: company revenue from every installation's billing row. Installations without a row are
 * on Free. MRR counts subscriptions Polar is charging for (active or past due) at list price;
 * trials, operator overrides and custom-priced Business deals add no MRR.
 */
export const revenueSummary = (
  rows: ReadonlyArray<InstallationBillingRow>,
  totalInstallations: number,
  now: Date,
  billingEnabled: boolean,
): AdminRevenueMetrics => {
  const tiers = new Map<PlanTier, { installations: number; paying: number; mrrUsd: number }>(
    PLAN_TIERS.map((tier) => [tier, { installations: 0, paying: 0, mrrUsd: 0 }]),
  );
  let paying = 0;
  let trialing = 0;
  let pastDue = 0;
  let canceling = 0;
  let business = 0;
  let overrides = 0;
  let mrr = 0;
  let selfServePaying = 0;

  for (const row of rows) {
    const resolved = resolveEffectivePlan(row, now, billingEnabled);
    const tier = tiers.get(resolved.effectivePlan);
    if (tier !== undefined) {
      tier.installations += 1;
    }
    if (resolved.override !== null) {
      overrides += 1;
    }
    if (!billingEnabled || resolved.basePlan === "free") {
      continue;
    }
    if (row.status === "trialing") {
      trialing += 1;
      continue;
    }
    // Paid access also holds through `trialing`, but only these are being charged.
    if (row.status !== "active" && row.status !== "past_due") {
      continue;
    }
    paying += 1;
    // Credited to the plan the installation is on, so each tier's paying count is part of its
    // installations even when an override moves a paying customer to another tier.
    if (tier !== undefined) {
      tier.paying += 1;
    }
    if (row.status === "past_due") {
      pastDue += 1;
    }
    if (row.cancelAtPeriodEnd) {
      canceling += 1;
    }
    if (resolved.basePlan === "business") {
      business += 1;
      continue;
    }
    const monthly = monthlyListPriceUsd(resolved.basePlan, row.billingInterval);
    mrr += monthly;
    selfServePaying += 1;
    if (tier !== undefined) {
      tier.mrrUsd += monthly;
    }
  }

  // Installations without a billing row resolve to Free (or Business when self-hosted).
  const unbilled = Math.max(0, totalInstallations - rows.length);
  const defaultTier = tiers.get(billingEnabled ? "free" : "business");
  if (defaultTier !== undefined) {
    defaultTier.installations += unbilled;
  }

  const byTier: Array<AdminTierRevenue> = PLAN_TIERS.map((tier) => {
    const entry = tiers.get(tier) ?? { installations: 0, paying: 0, mrrUsd: 0 };
    return {
      tier,
      installations: entry.installations,
      paying: entry.paying,
      mrrUsd: round2(entry.mrrUsd),
    };
  });

  return {
    billingEnabled,
    mrrUsd: round2(mrr),
    arrUsd: round2(mrr * 12),
    arpaUsd: selfServePaying === 0 ? null : round2(mrr / selfServePaying),
    paying,
    trialing,
    pastDue,
    cancelingAtPeriodEnd: canceling,
    businessSubscriptions: business,
    overrides,
    conversionRate: totalInstallations === 0 ? null : paying / totalInstallations,
    byTier,
  };
};
