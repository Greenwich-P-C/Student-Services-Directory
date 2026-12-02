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

interface UpcomingCampDates {
  href?: string;
  linkLabel?: string;
  labels: string[];
  notes: string[];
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
  const labels = new Set<string>();
  const notes = new Set<string>();
  for (const range of upcoming) {
    const { kind, start, end, venue, detail } = range;
    const date = start.slice(0, 4) === end.slice(0, 4) ? format(start, end) : `${format(start)} – ${format(end)}`;
    const label = kind === "window" ? `Published window: ${date}` : date;
    labels.add([label, venue, kind === "dates" && schedule.kind === "care" ? detail : undefined].filter(Boolean).join(", "));
    if (detail && (kind === "window" || schedule.kind === "camp")) notes.add(detail);
  }
  if (schedule.hours && upcoming.some(range => range.kind === "dates")) notes.add(schedule.hours);
  for (const range of schedule.ranges) {
    if (range.kind !== "closed") continue;
    // Keep the closure visible for the rest of that camp week.
    if (range.end < today && !upcoming.some(open => mondayOf(open.start) === mondayOf(range.end))) continue;
    const label = `Closed ${format(range.start, range.end)}`;
    notes.add(range.detail ? `${label} · ${range.detail}` : label);
  }
  return labels.size || notes.size ? { href: schedule.href, linkLabel: schedule.linkLabel, labels: [...labels], notes: [...notes] } : undefined;
}
