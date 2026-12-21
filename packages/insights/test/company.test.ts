import { describe, expect, test } from "bun:test";
import { buildWeeklySeries, growthRate, ratioOrNull, weekKeys, weekStart } from "../src/index.ts";

describe("company metrics", () => {
  test("growth is a ratio of the earlier period, null from zero", () => {
    expect(growthRate(15, 10)).toBe(0.5);
    expect(growthRate(5, 10)).toBe(-0.5);
    expect(growthRate(3, 0)).toBeNull();
    expect(ratioOrNull(1, 4)).toBe(0.25);
    expect(ratioOrNull(1, 0)).toBeNull();
  });

  test("weeks start on Monday, UTC", () => {
    // Sunday 2026-12-20 belongs to the week of Monday 2026-12-14.
    expect(weekStart(Date.parse("2026-12-20T23:30:00Z")).toISOString()).toBe(
      "2026-12-14T00:00:00.000Z",
    );
    expect(weekStart(Date.parse("2026-12-21T00:00:00Z")).toISOString()).toBe(
      "2026-12-21T00:00:00.000Z",
    );
    expect(weekKeys(Date.parse("2026-12-23T10:00:00Z"), 3)).toEqual([
      "2026-12-07",
      "2026-12-14",
      "2026-12-21",
    ]);
  });

  test("the weekly series fills quiet weeks and keeps running totals", () => {
    const series = buildWeeklySeries(
      ["2026-12-07", "2026-12-14", "2026-12-21"],
      { users: 100, installations: 20 },
      new Map([
        ["2026-12-07", 5],
        ["2026-12-21", 2],
      ]),
      new Map([["2026-12-14", 3]]),
      new Map([
        ["2026-12-14", { week: "2026-12-14", reviews: 40, runs: 60, active: 7, cost: 1.234567 }],
      ]),
    );
    expect(series.map((point) => point.totalUsers)).toEqual([105, 105, 107]);
    expect(series.map((point) => point.totalInstallations)).toEqual([20, 23, 23]);
    expect(series[0]).toMatchObject({ reviews: 0, agentRuns: 0, activeInstallations: 0 });
    expect(series[1]).toMatchObject({
      newInstallations: 3,
      reviews: 40,
      agentRuns: 60,
      activeInstallations: 7,
      llmCostUsd: 1.2346,
    });
  });
});
