/**
 * Listing-year maths in Australia/Sydney time.
 *
 * Owner decision (2026-11-27 AEDT): each listing year runs from 00:00
 * Australia/Sydney on NSW Eastern Division Term 1 Day 1 (students start)
 * until 00:00 on the next year's Term 1 Day 1, with 1 February as the
 * deterministic fallback for unseeded future years.
 * Never derive the listing year from a UTC date.
 */

export const SYDNEY_TIME_ZONE = "Australia/Sydney";

/** Seeded NSW Department of Education Eastern Division student Term 1 starts. */
export const DEFAULT_TERM1_STARTS: Readonly<Record<number, string>> = {
  2026: "2026-02-02",
  2027: "2027-02-03",
};

export type Term1StartMap = ReadonlyMap<number, string> | Readonly<Record<number, string>>;

const partsFormatter = new Intl.DateTimeFormat("en-AU", {
  timeZone: SYDNEY_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export interface SydneyParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export function sydneyParts(instant: Date): SydneyParts {
  if (Number.isNaN(instant.getTime())) throw new RangeError("Invalid date");
  const out: Record<string, number> = {};
  for (const part of partsFormatter.formatToParts(instant)) {
    if (part.type !== "literal") out[part.type] = Number(part.value);
  }
  return {
    year: out.year!,
    month: out.month!,
    day: out.day!,
    hour: out.hour!,
    minute: out.minute!,
    second: out.second!,
  };
}

function lookupStart(year: number, termStarts?: Term1StartMap): string | undefined {
  if (termStarts) {
    if (termStarts instanceof Map) {
      const hit = termStarts.get(year);
      if (hit) return hit;
    } else {
      const hit = (termStarts as Readonly<Record<number, string>>)[year];
      if (hit) return hit;
    }
  }
  return DEFAULT_TERM1_STARTS[year];
}

/** ISO date (YYYY-MM-DD) for the effective Term 1 Day 1 start of `year`. */
export function effectiveTerm1StartDate(year: number, termStarts?: Term1StartMap): string {
  return lookupStart(year, termStarts) ?? `${String(year).padStart(4, "0")}-02-01`;
}

function parseIsoDate(iso: string): { year: number; month: number; day: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) throw new RangeError(`Invalid ISO date: ${iso}`);
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

/**
 * The school listing year that `instant` falls in, in Australia/Sydney time.
 * Dates before Term 1 Day 1 of calendar year Y belong to listing year Y - 1.
 */
export function listingYear(instant: Date, termStarts?: Term1StartMap): number {
  const p = sydneyParts(instant);
  const start = parseIsoDate(effectiveTerm1StartDate(p.year, termStarts));
  if (p.month < start.month || (p.month === start.month && p.day < start.day)) {
    return p.year - 1;
  }
  return p.year;
}

/** Offset of Sydney local time from UTC at `instant`, in minutes (600 or 660). */
export function sydneyOffsetMinutes(instant: Date): number {
  const p = sydneyParts(instant);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(instant.getTime() / 1000) * 1000) / 60000);
}

/** The UTC instant of a Sydney wall-clock time. */
export function sydneyWallClockToInstant(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
): Date {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  // Two passes settle the offset even next to a DST change.
  let guess = wall - sydneyOffsetMinutes(new Date(wall)) * 60000;
  guess = wall - sydneyOffsetMinutes(new Date(guess)) * 60000;
  return new Date(guess);
}

/** When listing year `year` starts: 00:00 Sydney time on Term 1 Day 1. */
export function listingYearStart(year: number, termStarts?: Term1StartMap): Date {
  const { year: y, month, day } = parseIsoDate(effectiveTerm1StartDate(year, termStarts));
  return sydneyWallClockToInstant(y, month, day);
}

/** When listing year `year` ends: 00:00 Sydney time on next year's Term 1 Day 1. */
export function listingYearEnd(year: number, termStarts?: Term1StartMap): Date {
  return listingYearStart(year + 1, termStarts);
}

/** True when `instant` falls in October to December, Sydney time. */
export function isLateYearJoinWindow(instant: Date): boolean {
  return sydneyParts(instant).month >= 10;
}
