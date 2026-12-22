import type {
  InstallationBillingView,
  InstallationSummary,
  Me,
  RepositoryView,
  ScopedSettingsView,
  SpendStatusView,
  WebhookDeliveryView,
} from "@cucabot/contract";
import { expect, type Page, test } from "@playwright/test";

const INSTALLATION = 1;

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

const spend = {
  state: "warning",
  spentUsd: 42.5,
  capUsd: 50,
  warnPercent: 80,
  overCap: "downgrade",
  ratio: 0.85,
  since: "2026-12-01T00:00:00.000Z",
} satisfies SpendStatusView;

const settings = {
  settings: { spend: { monthlyCapUsd: 50, warnPercent: 80, overCap: "downgrade" } },
  effective: { spend: { monthlyCapUsd: 50, warnPercent: 80, overCap: "downgrade" } },
  configuredSecrets: [],
  inheritedSecrets: [],
} satisfies ScopedSettingsView;

const deliveries = [
  {
    id: 501,
    guid: "g-501",
    deliveredAt: "2026-12-09T10:00:00Z",
    redelivery: false,
    status: "Invalid HTTP Response: 503",
    statusCode: 503,
    ok: false,
    event: "pull_request",
    action: "opened",
    repositoryId: 10,
    durationSeconds: 10,
  },
  {
    id: 502,
    guid: "g-502",
    deliveredAt: "2026-12-09T10:05:00Z",
    redelivery: false,
    status: "OK",
    statusCode: 200,
    ok: true,
    event: "push",
    action: null,
    repositoryId: 10,
    durationSeconds: 0.3,
  },
] satisfies ReadonlyArray<WebhookDeliveryView>;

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
      return path.endsWith("/redeliver")
        ? json({ redelivered: true }, 202)
        : json({ acknowledged: true });
    }
    const routes: Record<string, unknown> = {
      "/api/me": me,
      "/api/installations": installations,
      [`${base}/repositories`]: repositories,
      [`${base}/billing`]: billing,
      [`${base}/spend`]: spend,
      [`${base}/settings`]: settings,
      [`${base}/webhook-deliveries`]: deliveries,
      [`${base}/audit-log`]: {
        entries: [
          {
            id: "a1",
            repoId: null,
            actorName: "Ada Admin",
            action: "settings.update",
            target: null,
            details: { changed: ["spend.monthlyCapUsd"] },
            createdAt: "2026-12-09T09:00:00Z",
          },
        ],
        nextBefore: null,
      },
    };
    return path in routes
      ? json(routes[path])
      : json({ error: "NotFound", message: `No fixture for ${path}` }, 404);
  });
  return writes;
};

test("Operations shows spend, redelivers a failed webhook, and lists the audit log", async ({
  page,
}) => {
  const writes = await mockApi(page);
  await page.goto(`/${INSTALLATION}/operations`);

  await expect(page.getByRole("heading", { name: "Operations" })).toBeVisible();
  await expect(page.getByText("Nearing the monthly LLM spend cap")).toBeVisible();
  await expect(page.getByText("$42.50").first()).toBeVisible();
  await expect(page.getByLabel("Cap (USD per month)")).toHaveValue("50");

  await page.getByRole("tab", { name: "Webhooks" }).click();
  await expect(page.getByText("pull_request.opened")).toBeVisible();
  await expect(page.getByText("push", { exact: true })).toBeHidden();
  await page.getByRole("button", { name: "Redeliver" }).click();
  await expect
    .poll(() => writes.map((write) => write.path))
    .toContain(`/api/installations/${INSTALLATION}/webhook-deliveries/501/redeliver`);

  await page.getByRole("tab", { name: "Audit log" }).click();
  await expect(page.getByText("settings.update")).toBeVisible();
  await expect(page.getByText("spend.monthlyCapUsd")).toBeVisible();
});

test("saving a spend cap sends the new settings", async ({ page }) => {
  const writes = await mockApi(page);
  await page.goto(`/${INSTALLATION}/operations`);
  await page.getByLabel("Cap (USD per month)").fill("120");
  await page.getByRole("button", { name: "Save" }).click();
  await expect
    .poll(() => writes.find((write) => write.path.endsWith("/settings"))?.body)
    .toEqual({ spend: { monthlyCapUsd: 120, warnPercent: 80, overCap: "downgrade" } });
});
