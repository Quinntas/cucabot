import { describe, expect, test } from "bun:test";
import {
  agentStats,
  calibrationSuggestions,
  categoryAcceptance,
  severityAcceptance,
  cycleTime,
  digestText,
  distribution,
  findingStats,
  overview,
  type PullFacts,
  trendBuckets,
  usageTotals,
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

  test("finding acceptance rate counts both fixed and resolved as acted on", () => {
    const stats = findingStats([
      { severity: "high", category: "bug", status: "fixed" },
      { severity: "low", category: "style", status: "dismissed" },
      { severity: "high", category: "bug", status: "resolved" },
      { severity: "medium", category: "bug", status: "open" },
    ]);
    expect(stats.acceptanceRate).toBe(0.67);
    expect(stats.bySeverity).toEqual({ high: 2, low: 1, medium: 1 });
  });

  test("usageTotals, categoryAcceptance, and trendBuckets aggregate telemetry", () => {
    const runs = [
      {
        kind: "review",
        status: "succeeded" as const,
        model: "claude-sonnet-4-5",
        durationMillis: 4000,
        createdAt: at(0),
        details: {
          usage: {
            inputTokens: 10_000,
            outputTokens: 500,
            cachedInputTokens: 6_000,
            estimatedCostUsd: 0.02,
          },
        },
      },
      {
        kind: "review",
        status: "succeeded" as const,
        model: "claude-sonnet-4-5",
        durationMillis: 2000,
        createdAt: at(48),
        details: {
          usage: {
            inputTokens: 5_000,
            outputTokens: 250,
            cachedInputTokens: 2_000,
            estimatedCostUsd: 0.01,
          },
        },
      },
    ];
    expect(usageTotals(runs)).toEqual({
      inputTokens: 15_000,
      outputTokens: 750,
      cachedInputTokens: 8_000,
      estimatedCostUsd: 0.03,
    });
    const findingsList = [
      { severity: "high", category: "security", status: "fixed" as const, createdAt: at(1) },
      { severity: "low", category: "style", status: "dismissed" as const, createdAt: at(2) },
      { severity: "medium", category: "security", status: "resolved" as const, createdAt: at(49) },
    ];
    expect(categoryAcceptance(findingsList)).toEqual([
      { category: "security", total: 2, actedOn: 2, dismissed: 0, acceptanceRate: 1 },
      { category: "style", total: 1, actedOn: 0, dismissed: 1, acceptanceRate: 0 },
    ]);
    const trends = trendBuckets(7, findingsList, runs);
    expect(trends).toHaveLength(2);
    expect(trends[0]).toMatchObject({ reviews: 1, findings: 2, actedOn: 1, dismissed: 1 });
    expect(trends[1]).toMatchObject({ reviews: 1, findings: 1, actedOn: 1, dismissed: 0 });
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

const closedFinding = (category: string, severity: string, status: "fixed" | "dismissed") => ({
  category,
  severity,
  status,
});
const repeat = <A>(count: number, item: A): ReadonlyArray<A> =>
  Array.from({ length: count }, () => item);

describe("calibration", () => {
  test("severityAcceptance orders by severity", () => {
    expect(
      severityAcceptance([
        closedFinding("bug", "low", "dismissed"),
        closedFinding("bug", "critical", "fixed"),
      ]).map((item) => [item.severity, item.acceptanceRate]),
    ).toEqual([
      ["critical", 1],
      ["low", 0],
    ]);
  });

  test("suggests muting a mostly dismissed category, never security", () => {
    const findings = [
      ...repeat(6, closedFinding("style", "low", "dismissed")),
      closedFinding("style", "low", "fixed"),
      ...repeat(6, closedFinding("security", "medium", "dismissed")),
      ...repeat(3, closedFinding("bug", "high", "fixed")),
    ];
    expect(calibrationSuggestions(findings)).toEqual([
      {
        kind: "mute_category",
        category: "style",
        reason: "6 of 7 closed style findings were dismissed.",
      },
    ]);
  });

  test("suggests a sensitivity change only with enough closed findings", () => {
    expect(calibrationSuggestions(repeat(19, closedFinding("bug", "high", "fixed")))).toEqual([]);
    expect(calibrationSuggestions(repeat(20, closedFinding("bug", "high", "fixed")))).toEqual([
      {
        kind: "raise_sensitivity",
        reason: "100% of 20 closed findings were acted on, so there's room for more.",
      },
    ]);
    const noisy = [
      ...repeat(4, closedFinding("bug", "high", "fixed")),
      ...repeat(4, closedFinding("bug", "high", "dismissed")),
      ...repeat(4, closedFinding("performance", "medium", "dismissed")),
      ...repeat(4, closedFinding("architecture", "medium", "dismissed")),
      ...repeat(4, closedFinding("test", "low", "dismissed")),
    ];
    expect(calibrationSuggestions(noisy).map((item) => item.kind)).toEqual(["lower_sensitivity"]);
  });
});
