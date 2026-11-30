import { expect, test, type Page } from "@playwright/test";
import { listingIdByName } from "./helpers";

function calls(page: Page) {
  return page.evaluate(() => {
    const analytics = window as Window & { dataLayer?: IArguments[] };
    return (analytics.dataLayer ?? []).map((args) => Array.from(args));
  });
}

test("measures public navigation, filters and provider clicks with sanitised GA4 parameters", async ({ page, context, baseURL }) => {
  await context.route("https://www.googletagmanager.com/gtag/js?*", (route) => route.fulfill({
    contentType: "text/javascript",
    body: "/* GA4 stub: inspect the application queue without sending analytics */",
  }));
  await context.route("https://provider.example.test/**", (route) => route.fulfill({ body: "Booking fixture" }));

  await page.goto("/sign-in?next=%2F&email=private@example.test");
  expect(await calls(page)).toEqual([]);

  await page.goto("/?day=thu&email=private@example.test#private", {
    referer: "https://referrer.example.test/account?token=private-referrer",
  });
  await expect.poll(async () => (await calls(page)).length).toBeGreaterThan(0);
  expect((await calls(page))[0]).toEqual(["set", {
    page_location: `${baseURL}/`, page_referrer: "https://referrer.example.test/",
    page_title: "Browse activities", send_page_view: false,
  }]);
  await expect.poll(() => calls(page)).toContainEqual(["event", "page_view", {
    page_location: `${baseURL}/`, page_referrer: "https://referrer.example.test/", page_title: "Browse activities",
  }]);
  await expect.poll(() => calls(page)).toContainEqual(["event", "browse_filters", { filter_count: 1 }]);

  const listingId = await listingIdByName("Thursday Bus Club");
  await page.getByRole("link", { name: "Thursday Bus Club", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/listings/${listingId}`));
  await page.getByRole("link", { name: "← Back to filtered listings" }).click();
  await expect.poll(async () => (await calls(page)).filter((args) => args[1] === "page_view")).toHaveLength(3);
  expect((await calls(page)).filter((args) => args[1] === "browse_filters")).toHaveLength(1);

  await page.getByRole("link", { name: "Remove filter: Thursday" }).click();
  await expect.poll(() => calls(page)).toContainEqual(["event", "browse_filters", { filter_count: 0 }]);
  expect((await calls(page)).filter((args) => args[1] === "page_view")).toHaveLength(3);

  await page.getByRole("link", { name: "Thursday Bus Club", exact: true }).click();
  await expect.poll(async () => (await calls(page)).filter((args) => args[1] === "page_view")).toHaveLength(4);
  const provider = page.getByRole("link", { name: "provider.example.test" });
  await provider.click();
  await expect.poll(() => calls(page)).toContainEqual(["event", "provider_website_click", { listing_id: listingId }]);
  await provider.evaluate((link) => link.setAttribute("data-analytics-provider", ""));
  await provider.click();
  expect((await calls(page)).filter((args) => args[1] === "provider_website_click")).toHaveLength(1);
  expect(JSON.stringify(await calls(page))).not.toMatch(/private|day=thu|source=directory|provider\.example\.test/);
  await page.getByRole("link", { name: "Parent sign-in", exact: true }).first().click();
  await expect(page).toHaveURL(/\/sign-in/);
  await expect.poll(() => page.evaluate(() => Object.getOwnPropertyDescriptor(window, "ga-disable-G-EXAMPLE01")?.value)).toBe(true);
  expect((await calls(page)).filter((args) => args[1] === "page_view")).toHaveLength(4);
  await page.locator("a.brand").click();
  await expect.poll(async () => (await calls(page)).filter((args) => args[1] === "page_view").at(-1)).toEqual([
    "event", "page_view", { page_location: `${baseURL}/`, page_referrer: `${baseURL}/`, page_title: "Browse activities" },
  ]);
});

test("cancels deferred gtag.js injection when navigating from anonymous ISR browse to sign-in", async ({ browser }, testInfo) => {
  const anonContext = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: testInfo.project.use.viewport ?? undefined,
    extraHTTPHeaders: {},
  });
  try {
    let gtagRequests = 0;
    await anonContext.route("https://www.googletagmanager.com/gtag/js?*", (route) => {
      gtagRequests += 1;
      return route.fulfill({ contentType: "text/javascript", body: "/* GA4 stub */" });
    });
    const page = await anonContext.newPage();
    // Force a delayed idle callback so the user can navigate to /sign-in before it fires.
    await page.addInitScript(() => {
      window.requestIdleCallback = ((cb: IdleRequestCallback) =>
        window.setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 50 }), 400)) as typeof window.requestIdleCallback;
      window.cancelIdleCallback = ((id: number) => window.clearTimeout(id)) as typeof window.cancelIdleCallback;
    });

    const homeRes = await page.goto("/");
    expect(homeRes?.headers()["cache-control"] ?? "").not.toContain("no-store");
    await page.getByRole("link", { name: "Parent sign-in", exact: true }).first().click();
    await expect(page).toHaveURL(/\/sign-in/);
    await page.waitForTimeout(600);
    expect(gtagRequests).toBe(0);
    await expect(page.locator('script[src*="googletagmanager.com/gtag/js"]')).toHaveCount(0);
  } finally {
    await anonContext.close();
  }
});

test("retries gtag.js injection on a later eligible navigation after a script load error", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "script retry behavior is viewport-independent");
  const anonContext = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: testInfo.project.use.viewport ?? undefined,
    extraHTTPHeaders: {},
  });
  try {
    let gtagAttempts = 0;
    await anonContext.route("https://www.googletagmanager.com/gtag/js?*", (route) => {
      gtagAttempts += 1;
      if (gtagAttempts === 1) return route.abort("failed");
      return route.fulfill({ contentType: "text/javascript", body: "/* GA4 stub */" });
    });
    const page = await anonContext.newPage();
    await page.addInitScript(() => {
      window.requestIdleCallback = ((cb: IdleRequestCallback) =>
        window.setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 50 }), 10)) as typeof window.requestIdleCallback;
      window.cancelIdleCallback = ((id: number) => window.clearTimeout(id)) as typeof window.cancelIdleCallback;
    });

    await page.goto("/");
    await expect.poll(() => gtagAttempts).toBe(1);
    await expect(page.locator('script[src*="googletagmanager.com/gtag/js"]')).toHaveCount(0);

    await page.getByRole("link", { name: "Thursday Bus Club", exact: true }).click();
    await expect.poll(() => gtagAttempts).toBe(2);
    await expect(page.locator('script[src*="googletagmanager.com/gtag/js"]')).toHaveCount(1);
  } finally {
    await anonContext.close();
  }
});
