import { expect, test } from "@playwright/test";
import { UNSTATED_SAMPLE_VENUE } from "../src/lib/listings/session-location";
import { capture, db, listingIdByName, signInAs } from "./helpers";

test("camp cards name a shared venue once and keep each program with its dates", async ({ page, context }, testInfo) => {
  const name = "Appointment Plain Tutor";
  const id = await listingIdByName(name);
  const venue = "Example Sports Centre, 1 Test Street, Testville NSW 2000";
  const entries = [
    ["2027-01-11", "2027-01-13", "Hoops Camp (8:30 am–3:30 pm)"],
    ["2027-01-14", "2027-01-15", "Level Up (9 am–3:30 pm)"],
    ["2027-01-18", "2027-01-20", "Hoops Camp (8:30 am–3:30 pm)"],
    ["2027-01-27", "2027-01-29", "Hoops Camp and Girls Got Game (8:30 am–3:30 pm)"],
  ] as const;
  const { rows: original } = await db().query<{ id: string; location: string; period: string | null }>(
    `SELECT s.id, s.location, s.period FROM sessions s JOIN listings l ON l.live_revision_id = s.revision_id WHERE l.id = $1`,
    [id],
  );
  const { rows: [revision] } = await db().query<{ id: string; by_appointment: boolean }>(
    "SELECT r.id, r.by_appointment FROM listing_revisions r JOIN listings l ON r.id = l.live_revision_id WHERE l.id = $1",
    [id],
  );
  const { rowCount: existingSchedules } = await db().query("SELECT 1 FROM listing_camp_schedules WHERE listing_id = $1", [id]);
  expect(existingSchedules).toBe(0);

  try {
    // Leave only a "School holidays" session, which the camp dates make redundant.
    // "By appointment" would give that row its own content, so switch it off for this check.
    await db().query(
      "UPDATE sessions SET location = $1, period = 'holidays' WHERE id = ANY($2::uuid[])",
      [UNSTATED_SAMPLE_VENUE, original.map(row => row.id)],
    );
    await db().query("UPDATE listing_revisions SET by_appointment = false WHERE id = $1", [revision!.id]);
    await signInAs(context, "admin@example.test");
    await page.goto(`/admin/listings/${id}`);
    const editor = page.getByRole("form", { name: `Edit holiday schedule for ${name}` });
    for (const [index, [start, end, detail]] of entries.entries()) {
      if (index) await editor.getByRole("button", { name: "Add another entry" }).click();
      const entry = editor.getByRole("group", { name: index ? `New entry ${index + 1}` : "Add an entry" });
      await entry.getByLabel("First day").fill(start);
      await entry.getByLabel("Last day (optional for one day)").fill(end);
      await entry.getByLabel("Venue (optional)").fill(venue);
      await entry.getByLabel("Activity or note (optional)").fill(detail);
    }
    await editor.getByRole("button", { name: "Save holiday schedule" }).click();
    await expect(page.getByText("Holiday schedule updated.")).toBeVisible();
    await context.clearCookies();

    await page.goto("/?period=holidays");
    const card = page.getByRole("article", { name });
    const camp = card.getByRole("group", { name: "Upcoming camp dates" });
    await expect(camp.locator(".camp-venue")).toHaveCount(1);
    await expect(camp.locator(".camp-venue")).toContainText(venue);
    const rows = camp.getByRole("listitem");
    await expect(rows).toHaveText([
      /Mon 11 – Wed 13 Jan · Hoops Camp/,
      /Thu 14 – Fri 15 Jan · Level Up/,
      /Mon 18 – Wed 20 Jan · Hoops Camp/,
      /Wed 27 – Fri 29 Jan · Hoops Camp and Girls Got Game/,
    ]);
    await expect(rows.filter({ hasText: "Test Street" })).toHaveCount(0);
    await expect(camp.getByRole("link", { name: /See all camp dates/ })).toHaveCount(0);
    await expect(card.getByRole("list", { name: "Sessions" })).toHaveCount(0);
    await card.scrollIntoViewIfNeeded();
    await capture(page, testInfo, "camp-card", "A camp card names the venue once and lists each program beside its dates", { fullPage: false });
  } finally {
    // The schedule did not exist before this test, so removing it restores the fixture.
    await db().query("DELETE FROM listing_camp_schedules WHERE listing_id = $1", [id]);
    await db().query("UPDATE listing_revisions SET by_appointment = $2 WHERE id = $1", [revision!.id, revision!.by_appointment]);
    for (const row of original) {
      await db().query("UPDATE sessions SET location = $1, period = $2 WHERE id = $3", [row.location, row.period, row.id]);
    }
  }
});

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
