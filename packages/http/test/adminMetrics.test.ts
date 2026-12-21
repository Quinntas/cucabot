import { describe, expect, test } from "bun:test";
import type { AdminRevenueMetrics } from "@cucabot/contract";
import type { CompanySnapshot, HealthReport, MetricsSnapshot } from "@cucabot/insights";
import { adminMetricsView } from "../src/billing.ts";

const company: CompanySnapshot = {
  generatedAt: "2026-12-21T00:00:00.000Z",
  windowDays: 30,
  users: {
    total: 10,
    new30d: 4,
    newPrev30d: 2,
    newGrowth: 1,
    active1d: 2,
    active7d: 5,
    active30d: 8,
    stickiness: 0.25,
  },
  installations: {
    total: 3,
    organizations: 2,
    personal: 1,
    suspended: 0,
    new30d: 1,
    newPrev30d: 1,
    newGrowth: 0,
    active30d: 2,
    activePrev30d: 1,
    activeGrowth: 1,
    activationRate: 2 / 3,
    members: 6,
    avgMembers: 2,
    repositories: 9,
    enabledRepositories: 4,
    indexedRepositories: 3,
  },
  usage: {
    reviews30d: 20,
    reviewsPrev30d: 10,
    reviewsGrowth: 1,
    pullRequestsReviewed30d: 15,
    findings30d: 30,
    findingsActedOn30d: 12,
    actedOnRate: 0.8,
    agentRuns30d: 40,
    failedRuns30d: 2,
    failureRate: 0.05,
    avgReviewSeconds: 42.5,
    inputTokens30d: 1000,
    outputTokens30d: 200,
    llmCost30dUsd: 4,
    llmCostPrev30dUsd: 2,
    llmCostGrowth: 1,
    llmCostMonthUsd: 3,
    costPerReviewUsd: 0.2,
  },
  weekly: [],
  topInstallations: [
    {
      installationId: 7,
      accountLogin: "acme",
      plan: "free",
      reviews30d: 20,
      agentRuns30d: 40,
      llmCost30dUsd: 4,
      lastActiveAt: null,
    },
  ],
};

const revenue: AdminRevenueMetrics = {
  billingEnabled: true,
  mrrUsd: 49,
  arrUsd: 588,
  arpaUsd: 49,
  paying: 1,
  trialing: 0,
  pastDue: 0,
  cancelingAtPeriodEnd: 0,
  businessSubscriptions: 0,
  overrides: 0,
  conversionRate: 1 / 3,
  byTier: [],
};

const health: HealthReport = {
  status: "degraded",
  checks: {
    database: { ok: true, latencyMs: 3 },
    queue: { ok: false, ready: 12, running: 2, oldestReadySeconds: 900 },
  },
};

const ops: MetricsSnapshot = {
  jobs: [
    {
      kind: "review",
      queued: 10,
      running: 1,
      failed24h: 2,
      queueLagSeconds: 1,
      durationSeconds: 5,
    },
    {
      kind: "index",
      queued: 2,
      running: 1,
      failed24h: 1,
      queueLagSeconds: null,
      durationSeconds: null,
    },
  ],
  oldestReadySeconds: 900,
  runs24h: [
    { kind: "review", succeeded: 8, failed: 1, skipped: 1 },
    { kind: "summary", succeeded: 3, failed: 2, skipped: 0 },
  ],
  llmErrors24h: 2,
  month: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, estimatedCostUsd: 0 },
};

describe("adminMetricsView", () => {
  test("totals the last day of jobs and runs into service health", () => {
    expect(adminMetricsView(company, revenue, health, ops).service).toEqual({
      status: "degraded",
      databaseLatencyMs: 3,
      queueReady: 12,
      queueRunning: 2,
      oldestReadySeconds: 900,
      failedJobs24h: 3,
      runs24h: 15,
      failedRuns24h: 3,
      llmErrors24h: 2,
    });
  });

  test("keeps each installation's plan when billing is on, Business when self-hosted", () => {
    expect(adminMetricsView(company, revenue, health, ops).topInstallations[0]?.plan).toBe("free");
    const selfHosted = adminMetricsView(
      company,
      { ...revenue, billingEnabled: false },
      health,
      ops,
    );
    expect(selfHosted.topInstallations[0]?.plan).toBe("business");
  });
});
