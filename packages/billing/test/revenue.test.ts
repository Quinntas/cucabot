import { describe, expect, test } from "bun:test";
import type { InstallationBillingRow } from "../src/catalog.ts";
import { monthlyListPriceUsd, revenueSummary } from "../src/revenue.ts";

const now = new Date("2026-06-15T12:00:00Z");

const makeRow = (overrides: Partial<InstallationBillingRow> = {}): InstallationBillingRow => ({
  installationId: 1,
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

const tier = (summary: ReturnType<typeof revenueSummary>, name: string) =>
  summary.byTier.find((entry) => entry.tier === name);

describe("revenue summary", () => {
  test("yearly plans count as a twelfth of the yearly price", () => {
    expect(monthlyListPriceUsd("plus", "month")).toBe(49);
    expect(monthlyListPriceUsd("pro", "year")).toBeCloseTo(1990 / 12);
    expect(monthlyListPriceUsd("business", "month")).toBe(0);
  });

  test("MRR counts active and past-due self-serve subscriptions at list price", () => {
    const summary = revenueSummary(
      [
        makeRow({ installationId: 1, plan: "plus", status: "active", billingInterval: "month" }),
        makeRow({ installationId: 2, plan: "pro", status: "past_due", billingInterval: "month" }),
        makeRow({ installationId: 3, plan: "pro", status: "trialing", billingInterval: "month" }),
        makeRow({ installationId: 4, plan: "pro", status: "canceled", billingInterval: "month" }),
      ],
      10,
      now,
      true,
    );
    expect(summary.mrrUsd).toBe(49 + 199);
    expect(summary.arrUsd).toBe((49 + 199) * 12);
    expect(summary.paying).toBe(2);
    expect(summary.pastDue).toBe(1);
    expect(summary.trialing).toBe(1);
    expect(summary.arpaUsd).toBe(124);
    expect(summary.conversionRate).toBeCloseTo(0.2);
    expect(tier(summary, "pro")).toEqual({ tier: "pro", installations: 2, paying: 1, mrrUsd: 199 });
    // The canceled row and the six without a billing row are on Free.
    expect(tier(summary, "free")?.installations).toBe(7);
  });

  test("Business deals and operator overrides add no MRR", () => {
    const summary = revenueSummary(
      [
        makeRow({ installationId: 1, plan: "business", status: "active", billingInterval: "year" }),
        makeRow({ installationId: 2, planOverride: "pro", overrideNote: "Design partner" }),
        makeRow({
          installationId: 3,
          plan: "plus",
          status: "active",
          billingInterval: "year",
          cancelAtPeriodEnd: true,
        }),
      ],
      3,
      now,
      true,
    );
    expect(summary.businessSubscriptions).toBe(1);
    expect(summary.overrides).toBe(1);
    expect(summary.cancelingAtPeriodEnd).toBe(1);
    expect(summary.mrrUsd).toBeCloseTo(490 / 12, 2);
    expect(summary.paying).toBe(2);
    expect(tier(summary, "pro")).toMatchObject({ installations: 1, paying: 0, mrrUsd: 0 });
    expect(tier(summary, "business")).toMatchObject({ installations: 1, paying: 1, mrrUsd: 0 });
  });

  test("a paying customer moved by an override counts on the plan they are on", () => {
    const summary = revenueSummary(
      [
        makeRow({
          plan: "pro",
          status: "active",
          billingInterval: "month",
          planOverride: "business",
          overrideNote: "Upgraded for a pilot",
        }),
      ],
      1,
      now,
      true,
    );
    expect(tier(summary, "pro")).toEqual({ tier: "pro", installations: 0, paying: 0, mrrUsd: 0 });
    expect(tier(summary, "business")).toEqual({
      tier: "business",
      installations: 1,
      paying: 1,
      mrrUsd: 199,
    });
    // Every tier's paying installations are part of its installations.
    for (const entry of summary.byTier) {
      expect(entry.paying).toBeLessThanOrEqual(entry.installations);
    }
    expect(summary.mrrUsd).toBe(199);
  });

  test("an expired override falls back to the paid plan", () => {
    const summary = revenueSummary(
      [
        makeRow({
          planOverride: "business",
          overrideExpiresAt: new Date("2026-01-01T00:00:00Z"),
        }),
      ],
      1,
      now,
      true,
    );
    expect(tier(summary, "free")?.installations).toBe(1);
    expect(tier(summary, "business")?.installations).toBe(0);
  });

  test("self-hosted: everyone is on Business and nothing is billed", () => {
    const summary = revenueSummary([], 4, now, false);
    expect(summary.billingEnabled).toBe(false);
    expect(summary.mrrUsd).toBe(0);
    expect(summary.paying).toBe(0);
    expect(summary.arpaUsd).toBeNull();
    expect(tier(summary, "business")?.installations).toBe(4);
  });
});
