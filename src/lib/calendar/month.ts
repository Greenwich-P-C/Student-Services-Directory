import type { PublicListing } from "@/lib/listings/public";
import { campCalendarDetail, campCalendarEntries } from "./camp-entries";
import { addDays, mondayOf, shiftMonth, weekday } from "./dates";
import { DEFAULT_SCHOOL_CALENDAR, NSW_PUBLIC_HOLIDAYS, NSW_SCHOOL_DATES, schoolDay, termWeek } from "./school-dates";
import { SCHOOL_EVENTS_PAGE, type SchoolEvent } from "./school-feed";

export const calendarFilters = ["all", "school", "pc"] as const;
export type CalendarFilter = (typeof calendarFilters)[number];

interface CalendarEvent {
  kind: "school" | "public" | "pc" | "activity";
  title: string;
  detail?: string;
  href?: string;
}

interface CalendarDay {
  date: string;
  weekday: number;
  holiday?: string;
  events: CalendarEvent[];
}

interface CalendarWeek {
  monday: string;
  label?: string;
  days: CalendarDay[];
}

export function calendarFilter(raw: unknown): CalendarFilter {
  return calendarFilters.find(filter => filter === raw) ?? "all";
}

function matches(event: CalendarEvent, filter: CalendarFilter): boolean {
  if (event.kind === "activity") return true;
  switch (filter) {
    case "all": return true;
    case "school": return event.kind === "school" || event.kind === "public";
    case "pc": return event.kind === "pc";
  }
}

export function buildCalendarMonth(
  month: string,
  listings: PublicListing[],
  schoolEvents: SchoolEvent[],
  filter: CalendarFilter = "all",
  includeActivities = false,
  calendar = DEFAULT_SCHOOL_CALENDAR,
) {
  const first = `${month}-01`;
  const next = `${shiftMonth(month, 1)}-01`;
  const days = new Map<string, CalendarDay>();
  for (let day = first; day < next; day = addDays(day, 1)) {
    const events: CalendarEvent[] = [];
    const localPupilFree = schoolEvents.some(event => event.day === day && event.kind === "pupil-free");
    const school = schoolDay(day, calendar, localPupilFree);
    if (school.pupilFree) {
      events.push({ kind: "school", title: "Pupil-free day", detail: "School development day", href: localPupilFree ? SCHOOL_EVENTS_PAGE : NSW_SCHOOL_DATES });
    }
    if (school.term?.[2] === day) {
      events.push({ kind: "school", title: `Term ${school.term[0]} starts for students`, href: NSW_SCHOOL_DATES });
    }
    if (school.term?.[3] === day) {
      events.push({ kind: "school", title: `Term ${school.term[0]} ends for students`, href: NSW_SCHOOL_DATES });
    }
    if (school.publicHoliday) {
      events.push({ kind: "public", title: school.publicHoliday, detail: "NSW public holiday", href: NSW_PUBLIC_HOLIDAYS });
    }
    for (const event of schoolEvents) {
      if (event.day === day && event.kind === "pc") events.push({ kind: "pc", title: event.title,
        detail: event.startTime ?? undefined, href: event.href });
    }
    days.set(day, { date: day, weekday: weekday(day), holiday: filter === "school" || filter === "all" ? school.holiday : undefined, events });
  }

  const withoutDates: PublicListing[] = [];
  for (const listing of includeActivities ? listings : []) {
    let scheduled = false;
    const href = `/listings/${listing.id}`;
    const add = (day: string | null, detail: string, eventHref = href) => {
      const cell = day ? days.get(day) : undefined;
      if (!cell) return;
      cell.events.push({ kind: "activity", title: listing.name, detail, href: eventHref });
      scheduled = true;
    };

    if (listing.registration) {
      const { opensOn, closesOn } = listing.registration;
      if (opensOn && opensOn === closesOn) add(opensOn, "Registration opens and closes");
      else {
        add(opensOn, "Registration opens");
        add(closesOn, "Registration closes");
      }
    }

    const camp = listing.campSchedule?.ranges.length ? listing.campSchedule : undefined;
    if (camp) {
      const eventHref = camp.kind === "care" ? camp.href : undefined;
      for (const { start, end, range } of campCalendarEntries(camp, first, addDays(next, -1))) {
        const detail = campCalendarDetail(camp, range);
        const last = range.kind === "window" ? start : end;
        for (let date = start; date <= last; date = addDays(date, 1)) add(date, detail, eventHref);
      }
    }

    for (const cell of days.values()) {
      if (camp?.kind === "care") break;
      if (listing.byAppointment || cell.events.some(event => event.kind === "public" || event.title === "Pupil-free day")) continue;
      const school = schoolDay(cell.date, calendar);
      const period = school.term ? "term" : school.holiday ? "holidays" : null;
      if (!period || (camp && period === "holidays")) continue;
      for (const session of listing.sessions) {
        if (session.weekday !== cell.weekday || (session.period !== period && session.period !== "both")) continue;
        const time = session.startTime && session.endTime ? `${session.startTime}–${session.endTime}` : "";
        add(cell.date, time ? `Usual session ${time}` : "Usual session");
      }
    }
    if (!scheduled) withoutDates.push(listing);
  }

  const weeks = new Map<string, CalendarWeek>();
  for (const day of days.values()) {
    const monday = mondayOf(day.date);
    const week = weeks.get(monday);
    day.events = day.events.filter(event => matches(event, filter));
    if (week) week.days.push(day);
    else weeks.set(monday, { monday, label: termWeek(monday, calendar), days: [day] });
  }
  return { weeks: [...weeks.values()], withoutDates };
}
