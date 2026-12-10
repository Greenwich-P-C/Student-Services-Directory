import { expect, test } from "@playwright/test";
import { capture, db, listingIdByName, signInAs } from "./helpers";

test("one admin edit updates the listing and both calendars", async ({ page, context }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Schedule persistence is independent of viewport");
  const name = "Appointment Plain Tutor";
  const id = await listingIdByName(name);
  await signInAs(context, "admin@example.test");

  try {
    await page.goto(`/admin/listings/${id}`);
    const editor = page.getByRole("form", { name: `Edit holiday schedule for ${name}` });
    await editor.getByLabel("Provider schedule or booking link (optional)").fill("https://provider.example.test/camp");
    await editor.getByRole("group", { name: "Add an entry" }).getByLabel("First day").fill("2027-01-12");
    await editor.getByRole("group", { name: "Add an entry" }).getByLabel("Last day (optional for one day)").fill("2027-01-14");
    await editor.getByRole("button", { name: "Add another entry" }).click();
    const secondEntry = editor.getByRole("group", { name: "New entry 2" });
    await secondEntry.getByLabel("Type").selectOption("closed");
    await secondEntry.getByLabel("First day").fill("2027-01-11");
    await capture(page, testInfo, "edit-camp-dates", "A volunteer sets the published dates from the listing editor", { fullPage: false });
    await editor.getByRole("button", { name: "Save holiday schedule" }).click();
    await expect(page.getByText("Holiday schedule updated.")).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/admin/listings/${id}\\?ok=`));

    await page.goto("/admin/calendar");
    const chooser = page.getByRole("form", { name: "Choose a holiday listing" });
    await chooser.getByLabel("Listing").selectOption(id);
    await chooser.getByRole("button", { name: "Edit schedule" }).click();
    await expect(editor.locator('input[name="version"]')).toHaveValue("1");
    const newEntry = editor.getByRole("group", { name: "Add an entry" });
    const first = editor.getByRole("group", { name: "Entry 1", exact: true });
    await expect(first.getByLabel("First day")).toHaveValue("2027-01-11");
    await expect(first.getByLabel("Type")).toHaveValue("closed");
    await expect(editor.getByRole("group", { name: "Entry 2", exact: true }).getByLabel("Type")).toHaveValue("dates");
    await capture(page, testInfo, "saved-camp-dates", "The saved form shows the closure and dates in order");

    await newEntry.getByLabel("Type").selectOption("window");
    await newEntry.getByLabel("First day").fill("2027-01-18");
    await newEntry.getByLabel("Last day (optional for one day)").fill("2027-01-29");
    await editor.getByRole("button", { name: "Save holiday schedule" }).click();
    await expect(editor.locator('input[name="version"]')).toHaveValue("2");
    await context.clearCookies();

    await page.goto(`/listings/${id}`);
    await expect(page.getByRole("group", { name: "Upcoming camp dates" })).toContainText(/12\s*–\s*14 Jan/);
    await expect(page.getByRole("link", { name: "See dates and book" })).toHaveAttribute("href", "https://provider.example.test/camp");
    await expect(page.getByRole("link", { name: "Provider website" })).toHaveAttribute("href", "https://provider.example.test/");

    await page.goto("/?period=holidays");
    const timetable = page.getByRole("region", { name: "Summer school holidays" });
    const entries = timetable.locator(".holiday-entry").filter({ has: page.getByRole("link", { name, exact: true }) });
    await expect(entries.filter({ hasText: "Published camp dates" })).toBeVisible();
    const windows = entries.filter({ hasText: "Published window" });
    await expect(windows).toHaveCount(2);
    await expect(windows.locator(".holiday-entry-date")).toHaveCount(0);

    await page.goto("/calendar?month=2027-01&activities=1");
    for (const date of ["2027-01-12", "2027-01-13", "2027-01-14"]) {
      const day = page.locator(".calendar-day").filter({ has: page.locator(`time[datetime="${date}"]`) });
      await expect(day.getByRole("link", { name, exact: true })).toBeVisible();
    }
    const unconfirmedDay = page.locator(".calendar-day").filter({ has: page.locator('time[datetime="2027-01-19"]') });
    await expect(unconfirmedDay.getByRole("link", { name, exact: true })).toHaveCount(0);
  } finally {
    await db().query("DELETE FROM listing_camp_schedules WHERE listing_id = $1", [id]);
  }
});
