import { sessionMatches, timeRange, type BrowseFilters } from "@/lib/listings/browse-params";
import type { PublicListing } from "@/lib/listings/public";
import { sampleCampSchedule } from "@/lib/listings/sample-camp-dates";
import { addDays, daysBetween, mondayOf, weekday, weekdayDateSpan } from "./dates";
import { GOOSH_VACATION_CARE, gooshVacationCare, isGooshVacationCare } from "./goosh-vacation-care";
import { DEFAULT_SCHOOL_CALENDAR, schoolDay, type SchoolHolidayBreak } from "./school-dates";

interface HolidayEvent {
  key: string;
  source: { kind: "activity"; listingId: string } | { kind: "care"; listingId: string; href: string };
  title: string;
  detail: string;
  start: string;
  end: string;
}

function overlapsWeekday(start: string, end: string, day: number | undefined): boolean {
  if (day === undefined) return true;
  const offset = (day - weekday(start) + 7) % 7;
  return daysBetween(start, end) >= offset;
}

export function buildHolidaySchedule(breakDates: SchoolHolidayBreak, listings: PublicListing[], filters: BrowseFilters,
  calendar = DEFAULT_SCHOOL_CALENDAR) {
  const days: { date: string; pupilFree: boolean; publicHoliday?: string; usualHolidaySession: boolean }[] = [];
  const events: HolidayEvent[] = [];
  const undated: PublicListing[] = [];
  for (let date = breakDates.start; date <= breakDates.end; date = addDays(date, 1)) {
    const { holiday, publicHoliday, pupilFree } = schoolDay(date, calendar);
    days.push({ date, pupilFree, publicHoliday, usualHolidaySession: Boolean(holiday && !publicHoliday && !pupilFree) });
  }

  const goosh = listings.find(listing => isGooshVacationCare(listing.website));
  const careDates = goosh
    ? gooshVacationCare.filter(([date]) => date >= breakDates.start && date <= breakDates.end && overlapsWeekday(date, date, filters.weekday))
    : [];
  if (goosh) {
    for (const [date, activity] of careDates) {
      events.push({ key: `goosh:${date}`, source: { kind: "care", listingId: goosh.id, href: GOOSH_VACATION_CARE },
        title: activity ? `GOOSH · ${activity}` : "GOOSH closed",
        detail: activity ? "Vacation care, 7am–6pm" : "Australia Day", start: date, end: date });
    }
  }

  for (const listing of listings) {
    const before = events.length;
    const add = (key: string, detail: string, first: string, last: string = first) => {
      const start = first < breakDates.start ? breakDates.start : first;
      const end = last > breakDates.end ? breakDates.end : last;
      if (start > end || !overlapsWeekday(start, end, filters.weekday)) return;
      events.push({ key: `${listing.id}:${key}`, source: { kind: "activity", listingId: listing.id }, title: listing.name, detail, start, end });
    };

    const registration = listing.registration;
    if (registration?.opensOn && registration.opensOn === registration.closesOn) {
      add("registration", "Registration opens and closes", registration.opensOn);
    } else {
      if (registration?.opensOn) add("opens", "Registration opens", registration.opensOn);
      if (registration?.closesOn) add("closes", "Registration closes", registration.closesOn);
    }

    const isGoosh = isGooshVacationCare(listing.website);
    const camp = sampleCampSchedule(listing.sampleArtwork?.banner);
    if (camp) {
      for (const { start, end = start, venue } of camp.ranges) {
        const window = weekdayDateSpan(start, end);
        add(`camp:${start}:${end}:${venue ?? ""}`, `Camp dates ${window}${venue ? `, ${venue}` : ""}`, start, end);
      }
    } else if (!isGoosh && !listing.byAppointment) {
      for (const session of listing.sessions) {
        if (session.weekday === null || !sessionMatches(listing, session, filters)) continue;
        const time = session.startTime && session.endTime ? timeRange(session.startTime, session.endTime) : "";
        for (const day of days) {
          if (day.usualHolidaySession && weekday(day.date) === session.weekday) {
            add(`session:${session.id}:${day.date}`, time ? `Usual session ${time}` : "Usual session", day.date);
          }
        }
      }
    }
    const hasCareDates = isGoosh && careDates.some(([, activity]) => activity !== null);
    if (events.length === before && !hasCareDates) undated.push(listing);
  }

  const weekDays = new Map<string, typeof days>();
  for (const day of days) {
    const monday = mondayOf(day.date);
    const week = weekDays.get(monday);
    if (week) week.push(day);
    else weekDays.set(monday, [day]);
  }
  const weeks = [...weekDays].map(([monday, dates]) => {
    const first = dates[0]!.date;
    const last = dates[dates.length - 1]!.date;
    const entries = events.flatMap(event => {
      const start = event.start < first ? first : event.start;
      const end = event.end > last ? last : event.end;
      if (start > end || (event.source.kind === "activity" && !overlapsWeekday(start, end, filters.weekday))) return [];
      return [{ ...event, start, end }];
    });
    entries.sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
    return { monday, first, last, dates, entries };
  });
  return { weeks, undated };
}
