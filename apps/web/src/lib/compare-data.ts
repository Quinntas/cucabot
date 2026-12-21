import { LANDING_PLANS } from "#lib/landing-data";

const planPrice = (tier: "plus" | "pro"): number =>
  LANDING_PLANS.find((plan) => plan.tier === tier)?.monthlyPriceUsd ?? 0;

/** Monthly prices from the landing page, so comparison copy never drifts from pricing. */
export const PLUS_MONTHLY_USD = planPrice("plus");
export const PRO_MONTHLY_USD = planPrice("pro");

const free = LANDING_PLANS.find((plan) => plan.tier === "free");
export const FREE_REPOS = free?.limits.maxEnabledRepos ?? 0;
export const FREE_REVIEWS = free?.limits.reviewsPerMonth ?? 0;

/** When the competitor facts below were last checked against their public pages. */
export const COMPARE_CHECKED = "December 2026";
