import { expect, test, type Page } from "@playwright/test";
import { approveRevision } from "../src/lib/admin/approvals";
import { OCG_PARENT_GUIDANCE_URL } from "../src/lib/copy";
import { createListing } from "../src/lib/listings/editor";
import { currentListingYear } from "../src/lib/time/school-years";
import { AFTER_MIDNIGHT, BEFORE_MIDNIGHT, NOW } from "./env";
import { capture, db, listingIdByName, signInAs } from "./helpers";

/** Card names in order, leaving out listings other specs create ("E2E …"). */
async function cardNames(page: Page): Promise<string[]> {
  const names = await page.getByTestId("listing-card").locator(".listing-name").allInnerTexts();
  return names.filter((n) => !n.startsWith("E2E "));
}

test("browse shows every visible listing, paid placement and the disclaimer", async ({ page }, testInfo) => {
  await page.goto("/");
  await expect(page.locator("header.site-header")).toContainText("Greenwich Public School P&C");
  const footer = page.locator("footer#disclaimer");
  await expect(footer).toContainText("Local activities after school and in the holidays.");
  await expect(footer).toContainText("The P&C does not check or endorse anyone listed here.");
  await expect(footer.getByRole("link", { name: "Read before you book" })).toHaveAttribute("href", "#before-you-book");
  await expect(footer.getByRole("heading", { name: "Before you book" })).toHaveAttribute("id", "before-you-book");
  await expect(footer).toContainText("The P&C and the school do not endorse, recommend or verify any provider");
  await expect(footer.getByRole("link", { name: "List a service" })).toHaveCount(0);
  await expect(footer).toContainText("run by the provider, not by the school or the P&C");
  await expect(footer.getByRole("link", { name: /Children.s Guardian guidance/ })).toHaveAttribute("href", OCG_PARENT_GUIDANCE_URL);

  const names = await cardNames(page);
  // Featured (paid) first in Sport; a fee-waived Premium is listed but not Featured.
  expect(names).toEqual([
    "Keyboard Studio (averyverylongwebaddressexample.example.org)",
    "Upgrade Pending Piano",
    "Waived Premium Strings",
    "Premium Paid Swim",
    "Likeable Netball",
    "Split Days Club",
    "Thursday Bus Club",
    "Appointment Bus Tutor",
    "Appointment Plain Tutor",
  ]);
  const swim = page.getByTestId("listing-card").filter({ hasText: "Premium Paid Swim" });
  await expect(swim.locator(".badge-paid")).toHaveText("Featured");
  await expect(page.getByTestId("listing-card").filter({ hasText: "Waived Premium Strings" }).locator(".badge-paid")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "How to check a Working With Children Check ↗" })).toHaveCount(0);
  const keyboard = page.getByTestId("listing-card").filter({ hasText: "Keyboard Studio" });
  await expect(keyboard.locator(".facts")).toHaveCount(0);
  await expect(keyboard.getByRole("list", { name: "Sessions" }).getByRole("listitem")).toHaveCount(1);
  await expect(keyboard).not.toContainText(/not stated|not supplied/i);
  await expect(keyboard.locator(".card-top .logo")).toBeVisible();
  await expect(keyboard.locator(".listing-poster .logo")).toBeVisible();
  await expect(keyboard.locator(".listing-banner")).toHaveCount(0);
  await capture(page, testInfo, "01-browse", "Browse with Featured (paid) placement and footer");
});

test('"Thursday + walking bus" matches only a single session that has both, plus by-appointment listings with a walking bus', async ({ page }, testInfo) => {
  await page.goto("/?day=thu&transport=walking_bus");
  expect(await cardNames(page)).toEqual(["Thursday Bus Club", "Appointment Bus Tutor"]);
  await expect(page.getByTestId("result-count")).toContainText("2 listings match Thursday + Walking bus from school.");

  const club = page.getByTestId("listing-card").filter({ hasText: "Thursday Bus Club" });
  const match = club.locator("li.is-match");
  await expect(match).toHaveCount(1);
  await expect(match.getByText("Matches", { exact: true })).toHaveCount(0);
  await expect(match).toContainText("Thu 3:30–4:30pm");
  await expect(match).toContainText("run by Thursday Bus Club, not the school or P&C");

  const tutor = page.getByTestId("listing-card").filter({ hasText: "Appointment Bus Tutor" });
  await expect(tutor.locator(".badge-appt")).toHaveText("By appointment");
  await expect(tutor.locator("li.is-match")).toContainText("By appointment, any day");

  // Removable chips are plain links.
  await page.getByRole("link", { name: "Remove filter: Walking bus from school" }).click();
  await expect(page).toHaveURL(/\?day=thu$/);
  const splitClub = page.getByTestId("listing-card").filter({ hasText: "Split Days Club" });
  await expect(splitClub.locator("li.is-match .sr-only")).toHaveText("Matches filters.");
  await expect(splitClub.locator("li:not(.is-match) .sr-only")).toHaveCount(0);
  for (const form of [page.locator(".panel-inline form"), page.locator("details.drawer form")]) {
    await expect(form.locator('input[name="transport"]:checked')).toHaveValue("");
    await expect(form.locator('input[name="day"]:checked')).toHaveValue("thu");
  }
  await page.goto("/?day=thu&transport=walking_bus");
  await capture(page, testInfo, "02-browse-thursday-walking-bus", "Thursday + walking bus: matching session highlighted, by-appointment badge");
});

test("category changes apply immediately and the phone drawer stays open until closed", async ({ page }, testInfo) => {
  await page.goto("/?category=2147483647");
  const drawer = page.locator("details.drawer");
  const phone = testInfo.project.name === "phone";
  if (phone) await drawer.locator("summary").click();
  const form = phone ? drawer.locator("form") : page.locator(".panel-inline form");
  const category = form.getByLabel("Category", { exact: true });
  await expect(category.locator("option:checked")).toHaveText("Category unavailable");
  await expect(page.getByTestId("result-count")).toContainText("Category unavailable");
  await expect(form.getByRole("button", { name: /Show listings|Apply filters/ })).toHaveCount(0);
  await category.selectOption({ label: "Sport" });
  await expect(page.getByTestId("result-count")).toContainText("Sport");
  if (phone) {
    await expect(drawer).toHaveAttribute("open", "");
    await expect(form.getByRole("status")).toHaveText("4 listings match");
    const showResults = form.getByRole("button", { name: "Show 4 results" });
    await showResults.focus();
    await page.keyboard.press("Enter");
    await expect(drawer).not.toHaveAttribute("open", "");
    await expect(page.getByRole("region", { name: "Listings", exact: true })).toBeFocused();
    await expect(page.getByTestId("result-count")).toContainText("Sport");
  }
  await page.getByRole("link", { name: "Remove filter: Sport" }).click();
  await expect(page.getByTestId("result-count")).toContainText("in the directory");
  if (phone) await drawer.locator("summary").click();
  await expect(category).toHaveValue("");
  await category.selectOption({ label: "Sport" });
  await form.getByRole("link", { name: "Clear all" }).click();
  if (phone) await expect(drawer).not.toHaveAttribute("open", "");
  await expect(category).toHaveValue("");
});

test("the filter panel switches between holidays and weekdays without JavaScript", async ({ browser }, testInfo) => {
  const context = await browser.newContext({
    javaScriptEnabled: false,
    viewport: testInfo.project.use.viewport ?? undefined,
    extraHTTPHeaders: testInfo.project.use.extraHTTPHeaders,
    baseURL: testInfo.project.use.baseURL,
  });
  const page = await context.newPage();
  await page.goto("/?period=holidays");
  const phone = testInfo.project.name === "phone";
  const form = phone ? page.locator("details.drawer form") : page.locator(".panel-inline form");
  if (phone) {
    await page.locator("summary.btn-filters").click();
    await expect(form.getByRole("button", { name: "Apply filters" })).toBeInViewport();
    await expect(page.locator("main")).toBeHidden();
    await expect(page.getByRole("link", { name: "Parent sign-in", exact: true })).toHaveCount(0);
    await capture(page, testInfo, "03-filters-drawer-open", "Phone filter drawer open (works without JavaScript)", {
      fullPage: false,
    });
  }
  await form.locator("label", { hasText: /^Thu$/ }).click();
  await form.locator("label", { hasText: "Walking bus from school" }).click();
  await form.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/\?day=thu&transport=walking_bus&period=term$/);
  expect(await page.getByTestId("listing-card").locator(".listing-name").allInnerTexts()).toEqual([
    "Thursday Bus Club",
    "Appointment Bus Tutor",
  ]);
  if (phone) await page.locator("summary.btn-filters").click();
  await form.getByLabel("Category", { exact: true }).selectOption({ label: "Sport" });
  await form.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/category=\d+/);
  expect(await cardNames(page)).toEqual(["Thursday Bus Club"]);
  if (phone) await page.locator("summary.btn-filters").click();
  await form.locator("label", { hasText: /^School holidays$/ }).click();
  await form.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/\?category=\d+&transport=walking_bus&period=holidays$/);
  await expect(page.getByTestId("result-count")).toContainText("Sport + Walking bus from school + School holidays");
  await page.goto("/?day=thu&transport=walking_bus&period=term");
  if (phone) await page.locator("summary.btn-filters").click();
  await form.getByRole("group", { name: "When in the year" }).locator("label", { hasText: /^Any$/ }).click();
  await form.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/\?transport=walking_bus$/);
  // A second day in the URL is refused rather than silently narrowed.
  await page.goto("/?day=thu&day=fri");
  await expect(page.locator(".flash-error")).toContainText("Choose one day at a time.");
  await context.close();
});

for (const { start, choice, target } of [
  { start: "?transport=walking_bus&period=holidays", choice: "Thu", target: "?day=thu&transport=walking_bus&period=term" },
  { start: "?day=thu&transport=walking_bus&period=term", choice: "School holidays", target: "?transport=walking_bus&period=holidays" },
]) {
  test(`${choice} picked before hydration applies when scripts arrive`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "phone", "one native drawer per transition");
    let resume!: () => void;
    const scriptsReady = new Promise<void>((resolve) => { resume = resolve; });
    await page.route(/\/_next\/static\/chunks\/.*\.js(\?|$)/, async (route) => {
      await scriptsReady;
      await route.continue();
    });
    try {
      await page.goto(`/${start}`, { waitUntil: "domcontentloaded" });
      await page.locator("summary.btn-filters").click();
      const drawer = page.locator("details.drawer");
      const form = drawer.locator("form");
      await expect(form.getByRole("button", { name: "Apply filters" })).toBeVisible();
      await form.locator("label").filter({ hasText: new RegExp(`^${choice}$`) }).click();
      expect(new URL(page.url()).search).toBe(start);
      resume();
      await expect.poll(() => new URL(page.url()).search).toBe(target);
      await expect(form.getByRole("button", { name: "Apply filters" })).toHaveCount(0);
      await expect(drawer).toHaveAttribute("open", "");
    } finally {
      resume();
    }
  });
}

test("hydrated holiday and weekday choices preserve other filters and activity period history", async ({ page }, testInfo) => {
  await page.goto("/?day=thu&time=after-school&transport=walking_bus&period=term");
  const periods = page.getByRole("navigation", { name: "Activity period" });
  const holidays = periods.getByRole("link", { name: "School holidays" });
  const term = periods.getByRole("link", { name: "Term time" });
  await expect(holidays).toHaveAttribute("href", "/?time=after-school&transport=walking_bus&period=holidays");
  await holidays.click();
  await expect(page).toHaveURL(/\?time=after-school&transport=walking_bus&period=holidays$/);
  await expect(holidays).toHaveAttribute("aria-current", "page");
  await page.goBack();
  await expect(term).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("link", { name: "Remove filter: Thursday" })).toBeVisible();
  await page.goForward();
  await expect(holidays).toHaveAttribute("aria-current", "page");

  const phone = testInfo.project.name === "phone";
  const drawer = page.locator("details.drawer");
  if (phone) await drawer.locator("summary").click();
  const form = phone ? drawer.locator("form") : page.locator(".panel-inline form");
  await form.locator("label", { hasText: /^Tue$/ }).click();
  await expect(page).toHaveURL(/\?day=tue&time=after-school&transport=walking_bus&period=term$/);
  await form.locator("label", { hasText: /^School holidays$/ }).click();
  await expect(page).toHaveURL(/\?time=after-school&transport=walking_bus&period=holidays$/);
  await expect(form.locator('input[name="day"]:checked')).toHaveValue("");
  await form.locator("label", { hasText: /^Tue$/ }).click();
  await form.getByRole("group", { name: "When in the year" }).locator("label", { hasText: /^Any$/ }).click();
  await expect(page).toHaveURL(/\?time=after-school&transport=walking_bus$/);
});

test("the category picker uses site-wide live listings and After school matches starts", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "one database fixture covers both directory changes");
  const pool = db();
  const categoryName = "E2E Afternoon Clubs";
  const { rows: [category] } = await pool.query<{ id: number }>(
    "INSERT INTO categories (name) VALUES ($1) RETURNING id", [categoryName],
  );
  const categoryId = category!.id;
  const picker = page.locator(".panel-inline").getByLabel("Category", { exact: true });
  const listingName = "E2E Tuesday Walking Bus";
  let insertedListingId: string | undefined;
  try {
    await page.goto("/");
    await expect(picker.locator("option", { hasText: categoryName })).toHaveCount(0);
    await page.goto(`/?category=${categoryId}`);
    await expect(page.getByTestId("empty-state")).toBeVisible();
    await page.getByRole("link", { name: `Remove filter: ${categoryName}` }).click();
    await expect(page.getByTestId("empty-state")).toHaveCount(0);

    const now = new Date(NOW);
    const { listingId, revisionId } = await createListing(pool, "afternoon-club@example.test", {
      name: listingName, categoryId, description: "A Tuesday session which ends after 5 pm.",
      area: "Testville", contactEmail: null, contactPhone: null, website: null, logoId: null, abn: null,
      notForProfit: true, tier: "standard", yearMin: 0, yearMax: 6, wwccConditionAccepted: true,
      byAppointment: false,
      sessions: [{ weekday: 2, startTime: "15:00", endTime: "17:30", location: "Test venue", period: "term", transport: "walking_bus", transportNotes: null }],
    }, now);
    insertedListingId = listingId;
    await page.reload();
    await expect(picker.locator("option", { hasText: categoryName })).toHaveCount(0);
    await approveRevision(pool, "admin@example.test", revisionId, now, { freeMode: true });

    // The new category is still selectable with a weekday that excludes its only listing.
    await page.goto("/?day=mon&period=term");
    await expect(picker.locator("option", { hasText: categoryName })).toHaveCount(1);
    await expect(page.getByRole("link", { name: listingName, exact: true })).toHaveCount(0);
    await page.goto(`/?category=${categoryId}&day=tue&time=after-school&transport=walking_bus&period=term`);
    await expect(page.locator(".panel-inline").getByLabel("After school starts 3–5pm", { exact: true })).toBeChecked();
    const match = page.getByTestId("listing-card").filter({ hasText: listingName }).locator("li.is-match");
    await expect(match).toContainText("Tue 3–5:30pm");

    const api = await request.get(`/api/listings?category=${categoryId}&weekday=2&from=15:00&to=17:00&transport=walking_bus&period=term`);
    expect(api.ok()).toBe(true);
    expect((await api.json()).listings).toEqual([]);
  } finally {
    if (insertedListingId) await pool.query("DELETE FROM listings WHERE id = $1", [insertedListingId]);
    await pool.query("DELETE FROM categories WHERE id = $1", [categoryId]);
  }
});

test("tablet drawer applies filters and wider tablets show two cards per row", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "one width is enough; the project only sets the base URL here");
  const context = await browser.newContext({
    viewport: { width: 728, height: 900 },
    extraHTTPHeaders: testInfo.project.use.extraHTTPHeaders,
    baseURL: testInfo.project.use.baseURL,
  });
  const page = await context.newPage();
  await page.goto("/");
  const drawer = page.locator("details.drawer");
  await expect(drawer.locator("summary")).toBeVisible();
  await expect(page.locator(".panel-inline form")).toBeHidden();
  const sports = page.locator(".cards").filter({ has: page.getByRole("link", { name: "Premium Paid Swim" }) });
  await expect(sports).toHaveCSS("grid-template-columns", /^\d+(?:\.\d+)?px$/);
  await page.setViewportSize({ width: 1024, height: 900 });
  await expect(sports).toHaveCSS("grid-template-columns", /^\S+ \S+$/);
  await expect(page.locator(".layout")).toHaveCSS("grid-template-columns", /^\d+(?:\.\d+)?px$/);
  await drawer.locator("summary").click();
  const form = drawer.locator("form");
  // Hydrated filter clicks apply immediately in memory without waiting on a server round-trip.
  const filterRequests: string[] = [];
  const onRequest = (req: import("@playwright/test").Request) => {
    const u = new URL(req.url());
    if (u.pathname === "/" && (u.searchParams.has("day") || u.searchParams.has("transport"))) {
      filterRequests.push(req.url());
    }
  };
  page.on("request", onRequest);
  try {
    await form.locator("label", { hasText: /^Thu$/ }).click();
    await form.locator("label", { hasText: "Walking bus from school" }).click();
  } finally {
    page.off("request", onRequest);
  }
  await expect(page).toHaveURL(/day=thu&transport=walking_bus&period=term$/);
  expect(filterRequests).toEqual([]);
  await expect(drawer).toHaveAttribute("open", "");
  await drawer.getByRole("link", { name: "Close" }).click();
  expect(await cardNames(page)).toEqual(["Thursday Bus Club", "Appointment Bus Tutor"]);
  const singleCard = page.getByTestId("listing-card").filter({
    has: page.getByRole("heading", { name: "Thursday Bus Club", exact: true }),
  });
  await expect(singleCard).toHaveCSS("display", "grid");
  expect(await singleCard.evaluate(card => card.getBoundingClientRect().width)).toBeCloseTo(
    await page.locator('.group[data-category="Sport"] .cards').evaluate(grid => grid.getBoundingClientRect().width),
  );
  const periods = page.getByRole("navigation", { name: "Activity period" });
  const term = periods.getByRole("link", { name: "Term time" });
  await term.click();
  await expect(page).toHaveURL(/day=thu&transport=walking_bus&period=term$/);
  await expect(term).toHaveAttribute("aria-current", "page");
  await periods.getByRole("link", { name: "All activities" }).click();
  await expect(page).toHaveURL(/\?transport=walking_bus$/);
  await capture(page, testInfo, "18-browse-1024", "Tablet 1024px: sticky browse controls and two-column results");
  await drawer.locator("summary").click();
  await expect(drawer).toHaveAttribute("open", "");
  await page.setViewportSize({ width: 1200, height: 900 });
  await expect(drawer).not.toHaveAttribute("open", "");
  await expect(page.locator(".panel-inline form")).toBeVisible();
  await context.close();
});

test("sticky directory navigation works on browse and calendar", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "the test sets its own viewport sizes");
  for (const width of [320, 650, 1199, 1200]) {
    await page.setViewportSize({ width, height: 600 });
    await page.goto("/");
    await page.evaluate(() => window.scrollTo(0, 350));
    const toolbar = page.locator(".browse-toolbar");
    const signIn = toolbar.getByRole("navigation", { name: "Account" }).getByRole("link", { name: "Parent sign-in" });
    await expect(page.getByRole("link", { name: "Parent sign-in", exact: true })).toHaveCount(1);
    const holiday = toolbar.getByRole("link", { name: "School holidays" });
    const filters = width < 1200 ? toolbar.locator("summary") : page.locator(".side");
    for (const control of [signIn, holiday, filters]) {
      const box = await control.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    }
    expect((await toolbar.boundingBox())!.y).toBeCloseTo(0);
    const scrollPadding = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop));
    expect(scrollPadding).toBeGreaterThanOrEqual((await toolbar.boundingBox())!.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    if (width === 1200) {
      expect((await filters.boundingBox())!.y).toBeGreaterThanOrEqual((await toolbar.boundingBox())!.height);
    }
  }

  await page.getByRole("link", { name: "Calendar", exact: true }).click();
  await expect(page.getByRole("heading", { name: "School and activities calendar" })).toBeVisible();
  const toolbar = page.locator(".browse-toolbar");
  await expect(toolbar.getByRole("link", { name: "Calendar", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(toolbar.getByRole("link", { name: "Parent sign-in" })).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 350));
  await expect.poll(async () => (await toolbar.boundingBox())?.y).toBeCloseTo(0);

  const { rows: [sport] } = await db().query<{ id: number }>("SELECT id FROM categories WHERE name = 'Sport'");
  if (!sport) throw new Error("Missing Sport category in the test database.");
  const now = new Date(NOW);
  const { listingId, revisionId } = await createListing(db(), "holiday-chart@example.test", {
    name: "E2E Holiday Chart Club", categoryId: sport.id, description: "A holiday activity for the chart test.",
    area: "Testville", contactEmail: null, contactPhone: null, website: null, logoId: null, abn: null,
    notForProfit: true, tier: "standard", yearMin: null, yearMax: null, wwccConditionAccepted: true,
    byAppointment: false,
    sessions: [{ weekday: 4, startTime: "10:00", endTime: "11:00", location: "Test venue", period: "holidays", transport: "none", transportNotes: null }],
  }, now);
  try {
    await approveRevision(db(), "admin@example.test", revisionId, now, { freeMode: true });
    await toolbar.getByRole("link", { name: "School holidays" }).click();
    await expect(page).toHaveURL(/\?period=holidays$/);
    const holidayBreak = page.getByRole("region", { name: "Summer school holidays" });
    await expect(holidayBreak).toContainText(/18 December 2026.*2 February 2027/);
    await expect(holidayBreak.getByText("Last day of Term 4 for students", { exact: true })).toBeVisible();
    await expect(holidayBreak.getByText("First day of Term 1 for students", { exact: true })).toBeVisible();
    const dateHeaders = holidayBreak.locator(".holiday-tick");
    const pupilFreeIcons = dateHeaders.getByRole("link", { name: "Pupil-free day", exact: true });
    const christmasIcon = dateHeaders.filter({ has: page.locator('time[datetime="2026-12-25"]') }).getByRole("link", { name: "Christmas Day", exact: true });
    await expect(pupilFreeIcons).toHaveCount(4);
    await expect(christmasIcon).toBeVisible();
    await expect(holidayBreak.locator(".holiday-entry").getByRole("link", { name: /Pupil-free day|Christmas Day/ })).toHaveCount(0);
    const weekFive = holidayBreak.getByRole("region", { name: /Week 5.*Mon 11\s*–\s*Fri 15 Jan/ });
    await expect(weekFive.locator(".holiday-day-headers time:visible")).toHaveCount(5);
    await expect(weekFive.locator(".holiday-tick[data-weekend]").first()).toBeHidden();
    const weekdayRow = weekFive.locator(".holiday-entry").filter({ hasText: "E2E Holiday Chart Club" });
    await expect(weekdayRow.locator(".holiday-entry-date")).toHaveCSS("position", "absolute");
    await expect(weekdayRow.locator(".holiday-range")).toHaveCSS("grid-column", "4 / 5");
    const nextWeek = holidayBreak.getByRole("region", { name: /Week 6.*Mon 18\s*–\s*Fri 22 Jan/ });
    const relatedRow = nextWeek.locator(".holiday-entry").filter({ hasText: "E2E Holiday Chart Club" });
    await weekdayRow.hover();
    await expect(weekdayRow).toHaveCSS("background-color", "rgb(219, 231, 247)");
    await expect(relatedRow).toHaveCSS("background-color", "rgb(230, 238, 249)");
    await weekFive.getByRole("heading").hover();
    await expect(relatedRow).not.toHaveAttribute("data-provider-highlighted", "true");
    const activityLink = weekdayRow.getByRole("link", { name: "E2E Holiday Chart Club" });
    await page.keyboard.press("Tab");
    await activityLink.focus();
    await expect(relatedRow).toHaveAttribute("data-provider-highlighted", "true");
    await activityLink.blur();
    await expect(relatedRow).not.toHaveAttribute("data-provider-highlighted", "true");
    const boxingDayIcon = dateHeaders.getByRole("link", { name: "Boxing Day", exact: true });
    await expect(boxingDayIcon).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(holidayBreak.getByRole("heading", { name: /Week 5.*Mon 11\s*–\s*Sun 17 Jan/ })).toBeVisible();
    await expect(pupilFreeIcons.first()).toBeVisible();
    await expect(christmasIcon).toBeVisible();
    await expect(boxingDayIcon).toBeVisible();
    await expect(holidayBreak.locator(".holiday-entry-date").first()).toHaveCSS("position", "static");
    await page.setViewportSize({ width: 1200, height: 600 });
    expect(await page.evaluate(() => {
      const listing = document.querySelector("[data-testid='listing-card']");
      const schedule = document.querySelector(".holiday-break");
      return Boolean(listing && schedule && (listing.compareDocumentPosition(schedule) & Node.DOCUMENT_POSITION_FOLLOWING));
    })).toBe(true);
    const pageErrors: string[] = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    await page.reload();
    await expect(holidayBreak).toBeVisible();
    await toolbar.getByRole("link", { name: "Term time" }).click();
    await expect(holidayBreak).toHaveCount(0);

    await page.setExtraHTTPHeaders({ "x-test-now": "2027-02-03T00:00:00Z" });
    await page.goto("/?period=holidays");
    const autumnBreak = page.getByRole("region", { name: "Autumn school holidays" });
    const weekHeadings = autumnBreak.getByRole("heading", { level: 3 });
    await expect(weekHeadings.first()).toHaveAccessibleName(/Week 1.*Mon 12\s*–\s*Fri 16 Apr/);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(weekHeadings.first()).toHaveAccessibleName(/Opening weekend.*Sat 10\s*–\s*Sun 11 Apr/);
    await expect(weekHeadings.nth(1)).toHaveAccessibleName(/Week 1.*Mon 12\s*–\s*Sun 18 Apr/);
    expect(pageErrors).toEqual([]);
  } finally {
    await db().query("DELETE FROM listings WHERE id = $1", [listingId]);
  }
});

test("a long unbreakable name doesn't widen the phone layout", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "phone", "phone layout only");
  await page.goto("/");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const box = await page.locator(".layout").boundingBox();
  // 16px gutters each side at 390px.
  expect(Math.round(box!.width)).toBe(390);
  const card = await page.getByTestId("listing-card").first().boundingBox();
  expect(Math.round(card!.x)).toBe(16);
  expect(Math.round(card!.x + card!.width)).toBe(374);
});

test("the empty state explains the one-session rule and offers removals with counts", async ({ page }, testInfo) => {
  await page.goto("/?day=sun&transport=pickup&year=6");
  await expect(page.getByTestId("empty-state")).toContainText("Nothing matches all of those filters");
  await expect(page.getByTestId("empty-state")).toContainText("Remove Sunday");
  await expect(page.getByTestId("empty-state").getByRole("link", { name: "Clear all filters" })).toBeVisible();
  await capture(page, testInfo, "04-empty-state", "No results: one-session rule and remove-a-filter suggestions with counts");
});

test("unpaid, unapproved and pending versions never show publicly", async ({ page, request }) => {
  await page.goto("/");
  const names = await cardNames(page);
  expect(names).not.toContain("Unpaid Approved Choir");
  expect(names).not.toContain("Unapproved Hockey");
  for (const hidden of ["Unpaid Approved Choir", "Unapproved Hockey"]) {
    const id = await listingIdByName(hidden);
    const res = await page.goto(`/listings/${id}`);
    expect(res?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
    expect((await request.get(`/api/listings/${id}`)).status()).toBe(404);
  }
  // The approved Standard version stays live while a Premium edit waits.
  const piano = page.getByTestId("listing-card").filter({ hasText: "Upgrade Pending Piano" });
  await page.goto("/");
  await expect(piano.locator(".badge-paid")).toHaveCount(0);
  await expect(piano).not.toContainText("Premium upgrade waiting.");
});

test("every listing disappears at 00:00 on Term 1 Day 1, Sydney time", async ({ browser }, testInfo) => {
  const at = async (now: string) => {
    const context = await browser.newContext({
      viewport: testInfo.project.use.viewport ?? undefined,
      baseURL: testInfo.project.use.baseURL,
      extraHTTPHeaders: { "x-test-now": now },
    });
    const page = await context.newPage();
    await page.goto("/");
    const names = await cardNames(page);
    return { names, page, context };
  };
  const before = await at(BEFORE_MIDNIGHT);
  expect(before.names).toContain("Premium Paid Swim");
  await before.context.close();
  const after = await at(AFTER_MIDNIGHT);
  expect(after.names).toEqual([]);
  await expect(after.page.getByTestId("empty-state")).toContainText("No listings yet");
  const id = await listingIdByName("Premium Paid Swim");
  expect((await after.page.goto(`/listings/${id}`))?.status()).toBe(404);
  await after.context.close();
});

test("a listing's detail page", async ({ page }, testInfo) => {
  const id = await listingIdByName("Premium Paid Swim");
  await page.goto(`/listings/${id}`);
  await expect(page.getByRole("heading", { level: 1, name: "Premium Paid Swim" })).toBeVisible();
  await expect(page.locator(".badge-paid")).toHaveText("Featured");
  await expect(page.getByTestId("like-count")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Sign in to like" })).toBeVisible();
  await expect(page.getByText("01 234 567 890")).toBeVisible();
  await capture(page, testInfo, "05-listing-detail", "Premium Paid Swim listing detail");
});

test("addresses open a desktop lightbox or follow the mobile Maps link", async ({ page }, testInfo) => {
  const address = "12 Example Street, Testville NSW 2000";
  const id = await listingIdByName("Premium Paid Swim");
  const maps = /^https:\/\/www\.google\.com\/maps(?:\/search\/)?\?/;
  await page.route(maps, (route) => route.fulfill({ body: "Test map" }));
  await page.goto(`/listings/${id}`);
  const link = page.getByRole("link", { name: address });
  const dialog = page.getByRole("dialog", { name: address });

  if (testInfo.project.name === "phone") {
    await link.click();
    await expect(page).toHaveURL(maps);
    expect(new URL(page.url()).searchParams.get("query")).toBe(address);
    return;
  }

  await link.click();
  await expect(dialog).toBeVisible();
  const frame = dialog.locator("iframe");
  const src = new URL((await frame.getAttribute("src"))!);
  expect(src.searchParams.get("q")).toBe(address);
  expect(src.searchParams.get("output")).toBe("embed");
  await expect(dialog.getByRole("link", { name: "Open in Google Maps ↗" })).toHaveAttribute("href", maps);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(link).toBeFocused();
  await expect(frame).toHaveCount(0);
});

test("phone filter drawer traps keyboard focus and closes on Escape", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "phone", "phone drawer only");
  await page.goto("/");
  const summary = page.locator("summary.btn-filters");
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("details.drawer")).toHaveAttribute("open", "");

  // Tab through controls inside the drawer and confirm focus never escapes behind the overlay.
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press("Tab");
    const inside = await page.evaluate(() => {
      const sheet = document.querySelector(".drawer-sheet");
      return sheet !== null && sheet.contains(document.activeElement);
    });
    expect(inside).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(page.locator("details.drawer")).not.toHaveAttribute("open", "");
  await expect(summary).toBeFocused();
});

test("drawer keeps its keyboard and resize behavior without ResizeObserver", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "the test sets its own viewport sizes");
  await page.addInitScript(() => { Reflect.deleteProperty(window, "ResizeObserver"); });
  await page.setViewportSize({ width: 1024, height: 800 });
  await page.goto("/");
  const drawer = page.locator("details.drawer");
  const trigger = drawer.locator("summary");
  await trigger.click();
  await expect(drawer.getByRole("link", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(drawer).toHaveAttribute("open", "");
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(drawer).not.toHaveAttribute("open", "");
  await expect(page.locator(".panel-inline").getByLabel("Category")).toBeFocused();
});

test("returning from a listing detail preserves active browse filters", async ({ page }) => {
  await page.goto("/?day=thu&transport=walking_bus");
  await page.getByRole("link", { name: "Thursday Bus Club", exact: true }).click();
  await expect(page).toHaveURL(/\/listings\/[0-9a-f-]+\?from=/);
  const backLink = page.getByRole("link", { name: /Back to filtered listings/ });
  await expect(backLink).toBeVisible();
  await backLink.click();
  await expect(page).toHaveURL(/\/\?day=thu&transport=walking_bus$/);
  await expect(page.getByTestId("result-count")).toContainText("2 listings match Thursday + Walking bus from school.");
});

test("favicon, Open Graph share card, sitemap, robots, indexing guard and JSON-LD work without leaking hidden/pending data", { tag: "@indexing" }, async ({
  page,
  request,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "HTTP metadata checks are viewport-independent");
  const indexed = process.env.E2E_INDEXED === "1";
  const noindexHeader = indexed ? undefined : "noindex, nofollow";

  const homeRes = await request.get("/");
  expect(homeRes.status()).toBe(200);
  expect(homeRes.headers()["x-robots-tag"]).toBe(noindexHeader);
  expect((await request.get("/sign-in")).headers()["x-robots-tag"]).toBe("noindex, nofollow");

  const robotsRes = await request.get("/robots.txt");
  expect(robotsRes.status()).toBe(200);
  const robotsText = await robotsRes.text();
  expect(robotsText).toContain("Allow: /");
  expect(robotsText).not.toContain("Disallow: /\n");
  if (indexed) {
    expect(robotsText).toContain("Sitemap: https://greenwichpnc.org.au/sitemap.xml");
  } else {
    expect(robotsText).not.toContain("Sitemap:");
  }

  // Favicon, icon, apple-icon, and 1200x630 Open Graph image all return HTTP 200.
  for (const asset of ["/favicon.ico", "/icon.svg", "/apple-icon.png", "/directory-share-v4.png", "/opengraph-image.png"]) {
    const res = await request.get(asset);
    expect(res.status(), asset).toBe(200);
    expect((await res.body()).length, asset).toBeGreaterThan(100);
  }

  // Sitemap lists only public live listings — never hidden/unpaid/unapproved/expired.
  const sitemapRes = await request.get("/sitemap.xml");
  expect(sitemapRes.status()).toBe(200);
  const sitemapXml = await sitemapRes.text();
  const swimId = await listingIdByName("Premium Paid Swim");
  const unpaidId = await listingIdByName("Unpaid Approved Choir");
  const unapprovedId = await listingIdByName("Unapproved Hockey");
  expect(sitemapXml).toContain(`/listings/${swimId}`);
  expect(sitemapXml).not.toContain(unpaidId);
  expect(sitemapXml).not.toContain(unapprovedId);

  // Browse metadata + JSON-LD.
  await page.goto("/");
  await expect(page.locator('meta[name="robots"]').first()).toHaveAttribute(
    "content", indexed ? /^index,\s*follow,\s*max-image-preview:large$/i : /noindex,\s*nofollow/i,
  );
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href", indexed ? /^https:\/\/greenwichpnc\.org\.au\/?$/ : /^http:\/\/127\.0\.0\.1:\d+\/?$/,
  );
  await expect(page).toHaveTitle("After-school activities & holiday programs in Greenwich");
  await expect(page.locator('head meta[property="og:image"]')).toHaveAttribute("content", /\/directory-share-v4\.png$/);
  await expect(page.locator('head meta[property="og:type"]')).toHaveAttribute("content", "website");
  await expect(page.locator('head meta[property="og:site_name"]')).toHaveAttribute("content", "Greenwich Public School P&C");
  await expect(page.locator('head meta[property="og:image:width"]')).toHaveAttribute("content", "1200");
  await expect(page.locator('head meta[property="og:image:height"]')).toHaveAttribute("content", "630");
  await expect(page.locator('head meta[name="twitter:image"]')).toHaveAttribute("content", /\/directory-share-v4\.png$/);
  await expect(page.locator('head meta[name="google-site-verification"]')).toHaveAttribute("content", "test-search-console-verification");
  await expect(page.locator('meta[property="og:image:alt"]')).toHaveAttribute(
    "content",
    "Greenwich Public School P&C Student services directory",
  );
  await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute("content", "summary_large_image");
  const homeJsonLd = JSON.parse((await page.locator('script[type="application/ld+json"]').first().textContent())!);
  expect(homeJsonLd["@graph"].map((node: { "@type": string }) => node["@type"])).toEqual(["WebSite", "Organization", "ItemList"]);

  // Detail metadata + JSON-LD must reflect live revision only and never leak pending edits.
  const pianoId = await listingIdByName("Upgrade Pending Piano");
  for (const userAgent of ["Twitterbot/1.0", "facebookexternalhit/1.1"]) {
    const crawler = await request.get(`/listings/${pianoId}?from=%2F%3Fday%3Dthu`, { headers: { "user-agent": userAgent } });
    expect(crawler.status()).toBe(200);
    expect(crawler.headers()["x-robots-tag"]).toBe(noindexHeader);
    const head = (await crawler.text()).split("</head>")[0];
    expect(head).toContain('name="twitter:card" content="summary_large_image"');
    expect(head).toMatch(/property="og:image"[^>]+\/opengraph-image\?v=4/);
  }
  await page.goto(`/listings/${pianoId}`);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", new RegExp(`/listings/${pianoId}$`));
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute("content", /Upgrade Pending Piano/);
  const shareImage = await page.locator('meta[property="og:image"]').getAttribute("content");
  await expect(page.locator('meta[name="twitter:image"]')).toHaveAttribute("content", shareImage!);
  const { pathname, search } = new URL(shareImage!);
  const image = await request.get(pathname + search);
  expect(image.status()).toBe(200);
  expect(image.headers()["content-type"]).toContain("image/png");
  expect(image.headers()["x-robots-tag"]).toBe(noindexHeader);
  expect((await request.get("/directory-share-v4.png")).headers()["x-robots-tag"]).toBe(noindexHeader);
  for (const path of ["/opengraph-image.png", "/directory-share-v2.png", "/directory-share-v3.png"]) {
    const oldShareUrl = await request.get(path, { maxRedirects: 0 });
    expect(oldShareUrl.status()).toBe(308);
    expect(oldShareUrl.headers().location).toMatch(/\/directory-share-v4\.png$/);
  }
  const detailDesc = await page.locator('meta[name="description"]').getAttribute("content");
  expect(detailDesc).not.toContain("Premium upgrade waiting.");
  const detailJsonLd = JSON.parse((await page.locator('script[type="application/ld+json"]').first().textContent())!);
  expect(detailJsonLd.name).toBe("Upgrade Pending Piano");
  expect(JSON.stringify(detailJsonLd)).not.toContain("Premium upgrade waiting.");
});

test("immediate filters use the request clock at Sydney midnight", async ({
  browser,
}, testInfo) => {
  test.skip(testInfo.project.name !== "phone", "phone drawer count check");

  // After Sydney midnight (1 Jan next year), the applied selection has no visible listings.
  const rolloverContext = await browser.newContext({
    viewport: testInfo.project.use.viewport ?? undefined,
    baseURL: testInfo.project.use.baseURL,
    extraHTTPHeaders: { "x-test-now": AFTER_MIDNIGHT },
  });
  const rolloverPage = await rolloverContext.newPage();
  await rolloverPage.goto("/");
  await rolloverPage.locator("summary.btn-filters").click();
  const rolloverForm = rolloverPage.locator("details.drawer form");
  await rolloverForm.locator("label", { hasText: /^Thu$/ }).click();
  await expect(rolloverPage).toHaveURL(/day=thu&period=term$/);
  await expect(rolloverForm.getByRole("status")).toHaveText("0 listings match");
  await expect(rolloverPage.getByTestId("result-count")).toContainText("0 listings match Thursday + Term time.");
  await rolloverContext.close();
});

test("public pages, static assets and APIs serve CDN-cacheable headers and head metadata without leaking signed-in state", async ({
  browser,
  request,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "HTTP cache and header checks are viewport-independent");

  // Anonymous requests without x-test-now hit the Sydney-date-keyed ISR public routes.
  const anonContext = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: testInfo.project.use.viewport ?? undefined,
    extraHTTPHeaders: {},
  });
  try {
    const homeRes = await anonContext.request.get("/");
    expect(homeRes.status()).toBe(200);
    expect(homeRes.headers()["cache-control"] ?? "").not.toContain("no-store");
    // Public ISR HTML leaves edge caching to Next.js ISR tags rather than a manual stale CDN override.
    expect(homeRes.headers()["cdn-cache-control"]).toBeUndefined();

    // Shared anonymous filtered URLs also hit ISR (no `no-store`, BFCache-safe).
    const filteredRes = await anonContext.request.get("/?day=thu&transport=walking_bus");
    expect(filteredRes.status()).toBe(200);
    expect(filteredRes.headers()["cache-control"] ?? "").not.toContain("no-store");
    expect(filteredRes.headers()["cdn-cache-control"]).toBeUndefined();

    const oldHolidayLink = await anonContext.request.get("/?day=thu&transport=walking_bus&period=holidays", { maxRedirects: 0 });
    expect(oldHolidayLink.status()).toBe(307);
    expect(oldHolidayLink.headers().location).toBe("/?transport=walking_bus&period=holidays");

    // Out-of-range/unknown category IDs stay dynamic so crawlers cannot flood ISR cache entries.
    const unknownCatRes = await anonContext.request.get("/?category=2147483647");
    expect(unknownCatRes.status()).toBe(200);
    expect(unknownCatRes.headers()["cdn-cache-control"]).toBe("private, no-store");

    // Internal rewrite targets must never be directly reachable.
    expect((await anonContext.request.get("/browse/2026-11-27/all")).status()).toBe(404);

    const swimId = await listingIdByName("Premium Paid Swim");
    const listingRes = await anonContext.request.get(`/listings/${swimId}`);
    expect(listingRes.status()).toBe(200);
    expect(listingRes.headers()["cdn-cache-control"]).toBe("private, no-store");
    // Metadata must be emitted inside <head> (never streamed into <body>), even for normal Chrome UAs.
    const listingHead = (await listingRes.text()).split("</head>")[0] ?? "";
    expect(listingHead).toContain('name="description"');
    expect(listingHead).toContain("Premium Paid Swim");

    // Anonymous detail with `?from=` preserves both the no-JS back link AND Sign-in continuation.
    const detailFromRes = await anonContext.request.get(`/listings/${swimId}?from=%2F%3Fday%3Dthu`);
    expect(detailFromRes.status()).toBe(200);
    const detailFromHtml = await detailFromRes.text();
    expect(detailFromHtml).toContain('href="/?day=thu"');
    expect(detailFromHtml).toContain(`next=${encodeURIComponent(`/listings/${swimId}?from=%2F%3Fday%3Dthu`)}`);

    // Versioned static artwork carries 1-year browser + CDN cache headers.
    for (const asset of [
      "/pc-logo.webp?v=4",
      "/pc-logo-96.webp?v=4",
      "/listing-artwork/scouts.webp?v=4",
      "/listing-artwork/md/scouts.webp?v=4",
    ]) {
      const assetRes = await anonContext.request.get(asset);
      expect(assetRes.status(), asset).toBe(200);
      expect(assetRes.headers()["cache-control"], asset).toContain("max-age=31536000");
      expect(assetRes.headers()["cdn-cache-control"], asset).toContain("public");
    }

    // Public JSON APIs and OG cards revalidate/no-store so withdrawn listings vanish immediately.
    const apiRes = await anonContext.request.get(`/api/listings/${swimId}`);
    expect(apiRes.status()).toBe(200);
    expect(apiRes.headers()["cache-control"]).toBe("no-store");

    const ogRes = await anonContext.request.get(`/listings/${swimId}/opengraph-image?v=4`);
    expect(ogRes.status()).toBe(200);
    expect(ogRes.headers()["cache-control"]).toBe("public, max-age=0, must-revalidate");
  } finally {
    await anonContext.close();
  }

  // Account routes always prohibit CDN caching.
  const signInRes = await request.get("/sign-in");
  expect(signInRes.headers()["cdn-cache-control"]).toBe("private, no-store");
});

test("deleting a listing immediately evicts warmed anonymous filtered browse and detail ISR HTML", async ({
  browser,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "HTTP cache invalidation is viewport-independent");
  const pool = db();
  const now = new Date();
  const year = await currentListingYear(pool, now);
  const { rows: catRows } = await pool.query<{ id: number }>("SELECT id FROM categories WHERE name = 'Sport'");
  const sportId = catRows[0]!.id;
  const ownerEmail = "e2e-cache-evict@example.test";
  const listingName = "E2E Cache Eviction Club";
  const { listingId, revisionId } = await createListing(
    pool,
    ownerEmail,
    {
      name: listingName,
      categoryId: sportId,
      description: "Temporary listing to verify immediate ISR eviction on withdrawal.",
      area: "Testville",
      contactEmail: null,
      contactPhone: null,
      website: null,
      logoId: null,
      abn: "01234567890",
      notForProfit: false,
      tier: "standard",
      yearMin: 0,
      yearMax: 6,
      wwccConditionAccepted: true,
      byAppointment: false,
      sessions: [
        {
          weekday: 4,
          startTime: "15:30",
          endTime: "16:30",
          location: "Test oval",
          period: "term",
          transport: "none",
          transportNotes: null,
        },
      ],
    },
    now,
  );
  await pool.query(
    `INSERT INTO entitlements (listing_id, tier, year, basis, payment_ref, confirmed_by, confirmed_at)
     VALUES ($1, 'standard', $2, 'paid', 'cs_test_cache_evict', 'admin@example.test', $3)`,
    [listingId, year, now],
  );

  const adminContext = await browser.newContext({ baseURL: testInfo.project.use.baseURL, extraHTTPHeaders: {} });
  const warmContext = await browser.newContext({ baseURL: testInfo.project.use.baseURL, extraHTTPHeaders: {} });
  const ownerContext = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: testInfo.project.use.viewport ?? undefined,
    extraHTTPHeaders: {},
  });
  const freshAnonContext = await browser.newContext({ baseURL: testInfo.project.use.baseURL, extraHTTPHeaders: {} });

  try {
    // 1. Approve through the real admin API so any previously warmed browse HTML is purged first.
    await signInAs(adminContext, "admin@example.test");
    const approveRes = await adminContext.request.post(`/api/admin/revisions/${revisionId}/approve`, {
      data: { expectedPendingVersion: 1, expectedLiveRevisionId: null },
    });
    expect(approveRes.status()).toBe(200);

    // 2. Warm unfiltered `/` and filtered `/?day=thu` ISR HTML, plus uppercase/lowercase detail endpoints.
    const upperListingUrl = `/listings/${listingId.toUpperCase()}`;
    for (const url of ["/", "/?day=thu"]) {
      const res = await warmContext.request.get(url);
      expect(res.status(), url).toBe(200);
      expect(res.headers()["cache-control"] ?? "", url).not.toContain("no-store");
      const html = await res.text();
      expect(html, url).toContain(listingName);
      expect(html, url).toContain(listingId);
    }
    for (const url of [upperListingUrl, `/listings/${listingId}`]) {
      const res = await warmContext.request.get(url);
      expect(res.status(), url).toBe(200);
      const html = await res.text();
      expect(html, url).toContain(listingName);
      expect(html, url).toContain(listingId);
    }
    // Hit the filtered page a second time to verify it is served warmly before deletion.
    const warmRepeat = await warmContext.request.get("/?day=thu");
    expect(warmRepeat.status()).toBe(200);
    expect(await warmRepeat.text()).toContain(listingName);

    const listingApi = await warmContext.request.get("/api/listings");
    expect(listingApi.status()).toBe(200);
    expect(await listingApi.json()).toMatchObject({
      listings: expect.arrayContaining([expect.objectContaining({ id: listingId })]),
    });
    expect(listingApi.headers()["cache-control"]).toBe("private, no-cache");
    const etag = listingApi.headers().etag!;
    expect(etag).toMatch(/^W\/"[\w-]+"$/);
    const conditionalGet = (context: typeof warmContext) =>
      context.request.get("/api/listings", { headers: { "if-none-match": etag } });
    expect((await conditionalGet(warmContext)).status()).toBe(304);

    // Also keep an already-open anonymous tab that visited the listing and returned to All listings.
    const openAnonPage = await warmContext.newPage();
    await openAnonPage.goto("/");
    await openAnonPage.getByRole("link", { name: listingName, exact: true }).click();
    await expect(openAnonPage.getByRole("heading", { level: 1, name: listingName })).toBeVisible();
    await openAnonPage.getByRole("link", { name: /All listings/ }).click();
    await expect(openAnonPage).toHaveURL(/\/$/);

    // 3. Delete the listing through the normal Business UI (`deleteListingAction`).
    await signInAs(ownerContext, ownerEmail);
    const ownerPage = await ownerContext.newPage();
    await ownerPage.goto("/business");
    const card = ownerPage.getByTestId("own-listing").filter({ hasText: listingName });
    await expect(card).toBeVisible();
    await card.getByRole("button", { name: "Delete" }).click();
    await expect(ownerPage).toHaveURL(/\/business\?saved=deleted/);

    // 4. Re-clicking the listing in the already-open anonymous tab must make a live request
    // to `/listings/<id>` and render Not found, never reusing a stale client Router Cache detail entry.
    const detailResponsePromise = openAnonPage.waitForResponse(
      (res) => new URL(res.url()).pathname.toLowerCase() === `/listings/${listingId}`,
    );
    await openAnonPage.getByRole("link", { name: listingName, exact: true }).click();
    const detailResponse = await detailResponsePromise;
    expect([200, 404]).toContain(detailResponse.status());
    await expect(openAnonPage.getByRole("heading", { name: "Not found" })).toBeVisible();
    await expect(openAnonPage.getByRole("heading", { level: 1, name: listingName })).toHaveCount(0);
    await expect(openAnonPage.locator("main")).not.toContainText(listingName);

    // 5. Revisit the directory routes as a fresh anonymous client. The HTML,
    // JSON and image endpoints must all reflect the withdrawal.
    for (const url of ["/", "/?day=thu"]) {
      const afterBrowse = await freshAnonContext.request.get(url);
      expect(afterBrowse.status(), url).toBe(200);
      const html = await afterBrowse.text();
      expect(html, `withdrawn listing name leaked on ${url}`).not.toContain(listingName);
      expect(html, `withdrawn listing id leaked in serialized payload on ${url}`).not.toContain(listingId);
    }
    expect((await freshAnonContext.request.get(upperListingUrl)).status()).toBe(404);
    expect((await freshAnonContext.request.get(`/listings/${listingId}`)).status()).toBe(404);
    expect((await freshAnonContext.request.get(`/api/listings/${listingId}`)).status()).toBe(404);
    const afterApi = await conditionalGet(freshAnonContext);
    expect(afterApi.status()).toBe(200);
    expect(afterApi.headers().etag).not.toBe(etag);
    expect((await afterApi.json()).listings).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: listingId })]),
    );
    expect((await freshAnonContext.request.get(`/listings/${listingId}/opengraph-image?v=4`)).status()).toBe(404);
  } finally {
    await adminContext.close();
    await warmContext.close();
    await ownerContext.close();
    await freshAnonContext.close();
  }
});
