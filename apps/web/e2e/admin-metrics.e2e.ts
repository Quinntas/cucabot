import type {
  AdminInstallationBillingView,
  AdminMetricsView,
  InstallationSummary,
  Me,
} from "@cucabot/contract";
import { expect, type Page, test } from "@playwright/test";

/** Set `E2E_SCREENSHOTS=<dir>` to save the screenshots used in PRs and docs. */
const SCREENSHOTS = process.env["E2E_SCREENSHOTS"];

const operator = {
  userId: "u1",
  email: "operator@example.com",
  name: "Ada Operator",
  linkedAccounts: [],
  memberships: [{ installationId: 1, role: "admin" }],
  isSuperAdmin: true,
} satisfies Me;

const installations = [
  { id: 1, account: "acme", type: "Organization", suspended: false, role: "admin" },
] satisfies ReadonlyArray<InstallationSummary>;

const WEEKS = [
  "2026-10-05",
  "2026-10-12",
  "2026-10-19",
  "2026-10-26",
  "2026-11-02",
  "2026-11-09",
  "2026-11-16",
  "2026-11-23",
  "2026-11-30",
  "2026-12-07",
  "2026-12-14",
  "2026-12-21",
];

const metrics = {
  generatedAt: new Date().toISOString(),
  windowDays: 30,
  users: {
    total: 1284,
    new30d: 212,
    newPrev30d: 160,
    newGrowth: 0.325,
    active1d: 96,
    active7d: 301,
    active30d: 640,
    stickiness: 0.15,
  },
  installations: {
    total: 342,
    organizations: 251,
    personal: 91,
    suspended: 4,
    new30d: 48,
    newPrev30d: 40,
    newGrowth: 0.2,
    active30d: 198,
    activePrev30d: 176,
    activeGrowth: 0.125,
    activationRate: 198 / 342,
    members: 1105,
    avgMembers: 1105 / 342,
    repositories: 4810,
    enabledRepositories: 1220,
    indexedRepositories: 1013,
  },
  revenue: {
    billingEnabled: true,
    mrrUsd: 6874.17,
    arrUsd: 82_490,
    arpaUsd: 98.2,
    paying: 72,
    trialing: 9,
    pastDue: 3,
    cancelingAtPeriodEnd: 2,
    businessSubscriptions: 2,
    overrides: 6,
    conversionRate: 72 / 342,
    byTier: [
      { tier: "free", installations: 255, paying: 0, mrrUsd: 0 },
      { tier: "plus", installations: 52, paying: 46, mrrUsd: 2254 },
      { tier: "pro", installations: 30, paying: 24, mrrUsd: 4620.17 },
      { tier: "business", installations: 5, paying: 2, mrrUsd: 0 },
    ],
  },
  usage: {
    reviews30d: 9120,
    reviewsPrev30d: 7600,
    reviewsGrowth: 0.2,
    pullRequestsReviewed30d: 6430,
    findings30d: 18_400,
    findingsActedOn30d: 7900,
    actedOnRate: 0.71,
    agentRuns30d: 15_200,
    failedRuns30d: 310,
    failureRate: 0.021,
    avgReviewSeconds: 74.2,
    inputTokens30d: 1_840_000_000,
    outputTokens30d: 96_000_000,
    llmCost30dUsd: 2310.55,
    llmCostPrev30dUsd: 2050.1,
    llmCostGrowth: 0.127,
    llmCostMonthUsd: 1620.4,
    costPerReviewUsd: 0.2534,
  },
  weekly: WEEKS.map((week, index) => ({
    week,
    newUsers: 30 + index * 4,
    totalUsers: 800 + index * 40,
    newInstallations: 6 + (index % 4),
    totalInstallations: 260 + index * 7,
    activeInstallations: 120 + index * 6,
    reviews: 1500 + index * 70,
    agentRuns: 2600 + index * 90,
    llmCostUsd: 380 + index * 12.5,
  })),
  topInstallations: [
    {
      installationId: 7,
      accountLogin: "globex",
      plan: "pro",
      reviews30d: 1320,
      agentRuns30d: 2210,
      llmCost30dUsd: 402.12,
      lastActiveAt: new Date().toISOString(),
    },
    {
      installationId: 1,
      accountLogin: "acme",
      plan: "plus",
      reviews30d: 880,
      agentRuns30d: 1400,
      llmCost30dUsd: 233.9,
      lastActiveAt: null,
    },
  ],
  service: {
    status: "degraded",
    databaseLatencyMs: 4,
    queueReady: 38,
    queueRunning: 6,
    oldestReadySeconds: 720,
    failedJobs24h: 5,
    runs24h: 540,
    failedRuns24h: 9,
    llmErrors24h: 3,
  },
} satisfies AdminMetricsView;

const mockApi = async (page: Page, me: Me = operator) => {
  const requested: Array<string> = [];
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    requested.push(path);
    const routes: Record<string, unknown> = {
      "/api/me": me,
      "/api/installations": installations,
      "/api/admin/metrics": metrics,
      "/api/admin/installations": [] satisfies ReadonlyArray<AdminInstallationBillingView>,
    };
    return route.fulfill({
      status: path in routes ? 200 : 404,
      contentType: "application/json",
      body: JSON.stringify(
        path in routes ? routes[path] : { error: "NotFound", message: `No fixture for ${path}` },
      ),
    });
  });
  return requested;
};

test("company metrics: growth, revenue, usage and service health", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await mockApi(page);
  await page.goto("/admin");

  await expect(page.getByRole("heading", { name: "Company metrics" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Metrics" })).toHaveAttribute("aria-current", "page");

  // Growth KPIs, with the change against the previous window.
  await expect(page.getByText("1,284", { exact: true })).toBeVisible();
  await expect(page.getByText("+33%", { exact: true })).toBeVisible();
  await expect(page.getByText("96 today · 301 this week · 15% DAU/MAU")).toBeVisible();

  // Revenue.
  await expect(page.getByText("$6,874", { exact: true })).toBeVisible();
  await expect(page.getByText("$82,490 ARR")).toBeVisible();
  await expect(page.getByText("3 past due · 2 canceling")).toBeVisible();

  // Usage: spend rising is shown as a rise, with its sign.
  await expect(page.getByText("$2,310.55", { exact: true })).toBeVisible();
  await expect(page.getByText("$0.253 per review · $1,620.40 this month")).toBeVisible();

  // Charts render one figure per chart card.
  await expect(page.locator(".recharts-surface").first()).toBeVisible();
  expect(await page.locator(".recharts-responsive-container").count()).toBe(7);

  // Top installations and service health.
  await expect(page.getByRole("row").filter({ hasText: "globex" })).toContainText("2,210");
  await expect(page.getByText("Degraded")).toBeVisible();
  await expect(page.getByText("12m")).toBeVisible();

  if (SCREENSHOTS !== undefined) {
    // A full-page capture resizes the viewport, which restarts the chart animations: size it
    // to the page first, then let the charts finish drawing in.
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: 1440, height });
    await page.waitForTimeout(2000);
    await page.screenshot({ path: `${SCREENSHOTS}/admin-metrics.png` });
  }

  // The admin tabs lead to the plan overrides.
  await page.getByRole("link", { name: "Plan overrides" }).click();
  await expect(page.getByRole("heading", { name: "Plan overrides" })).toBeVisible();
});

test("only super-admins can open the metrics", async ({ page }) => {
  const requested = await mockApi(page, { ...operator, isSuperAdmin: false });
  await page.goto("/admin");
  await expect(page.getByText("Super-admin access required")).toBeVisible();
  expect(requested).not.toContain("/api/admin/metrics");
});
