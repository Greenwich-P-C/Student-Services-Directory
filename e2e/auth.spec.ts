import { expect, test } from "@playwright/test";
import { issueMagicLinkToken } from "../src/lib/auth/tokens";
import { NOW } from "./env";
import { capture, db, who } from "./helpers";

test("signing in shows a WhatsApp code straight away; providers reach the email form on its own page", async ({ page }, testInfo) => {
  await page.goto("/sign-in?next=%2Fcalendar");
  // No extra step: the code and its QR come up at once.
  await expect(page).toHaveURL(/\/sign-in\/whatsapp\?next=%2Fcalendar$/);
  await expect(page.getByTestId("whatsapp-code")).toBeVisible();
  await expect(page.getByRole("link", { name: "Ask the P&C to update it" })).toBeVisible();
  expect(await page.context().cookies()).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: "__Host-ssd_wa_pending", secure: true, httpOnly: true, path: "/" }),
  ]));
  await expect(page.getByLabel("Email address")).toHaveCount(0);
  await capture(page, testInfo, "06-sign-in", "Sign-in: the WhatsApp code at once, with a link to email sign-in");
  await page.getByRole("link", { name: "Sign in with email" }).click();
  await expect(page).toHaveURL(/\/sign-in\/email\?next=%2Fcalendar$/);
  await expect(page.getByRole("heading", { name: "Sign in with email" })).toBeVisible();
});

test("providers can find listing terms and start a new submission from browse", async ({ page }, testInfo) => {
  await page.goto("/");
  await page.getByRole("banner").getByRole("link", { name: "List an activity" }).click();
  await expect(page.getByRole("heading", { name: "List an activity", level: 1 })).toBeVisible();
  await expect(page.getByText("Listings are free for the current school year.").first()).toBeVisible();
  await capture(page, testInfo, "list-an-activity", "Public provider entry and listing terms");
  await page.getByRole("link", { name: "Sign in with email to start" }).click();
  await expect(page).toHaveURL(/\/sign-in\/email\?next=%2Fbusiness%2Flistings%2Fnew$/);
  await expect(page.getByLabel("Email address")).toBeVisible();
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
    await context.addCookies(["ssd_session", "ssd_wa_pending"].map((name) => ({
      name, value: "old-cookie", domain: "127.0.0.1", path: "/", httpOnly: true, sameSite: "Lax", secure: true,
    })));
    const page = await context.newPage();
    const response = await page.goto(`/auth/verify?token=${encodeURIComponent(token)}`);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText(`Signed in as ${email}`)).toBeVisible();
    const cookieNames = (await context.cookies()).map(({ name }) => name);
    expect(cookieNames).toContain("__Host-ssd_session");
    expect(cookieNames).not.toContain("ssd_session");
    expect(cookieNames).not.toContain("ssd_wa_pending");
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

  // A link for a specific page keeps that page for the next attempt.
  await page.goto("/auth/verify?token=not-a-real-token-xxxxxxxxxxxxxxxxxxxxxxx&next=%2Fadmin%2Flistings");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/sign-in\/email\?next=%2Fadmin%2Flistings&expired=1$/);
});
