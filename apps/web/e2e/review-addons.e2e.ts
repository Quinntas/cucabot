import type {
  ImpactView,
  InstallationBillingView,
  InstallationSummary,
  Me,
  MemoryView,
  RepositoryView,
  ReviewDetailView,
  ScopedSettingsView,
} from "@cucabot/contract";
import { expect, type Page, test } from "@playwright/test";

const INSTALLATION = 1;
const SHOTS = process.env["E2E_SCREENSHOTS"];

const me = {
  userId: "u1",
  email: "admin@example.com",
  name: "Ada Admin",
  linkedAccounts: [],
  memberships: [{ installationId: INSTALLATION, role: "admin" }],
} satisfies Me;

const installations = [
  { id: INSTALLATION, account: "acme", type: "Organization", suspended: false, role: "admin" },
] satisfies ReadonlyArray<InstallationSummary>;

const repositories = [
  {
    id: 10,
    installationId: INSTALLATION,
    owner: "acme",
    name: "app",
    defaultBranch: "main",
    private: true,
    enabled: true,
    indexedSha: null,
    indexedAt: null,
  },
] satisfies ReadonlyArray<RepositoryView>;

const billing = {
  installationId: INSTALLATION,
  billingMode: "self_hosted",
  basePlan: "business",
  effectivePlan: "business",
  status: "active",
  billingInterval: null,
  cancelAtPeriodEnd: false,
  currentPeriodStart: null,
  currentPeriodEnd: null,
  hasPolarCustomer: false,
  overRepoLimit: false,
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
    maxEnabledRepos: null,
    maxMembers: null,
    reviewsPerMonth: null,
    agentRunsPerMonth: null,
    insightsHistoryDays: null,
    maxCustomGuidelines: null,
    maxChangedLinesPerReview: null,
    hostedModelRunsPerMonth: null,
  },
  usage: {
    periodStart: "2026-12-01T00:00:00.000Z",
    periodEnd: "2027-01-01T00:00:00.000Z",
    reviewsUsed: 3,
    agentRunsUsed: 5,
    enabledRepos: 1,
    membersCount: 1,
    invitesCount: 0,
    customGuidelinesCount: 0,
  },
  override: null,
  salesUrl: null,
  catalog: [],
} satisfies InstallationBillingView;

const settings = {
  settings: {
    mcpServers: [
      {
        slot: 1,
        name: "linear",
        url: "https://mcp.linear.app/mcp",
        allowedTools: ["search_issues"],
      },
    ],
    webSearch: { provider: "brave" },
  },
  effective: {
    mcpServers: [
      {
        slot: 1,
        name: "linear",
        url: "https://mcp.linear.app/mcp",
        allowedTools: ["search_issues"],
      },
    ],
    webSearch: { provider: "brave" },
    defaults: { research: { mcp: true, webSearch: true } },
  },
  configuredSecrets: ["web_search_key", "mcp_token_1"],
  inheritedSecrets: [],
} satisfies ScopedSettingsView;

const impact = {
  sinceDays: 30,
  totals: {
    findings: 42,
    fixed: 27,
    dismissed: 6,
    unaddressed: 4,
    open: 5,
    blockersCaught: 9,
    blockersFixed: 8,
  },
  resolutionRate: 27 / 37,
  bySeverity: [
    { key: "critical", total: 3, fixed: 3, resolutionRate: 1 },
    { key: "high", total: 11, fixed: 9, resolutionRate: 0.9 },
    { key: "medium", total: 18, fixed: 11, resolutionRate: 0.69 },
    { key: "low", total: 10, fixed: 4, resolutionRate: 0.5 },
  ],
  byCategory: [
    { key: "bug", total: 20, fixed: 15, resolutionRate: 0.83 },
    { key: "security", total: 8, fixed: 7, resolutionRate: 0.88 },
    { key: "performance", total: 14, fixed: 5, resolutionRate: 0.45 },
  ],
  weekly: [
    { week: "2026-11-16", found: 9, fixed: 5 },
    { week: "2026-11-23", found: 12, fixed: 8 },
    { week: "2026-11-30", found: 11, fixed: 7 },
    { week: "2026-12-07", found: 10, fixed: 7 },
  ],
  recentFixes: [
    {
      id: "f1",
      repoId: 10,
      repo: "acme/app",
      prNumber: 128,
      title: "Refund is charged twice on retry",
      path: "src/billing/refund.ts",
      blocker: true,
      severity: "high",
      category: "bug",
      status: "fixed",
      updatedAt: "2026-12-12T10:00:00Z",
    },
  ],
  topRules: [
    {
      id: "m1",
      pattern: "Money values are integer cents, never floats",
      category: "convention",
      state: "active",
      appliedCount: 14,
      reinforcedCount: 6,
      weakenedCount: 1,
      hitRate: 6 / 7,
    },
  ],
} satisfies ImpactView;

const memories = [
  {
    id: "m1",
    repoId: 10,
    category: "convention",
    pattern: "Money values are integer cents, never floats",
    rationale: "Float rounding broke refunds",
    pathGlob: null,
    confidence: 0.94,
    observations: 4,
    state: "active",
    pinned: false,
    edited: false,
    disabled: false,
    lastSeenAt: "2026-12-12T10:00:00Z",
    appliedCount: 14,
    reinforcedCount: 6,
    weakenedCount: 1,
  },
  {
    id: "m2",
    repoId: 10,
    category: "convention",
    pattern: "Never log request bodies",
    rationale: "Taught with @cucabot remember by alice",
    pathGlob: null,
    confidence: 0.75,
    observations: 2,
    state: "pending",
    pinned: false,
    edited: false,
    disabled: false,
    lastSeenAt: "2026-12-13T10:00:00Z",
    source: "acme/app#131 (remember)",
    appliedCount: 0,
    reinforcedCount: 1,
    weakenedCount: 0,
  },
] satisfies ReadonlyArray<MemoryView>;

const fixAllPrompt = [
  "Fix the open review findings on acme/app#128 (Refund retries).",
  "",
  "1. [high · blocker] src/billing/refund.ts:42 — Refund is charged twice on retry",
].join("\n");

const review = {
  id: "r1",
  installationId: INSTALLATION,
  repoId: 10,
  repoFullName: "acme/app",
  prNumber: 128,
  prUrl: "https://github.com/acme/app/pull/128",
  source: "pr",
  status: "succeeded",
  verdict: "needs_changes",
  title: "Refund retries",
  author: "bob",
  headSha: "abc1234",
  headRef: "feat/refunds",
  baseRef: "main",
  incremental: false,
  sensitivity: "medium",
  model: "anthropic:claude-sonnet-5-5",
  summary: "Adds retrying to refunds.",
  durationMillis: 42_000,
  createdAt: "2026-12-12T09:00:00Z",
  metrics: {
    reviewedFiles: 4,
    additions: 120,
    deletions: 12,
    totalFindings: 2,
    blockerCount: 1,
    secretCount: 0,
    resolvedSinceLastCount: 0,
    avgConfidence: 0.86,
    bySeverity: { critical: 0, high: 1, medium: 1, low: 0, info: 0 },
    byCategory: [{ category: "bug", count: 2 }],
    byStatus: { open: 1, fixed: 0, dismissed: 0, unaddressed: 1 },
  },
  filePaths: ["src/billing/refund.ts", "package.json"],
  omittedFiles: [],
  guidelinesApplied: ["AGENTS.md"],
  resolvedTitles: [],
  secrets: [],
  findings: [
    {
      fingerprint: "fp1",
      path: "src/billing/refund.ts",
      line: 42,
      endLine: 44,
      severity: "high",
      category: "bug",
      blocker: true,
      confidence: 0.92,
      title: "Refund is charged twice on retry",
      explanation: "The retry loop re-sends the charge without the idempotency key.",
      suggestion: null,
      placement: "inline",
      status: "open",
      evidence: "traced",
      commentId: 1,
    },
    {
      fingerprint: "fp2",
      path: "src/billing/refund.ts",
      line: 80,
      endLine: null,
      severity: "medium",
      category: "bug",
      blocker: false,
      confidence: 0.7,
      title: "Timeout is not configurable",
      explanation: "The timeout is hard-coded.",
      suggestion: null,
      placement: "inline",
      status: "unaddressed",
      evidence: "possible",
      commentId: 2,
    },
  ],
  risk: {
    level: "high",
    score: 7,
    factors: ["touches billing code", "1 blocking finding", "1 vulnerable dependency"],
  },
  approval: {
    mode: "shadow",
    eligible: false,
    approve: false,
    reasons: ["merge risk is high (max low)", "touches src/billing/refund.ts"],
  },
  dependencyFindings: [
    {
      kind: "vulnerability",
      severity: "critical",
      blocking: true,
      ecosystem: "npm",
      package: "lodash",
      version: "4.17.20",
      path: "package.json",
      title: "Prototype pollution in lodash",
      detail: "GHSA-xxxx",
      fixedIn: "4.17.21",
    },
  ],
  fixAllPrompt,
} satisfies ReviewDetailView;

const partialReview = {
  ...review,
  id: "partial",
  verdict: "ready_to_merge",
  omittedFiles: [{ path: "src/huge.ts", changes: 3000, reason: "max-file-lines" }],
} satisfies ReviewDetailView;

/** Serves a signed-in admin's API from fixtures; records the writes. */
const mockApi = async (page: Page) => {
  const writes: Array<{ method: string; path: string; body: unknown }> = [];
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const base = `/api/installations/${INSTALLATION}`;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (request.method() !== "GET") {
      writes.push({ method: request.method(), path, body: request.postDataJSON() as unknown });
      return json({ acknowledged: true });
    }
    const routes: Record<string, unknown> = {
      "/api/me": me,
      "/api/installations": installations,
      [`${base}/repositories`]: repositories,
      [`${base}/settings`]: settings,
      [`${base}/billing`]: billing,
      [`${base}/impact`]: impact,
      [`${base}/memories`]: memories,
      [`${base}/reviews/r1`]: review,
      [`${base}/reviews/partial`]: partialReview,
    };
    return path in routes
      ? json(routes[path])
      : json({ error: "NotFound", message: `No fixture for ${path}` }, 404);
  });
  return writes;
};

const shot = async (page: Page, name: string) => {
  if (SHOTS !== undefined) {
    await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
  }
};

test("Impact shows the resolution rate, trend, and most useful rules", async ({ page }) => {
  await mockApi(page);
  await page.goto(`/${INSTALLATION}/impact`);
  await expect(page.getByRole("heading", { name: "Impact" })).toBeVisible();
  await expect(page.getByText("Resolution rate")).toBeVisible();
  await expect(page.getByText("73%").first()).toBeVisible();
  await expect(page.getByText("Refund is charged twice on retry")).toBeVisible();
  await expect(page.getByText("Money values are integer cents, never floats")).toBeVisible();
  await shot(page, "impact");
});

test("a review shows merge risk, the approval decision, dependency alerts, and the fix-all prompt", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await mockApi(page);
  await page.goto(`/${INSTALLATION}/reviews/r1`);
  await expect(page.getByText("Merge policy")).toBeVisible();
  await expect(page.getByText("touches billing code")).toBeVisible();
  await expect(page.getByText("Prototype pollution in lodash")).toBeVisible();
  await expect(page.getByText("traced").first()).toBeVisible();
  await expect(page.getByText("Unaddressed: 1")).toBeVisible();
  await shot(page, "review-merge-policy");
  await page.getByRole("button", { name: "Copy fix-all prompt" }).click();
  await expect(page.getByRole("button", { name: "Copied prompt" })).toBeVisible();
  // Windows clipboards hand text back with CRLF line endings.
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied.replaceAll("\r\n", "\n")).toBe(fixAllPrompt);
});

test("a review that left files out says so instead of looking good", async ({ page }) => {
  await mockApi(page);
  await page.goto(`/${INSTALLATION}/reviews/partial`);
  await expect(page.getByText("Partly Reviewed")).toBeVisible();
  await expect(page.getByText("Code Looks Good")).toHaveCount(0);
  await page.getByRole("tab", { name: /Files/ }).click();
  await expect(page.getByText("Not reviewed (1)")).toBeVisible();
  await expect(page.getByText("These files are over the review limits.")).toBeVisible();
  await shot(page, "review-partial");
});

test("pending memories wait for approval and show usage", async ({ page }) => {
  const writes = await mockApi(page);
  await page.goto(`/${INSTALLATION}/memory`);
  await expect(page.getByText("Money values are integer cents, never floats")).toBeVisible();
  await page.getByRole("tab", { name: /Pending/ }).click();
  await expect(page.getByText("Never log request bodies")).toBeVisible();
  await shot(page, "memory-pending");
  await page.getByRole("button", { name: "Approve" }).click();
  await expect
    .poll(() => writes.find((write) => write.path.endsWith("/memories/m2"))?.body)
    .toEqual({ approved: true });
});

test("settings expose merge policy, routing, security, and context tabs", async ({ page }) => {
  await mockApi(page);
  await page.goto(`/${INSTALLATION}/settings`);
  const openTab = async (tab: string, card: string) => {
    await page.getByRole("tab", { name: tab }).click();
    await expect(page.getByText(card, { exact: true })).toBeVisible();
    await expect(page.getByRole("tabpanel")).toHaveCSS("opacity", "1");
    await shot(page, `settings-${tab.toLowerCase().replaceAll(/[^a-z]+/g, "-")}`);
  };
  await openTab("Merge Policy", "Auto-approval");
  await openTab("Routing", "Reviewers and size");
  await openTab("Security", "Infrastructure as code");
  await openTab("Context & Memory", "Instructions and research");
});

test("the split suggestion is on by default and its threshold hides when it's off", async ({
  page,
}) => {
  await mockApi(page);
  await page.goto(`/${INSTALLATION}/settings`);
  await page.getByRole("tab", { name: "Routing" }).click();
  const toggle = page.getByRole("switch", { name: "Suggest splitting large pull requests" });
  const threshold = page.getByLabel("Suggest a split above this many changed lines");
  await expect(toggle).toBeChecked();
  await expect(threshold).toBeVisible();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(threshold).toHaveCount(0);
  await shot(page, "settings-split-off");
});

test("integrations list MCP servers and web search", async ({ page }) => {
  await mockApi(page);
  await page.goto(`/${INSTALLATION}/integrations`);
  await expect(page.getByText("MCP servers", { exact: true })).toBeVisible();
  await expect(page.getByText("Web search", { exact: true })).toBeVisible();
  await shot(page, "integrations");
  await page.getByText("MCP servers", { exact: true }).click();
  await expect(page.getByRole("button", { name: "Remove linear" })).toBeVisible();
  await shot(page, "integrations-mcp");
});
