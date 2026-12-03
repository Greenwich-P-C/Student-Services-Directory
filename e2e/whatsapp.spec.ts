import { expect, test } from "@playwright/test";
import { recordWhatsAppMessage } from "../src/lib/auth/whatsapp";
import { hashPhone } from "../src/lib/phone";
import { E2E_PHONES, NOW } from "./env";
import { capture, db, listingIdByName, phones, signInAsParent, who } from "./helpers";

/** The QR image's accessible name, so a check can't pass on the caption alone. */
const QR_IMAGE = "QR code that opens WhatsApp with your sign-in message";

test("a parent signs in by sending a code from WhatsApp, then likes", async ({ page }, testInfo) => {
  const id = await listingIdByName("Likeable Netball");
  await page.goto(`/listings/${id}`);
  await page.getByRole("link", { name: "Sign in to like" }).click();
  await expect(page).toHaveURL(/\/sign-in\/whatsapp\?next=/);
  // The code comes up by itself: no "Get a sign-in code" step with JavaScript on.
  await expect(page.getByTestId("whatsapp-code")).toBeVisible();
  const code = await page.getByTestId("whatsapp-code").innerText();
  expect(code).toMatch(/^[A-Z2-9]{3}-[A-Z2-9]{3}$/);
  await expect(page.getByText(`Sign me in to the directory: ${code}`)).toBeVisible();
  const open = page.getByRole("link", { name: "Open WhatsApp and send" });
  await expect(open).toHaveAttribute("href", `https://wa.me/61491570313?text=${encodeURIComponent(`Sign me in to the directory: ${code}`)}`);
  // A QR code of the same link on a computer; phones use the button instead.
  const qr = page.getByTestId("whatsapp-qr");
  await expect(qr).toHaveCount(1);
  if (testInfo.project.name === "desktop") {
    await expect(qr.getByRole("img", { name: QR_IMAGE })).toBeVisible();
  } else {
    await expect(qr).toBeHidden();
  }
  await capture(page, testInfo, "06b-whatsapp-code", "WhatsApp sign-in: the code to send, waiting for the message");

  // "I've sent it" uses the page's own check, so it says so in place before the message arrives.
  await page.getByRole("button", { name: "I’ve sent it" }).click();
  await expect(page.locator(".flash-error")).toContainText("hasn’t arrived yet");
  await expect(page).toHaveURL(/\/sign-in\/whatsapp/);
  await capture(page, testInfo, "06e-whatsapp-not-arrived", "WhatsApp sign-in: 'I've sent it' pressed before the message arrived");

  // No business number in the E2E run, so stand in for Meta's webhook.
  const simulate = page.getByTestId("whatsapp-simulate");
  await simulate.getByLabel("Phone number").fill(phones(testInfo).parent);
  await simulate.getByRole("button", { name: "Simulate the message" }).click();

  // The waiting page notices the message and returns to the listing, signed in.
  await expect(page).toHaveURL(new RegExp(`/listings/${id}$`), { timeout: 15_000 });
  await expect(page.getByText("Signed in with WhatsApp", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Like Likeable Netball" })).toBeVisible();
});

test("an unrecognised WhatsApp number isn't signed in and sees why", async ({ page }, testInfo) => {
  await page.goto("/sign-in");
  await expect(page.getByTestId("whatsapp-code")).toBeVisible();

  const simulate = page.getByTestId("whatsapp-simulate");
  await simulate.getByLabel("Phone number").fill(E2E_PHONES.visitor);
  await simulate.getByRole("button", { name: "Simulate the message" }).click();

  await expect(page).toHaveURL(/\/sign-in\/whatsapp\?unrecognised=1$/, { timeout: 15_000 });
  await expect(page.locator(".flash-error")).toContainText("didn’t recognise your WhatsApp number as a parent");
  // Doesn't auto-start a fresh code, and never opens a session.
  await expect(page.getByRole("button", { name: "Get a sign-in code" })).toBeEnabled();
  await expect(page.getByText("Signed in with WhatsApp")).toHaveCount(0);
  await capture(page, testInfo, "06f-whatsapp-unrecognised", "WhatsApp sign-in: unrecognised number refused with explanation");
});

test("two waiting tabs both show the unrecognised-parent message after refusal", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "one browser context is enough");
  const context = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    extraHTTPHeaders: testInfo.project.use.extraHTTPHeaders,
  });
  try {
    const [a, b] = await Promise.all([context.newPage(), context.newPage()]);
    await Promise.all([a.goto("/sign-in"), b.goto("/sign-in")]);
    await expect
      .poll(
        async () => {
          const codes = await Promise.all(
            [a, b].map((p) => p.getByTestId("whatsapp-code").innerText({ timeout: 2000 }).catch(() => "")),
          );
          return codes[0] !== "" && codes[0] === codes[1];
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    const code = await a.getByTestId("whatsapp-code").innerText();
    // Deliver like Meta's webhook without reloading either tab, so both tabs
    // independently poll /api/auth/whatsapp/collect against the same refused row.
    expect(await recordWhatsAppMessage(db(), { from: E2E_PHONES.visitor.slice(1), text: code }, new Date(NOW))).toBe(
      "unrecognised",
    );

    // Both tabs land on the unrecognised-parent explanation, never a false expiry.
    for (const tab of [a, b]) {
      await expect(tab).toHaveURL(/\/sign-in\/whatsapp\?unrecognised=1$/, { timeout: 15_000 });
      await expect(tab.locator(".flash-error")).toContainText("didn’t recognise your WhatsApp number as a parent");
    }
    // Requesting a fresh code after refusal still works immediately.
    await a.getByRole("button", { name: "Get a sign-in code" }).click();
    await expect(a.getByTestId("whatsapp-code")).toBeVisible();
  } finally {
    await context.close();
  }
});

test("WhatsApp sign-in works without JavaScript through the I've-sent-it button", async ({ browser }, testInfo) => {
  const context = await browser.newContext({
    javaScriptEnabled: false,
    viewport: testInfo.project.use.viewport ?? undefined,
    hasTouch: testInfo.project.use.hasTouch ?? false,
    baseURL: testInfo.project.use.baseURL,
    extraHTTPHeaders: testInfo.project.use.extraHTTPHeaders,
  });
  try {
    const page = await context.newPage();
    await page.goto("/sign-in");
    await page.getByRole("button", { name: "Get a sign-in code" }).click();
    await expect(page.getByTestId("whatsapp-code")).toBeVisible();
    // The QR code is drawn on the server, so it is in the page without JavaScript;
    // CSS shows it on the desktop and hides it on the touch phone.
    const qr = page.getByTestId("whatsapp-qr");
    await expect(qr).toHaveCount(1);
    if (testInfo.project.name === "desktop") await expect(qr.getByRole("img", { name: QR_IMAGE })).toBeVisible();
    else await expect(qr).toBeHidden();

    // Pressed before the message arrives: asks the parent to send it first.
    await page.getByRole("button", { name: "I’ve sent it" }).click();
    await expect(page.locator(".flash-error")).toContainText("hasn’t arrived yet");

    // An unrecognised number arriving in the background is refused by "I've sent it" and can try again.
    const refusedCode = await page.getByTestId("whatsapp-code").innerText();
    expect(
      await recordWhatsAppMessage(db(), { from: E2E_PHONES.visitor.slice(1), text: refusedCode }, new Date(NOW)),
    ).toBe("unrecognised");
    await page.getByRole("button", { name: "I’ve sent it" }).click();
    await expect(page).toHaveURL(/\/sign-in\/whatsapp\?unrecognised=1$/);
    await expect(page.locator(".flash-error")).toContainText("didn’t recognise your WhatsApp number as a parent");

    await page.getByRole("button", { name: "Get a sign-in code" }).click();
    await page.getByTestId("whatsapp-simulate").getByLabel("Phone number").fill(phones(testInfo).parent);
    await page.getByRole("button", { name: "Simulate the message" }).click();
    await page.getByRole("button", { name: "I’ve sent it" }).click();
    await expect(page).toHaveURL(/\/$|\/browse\//);
    await expect(page.getByText("Signed in with WhatsApp", { exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});

test("the QR code follows the input device, not the window width", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "the test sets its own viewports and touch settings");
  for (const { viewport, hasTouch, shown } of [
    { viewport: { width: 520, height: 800 }, hasTouch: false, shown: true }, // narrow desktop window
    { viewport: { width: 1024, height: 1366 }, hasTouch: true, shown: false }, // touch-only tablet
  ]) {
    const context = await browser.newContext({
      viewport,
      hasTouch,
      baseURL: testInfo.project.use.baseURL,
      extraHTTPHeaders: testInfo.project.use.extraHTTPHeaders,
    });
    try {
      const page = await context.newPage();
      await page.goto("/sign-in/whatsapp");
      await expect(page.getByTestId("whatsapp-code")).toBeVisible();
      const qr = page.getByTestId("whatsapp-qr");
      await expect(qr).toHaveCount(1);
      if (shown) await expect(qr.getByRole("img", { name: QR_IMAGE })).toBeVisible();
      else await expect(qr).toBeHidden();
      await expect(page.getByRole("link", { name: "Open WhatsApp and send" })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    } finally {
      await context.close();
    }
  }
});

test("two tabs opened at once end up showing the same code", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "one browser context is enough");
  const context = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    extraHTTPHeaders: testInfo.project.use.extraHTTPHeaders,
  });
  try {
    const [a, b] = await Promise.all([context.newPage(), context.newPage()]);
    await Promise.all([a.goto("/sign-in"), b.goto("/sign-in")]);
    // Only the browser's latest code counts, so both tabs settle on it.
    await expect
      .poll(
        async () => {
          const codes = await Promise.all(
            [a, b].map((p) => p.getByTestId("whatsapp-code").innerText({ timeout: 2000 }).catch(() => "")),
          );
          return codes[0] !== "" && codes[0] === codes[1];
        },
        { timeout: 20_000 },
      )
      .toBe(true);
  } finally {
    await context.close();
  }
});

test("a WhatsApp parent sent to provider pages is asked to sign in with email", async ({ page, context }, testInfo) => {
  await signInAsParent(context, phones(testInfo).parent);
  await page.goto("/business");
  await expect(page).toHaveURL(/\/sign-in\/email\?next=%2Fbusiness&use=email$/);
  await expect(page.getByRole("status")).toContainText("Provider pages need an email sign-in");
  await expect(page.getByLabel("Email address")).toBeVisible();
});

test("an admin signed in with WhatsApp opens the admin console", async ({ page, context }, testInfo) => {
  // One admin number for the run, so only one project can hold it.
  test.skip(who(testInfo) !== "desktop", "The admin WhatsApp number belongs to the desktop project.");
  await db().query(
    `INSERT INTO admins (email, added_by, phone_hash, phone_set_seq)
     VALUES ('wa-admin@example.test', 'e2e', $1, nextval('whatsapp_proof_seq'))
     ON CONFLICT (email) DO UPDATE SET phone_hash = EXCLUDED.phone_hash, phone_set_seq = EXCLUDED.phone_set_seq`,
    [hashPhone(E2E_PHONES.admin)],
  );
  await signInAsParent(context, E2E_PHONES.admin);
  await page.goto("/admin/admins");
  await expect(page.getByRole("heading", { name: "Admins", exact: true })).toBeVisible();
  await expect(page.getByText("Signed in with WhatsApp")).toBeVisible();
  const row = page.locator(".admin-entity-row", { hasText: "wa-admin@example.test" });
  await expect(row).toContainText("Signs in with WhatsApp or email");
  await expect(row.getByText("You", { exact: true })).toBeVisible();
  await capture(page, testInfo, "wa-admin-console", "Admins page, opened by an admin signed in with WhatsApp");

  await page.setViewportSize({ width: 638, height: 820 });
  await page.goto("/");
  // Admins signed in with WhatsApp count as parents by default and can like.
  await expect(page.getByRole("button", { name: "Like Likeable Netball" })).toBeVisible();
  const header = page.getByRole("banner");
  const account = header.getByRole("navigation", { name: "Account" });
  const admin = account.getByRole("link", { name: "Admin", exact: true });
  const signOut = account.getByRole("button", { name: "Sign out", exact: true });
  const provider = account.getByRole("link", { name: "List an activity", exact: true });
  await expect(provider).toBeVisible();
  const [adminBox, signOutBox, providerBox] = await Promise.all([
    admin.boundingBox(), signOut.boundingBox(), provider.boundingBox(),
  ]);
  expect(adminBox).not.toBeNull();
  expect(signOutBox?.y).toBe(adminBox?.y);
  expect(providerBox?.y).toBe(adminBox?.y);
  await expect(account.getByText("Signed in with WhatsApp")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(638);
  await capture(page, testInfo, "wa-admin-masthead-638", "Signed-in directory header at 638 pixels", { fullPage: false });

  // Provider pages still need an email sign-in.
  await page.goto("/business");
  await expect(page).toHaveURL(/\/sign-in\/email\?next=%2Fbusiness&use=email$/);
});
