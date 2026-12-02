import { expect, test } from "@playwright/test";
import { issueMagicLinkToken } from "../src/lib/auth/tokens";
import { NOW } from "./env";
import { capture, db, who } from "./helpers";

test("the sign-in page offers only WhatsApp; providers reach the email form on its own page", async ({ page }, testInfo) => {
  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in with WhatsApp" })).toBeVisible();
  await expect(page.getByLabel("Email address")).toHaveCount(0);
  await capture(page, testInfo, "06-sign-in", "Sign-in: WhatsApp only, with a link for providers");
  await page.getByRole("link", { name: "Providers sign in with email" }).click();
  await expect(page).toHaveURL(/\/sign-in\/email$/);
  await expect(page.getByRole("heading", { name: "Sign in with email" })).toBeVisible();
});

test("requesting a sign-in link sends to check-your-email and never reveals the link on screen", async ({ page }, testInfo) => {
  await page.goto("/sign-in/email");
  await expect(page.getByRole("heading", { name: "Sign in with email" })).toBeVisible();
  await capture(page, testInfo, "06b-sign-in-email", "Email sign-in for providers, and admins as a backup");
  await page.getByLabel("Email address").fill(`default-${who(testInfo)}@example.test`);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page).toHaveURL(/\/sign-in\/check$/);
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await expect(page.getByTestId("onscreen-link")).toHaveCount(0);
  await capture(page, testInfo, "07-check-email", "Check your email: link sent without revealing on screen");
});

test("a sign-in link works without JavaScript and keeps its token out of referrers", async ({ browser }, testInfo) => {
  const email = `nojs-${who(testInfo)}@example.test`;
  const { token } = await issueMagicLinkToken(db(), email, new Date(NOW));
  const context = await browser.newContext({
    javaScriptEnabled: false,
    viewport: testInfo.project.use.viewport ?? undefined,
    baseURL: testInfo.project.use.baseURL,
    extraHTTPHeaders: testInfo.project.use.extraHTTPHeaders,
  });
  try {
    const page = await context.newPage();
    const response = await page.goto(`/auth/verify?token=${encodeURIComponent(token)}`);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText(`Signed in as ${email}`)).toBeVisible();
    // Only the origin may leave the page, never the token URL.
    expect(response?.headers()["referrer-policy"]).toBe("strict-origin");
  } finally {
    await context.close();
  }
});

test("an expired or reused link asks for a new one", async ({ page }) => {
  await page.goto("/auth/verify?token=not-a-real-token-xxxxxxxxxxxxxxxxxxxxxxx");
  await expect(page.getByRole("heading", { name: "Finish signing in" })).toBeVisible();
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/sign-in\/email\?expired=1$/);
  await expect(page.locator(".flash-error")).toContainText("expired or was already used");
});
