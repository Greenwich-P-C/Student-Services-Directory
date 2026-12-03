import { describe, expect, it } from "vitest";
import { parseSchoolFeed } from "@/lib/calendar/school-feed";
import { currentOrNextSchoolBreak, schoolDay, termWeek } from "@/lib/calendar/school-dates";
import { buildHolidaySchedule } from "@/lib/calendar/holiday-schedule";
import { buildCalendarMonth } from "@/lib/calendar/month";
import { seedCampSchedules } from "@/lib/calendar/camp-store";
import { applyCalendarEventEdits, loadCalendarEventEdits, loadSchoolCalendar, removePcEvent, saveCalendarTerm, savePcEvent,
  setCalendarPupilFree, setImportedEventHidden } from "@/lib/calendar/store";
import { searchPublicListings } from "@/lib/listings/public";
import { sydneyDateKey } from "@/lib/public-paths";
import { currentListingYear } from "@/lib/time/school-years";
import { setupTestDb } from "./helpers/db";
import { makeCategory, makeVisibleListing, NOW, sessionInput } from "./helpers/fixtures";

const db = setupTestDb();

describe("school and activities calendar", () => {
  it("numbers Term 1 from the first staff week and shows extra statewide holidays", () => {
    expect(termWeek("2026-01-26")).toBe("Term 1, Week 1");
    expect(termWeek("2026-03-09")).toBe("Term 1, Week 7");
    expect(termWeek("2027-02-01")).toBe("Term 1, Week 2");
    expect(schoolDay("2027-02-02").pupilFree).toBe(true);
    expect(schoolDay("2027-01-30").pupilFree).toBe(false);
    expect(schoolDay("2027-04-26").publicHoliday).toBe("Anzac Day additional holiday");
    expect(schoolDay("2027-08-02").publicHoliday).toBeUndefined();
    expect(schoolDay("2027-12-20").pupilFree).toBe(true);
    expect(schoolDay("2027-12-21").holiday).toBe("Summer school holidays");
  });

  it("keeps a break through the last non-school day in Sydney", () => {
    const breakFor = (date: string) => currentOrNextSchoolBreak(sydneyDateKey(new Date(date)));
    expect(breakFor("2026-12-17T12:59:59Z")).toEqual({
      name: "Summer school holidays", start: "2026-12-18", end: "2027-02-02",
      previousTerm: { number: 4, date: "2026-12-17" },
      nextTerm: { number: 1, date: "2027-02-03" },
    });
    expect(breakFor("2027-02-02T12:59:59Z")?.end).toBe("2027-02-02");
    expect(breakFor("2027-02-02T13:00:00Z")).toMatchObject({ start: "2027-04-10", end: "2027-04-28" });
    expect(currentOrNextSchoolBreak("2028-01-29")?.nextTerm).toBeUndefined();
    expect(currentOrNextSchoolBreak("2028-01-31")).toBeUndefined();
  });

  it("takes only public P&C and pupil-free dates from the school feed", () => {
    const feed = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20261124", "SUMMARY:P&C meeting (7 pm start)", "DESCRIPTION:Details excluded", "END:VEVENT",
      "BEGIN:VEVENT", "DTSTART:20261124T133000Z", "SUMMARY:P&C Working Bee", "END:VEVENT",
      "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20261125", "SUMMARY:P&C meeting", "CLASS:PRIVATE", "END:VEVENT",
      "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20261126", "SUMMARY:P&C meeting", "STATUS:CANCELLED", "END:VEVENT",
      "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20261127", "SUMMARY:Unrelated school event", "END:VEVENT",
      "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20261128", "SUMMARY:Student-free day", "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    expect(parseSchoolFeed(feed)).toEqual([
      { day: "2026-11-24", title: "P&C meeting (7 pm start)", kind: "pc" },
      { day: "2026-11-25", title: "P&C Working Bee", kind: "pc" },
      { day: "2026-11-28", title: "Pupil-free day", kind: "pupil-free" },
    ]);
  });

  it("keeps the default focused on school and P&C and adds listings on request", async () => {
    const sport = await makeCategory(db.pool);
    const dated = await makeVisibleListing(db.pool, sport, {
      name: "Synthetic club",
      registration: { opensOn: "2026-11-27", closesOn: null, url: "https://club.example.org/register" },
      sessions: [sessionInput({ weekday: 5, period: "term" })],
    });
    const undated = await makeVisibleListing(db.pool, sport, { name: "Undated club", byAppointment: true });
    const listings = await searchPublicListings(db.pool, {}, NOW);
    const schoolEvents = [
      { day: "2026-11-20", title: "Pupil-free day", kind: "pupil-free" },
      { day: "2026-11-24", title: "P&C meeting", kind: "pc" },
    ] as const;
    const defaultCalendar = buildCalendarMonth("2026-11", listings, [...schoolEvents]);
    const defaultEvents = defaultCalendar.weeks.flatMap(week => week.days.flatMap(day => day.events));
    expect(defaultEvents.map(event => event.title)).toEqual(["Pupil-free day", "P&C meeting"]);
    expect(defaultCalendar.withoutDates).toEqual([]);

    const calendar = buildCalendarMonth("2026-11", listings, [...schoolEvents], "all", true);
    const events = (date: string) => calendar.weeks.flatMap(week => week.days).find(day => day.date === date)!.events;
    expect(events("2026-11-27")).toMatchObject([
      { href: `/listings/${dated}`, detail: "Registration opens" },
      { href: `/listings/${dated}`, detail: "Usual session 15:30–16:30" },
    ]);
    expect(events("2026-11-20").map(event => event.title)).toEqual(["Pupil-free day"]);
    expect(events("2026-11-24").map(event => event.title)).toEqual(["P&C meeting"]);
    expect(calendar.withoutDates.map(listing => listing.id)).toEqual([undated]);
  });

  it("maps published dates within a break and keeps unscheduled listings distinct", async () => {
    const sport = await makeCategory(db.pool);
    const camp = await makeVisibleListing(db.pool, sport, {
      name: "Galuwa Recreation Centre",
      sessions: [sessionInput({ period: "holidays", weekday: 5 })],
    }, { owner: "galuwa@owners.example.test" });
    const weekly = await makeVisibleListing(db.pool, sport, {
      name: "Holiday Fridays", sessions: [sessionInput({ period: "holidays", weekday: 5 })],
    });
    const unknown = await makeVisibleListing(db.pool, sport, {
      name: "Holiday appointments", byAppointment: true, sessions: [sessionInput({ period: "holidays" })],
    });
    await seedCampSchedules(db.pool);
    const listings = await searchPublicListings(db.pool, { period: "holidays" }, NOW);
    const schoolBreak = currentOrNextSchoolBreak("2026-11-29")!;
    const schedule = buildHolidaySchedule(schoolBreak, listings, { period: "holidays" });
    const events = schedule.weeks.flatMap(week => week.entries);
    expect(events[0]).toMatchObject({ source: { listingId: camp }, start: "2026-12-18", end: "2026-12-18" });
    expect(events[0]?.detail).toMatch(/^Published camp dates Mon 14\s*–\s*Fri 18 Dec$/);
    const days = schedule.weeks.flatMap(week => week.dates);
    expect(days).toContainEqual(expect.objectContaining({ date: "2026-12-25", publicHoliday: "Christmas Day" }));
    expect(events.some(event => event.title === "Christmas Day")).toBe(false);
    const usualSessions = events.filter(event => event.source.kind === "activity" && event.source.listingId === weekly);
    expect(usualSessions).toContainEqual(expect.objectContaining({ start: "2026-12-18", detail: "Usual session 3:30–4:30pm" }));
    expect(usualSessions.some(event => event.start === "2026-12-25" || event.start === "2027-01-29")).toBe(false);
    expect(events).toContainEqual(expect.objectContaining({ source: { kind: "activity", listingId: camp }, start: "2027-02-01", end: "2027-02-02" }));
    expect(schedule.weeks.flatMap(week => week.dates).filter(day => day.pupilFree).map(day => day.date)).toEqual([
      "2027-01-28", "2027-01-29", "2027-02-01", "2027-02-02",
    ]);
    expect(events.some(event => event.title === "Pupil-free day")).toBe(false);
    expect(events.some(event => event.end > "2027-02-02" || event.start < "2026-12-18")).toBe(false);
    expect(schedule.undated.map(listing => listing.id)).toEqual([unknown]);

    const weeklyListing = listings.find(listing => listing.id === weekly)!;
    const clearedSchedule = { ...weeklyListing, campSchedule: { kind: "camp", ranges: [] } } as const;
    const weeklyEvents = buildHolidaySchedule(schoolBreak, [clearedSchedule], { period: "holidays" }).weeks.flatMap(week => week.entries);
    expect(weeklyEvents).toContainEqual(expect.objectContaining({ start: "2027-01-15", detail: "Usual session 3:30–4:30pm" }));
    const monthlyDays = buildCalendarMonth("2027-01", [clearedSchedule], [], "all", true).weeks.flatMap(week => week.days);
    expect(monthlyDays.find(day => day.date === "2027-01-15")?.events).toContainEqual(
      expect.objectContaining({ title: "Holiday Fridays", detail: "Usual session 15:30–16:30" }),
    );
  });

  it("maps the 2027 GOOSH holiday listing through the final pupil-free day", async () => {
    const category = await makeCategory(db.pool);
    const id = await makeVisibleListing(db.pool, category, {
      name: "GOOSH Vacation Care", website: "https://www.greenwichoshc.com.au/vacation-care?source=directory", sessions: [sessionInput({ period: "holidays" })],
    });
    await seedCampSchedules(db.pool);
    const gooshHref = "https://greenwichoshc.com.au/";
    const listings = (await searchPublicListings(db.pool, { period: "holidays" }, NOW)).filter(listing => listing.id === id);
    expect(listings).toHaveLength(1);
    const schoolBreak = currentOrNextSchoolBreak("2026-11-29")!;
    const schedule = buildHolidaySchedule(schoolBreak, listings, { period: "holidays" });
    const care = schedule.weeks.flatMap(week => week.entries).filter(event => event.source.kind === "care");
    expect(care.filter(event => !event.summaryOnly)).toHaveLength(16);
    expect(new Set(care.map(event => event.source.listingId))).toEqual(new Set([id]));
    expect(care[0]).toMatchObject({ source: { href: gooshHref }, start: "2027-01-11", title: "GOOSH Vacation Care", detail: "Vacation care Mon, 11 Jan · Wheels Day · 7am–6pm" });
    expect(care.find(event => event.start === "2027-01-26")).toMatchObject({ summaryOnly: true, detail: "Closed Tue, 26 Jan · Australia Day" });
    expect(care.at(-1)).toMatchObject({ start: "2027-02-02", detail: "Vacation care Tue, 2 Feb · Remote Control Cars · 7am–6pm" });
    expect(schedule.undated).toEqual([]);
    const emptySchedule = buildHolidaySchedule(schoolBreak, [], { period: "holidays", category: category + 1 });
    expect(emptySchedule.weeks.flatMap(week => week.entries).some(event => event.source.kind === "care")).toBe(false);
    const mondays = buildHolidaySchedule(schoolBreak, listings, { period: "holidays", weekday: 1 });
    expect(mondays.weeks.flatMap(week => week.entries).filter(event => event.source.kind === "care").map(event => event.start))
      .toEqual(["2027-01-11", "2027-01-18", "2027-01-25", "2027-02-01"]);
    const month = buildCalendarMonth("2027-01", listings, [], "all", true);
    const days = month.weeks.flatMap(week => week.days);
    expect(days.find(day => day.date === "2027-01-11")?.events).toContainEqual(expect.objectContaining({
      kind: "activity", href: gooshHref, detail: "Vacation care 11 Jan · Wheels Day · 7am–6pm",
    }));
    expect(days.find(day => day.date === "2027-01-26")?.events).toContainEqual(expect.objectContaining({
      kind: "activity", detail: "Closed 26 Jan · Australia Day",
    }));
  });

  it("edits local P&C events and suppresses imported occurrences by date and title", async () => {
    const feed = [{ day: "2027-02-17", title: "P&C Meeting", kind: "pc" as const }];
    await setImportedEventHidden(db.pool, "2027-02-17", "P&C meeting", true);
    await savePcEvent(db.pool, "admin@example.test", { day: "2027-02-18", title: "Working bee", startTime: "09:30" });
    const edited = await loadCalendarEventEdits(db.pool, 2027);
    const local = edited.local[0]!;
    expect(applyCalendarEventEdits(feed, edited)).toMatchObject([{ day: "2027-02-18", title: "Working bee", startTime: "09:30" }]);

    await savePcEvent(db.pool, "admin@example.test", { ...local, day: "2027-02-19", title: "P&C working bee", startTime: null });
    const updated = await loadCalendarEventEdits(db.pool, 2027);
    expect(applyCalendarEventEdits(feed, updated)).toMatchObject([{ day: "2027-02-19", title: "P&C working bee", startTime: null }]);
    await removePcEvent(db.pool, local.id);
    await setImportedEventHidden(db.pool, "2027-02-17", "P&C Meeting", false);
    expect(applyCalendarEventEdits(feed, await loadCalendarEventEdits(db.pool, 2027))).toMatchObject(feed);
  });

  it("uses saved student dates for the holiday boundary and preserves rollover confirmation", async () => {
    await expect(saveCalendarTerm(db.pool, {
      year: 2026, term: 1, staffStart: "2026-01-27", studentStart: "2026-02-03", studentEnd: "2026-04-02", confirmActive: false,
    }, () => NOW)).rejects.toMatchObject({ code: "conflict" });
    await saveCalendarTerm(db.pool, {
      year: 2027, term: 1, staffStart: "2027-01-28", studentStart: "2027-02-04", studentEnd: "2027-04-09", confirmActive: false,
    }, () => NOW);
    await setCalendarPupilFree(db.pool, "2027-01-28", false);
    await setCalendarPupilFree(db.pool, "2027-01-27", true);
    await expect(setCalendarPupilFree(db.pool, "2027-02-04", true)).rejects.toMatchObject({ code: "bad_request" });

    const calendar = await loadSchoolCalendar(db.pool);
    const breakDates = currentOrNextSchoolBreak("2027-02-03", calendar)!;
    expect(breakDates).toMatchObject({ end: "2027-02-03", nextTerm: { date: "2027-02-04" } });
    expect(await currentListingYear(db.pool, new Date("2027-02-03T00:00:00Z"))).toBe(2026);
    const schedule = buildHolidaySchedule(breakDates, [], { period: "holidays" }, calendar);
    const closures = schedule.weeks.flatMap(week => week.dates).filter(day => day.pupilFree);
    expect(closures.map(day => day.date)).toEqual(["2027-01-27", "2027-01-29", "2027-02-01", "2027-02-02", "2027-02-03"]);
    const month = buildCalendarMonth("2027-01", [], [{ day: "2027-01-28", title: "Pupil-free day", kind: "pupil-free" }], "all", false, calendar);
    const monthClosures = month.weeks.flatMap(week => week.days).filter(day => day.events.some(event => event.title === "Pupil-free day"));
    expect(monthClosures.map(day => day.date)).toEqual(["2027-01-27", "2027-01-29"]);

    await saveCalendarTerm(db.pool, {
      year: 2027, term: 1, staffStart: "2027-01-28", studentStart: "2027-02-04", studentEnd: "2027-04-08", confirmActive: false,
    }, () => NOW);
    const earlierBreak = await loadSchoolCalendar(db.pool);
    expect(currentOrNextSchoolBreak("2027-04-09", earlierBreak)?.start).toBe("2027-04-09");
    expect(schoolDay("2027-04-09", earlierBreak).holiday).toBe("Autumn school holidays");
  });
});
