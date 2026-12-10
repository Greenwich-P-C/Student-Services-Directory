import { dateSpan, mondayOf, weekdayDateSpan } from "@/lib/calendar/dates";
import { sydneyDateKey } from "@/lib/public-paths";

export interface CampRange {
  start: string;
  end: string;
  kind: "dates" | "window" | "closed";
  venue?: string;
  detail?: string;
}

export interface CampSchedule {
  kind: "camp" | "care";
  ranges: readonly CampRange[];
  href?: string;
  linkLabel?: string;
  hours?: string;
}

export interface CampDateRow {
  /** The date or published window, e.g. "11–13 Jan" or "Published window: 4–29 Jan". */
  date: string;
  /** Per-range venue and detail, omitted when every upcoming range shares them. */
  extras: string[];
}

interface UpcomingCampDates {
  href?: string;
  linkLabel?: string;
  /** The venue every upcoming range shares, shown once instead of on each row. */
  venue?: string;
  rows: CampDateRow[];
  /** Plain-text rows, as read aloud: the date followed by its extras. */
  labels: string[];
  notes: string[];
}

/** The value every item shares, or undefined when any differs or is missing. */
function shared(values: readonly (string | undefined)[]): string | undefined {
  const [first] = values;
  return first && values.every(value => value === first) ? first : undefined;
}

export function upcomingCampDates(
  schedule: CampSchedule | undefined,
  now: Date,
  { weekdays = false } = {},
): UpcomingCampDates | undefined {
  if (!schedule) return undefined;
  const today = sydneyDateKey(now);
  const format = weekdays ? weekdayDateSpan : dateSpan;
  const upcoming = schedule.ranges.filter(range => range.kind !== "closed" && range.end >= today);
  const dated = upcoming.filter(range => range.kind === "dates");
  // Say a venue or detail once when every range repeats it; otherwise keep it with its date.
  const venue = shared(upcoming.map(range => range.venue));
  const sharedDetail = dated.length > 1 ? shared(dated.map(range => range.detail)) : undefined;
  const rows = new Map<string, CampDateRow>();
  const notes = new Set<string>();
  for (const range of upcoming) {
    const { kind, start, end, detail } = range;
    const span = start.slice(0, 4) === end.slice(0, 4) ? format(start, end) : `${format(start)} – ${format(end)}`;
    const date = kind === "window" ? `Published window: ${span}` : span;
    const inlineDetail = kind === "dates" && detail !== sharedDetail ? detail : undefined;
    const extras = [venue ? undefined : range.venue, inlineDetail].filter((part): part is string => Boolean(part));
    // Key on the parts, not the joined text, so "A · B" + "C" stays apart from "A" + "B · C".
    const key = JSON.stringify([date, ...extras]);
    if (!rows.has(key)) rows.set(key, { date, extras });
    if (detail && kind === "window") notes.add(detail);
  }
  if (sharedDetail) notes.add(sharedDetail);
  if (schedule.hours && dated.length) notes.add(schedule.hours);
  for (const range of schedule.ranges) {
    if (range.kind !== "closed") continue;
    // Keep the closure visible for the rest of that camp week.
    if (range.end < today && !upcoming.some(open => mondayOf(open.start) === mondayOf(range.end))) continue;
    const label = `Closed ${format(range.start, range.end)}`;
    notes.add(range.detail ? `${label} · ${range.detail}` : label);
  }
  if (!rows.size && !notes.size) return undefined;
  return {
    href: schedule.href,
    linkLabel: schedule.linkLabel,
    venue: rows.size ? venue : undefined,
    rows: [...rows.values()],
    labels: [...rows.values()].map(({ date, extras }) => [date, ...extras].join(" · ")),
    notes: [...notes],
  };
}
