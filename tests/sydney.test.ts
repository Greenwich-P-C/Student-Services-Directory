import { describe, expect, it } from "vitest";
import {
  effectiveTerm1StartDate,
  isLateYearJoinWindow,
  listingYear,
  listingYearEnd,
  listingYearStart,
  sydneyOffsetMinutes,
} from "@/lib/time/sydney";

describe("Australia/Sydney listing year (NSW Term 1 rollover)", () => {
  it("starts and ends at 00:00 Sydney time on NSW Eastern Division Term 1 Day 1 (with 1 Feb fallback)", () => {
    // 2026 Term 1 starts 2 Feb 2026 AEDT (= 1 Feb 13:00 UTC)
    expect(listingYearStart(2026).toISOString()).toBe("2026-02-01T13:00:00.000Z");
    // 2027 Term 1 starts 3 Feb 2027 AEDT (= 2 Feb 13:00 UTC)
    expect(listingYearEnd(2026).toISOString()).toBe("2027-02-02T13:00:00.000Z");
    expect(listingYearStart(2027).toISOString()).toBe("2027-02-02T13:00:00.000Z");
    // 2028 unseeded falls back to 1 Feb 2028 AEDT (= 31 Jan 13:00 UTC)
    expect(effectiveTerm1StartDate(2028)).toBe("2028-02-01");
    expect(listingYearEnd(2027).toISOString()).toBe("2028-01-31T13:00:00.000Z");
  });

  it("keeps January in the previous school year and rolls over at 00:00 Sydney time on Term 1 Day 1", () => {
    expect(listingYear(new Date("2026-12-31T13:00:00.000Z"))).toBe(2026); // 1 Jan 2027 Sydney
    expect(listingYear(new Date("2027-02-02T12:59:59.999Z"))).toBe(2026); // 23:59:59 on 2 Feb 2027 Sydney
    expect(listingYear(new Date("2027-02-02T13:00:00.000Z"))).toBe(2027); // 00:00:00 on 3 Feb 2027 Sydney
  });

  it("differs from UTC date across the Sydney midnight rollover boundary", () => {
    const instant = new Date("2027-02-02T20:00:00Z"); // 07:00 on 3 Feb 2027 in Sydney
    expect(instant.getUTCDate()).toBe(2);
    expect(listingYear(instant)).toBe(2027);
  });

  it("uses the AEDT offset in summer and AEST in winter", () => {
    expect(sydneyOffsetMinutes(new Date("2026-12-31T13:00:00Z"))).toBe(660);
    expect(sydneyOffsetMinutes(new Date("2026-06-30T00:00:00Z"))).toBe(600);
  });

  it("treats October to December, Sydney time, as the late-join window", () => {
    expect(isLateYearJoinWindow(new Date("2026-09-30T13:59:59Z"))).toBe(false); // 23:59 30 Sep AEST
    expect(isLateYearJoinWindow(new Date("2026-09-30T14:00:00Z"))).toBe(true); // 00:00 1 Oct AEST
    expect(isLateYearJoinWindow(new Date("2026-12-31T12:59:59Z"))).toBe(true);
    expect(isLateYearJoinWindow(new Date("2026-12-31T13:00:00Z"))).toBe(false); // 1 Jan 2027
  });
});
