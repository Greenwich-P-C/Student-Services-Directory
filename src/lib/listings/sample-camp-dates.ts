import { formatDateRange } from "@/lib/calendar/dates";
import { sydneyParts } from "@/lib/time/sydney";

interface DateRange {
  start: string;
  end?: string;
  venue?: string;
  note?: string;
}

interface SampleCampSchedule {
  ranges: readonly DateRange[];
  href: string;
  linkLabel: string;
}

interface UpcomingCampDates {
  href: string;
  linkLabel: string;
  labels: string[];
  notes: string[];
}

// Keyed by the artwork slug, which is only attached to matching newsletter
// seed owners and names. These dates are separate from recurring sessions.
const schedules: Readonly<Record<string, SampleCampSchedule>> = {
  "sports-camp": {
    ranges: [
      { start: "2026-12-21", end: "2026-12-23", venue: "Ryde netball" },
      { start: "2027-01-12", end: "2027-01-14", venue: "Ryde netball" },
    ],
    href: "https://australiansportscamps.com.au/pages/sydney",
    linkLabel: "All Sydney camp dates",
  },
  galuwa: {
    ranges: [
      { start: "2026-12-07", end: "2026-12-11" },
      { start: "2026-12-14", end: "2026-12-18" },
      { start: "2026-12-21", end: "2026-12-24" },
      { start: "2027-01-04", end: "2027-01-08" },
      { start: "2027-01-11", end: "2027-01-15" },
      { start: "2027-01-18", end: "2027-01-22" },
      { start: "2027-01-25" },
      // Keep the closure reminder through the end of this camp week.
      { start: "2027-01-27", end: "2027-01-29", note: "No camp 26 Jan." },
      { start: "2027-02-01", end: "2027-02-02" },
    ],
    href: "https://galuwarecreation.com.au/school-holiday-camps-lane-cove-galuwa/",
    linkLabel: "Galuwa camp dates",
  },
  "jba-basketball": {
    ranges: [{ start: "2027-01-04", end: "2027-01-29" }],
    href: "https://www.ymcansw.org.au/junior-basketball-academy/school-holiday-camps/",
    linkLabel: "Basketball camp dates",
  },
  soccer: {
    ranges: [
      { start: "2027-01-05", end: "2027-01-07" },
      { start: "2027-01-12", end: "2027-01-14" },
      { start: "2027-01-27", end: "2027-01-29" },
    ],
    href: "https://statesoccer.classforkids.io/",
    linkLabel: "Soccer camp dates",
  },
};

export function sampleCampSchedule(banner: string | undefined): SampleCampSchedule | undefined {
  return banner ? schedules[banner] : undefined;
}

const dateLabel = new Intl.DateTimeFormat("en-AU", {
  day: "numeric", month: "short", timeZone: "UTC",
});
const weekdayDateLabel = new Intl.DateTimeFormat("en-AU", {
  weekday: "short", day: "numeric", month: "short", timeZone: "UTC",
});

function parseCampDay(day: string): Date | undefined {
  const date = new Date(day + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().split("T")[0] === day ? date : undefined;
}

function formatRange(first: Date, last: Date, weekdays: boolean, venue?: string): string {
  const formatter = weekdays ? weekdayDateLabel : dateLabel;
  // Intl adds years to ranges that cross New Year's Day, even if omitted in the options.
  const date = first.getUTCFullYear() === last.getUTCFullYear()
    ? formatDateRange(formatter, first, last)
    : `${formatter.format(first)} – ${formatter.format(last)}`;
  return venue ? date + ", " + venue : date;
}

export function upcomingSampleCampDates(
  banner: string | undefined,
  now: Date,
  { weekdays = false } = {},
): UpcomingCampDates | undefined {
  const schedule = sampleCampSchedule(banner);
  if (!schedule) return undefined;
  const { year, month, day } = sydneyParts(now);
  // Compare UTC date-only values built from Sydney's calendar day.
  const today = Date.UTC(year, month - 1, day);
  const labels: string[] = [];
  const notes: string[] = [];
  for (const { start, end, venue, note } of schedule.ranges) {
    const first = parseCampDay(start);
    const last = end === undefined ? first : parseCampDay(end);
    if (!first || !last || last < first || last.getTime() < today) continue;
    labels.push(formatRange(first, last, weekdays, venue));
    if (note) notes.push(note);
  }
  return labels.length ? { href: schedule.href, linkLabel: schedule.linkLabel, labels, notes } : undefined;
}
