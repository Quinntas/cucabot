import type {
  AdminInstallationBillingView,
  BusinessCheckoutView,
  InstallationSummary,
  Me,
} from "@cucabot/contract";
import { expect, type Page, test } from "@playwright/test";

/** Set `E2E_SCREENSHOTS=<dir>` to save the screenshots used in PRs and docs. */
const SCREENSHOTS = process.env["E2E_SCREENSHOTS"];

const me = {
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

const features = {
  reviewFixer: false,
  releaseNotes: false,
  threadAutoReply: false,
  ciTokens: false,
  slackDigest: false,
  hostedFallbackModel: false,
  ciFixer: false,
  dependencyBundler: false,
  complianceScan: false,
  sharedRules: false,
  orgMemoryNorms: false,
  jiraIntegration: false,
  clickupIntegration: false,
  notionIntegration: false,
};

const limits = {
  maxEnabledRepos: 2,
  maxMembers: 2,
  reviewsPerMonth: 30,
  agentRunsPerMonth: 20,
  insightsHistoryDays: 7,
  maxCustomGuidelines: 5,
  maxChangedLinesPerReview: 20_000,
  hostedModelRunsPerMonth: 0,
};

const usage = {
  periodStart: "2026-12-01T00:00:00.000Z",
  periodEnd: "2027-01-01T00:00:00.000Z",
  reviewsUsed: 3,
  agentRunsUsed: 1,
  enabledRepos: 1,
  membersCount: 1,
  invitesCount: 0,
  customGuidelinesCount: 0,
};

const SUBSCRIPTION_URL = "https://polar.sh/dashboard/example/sales/subscriptions/sub_1";

const rows = [
  {
    installationId: 1,
    accountLogin: "acme",
    accountType: "Organization",
    suspended: false,
    basePlan: "free",
    effectivePlan: "free",
    status: "free",
    billingInterval: null,
    polarCustomerId: null,
    polarSubscriptionId: null,
    polarSubscriptionUrl: null,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    override: null,
    limits,
    features,
    usage,
  },
  {
    installationId: 2,
    accountLogin: "globex",
    accountType: "Organization",
    suspended: false,
    basePlan: "business",
    effectivePlan: "business",
    status: "active",
    billingInterval: "year",
    polarCustomerId: "cus_1",
    polarSubscriptionId: "sub_1",
    polarSubscriptionUrl: SUBSCRIPTION_URL,
    currentPeriodEnd: "2027-12-01T00:00:00.000Z",
    cancelAtPeriodEnd: false,
    override: null,
    limits: { ...limits, maxEnabledRepos: null },
    features,
    usage,
  },
] satisfies ReadonlyArray<AdminInstallationBillingView>;

const created = {
  url: "https://buy.polar.sh/polar_cl_example",
  productId: "prod_1",
  productName: "cucabot Business – acme",
} satisfies BusinessCheckoutView;

const mockApi = async (page: Page) => {
  const writes: Array<{ method: string; path: string; body: unknown }> = [];
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (request.method() !== "GET") {
      writes.push({ method: request.method(), path, body: request.postDataJSON() as unknown });
      return path.endsWith("/business-checkout") ? json(created) : json({ acknowledged: true });
    }
    const routes: Record<string, unknown> = {
      "/api/me": me,
      "/api/installations": installations,
      "/api/admin/installations": rows,
    };
    return path in routes
      ? json(routes[path])
      : json({ error: "NotFound", message: `No fixture for ${path}` }, 404);
  });
  return writes;
};

test("business checkout link: price, interval, trial and limits go to the server", async ({
  page,
}) => {
  const writes = await mockApi(page);
  await page.goto("/admin/plans");

  // The subscribed installation links to its subscription in Polar.
  const globex = page.getByRole("row").filter({ hasText: "globex" });
  await expect(globex.getByRole("link", { name: "View in Polar" })).toHaveAttribute(
    "href",
    SUBSCRIPTION_URL,
  );

  await page
    .getByRole("row")
    .filter({ hasText: "acme" })
    .getByRole("button", { name: "Business link" })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Business checkout link · acme")).toBeVisible();
  await dialog.getByLabel("Price (USD)").fill("$6,000");
  await dialog.getByLabel("Trial days (optional)").fill("14");
  await dialog.getByRole("combobox", { name: "maxEnabledRepos limit" }).click();
  await page.getByRole("option", { name: "Custom" }).click();
  await dialog.getByRole("spinbutton", { name: "maxEnabledRepos value" }).fill("200");
  if (SCREENSHOTS !== undefined) {
    await dialog.screenshot({ path: `${SCREENSHOTS}/business-checkout-form.png` });
  }
  await dialog.getByRole("button", { name: "Create checkout link" }).click();

  await expect(dialog.getByText(created.url)).toBeVisible();
  if (SCREENSHOTS !== undefined) {
    await dialog.screenshot({ path: `${SCREENSHOTS}/business-checkout-link.png` });
  }
  expect(writes).toEqual([
    {
      method: "POST",
      path: "/api/admin/installations/1/business-checkout",
      body: {
        priceCents: 600_000,
        interval: "year",
        trialDays: 14,
        limits: { maxEnabledRepos: 200 },
      },
    },
  ]);
});

test("an existing Business subscription shows in the dialog", async ({ page }) => {
  await mockApi(page);
  await page.goto("/admin/plans");
  await page
    .getByRole("row")
    .filter({ hasText: "globex" })
    .getByRole("button", { name: "Business link" })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/Already subscribed/)).toBeVisible();
  await expect(dialog.getByRole("link", { name: "View in Polar" })).toBeVisible();
});
