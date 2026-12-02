import { sessionMatches, timeRange, type BrowseFilters } from "@/lib/listings/browse-params";
import type { PublicListing } from "@/lib/listings/public";
import { campCalendarDetail, campCalendarEntries } from "./camp-entries";
import { addDays, daysBetween, mondayOf, weekday, weekdayDateSpan } from "./dates";
import { DEFAULT_SCHOOL_CALENDAR, schoolDay, type SchoolHolidayBreak } from "./school-dates";

interface HolidayEvent {
  key: string;
  source: { kind: "activity"; listingId: string } | { kind: "care"; listingId: string; href: string };
  title: string;
  detail: string;
  start: string;
  end: string;
  summaryOnly?: boolean;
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

  for (const listing of listings) {
    const before = events.length;
    const activity = { kind: "activity", listingId: listing.id } as const;
    const add = (key: string, detail: string, first: string, last: string = first,
      source: HolidayEvent["source"] = activity, summaryOnly = false) => {
      const start = first < breakDates.start ? breakDates.start : first;
      const end = last > breakDates.end ? breakDates.end : last;
      if (start > end || !overlapsWeekday(start, end, filters.weekday)) return;
      events.push({ key: `${listing.id}:${key}`, source, title: listing.name, detail, start, end, summaryOnly });
    };

    const registration = listing.registration;
    if (registration?.opensOn && registration.opensOn === registration.closesOn) {
      add("registration", "Registration opens and closes", registration.opensOn);
    } else {
      if (registration?.opensOn) add("opens", "Registration opens", registration.opensOn);
      if (registration?.closesOn) add("closes", "Registration closes", registration.closesOn);
    }

    const camp = listing.campSchedule?.ranges.length ? listing.campSchedule : undefined;
    if (camp) {
      const source = camp.kind === "care" && camp.href
        ? { kind: "care", listingId: listing.id, href: camp.href } as const
        : activity;
      for (const { key, range, start, end } of campCalendarEntries(camp, breakDates.start, breakDates.end)) {
        add(key, campCalendarDetail(camp, range, weekdayDateSpan), start, end, source, range.kind !== "dates");
      }
    } else if (!listing.byAppointment) {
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
    if (events.length === before) undated.push(listing);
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
      if (start > end || !overlapsWeekday(start, end, filters.weekday)) return [];
      return [{ ...event, start, end }];
    });
    entries.sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
    return { monday, first, last, dates, entries };
  });
  return { weeks, undated };
}
