import { describe, expect, it } from "vitest";
import { initials } from "@/components/listing-card";
import { requestNow, testHooksEnabled } from "@/lib/clock";
import { yearsLabel } from "@/lib/copy";
import {
  FILTER_FORM_BASELINE,
  readSelection,
  selectionHref,
  selectionToFilters,
  sessionMatches,
  sessionWhen,
  timeRange,
} from "@/lib/listings/browse-params";
import { listingFormToInput } from "@/lib/listings/form";
import { listingInputSchema } from "@/lib/listings/input";
import type { PublicListing, PublicSession } from "@/lib/listings/public";
import { CHOIR_SAMPLE_VENUES, isMappableVenue } from "@/lib/listings/session-location";

const session = (s: Partial<PublicSession> = {}): PublicSession => ({
  id: "s",
  weekday: 4,
  startTime: "15:30",
  endTime: "16:30",
  location: "Venue",
  period: "term",
  transport: "walking_bus",
  transportNotes: null,
  ...s,
});
const listing = (byAppointment = false) => ({ byAppointment }) as PublicListing;

it("links specific venues but skips venue descriptions and placeholders", () => {
  expect(isMappableVenue("180 River Road, Lane Cove NSW 2066")).toBe(true);
  expect(isMappableVenue("Venue TBC.")).toBe(false);
  expect(isMappableVenue("Multiple Sydney venues (see the website)")).toBe(false);
  expect(isMappableVenue(CHOIR_SAMPLE_VENUES)).toBe(false);
});

describe("browse URL parameters", () => {
  it("maps friendly values onto directory filters", () => {
    const { selection } = readSelection({ day: "thu", transport: "walking_bus", time: "after-school", year: "K", period: "term", category: "3" });
    expect(selectionToFilters(selection)).toEqual({
      category: 3,
      weekday: 4,
      from: "15:00",
      startBy: "17:00",
      transport: "walking_bus",
      yearLevel: 0,
      period: "term",
    });
  });

  it("refuses a second day instead of picking one", () => {
    expect(readSelection({ day: ["thu", "fri"] })).toEqual({ selection: {}, error: "Choose one day at a time." });
    expect(readSelection({ day: "someday" }).error).toBe("Unknown day.");
    expect(readSelection({ year: "13" }).error).toBe("Unknown year level.");
  });

  it("gives holidays precedence in an old link and distinguishes a new weekday picked from holidays", () => {
    const both = { day: "tue", period: "holidays", transport: "walking_bus" };
    expect(selectionHref(readSelection(both).selection)).toBe("/?transport=walking_bus&period=holidays");
    expect(selectionHref(readSelection({ ...both, [FILTER_FORM_BASELINE]: "term:tue" }).selection)).toBe("/?transport=walking_bus&period=holidays");
    expect(selectionHref(readSelection({ ...both, [FILTER_FORM_BASELINE]: "holidays:" }).selection)).toBe("/?day=tue&transport=walking_bus&period=term");
  });

  it("clears a term-time weekday when switching to all activities and preserves a shared day-only link", () => {
    const fields = { day: "tue", transport: "walking_bus" };
    expect(selectionHref(readSelection(fields).selection)).toBe("/?day=tue&transport=walking_bus");
    expect(selectionHref(readSelection({ ...fields, [FILTER_FORM_BASELINE]: "term:tue" }).selection)).toBe("/?transport=walking_bus");
    expect(selectionHref(readSelection({ ...fields, period: "term" }).selection, "period")).toBe("/?transport=walking_bus");
  });

  it("builds removal links that keep every other filter", () => {
    const { selection } = readSelection({ day: "thu", transport: "walking_bus", year: "K" });
    expect(selectionHref(selection, "transport")).toBe("/?day=thu&year=K");
    expect(selectionHref({})).toBe("/");
  });
});

describe("which session made a listing match", () => {
  const filters = selectionToFilters(readSelection({ day: "thu", transport: "walking_bus" }).selection);

  it("needs every filter in the same session", () => {
    expect(sessionMatches(listing(), session(), filters)).toBe(true);
    expect(sessionMatches(listing(), session({ transport: "none" }), filters)).toBe(false);
    expect(sessionMatches(listing(), session({ weekday: 1 }), filters)).toBe(false);
  });

  it("ignores day and time for a by-appointment listing, but not transport", () => {
    expect(sessionMatches(listing(true), session({ weekday: null, startTime: null, endTime: null }), filters)).toBe(true);
    expect(sessionMatches(listing(true), session({ weekday: null, transport: "none" }), filters)).toBe(false);
  });

  it.each([
    ["14:59", false],
    ["15:00", true],
    ["17:00", true],
    ["17:01", false],
  ])("matches After school with a %s start and a 17:30 finish", (startTime, expected) => {
    const afterSchool = selectionToFilters({ day: "tue", time: "after-school", transport: "walking_bus", period: "term" });
    const lateFinish = session({ weekday: 2, startTime, endTime: "17:30" });
    expect(sessionMatches(listing(), lateFinish, afterSchool)).toBe(expected);
    expect(sessionMatches(listing(), lateFinish, { weekday: 2, from: "15:00", to: "17:00" })).toBe(false);
  });

  it("highlights nothing when no session filter is set", () => {
    expect(sessionMatches(listing(), session(), {})).toBe(false);
  });

  it("never matches an unstated term/holiday value", () => {
    const termOnly = selectionToFilters(readSelection({ period: "term" }).selection);
    expect(sessionMatches(listing(), session({ period: null }), termOnly)).toBe(false);
    expect(sessionMatches(listing(), session({ period: "both" }), termOnly)).toBe(true);
  });
});

describe("display text", () => {
  it("formats times the way the mockup does", () => {
    expect(timeRange("15:30", "16:30")).toBe("3:30–4:30pm");
    expect(timeRange("09:30", "12:00")).toBe("9:30am–12pm");
    expect(timeRange("08:00", "09:00")).toBe("8–9am");
  });

  it("describes sessions, including unstated days", () => {
    expect(sessionWhen(listing(), session())).toBe("Thu 3:30–4:30pm");
    expect(sessionWhen(listing(true), session({ weekday: null }))).toBe("By appointment, any day");
    expect(sessionWhen(listing(), session({ weekday: null, startTime: "09:00", endTime: "15:00" }))).toBe("9am–3pm, days not stated");
    expect(sessionWhen(listing(), session({ weekday: null, startTime: null, endTime: null }))).toBe("Days and times not stated");
  });

  it("labels year ranges", () => {
    expect(yearsLabel(0, 6)).toBe("Years K–6");
    expect(yearsLabel(3, 3)).toBe("Year 3");
    expect(yearsLabel(null, null)).toBe("Year levels not stated");
  });

  it("makes initials for the logo tile", () => {
    expect(initials("Kids! Multi-Sport Academy")).toBe("KM");
    expect(initials("Keyboard Lessons (learnmusicatschool.com.au)")).toBe("KL");
    expect(initials("St Michael's Parish Lane Cove: Catholic Scripture (SRE)")).toBe("SM");
  });
});

describe("listing editor form", () => {
  it("reads fields and session rows, skipping blank spare rows", () => {
    const form = new FormData();
    for (const [k, v] of Object.entries({
      name: " Club ",
      categoryId: "2",
      description: "",
      area: "Testville",
      abn: "01 234 567 890",
      tier: "premium",
      yearMin: "0",
      yearMax: "6",
      wwccConditionAccepted: "on",
      sessionRows: "3",
      "session-0-weekday": "4",
      "session-0-startTime": "15:30",
      "session-0-endTime": "16:30",
      "session-0-location": "Oval",
      "session-0-period": "term",
      "session-0-transport": "walking_bus",
      "session-1-period": "term",
      "session-1-transport": "none",
      "session-2-period": "term",
    })) {
      form.set(k, v);
    }
    const raw = listingFormToInput(form);
    const parsed = listingInputSchema.parse(raw);
    expect(parsed).toMatchObject({ name: "Club", categoryId: 2, abn: "01234567890", tier: "premium", notForProfit: false });
    expect(parsed.sessions).toEqual([
      { weekday: 4, startTime: "15:30", endTime: "16:30", location: "Oval", period: "term", transport: "walking_bus", transportNotes: null },
    ]);
  });

  it("fails validation without the WWCC condition", () => {
    const form = new FormData();
    form.set("name", "Club");
    expect(listingInputSchema.safeParse(listingFormToInput(form)).success).toBe(false);
  });
});

describe("end-to-end test hooks", () => {
  it("are off unless E2E_TEST_HOOKS is exactly 1, and always off on Vercel", () => {
    expect(testHooksEnabled({})).toBe(false);
    expect(testHooksEnabled({ E2E_TEST_HOOKS: "true" })).toBe(false);
    expect(testHooksEnabled({ E2E_TEST_HOOKS: "1" })).toBe(true);
    expect(testHooksEnabled({ E2E_TEST_HOOKS: "1", VERCEL: "1" })).toBe(false);
  });

  it("only move the clock when enabled", () => {
    const headers = new Headers({ "x-test-now": "2026-12-31T13:00:00Z" });
    expect(requestNow(headers, { E2E_TEST_HOOKS: "1" }).toISOString()).toBe("2026-12-31T13:00:00.000Z");
    expect(requestNow(headers, {}).toISOString()).not.toBe("2026-12-31T13:00:00.000Z");
    expect(requestNow(headers, { E2E_TEST_HOOKS: "1", VERCEL: "1" }).toISOString()).not.toBe("2026-12-31T13:00:00.000Z");
  });
});
