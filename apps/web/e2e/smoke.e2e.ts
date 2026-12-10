import { expect, type Page, test } from "@playwright/test";

/** Answers every API call as signed out, the state of a fresh browser. */
const signedOut = (page: Page) =>
  page.route("**/api/**", (route) =>
    route.fulfill({
      status: 401,
      contentType: "application/json",
      body: JSON.stringify({ error: "Unauthorized", message: "Sign in first" }),
    }),
  );

test.beforeEach(async ({ page }) => {
  await signedOut(page);
});

test("the landing page renders and links to sign in", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("AI code review");
  await page
    .getByRole("link", { name: /sign in|get started/i })
    .first()
    .click();
  await expect(page).toHaveURL(/\/login/);
});

test("the sign-in page renders", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("knows your codebase");
});

test("the dashboard sends signed-out visitors to sign in", async ({ page }) => {
  await page.goto("/app");
  await expect(page).toHaveURL(/\/login\?redirect=/);
});

for (const path of ["/privacy", "/terms", "/cookies"]) {
  test(`the ${path} page renders`, async ({ page }) => {
    const errors: Array<string> = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(errors).toEqual([]);
  });
}
