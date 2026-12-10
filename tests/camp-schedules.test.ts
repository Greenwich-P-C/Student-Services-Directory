import { readFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { approveRevision } from "@/lib/admin/approvals";
import { loadCampScheduleListings, seedCampSchedules } from "@/lib/calendar/camp-store";
import { buildHolidaySchedule } from "@/lib/calendar/holiday-schedule";
import { buildCalendarMonth } from "@/lib/calendar/month";
import { currentOrNextSchoolBreak } from "@/lib/calendar/school-dates";
import { MIGRATIONS_DIR } from "@/lib/db/migrate";
import { createListing, submitRevision } from "@/lib/listings/editor";
import { getPublicListing, searchPublicListings } from "@/lib/listings/public";
import { upcomingCampDates } from "@/lib/listings/sample-camp-dates";
import { seedMissingSynthetic, seedSynthetic } from "@/lib/seed";
import { setupTestDb } from "./helpers/db";
import { addEntitlement, ADMIN, listingInput, makeAdmin, makeCategory, makeVisibleListing, NOW, sessionInput } from "./helpers/fixtures";

const request = vi.hoisted(() => ({ db: undefined as unknown, revalidatePath: vi.fn() }));
vi.mock("@/lib/page", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/page")>()),
  requireAdminAction: async () => ({ db: request.db }),
}));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(url); } }));
vi.mock("next/cache", () => ({ revalidatePath: request.revalidatePath }));

const { changeCampScheduleAction } = await import("@/app/actions/admin");
const db = setupTestDb();
const soccer = "State Soccer Holiday Camps";
const soccerOwner = "state-soccer@owners.example.test";
const theY = "Junior Basketball Academy (The Y)";
const schoolBreak = currentOrNextSchoolBreak("2026-11-29")!;

beforeEach(() => {
  request.db = db.pool;
  request.revalidatePath.mockClear();
});

function activityDays(listings: Awaited<ReturnType<typeof searchPublicListings>>, title: string, month = "2027-01") {
  return buildCalendarMonth(month, listings, [], "all", true).weeks.flatMap(week => week.days)
    .filter(day => day.events.some(event => event.kind === "activity" && event.title === title))
    .map(day => day.date);
}

function scheduleForm(listingId: string, version: number, entries: [string, string, string][]) {
  const form = new FormData();
  for (const [key, value] of Object.entries({ listingId, version: String(version), kind: "camp", year: "2027", href: "", linkLabel: "", hours: "" })) {
    form.set(key, value);
  }
  for (const [rangeKind, start, end] of entries) {
    for (const [key, value] of Object.entries({ newRange: "0", rangeKind, start, end, venue: "", detail: "" })) form.append(key, value);
  }
  return form;
}

async function flash(form: FormData) {
  return changeCampScheduleAction({ year: 2027 }, form).then(
    () => { throw new Error("Expected an admin redirect"); },
    (error: Error) => {
      if (!error.message.startsWith("/admin/calendar?")) throw error;
      return new URL(error.message, "https://admin.example.test").searchParams;
    },
  );
}

it("saves dates before approval, and publishes them only with the listing", async () => {
  const { pool } = db;
  const category = await makeCategory(pool, "Holiday programs");
  await makeAdmin(pool);
  const { listingId, revisionId } = await createListing(pool, "camp@example.test", listingInput(category, { sessions: [] }), NOW);
  await addEntitlement(pool, listingId, "standard", 2026);
  const edited = scheduleForm(listingId, 0, [["dates", "2027-01-18", "2027-01-20"]]);
  const page = { listingId, pendingRevisionId: revisionId, returnTo: "/admin" };

  await expect(changeCampScheduleAction(page, edited)).rejects.toThrow(
    `/admin/listings/${listingId}?returnTo=%2Fadmin&ok=Holiday%20schedule%20saved%20for%20publication%20with%20the%20listing.`,
  );
  expect(await getPublicListing(pool, listingId, NOW)).toBeNull();
  expect(await loadCampScheduleListings(pool)).toEqual([]);

  await approveRevision(pool, ADMIN, revisionId, NOW, { freeMode: false });
  expect((await getPublicListing(pool, listingId, NOW))?.campSchedule?.ranges).toEqual([
    { kind: "dates", start: "2027-01-18", end: "2027-01-20" },
  ]);
  edited.set("version", "1");
  edited.set("start", "2027-01-19");
  await expect(changeCampScheduleAction(page, edited)).rejects.toThrow(/error=The%20listing/);
  expect((await loadCampScheduleListings(pool))[0]?.version).toBe(1);
});

it("backfills a preexisting approved listing by seed owner and historical name", async () => {
  const migration = await readFile(path.join(MIGRATIONS_DIR, "0015_camp_schedules.sql"), "utf8");
  const { pool } = db;
  const category = await makeCategory(pool, "Holiday programs");
  const id = await makeVisibleListing(pool, category, { name: soccer }, { owner: soccerOwner });
  const renamed = await submitRevision(pool, soccerOwner, id, listingInput(category, { name: "Renamed soccer listing" }), NOW);
  await approveRevision(pool, ADMIN, renamed.revisionId, NOW, { freeMode: false });
  const unrelated = await makeVisibleListing(pool, category, { name: soccer });
  const care = await makeVisibleListing(pool, category, { name: "GOOSH Vacation Care", website: "https://greenwichoshc.com.au/" });
  const wrongHost = await makeVisibleListing(pool, category, { name: "GOOSH Vacation Care", website: "https://greenwichoshc.com.au.example.test/" });
  const wrongTitle = await makeVisibleListing(pool, category, { name: "Other care", website: "https://greenwichoshc.com.au/" });
  // Restore the schedule schema to its pre-migration state on this file's private test database.
  await pool.query("DROP TABLE listing_camp_schedules; DROP FUNCTION seed_camp_schedules();");
  await pool.query(migration);
  await pool.query("UPDATE listing_revisions SET website = 'https://care.example.test/' WHERE listing_id = $1", [care]);
  expect((await getPublicListing(pool, id, NOW))?.campSchedule?.ranges[0]).toMatchObject({
    start: "2027-01-05", end: "2027-01-07", kind: "dates",
  });
  expect((await getPublicListing(pool, unrelated, NOW))?.campSchedule).toBeUndefined();
  expect((await getPublicListing(pool, care, NOW))?.campSchedule).toMatchObject({
    kind: "care", hours: "7am–6pm", ranges: expect.arrayContaining([
      { start: "2027-01-26", end: "2027-01-26", kind: "closed", detail: "Australia Day" },
    ]),
  });
  expect((await getPublicListing(pool, wrongHost, NOW))?.campSchedule).toBeUndefined();
  expect((await getPublicListing(pool, wrongTitle, NOW))?.campSchedule).toBeUndefined();
});

it("seeds clean schedules with exact dates and uncertain windows", async () => {
  const seeded = await seedSynthetic(db.pool, NOW);
  const listings = await searchPublicListings(db.pool, {}, NOW);
  const y = listings.find(listing => listing.id === seeded.listings[theY])!;
  expect(activityDays(listings, soccer).filter(day => day < "2027-01-12")).toEqual(["2027-01-05", "2027-01-06", "2027-01-07"]);
  expect(activityDays(listings, theY)).toEqual(["2027-01-04"]);
  expect(upcomingCampDates(y.campSchedule, NOW)?.labels).toEqual(["Published window: 4–29 Jan"]);
  const yWeeks = buildHolidaySchedule(schoolBreak, [y], {}).weeks.flatMap(week => week.entries);
  expect(yWeeks).toHaveLength(4);
  expect(yWeeks.every(event => event.summaryOnly && event.detail.startsWith("Published window"))).toBe(true);
});

it("updates the listing, weekly and monthly views, preserves explicit closures, and refreshes warmed routes", async () => {
  const seeded = await seedMissingSynthetic(db.pool, NOW);
  const id = seeded.added[soccer]!;
  expect((await getPublicListing(db.pool, id, NOW))?.campSchedule?.ranges).toHaveLength(3);
  const changed = scheduleForm(id, 1, [
    ["dates", "2027-01-30", "2027-02-02"],
    ["closed", "2027-01-31", ""],
  ]);
  expect((await flash(changed)).get("ok")).toBe("Holiday schedule updated.");
  expect(request.revalidatePath).toHaveBeenCalledWith("/calendar");
  expect(request.revalidatePath).toHaveBeenCalledWith("/(public)/browse/[day]/[filterKey]", "page");
  expect(request.revalidatePath).toHaveBeenCalledWith("/(dynamic)/listings/[id]", "page");

  const listing = (await getPublicListing(db.pool, id, NOW))!;
  expect(upcomingCampDates(listing.campSchedule, NOW)).toMatchObject({
    labels: ["30 Jan – 2 Feb"], notes: ["Closed 31 Jan"],
  });
  expect(activityDays([listing], soccer)).toEqual(["2027-01-30", "2027-01-31"]);
  const jan31 = buildCalendarMonth("2027-01", [listing], [], "all", true).weeks.flatMap(week => week.days)
    .find(day => day.date === "2027-01-31")!;
  expect(jan31.events.filter(event => event.title === soccer).map(event => event.detail)).toEqual(["Closed 31 Jan"]);
  expect(activityDays([listing], soccer, "2027-02")).toEqual(["2027-02-01", "2027-02-02"]);
  const weekly = buildHolidaySchedule(schoolBreak, [listing], {}).weeks.flatMap(week => week.entries);
  expect(weekly.map(({ start, end, summaryOnly }) => [start, end, summaryOnly])).toEqual([
    ["2027-01-30", "2027-01-30", false], ["2027-01-31", "2027-01-31", true], ["2027-02-01", "2027-02-02", false],
  ]);

  expect((await flash(changed)).get("error")).toMatch(/Someone changed this schedule/);
  const cleared = scheduleForm(id, 2, [
    ["dates", "2027-01-30", "2027-02-02"],
    ["closed", "2027-01-31", ""],
  ]);
  cleared.append("removeRange", "0");
  cleared.append("removeRange", "1");
  expect((await flash(cleared)).get("ok")).toBe("Holiday schedule updated.");
  await seedCampSchedules(db.pool);
  expect((await getPublicListing(db.pool, id, NOW))?.campSchedule?.ranges).toEqual([]);
});

it("rejects malformed entries and links without writing or invalidating public routes", async () => {
  const category = await makeCategory(db.pool);
  const id = await makeVisibleListing(db.pool, category, { sessions: [sessionInput({ period: "holidays" })] });
  for (const entries of [
    [["dates", "2027-02-29", ""]],
    [["dates", "2027-01-08", "2027-01-05"]],
    [["dates", "", ""]],
  ] as [string, string, string][][]) {
    expect((await flash(scheduleForm(id, 0, entries))).get("error")).toMatch(/Check the dates/);
  }
  const invalidLink = scheduleForm(id, 0, [["dates", "2027-01-08", ""]]);
  invalidLink.set("href", "javascript:void(0)");
  expect((await flash(invalidLink)).get("error")).toMatch(/HTTP or HTTPS/);
  expect((await getPublicListing(db.pool, id, NOW))?.campSchedule).toBeUndefined();
  expect(request.revalidatePath).not.toHaveBeenCalled();
  expect((await flash(scheduleForm(id, 0, [["dates", "2027-01-08", ""]]))).get("ok")).toBe("Holiday schedule updated.");
  expect((await getPublicListing(db.pool, id, NOW))?.campSchedule?.ranges).toEqual([
    { kind: "dates", start: "2027-01-08", end: "2027-01-08" },
  ]);
});
