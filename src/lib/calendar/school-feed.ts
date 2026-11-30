import { sydneyDateKey } from "@/lib/public-paths";

export const SCHOOL_EVENTS_PAGE = "https://greenwich-p.schools.nsw.gov.au/school-life/events";
const SCHOOL_CALENDAR_FEED = "https://online.schoolbytes.education/calendar_export_ical/3696/434e9026-c8fa-4e07-98dc-5975025fe98d";

export interface SchoolEvent {
  title: string;
  day: string;
  kind: "pc" | "pupil-free";
  href?: string;
  startTime?: string | null;
}

const backupMeetings = [
  "2026-02-18", "2026-03-24", "2026-05-05", "2026-06-17", "2026-08-04", "2026-09-09", "2026-10-20", "2026-11-24",
  "2027-02-17", "2027-03-23", "2027-05-04", "2027-06-16", "2027-08-03", "2027-09-08", "2027-10-19", "2027-11-24",
];

const backupEvents: SchoolEvent[] = [
  ...backupMeetings.map((day): SchoolEvent => ({ day, title: day === "2026-11-24" ? "P&C meeting (7 pm start)" : "P&C meeting", kind: "pc" })),
  { day: "2026-05-08", title: "P&C Mother’s Day Breakfast", kind: "pc" },
  { day: "2026-09-20", title: "Spring Fair", kind: "pc" },
];

function feedDay(block: string): string | undefined {
  const value = /^DTSTART(?:;[^:]*)?:(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?\r?$/m.exec(block);
  if (!value) return undefined;
  const [, year, month, day, hour, minute, second, utc] = value;
  const iso = `${year}-${month}-${day}`;
  const date = new Date(`${iso}T${utc ? `${hour}:${minute}:${second}` : "00:00:00"}Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) return undefined;
  return utc ? sydneyDateKey(date) : iso;
}

/** The school publishes a list of individual events, including all-day dates.
 * Import titles and dates only, and only P&C events and pupil-free days. */
export function parseSchoolFeed(body: string): SchoolEvent[] | null {
  if (!body.startsWith("BEGIN:VCALENDAR") || !body.trimEnd().endsWith("END:VCALENDAR")) return null;
  const events = new Map<string, SchoolEvent>();
  const unfolded = body.replace(/\r?\n[ \t]/g, "");
  for (const [block] of unfolded.matchAll(/BEGIN:VEVENT\r?\n[\s\S]*?END:VEVENT/g)) {
    if (/^(?:STATUS:CANCELLED|CLASS:(?:PRIVATE|CONFIDENTIAL))\s*$/im.test(block)) continue;
    const summary = /^SUMMARY(?:;[^:]*)?:(.*)\r?$/m.exec(block)?.[1];
    if (!summary) continue;
    const title = summary.replace(/\\[nN]/g, " ").replace(/\\([,;\\])/g, "$1").trim();
    const pupilFree = /^(?:school development days?|staff development days?|(?:pupil|student)[- ]free days?)$/i.test(title);
    // The fair is identified as a P&C event on the school's P&C page.
    if (!pupilFree && !/\bP\s*&\s*C\b|^Spring Fair$/i.test(title)) continue;
    const day = feedDay(block);
    if (!day) continue;
    const event: SchoolEvent = pupilFree ? { day, title: "Pupil-free day", kind: "pupil-free" } : { day, title, kind: "pc" };
    events.set(`${day}:${event.title.toLowerCase()}`, event);
  }
  return [...events.values()];
}

export async function publicSchoolEvents(): Promise<{ events: SchoolEvent[]; fallback: boolean }> {
  try {
    const response = await fetch(SCHOOL_CALENDAR_FEED, {
      next: { revalidate: 3600 },
      signal: AbortSignal.timeout(3500),
    });
    if (response.ok) {
      const body = await response.text();
      const events = body.length <= 1_000_000 ? parseSchoolFeed(body) : null;
      if (events) return { events, fallback: false };
    }
  } catch {
    // The rest of the calendar stays usable when School Bytes is unavailable.
  }
  return { events: backupEvents, fallback: true };
}
