import { describe, expect, test } from "bun:test";
import {
  agentStats,
  cycleTime,
  digestText,
  distribution,
  findingStats,
  overview,
  type PullFacts,
} from "../src/index.ts";

const HOUR = 60 * 60 * 1000;
const at = (hours: number) => new Date(Date.UTC(2026, 10, 1) + hours * HOUR);

const pull = (overrides: Partial<PullFacts>): PullFacts => ({
  number: 1,
  repoId: 1,
  author: "ada",
  state: "merged",
  openedAt: at(0),
  firstReviewAt: at(2),
  mergedAt: at(10),
  ...overrides,
});

describe("metrics", () => {
  test("distribution computes median and p75 in hours", () => {
    expect(distribution([1, 2, 3, 4].map((hours) => hours * HOUR))).toEqual({
      count: 4,
      medianHours: 2,
      p75Hours: 3,
    });
    expect(distribution([])).toEqual({ count: 0, medianHours: null, p75Hours: null });
  });

  test("cycle time breakdown", () => {
    const result = cycleTime([
      pull({}),
      pull({ number: 2, firstReviewAt: at(4), mergedAt: null, state: "open" }),
    ]);
    expect(result.timeToFirstReview.medianHours).toBe(2);
    expect(result.timeToMerge).toEqual({ count: 1, medianHours: 10, p75Hours: 10 });
    expect(result.reviewToMerge.medianHours).toBe(8);
  });

  test("finding acceptance rate", () => {
    const stats = findingStats([
      { severity: "high", category: "bug", status: "fixed" },
      { severity: "low", category: "style", status: "dismissed" },
      { severity: "high", category: "bug", status: "fixed" },
      { severity: "medium", category: "bug", status: "open" },
    ]);
    expect(stats.acceptanceRate).toBe(0.67);
    expect(stats.bySeverity).toEqual({ high: 2, low: 1, medium: 1 });
  });

  test("agent stats and digest", () => {
    const runs = [
      { kind: "review", status: "succeeded", model: "m", durationMillis: 4000 },
      { kind: "review", status: "failed", model: "m", durationMillis: 2000 },
    ] as const;
    expect(agentStats(runs)).toEqual([
      { kind: "review", runs: 2, succeeded: 1, failed: 1, averageSeconds: 3 },
    ]);
    const text = digestText("acme", overview(7, [pull({})], [], runs));
    expect(text).toContain("acme");
    expect(text).toContain("review: 1/2 succeeded");
  });
});
