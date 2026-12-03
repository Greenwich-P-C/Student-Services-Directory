import { writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { expect, test, type BrowserContext, type Page, type TestInfo } from "@playwright/test";
import { hashPhone } from "../src/lib/phone";
import { E2E_STATE_DIR } from "./env";
import { capture, db, listingIdByName, signInAs, who } from "./helpers";

async function asAdmin(browser: import("@playwright/test").Browser, testInfo: TestInfo): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport: testInfo.project.use.viewport ?? undefined,
    baseURL: testInfo.project.use.baseURL,
    extraHTTPHeaders: testInfo.project.use.extraHTTPHeaders,
  });
  await signInAs(context, "admin@example.test");
  return { context, page: await context.newPage() };
}

async function publicNames(page: Page): Promise<string[]> {
  await page.goto("/");
  return page.getByTestId("listing-card").locator(".listing-name").allInnerTexts();
}

test("seasonal sport registrations stay visible after closing", async ({ page, context, browser }, testInfo) => {
  const name = `E2E Seasonal Club ${who(testInfo)}`;
  const venue = "Testville Sports Ground";
  const registrationUrl = "https://club.example.org/register";
  await page.route(/^https:\/\/www\.google\.com\/maps\?/, (route) => route.fulfill({ body: "Test map" }));
  await signInAs(context, `e2e-seasonal-${who(testInfo)}@example.test`);
  await page.goto("/business/listings/new");
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Category", { exact: true }).selectOption({ label: "Sport" });
  await page.getByLabel("Suburb or area").fill(venue);
  await page.getByLabel("Youngest year").selectOption({ label: "Year 1" });
  await page.getByLabel("Oldest year").selectOption({ label: "Year 6" });
  await page.getByLabel("ABN", { exact: true }).fill("01 234 567 899");
  await expect(page.getByLabel("Registrations open", { exact: true })).toBeHidden();
  await page.getByLabel("Listing type", { exact: true }).selectOption({ label: "Seasonal sport" });
  await page.getByLabel("Registrations open", { exact: true }).fill("2026-11-21");
  await page.getByLabel("Registrations close", { exact: true }).fill("2026-11-30");
  await page.getByLabel("Club registration link").fill(registrationUrl);
  await page.getByRole("checkbox", { name: /Condition of listing/ }).check();
  await page.getByRole("button", { name: "Send for approval" }).click();
  await expect(page.getByRole("status")).toContainText("waiting for a P&C admin to approve it");

  const admin = await asAdmin(browser, testInfo);
  try {
    await admin.page.goto("/admin");
    const item = admin.page.getByTestId("pending-item").filter({ hasText: name });
    await expect(item).toContainText(registrationUrl);
    await item.getByRole("link", { name: "Edit before approving" }).click();
    await expect(admin.page.getByLabel("Club registration link")).toHaveValue(registrationUrl);
    await admin.page.getByRole("button", { name: "Save & approve" }).click();
    await expect(admin.page.getByRole("status")).toContainText("Changes saved and approved");
  } finally {
    await admin.context.close();
  }

  const id = await listingIdByName(name);
  await page.goto("/");
  const card = page.getByTestId("listing-card").filter({ hasText: name });
  await expect(card).toContainText("Upcoming registrations");
  await expect(card).toContainText("21 November 2026");
  const venueLink = card.getByRole("link", { name: venue });
  await venueLink.click();
  const map = card.getByRole("dialog", { name: venue });
  await expect(map).toBeVisible();
  const frameSrc = new URL((await map.getByTitle(`Google Maps for ${venue}`).getAttribute("src"))!);
  expect(frameSrc.searchParams.get("q")).toBe(`${venue}, NSW`);
  expect(frameSrc.searchParams.get("output")).toBe("embed");
  await map.getByRole("button", { name: "Close" }).click();
  await expect(venueLink).toBeFocused();

  await page.setExtraHTTPHeaders({ "x-test-now": "2026-11-20T13:00:00Z" });
  await page.goto(`/listings/${id}`);
  await expect(page.getByRole("link", { name: "Register with the club" })).toHaveAttribute("href", registrationUrl);
  await page.getByRole("link", { name: venue }).click();
  const detailMap = page.getByRole("dialog", { name: venue });
  await expect(detailMap).toBeVisible();
  await detailMap.getByRole("button", { name: "Close" }).click();

  await page.setExtraHTTPHeaders({ "x-test-now": "2026-11-30T13:00:00Z" });
  await page.goto(`/listings/${id}`);
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await expect(page.getByText("Registrations closed", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Register with the club" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Club registration details" })).toHaveAttribute("href", registrationUrl);
  await page.goto("/");
  await expect(card).toContainText("Registrations closed");
  expect((await context.request.delete(`/api/business/listings/${id}`)).ok()).toBe(true);
});

test("self-serve CMS: business creates with cropped banner, admin edits & approves as Featured, business edits and deletes", async ({
  page,
  context,
  browser,
  request,
}, testInfo) => {
  const owner = `e2e-owner-${who(testInfo)}@example.test`;
  const name = `E2E Club ${who(testInfo)}`;
  await signInAs(context, owner);

  // Create a synthetic PNG banner to upload via the in-browser cropper.
  const bannerPng = await sharp({
    create: { width: 960, height: 300, channels: 3, background: { r: 22, g: 94, b: 76 } },
  })
    .png()
    .toBuffer();
  const bannerFile = path.join(E2E_STATE_DIR, `banner-${who(testInfo)}.png`);
  writeFileSync(bannerFile, bannerPng);

  // --- Business: create a listing with a cropped banner ---
  await page.goto("/business");
  await expect(page.getByRole("heading", { name: "Your listings" })).toBeVisible();
  await page.getByRole("link", { name: "Add a listing" }).click();
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Category", { exact: true }).selectOption({ label: "Sport" });
  await page.getByLabel("Suburb or area").fill("Testville");
  await page.getByLabel("Description", { exact: true }).fill("Invented club for the end-to-end test.");
  await page.getByLabel("Youngest year").selectOption({ label: "Year 1" });
  await page.getByLabel("Oldest year").selectOption({ label: "Year 6" });
  await page.getByLabel("ABN", { exact: true }).fill("01 234 567 899");

  // Upload & crop banner via ImageCropUploader
  const bannerSlot = page.getByTestId("media-slot-banner");
  await bannerSlot.locator('input[type="file"]').setInputFiles(bannerFile);
  await bannerSlot.getByRole("button", { name: "Crop & upload" }).click();
  await expect(bannerSlot).toContainText("Uploaded and optimised.");
  const bannerMediaId = await bannerSlot.locator('input[name="bannerMediaId"]').inputValue();
  expect(bannerMediaId).toBeTruthy();

  await page.locator("#session-0-weekday").selectOption({ label: "Wednesday" });
  await page.locator("#session-0-startTime").fill("15:30");
  await page.locator("#session-0-endTime").fill("16:30");
  await page.locator("#session-0-location").fill("Test oval");
  await capture(page, testInfo, "11-editor", "Listing editor: details, image cropper, sessions, WWCC condition");

  // The WWCC condition is required.
  await page.getByRole("button", { name: "Send for approval" }).click();
  await expect(page.locator(".flash-error")).toContainText("Working With Children Check");
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(name);
  await page.getByRole("checkbox", { name: /Condition of listing/ }).check();
  await page.getByRole("button", { name: "Send for approval" }).click();
  await expect(page.getByRole("status")).toContainText("waiting for a P&C admin to approve it");
  await expect(page.getByTestId("own-listing").filter({ hasText: name })).toContainText("Not public");
  expect(await publicNames(page)).not.toContain(name);
  // Pending banner is not publicly accessible
  expect((await request.get(`/api/media/${bannerMediaId}`)).status()).toBe(404);

  // --- Admin: edit pending submission, mark Featured, and Save & approve (free auto-publish) ---
  const admin = await asAdmin(browser, testInfo);
  await admin.page.goto("/admin");
  const item = admin.page.getByTestId("pending-item").filter({ hasText: name });
  await expect(item).toContainText("New listing");
  await item.getByRole("link", { name: "Edit before approving" }).click();
  await admin.page.getByLabel("Description", { exact: true }).fill("Polished by P&C admin and approved.");
  await admin.page.getByRole("checkbox", { name: /Featured/ }).check();
  await admin.page.getByRole("button", { name: "Save & approve" }).click();
  await expect(admin.page.getByRole("status")).toContainText("Changes saved and approved");

  // Immediately public, Featured, and banner is served publicly!
  const id = await listingIdByName(name);
  expect(await publicNames(page)).toContain(name);
  await page.goto(`/listings/${id}`);
  await expect(page.getByText("Polished by P&C admin and approved.")).toBeVisible();
  await expect(page.locator(".badge-paid")).toHaveText("Featured");
  expect((await request.get(`/api/media/${bannerMediaId}`)).status()).toBe(200);

  // --- Business: submit an edit; approved version stays live while changes wait ---
  await page.goto("/business");
  await page.getByTestId("own-listing").filter({ hasText: name }).getByRole("link", { name: "Edit" }).click();
  await page.getByLabel("Description", { exact: true }).fill("Updated description waiting for approval.");
  await page.getByRole("button", { name: "Send changes for approval" }).click();
  await expect(page.getByRole("status")).toContainText("The approved version stays live");
  const card = page.getByTestId("own-listing").filter({ hasText: name });
  await expect(card).toContainText("Changes waiting for approval");
  await capture(page, testInfo, "12-business-pending", "Your listings: changes waiting, approved version live");

  await page.goto(`/listings/${id}`);
  await expect(page.getByText("Polished by P&C admin and approved.")).toBeVisible();

  // --- Admin: diff shows what changed; approve; toggle Featured from /admin/listings ---
  await admin.page.goto("/admin");
  const edit = admin.page.getByTestId("pending-item").filter({ hasText: name });
  await expect(edit).toContainText("Change to a live listing");
  await expect(edit.locator("td.changed").first()).toBeVisible();
  await capture(admin.page, testInfo, "13-admin-approvals-diff", "Admin approvals: live vs waiting changes, changed fields marked");
  await edit.getByRole("button", { name: "Approve" }).click();
  await expect(admin.page.getByRole("status")).toContainText("Approved");

  await page.goto(`/listings/${id}`);
  await expect(page.getByText("Updated description waiting for approval.")).toBeVisible();

  await admin.page.goto("/admin/listings");
  const adminRow = admin.page.getByTestId("admin-listing-row").filter({ hasText: name });
  await expect(adminRow).toContainText("Public");
  await capture(admin.page, testInfo, "14-admin-listings", "Admin listings: Featured toggle, edit, and school-year rollover");
  await adminRow.getByRole("button", { name: "Remove Featured" }).click();
  await expect(admin.page.getByRole("status")).toContainText("Removed Featured placement");
  await page.goto(`/listings/${id}`);
  await expect(page.locator(".badge-paid")).toHaveCount(0);

  // --- Business: delete listing -> immediately hidden everywhere including media ---
  await page.goto("/business");
  await page.getByTestId("own-listing").filter({ hasText: name }).getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("status")).toContainText("deleted");
  expect(await publicNames(page)).not.toContain(name);
  expect((await page.goto(`/listings/${id}`))?.status()).toBe(404);
  expect((await request.get(`/api/media/${bannerMediaId}`)).status()).toBe(404);

  await admin.context.close();
});

test("a business can't open another business's listing", async ({ page, context }, testInfo) => {
  await signInAs(context, `nosy-${who(testInfo)}@example.test`);
  const other = await listingIdByName("Thursday Bus Club");
  const res = await page.goto(`/business/listings/${other}`);
  expect(res?.status()).toBe(404);
});

test("admin pages are closed to non-admins", async ({ page, context }, testInfo) => {
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/sign-in\/whatsapp\?next=%2Fadmin$/);
  await signInAs(context, `parent-${who(testInfo)}@example.test`);
  for (const path of ["/admin", "/admin/listings", "/admin/categories", "/admin/allowlist", "/admin/admins"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: "Admins only" })).toBeVisible();
  }
});

test("an admin replaces the parent list from the family form CSV, then adds and removes one number; only hashes are kept", async ({ browser }, testInfo) => {
  // ACMA's fictional mobiles only.
  const csv = [
    "Timestamp,Email address,Child's name,Class,Parent mobile",
    "2027/01/30 9:00:00 AM AEDT,synthetic.one@example.test,Kid Alpha,3B,0491 570 313",
    "2027/01/30 9:05:00 AM AEDT,synthetic.one@example.test,Kid Beta,1A,+61 491 570 313",
    "2027/01/30 9:10:00 AM AEDT,synthetic.two@example.test,Kid Gamma,KB,0491 570 737",
    "2027/01/30 9:15:00 AM AEDT,synthetic.three@example.test,Kid Delta,2C,not a number",
  ].join("\n");
  const file = path.join(E2E_STATE_DIR, `family-form-${who(testInfo)}.csv`);
  writeFileSync(file, csv);

  // The upload replaces the shared list, so put the fixture parents back after.
  const { rows: before } = await db().query<{ phone_hash: Buffer }>("SELECT phone_hash FROM allowlist_phones");
  const admin = await asAdmin(browser, testInfo);
  try {
    await admin.page.goto("/admin/allowlist");
    await admin.page.getByLabel("CSV file").setInputFiles(file);
    await admin.page.getByRole("button", { name: "Preview CSV" }).click();
    const preview = admin.page.getByTestId("allowlist-preview");
    await expect(preview.getByTestId("preview-unique")).toHaveText("2");
    await expect(preview.getByTestId("preview-duplicates")).toHaveText("1");
    await expect(preview.getByTestId("preview-invalid")).toHaveText("1");
    await expect(preview).not.toContainText("Kid");
    await expect(preview).not.toContainText("0491");
    // Nothing overflows the page at phone width, and only hashes go back to the browser.
    expect(await admin.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await admin.page.content()).not.toMatch(/491570313|491570737/);
    await capture(admin.page, testInfo, "15-admin-allowlist-preview", "Allowlist import preview: counts only, nothing stored yet");
    await preview.getByRole("button", { name: "Replace the list with 2 numbers" }).click();
    await expect(admin.page.getByRole("status")).toContainText(`Replaced the parent list: 2 parents (2 added, ${before.length} removed)`);
    await expect(admin.page.getByTestId("allowlist-total")).toContainText("2 parents");

    await admin.page.locator("#add-phone").fill("+61 491 573 087");
    await admin.page.getByRole("button", { name: "Add to the list" }).click();
    await expect(admin.page.getByRole("status")).toContainText("Number added to the list.");
    await admin.page.locator("#remove-phone").fill("0491 570 737");
    await admin.page.getByRole("button", { name: "Remove from the list" }).click();
    await expect(admin.page.getByRole("status")).toContainText("Number removed from the list.");
    await expect(admin.page.getByTestId("allowlist-total")).toContainText("2 parents");
    await capture(admin.page, testInfo, "16-admin-allowlist-edited", "Parent list after an upload, one add and one removal");

    const { rows } = await db().query<{ phone_hash: Buffer }>("SELECT phone_hash FROM allowlist_phones");
    expect(rows.map((r) => r.phone_hash.toString("hex")).sort()).toEqual(
      ["+61491570313", "+61491573087"].map((p) => hashPhone(p).toString("hex")).sort(),
    );
  } finally {
    await admin.context.close();
    await db().query("DELETE FROM allowlist_phones");
    await db().query("INSERT INTO allowlist_phones (phone_hash) SELECT unnest($1::bytea[])", [before.map((r) => r.phone_hash)]);
  }
});

test("a section scrolled to the top of an admin page stays clear of the sticky toolbar", async ({ browser }, testInfo) => {
  const admin = await asAdmin(browser, testInfo);
  try {
    await admin.page.goto("/admin/allowlist");
    const heading = admin.page.getByRole("heading", { name: "Replace the parent list" });
    await heading.evaluate((el) => el.scrollIntoView({ block: "start", behavior: "instant" }));
    const toolbar = await admin.page.locator(".admin-toolbar").boundingBox();
    const target = await heading.boundingBox();
    expect(toolbar).not.toBeNull();
    expect(target).not.toBeNull();
    // The page really scrolled, the toolbar is still pinned to the top, and the
    // heading starts below it rather than behind it.
    expect(await admin.page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    expect(Math.abs(toolbar!.y)).toBeLessThanOrEqual(1);
    expect(target!.y).toBeGreaterThanOrEqual(toolbar!.y + toolbar!.height);
  } finally {
    await admin.context.close();
  }
});

test("without JavaScript, a pasted parent list previews and a changed input hides the old preview", async ({ browser }, testInfo) => {
  const context = await browser.newContext({
    javaScriptEnabled: false,
    viewport: testInfo.project.use.viewport ?? undefined,
    hasTouch: testInfo.project.use.hasTouch ?? false,
    baseURL: testInfo.project.use.baseURL,
    extraHTTPHeaders: testInfo.project.use.extraHTTPHeaders,
  });
  try {
    await signInAs(context, "admin@example.test");
    const page = await context.newPage();
    await page.goto("/admin/allowlist");
    // ACMA's fictional mobiles only. No file chosen: the pasted list is used.
    await page.locator("#pasted").fill("0491 570 158\n+61 491 570 159");
    await page.getByRole("button", { name: "Preview pasted numbers" }).click();
    const preview = page.getByTestId("allowlist-preview");
    await expect(preview).toBeVisible();
    await expect(preview.getByTestId("preview-unique")).toHaveText("2");
    await expect(page.locator(".allowlist-nojs-stale")).toBeHidden();
    await capture(page, testInfo, "15b-admin-allowlist-nojs-preview", "Parent list preview without JavaScript, from pasted numbers");

    // Changing an input after the preview hides it until Preview runs again.
    await page.locator("#phoneColumn").fill("Mobile");
    await expect(preview).toBeHidden();
    await expect(page.locator(".allowlist-nojs-stale")).toBeVisible();
    await capture(page, testInfo, "15c-admin-allowlist-nojs-stale", "Without JavaScript, a changed input hides the old preview");
  } finally {
    await context.close();
  }
});

test("admin categories and admin list", async ({ browser }, testInfo) => {
  const admin = await asAdmin(browser, testInfo);
  await admin.page.goto("/admin/categories");
  const category = `E2E Category ${who(testInfo)}`;
  await admin.page.getByLabel("New category name").fill(category);
  await admin.page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(admin.page.getByRole("status")).toContainText("Category added");
  await capture(admin.page, testInfo, "16-admin-categories", "Admin categories: add, rename, remove or archive");
  await admin.page.getByRole("button", { name: `Remove ${category}` }).click();
  await expect(admin.page.getByRole("status")).toContainText("Category deleted");
  // A category in use can't be removed.
  await expect(admin.page.getByRole("button", { name: "Remove Sport" })).toBeDisabled();

  await admin.page.goto("/admin/admins");
  await expect(admin.page.getByText("You", { exact: true })).toBeVisible();
  await capture(admin.page, testInfo, "17-admin-admins", "Admin list: add and remove admins; you can't remove yourself");
  await admin.context.close();
});
