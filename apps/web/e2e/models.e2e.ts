import type {
  CredentialView,
  InstallationBillingView,
  InstallationSummary,
  Me,
  RepositoryView,
  ScopedSettingsView,
  SpendStatusView,
} from "@cucabot/contract";
import { expect, type Locator, type Page, test } from "@playwright/test";

const INSTALLATION = 1;

/** Set `E2E_SCREENSHOTS=<dir>` to save the screenshots used in PRs and docs. */
const SCREENSHOTS = process.env["E2E_SCREENSHOTS"];

const shot = async (target: Page | Locator, name: string) => {
  if (SCREENSHOTS !== undefined) {
    await target.screenshot({ path: `${SCREENSHOTS}/${name}.png` });
  }
};

/** Waits for running open animations (zoom-in-95) so boxes are at full size. */
const settle = (page: Page) =>
  page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished)));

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

const repositories = [] satisfies ReadonlyArray<RepositoryView>;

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
    reviewsUsed: 0,
    agentRunsUsed: 0,
    enabledRepos: 0,
    membersCount: 1,
    invitesCount: 0,
    customGuidelinesCount: 0,
  },
  override: null,
  salesUrl: null,
  catalog: [],
} satisfies InstallationBillingView;

const spend = {
  state: "ok",
  spentUsd: 1,
  capUsd: null,
  warnPercent: 80,
  overCap: "downgrade",
  ratio: null,
  since: "2026-12-01T00:00:00.000Z",
} satisfies SpendStatusView;

const settings = {
  settings: {},
  effective: {},
  configuredSecrets: [],
  inheritedSecrets: [],
} satisfies ScopedSettingsView;

const credentials = [
  {
    id: "c1",
    repoId: null,
    provider: "anthropic",
    kind: "api_key",
    label: "Anthropic prod",
    baseUrl: null,
    options: {},
    reviewModel: "claude-opus-5-5",
    fastModel: "claude-haiku-5-5",
    variants: { review: { effort: "high", fastMode: true }, fast: { effort: "low" } },
    isDefault: true,
    createdAt: "2026-12-10T10:00:00.000Z",
  },
  {
    id: "c2",
    repoId: null,
    provider: "openai",
    kind: "api_key",
    label: "OpenAI",
    baseUrl: null,
    options: {},
    reviewModel: "gpt-6.2-sol",
    fastModel: null,
    variants: {},
    isDefault: false,
    createdAt: "2026-12-09T10:00:00.000Z",
  },
] satisfies ReadonlyArray<CredentialView>;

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
      return path.endsWith("/api-key") ? json({ id: "c3" }, 201) : json({ acknowledged: true });
    }
    const routes: Record<string, unknown> = {
      "/api/me": me,
      "/api/installations": installations,
      [`${base}/repositories`]: repositories,
      [`${base}/billing`]: billing,
      [`${base}/spend`]: spend,
      [`${base}/settings`]: settings,
      [`${base}/credentials`]: credentials,
    };
    return path in routes
      ? json(routes[path])
      : json({ error: "NotFound", message: `No fixture for ${path}` }, 404);
  });
  return writes;
};

test("selects open as a dropdown below the trigger", async ({ page }) => {
  await mockApi(page);
  await page.goto(`/${INSTALLATION}/models`);
  await page.getByRole("button", { name: "Add API key" }).click();
  const dialog = page.getByRole("dialog");
  const trigger = dialog.getByRole("combobox", { name: "Provider" });
  // Measure first (an open select hides the rest of the page from the a11y
  // tree), once the dialog's open animation has finished.
  await settle(page);
  const triggerBox = await trigger.boundingBox();
  await trigger.click();
  const listbox = page.getByRole("listbox");
  await expect(listbox).toBeVisible();
  await settle(page);
  const listBox = await listbox.boundingBox();
  if (triggerBox === null || listBox === null) {
    throw new Error("missing bounding boxes");
  }
  // Popper positioning: the list starts below the trigger (not centred on the
  // selected item), lines up with its left edge and is at least as wide.
  expect(listBox.y).toBeGreaterThanOrEqual(triggerBox.y + triggerBox.height);
  expect(Math.abs(listBox.x - triggerBox.x)).toBeLessThan(1);
  expect(listBox.width).toBeGreaterThanOrEqual(triggerBox.width - 1);
  await shot(page, "select-dropdown");
});

test("model variants: pick effort and fast mode, saved with the credential", async ({ page }) => {
  const writes = await mockApi(page);
  await page.goto(`/${INSTALLATION}/models`);

  // Saved variants show under each model in the credentials table.
  await expect(page.getByText("High · Fast")).toBeVisible();
  await expect(page.getByText("Low", { exact: true })).toBeVisible();
  // Per-repo models come from repo credentials; the overrides card is gone.
  await expect(page.getByText(/Model overrides/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Use account" })).toHaveCount(0);
  await shot(page, "models-table");

  await page.getByRole("button", { name: "Add API key" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "Provider" }).click();
  await page.getByRole("option", { name: "Anthropic" }).click();
  await dialog.getByLabel("API key").fill("sk-ant-test");

  const reviewOptions = dialog.getByRole("button", { name: /^Review model options/ });
  await expect(reviewOptions).toHaveText(/High/);
  await reviewOptions.click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitemradio", { name: /^High/ })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await settle(page);
  await shot(page, "variant-menu");
  await menu.getByRole("menuitemradio", { name: /^Max/ }).click();
  await expect(reviewOptions).toHaveText(/Max/);

  await reviewOptions.click();
  await page
    .getByRole("menu")
    .getByRole("group")
    .filter({ hasText: "Fast mode" })
    .getByRole("menuitemradio", { name: "On" })
    .click();
  await expect(reviewOptions).toHaveText(/Max · Fast/);
  await settle(page);
  await shot(dialog, "add-api-key-dialog");

  await dialog.getByRole("button", { name: "Add credential" }).click();
  await expect
    .poll(() => writes.find((write) => write.path.endsWith("/credentials/api-key"))?.body)
    .toMatchObject({
      provider: "anthropic",
      reviewModel: "claude-fable-5-2",
      variants: { review: { effort: "max", fastMode: true } },
    });
});

test("models without variant controls show no picker", async ({ page }) => {
  await mockApi(page);
  await page.goto(`/${INSTALLATION}/models`);
  await page.getByRole("button", { name: "Add API key" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "Provider" }).click();
  await page.getByRole("option", { name: "OpenCode Go" }).click();
  await expect(dialog.getByRole("button", { name: /model options/ })).toHaveCount(0);
});
