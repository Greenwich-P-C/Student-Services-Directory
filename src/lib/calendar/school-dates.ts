import { addDays, daysBetween, mondayOf, weekday } from "./dates";

export const NSW_SCHOOL_DATES = "https://education.nsw.gov.au/schooling/calendars";
export const NSW_DEVELOPMENT_DAYS = "https://education.nsw.gov.au/schooling/calendars/school-development-days";
export const NSW_PUBLIC_HOLIDAYS = "https://www.nsw.gov.au/about-nsw/public-holidays";

// Eastern Division. Week 1 begins in the first staff week, including Term 1
// weeks when no students attend. Verified against Greenwich's term newsletters.
export type CalendarTerm = readonly [number, string, string, string];

const terms: readonly CalendarTerm[] = [
  [4, "2025-10-13", "2025-10-14", "2025-12-19"],
  [1, "2026-01-27", "2026-02-02", "2026-04-02"],
  [2, "2026-04-20", "2026-04-22", "2026-07-03"],
  [3, "2026-07-20", "2026-07-21", "2026-09-25"],
  [4, "2026-10-12", "2026-10-13", "2026-12-17"],
  [1, "2027-01-28", "2027-02-03", "2027-04-09"],
  [2, "2027-04-27", "2027-04-29", "2027-07-02"],
  [3, "2027-07-19", "2027-07-20", "2027-09-24"],
  [4, "2027-10-11", "2027-10-11", "2027-12-17"],
] as const;

export const CALENDAR_YEARS = [2026, 2027] as const;

export interface SchoolCalendar {
  terms: readonly CalendarTerm[];
  pupilFreeOverrides: Readonly<Partial<Record<string, boolean>>>;
}

export const DEFAULT_SCHOOL_CALENDAR: SchoolCalendar = { terms, pupilFreeOverrides: {} };

export interface CalendarTermOverride {
  year: number;
  term: number;
  staffStart: string;
  studentStart: string | null;
  studentEnd: string;
}

export function schoolCalendarWithOverrides(
  overrides: readonly CalendarTermOverride[],
  term1Starts: Readonly<Partial<Record<number, string>>>,
  pupilFreeOverrides: SchoolCalendar["pupilFreeOverrides"],
): SchoolCalendar {
  return {
    pupilFreeOverrides,
    terms: terms.map(([term, staff, first, last]) => {
      const year = Number(first.slice(0, 4));
      const override = overrides.find(row => row.year === year && row.term === term);
      const end = override?.studentEnd ?? last;
      const editedStart = term === 1 ? term1Starts[year] : override?.studentStart;
      const studentStart = editedStart && editedStart <= end ? editedStart : first;
      const staffStart = override?.staffStart ?? staff;
      return [term, staffStart < studentStart ? staffStart : studentStart, studentStart, end];
    }),
  };
}

const holidays = [
  ["Summer school holidays", "2025-12-22", "2026-01-26"],
  ["Autumn school holidays", "2026-04-07", "2026-04-17"],
  ["Winter school holidays", "2026-07-06", "2026-07-17"],
  ["Spring school holidays", "2026-09-28", "2026-10-09"],
  ["Summer school holidays", "2026-12-18", "2027-01-27"],
  ["Autumn school holidays", "2027-04-12", "2027-04-23"],
  ["Winter school holidays", "2027-07-05", "2027-07-16"],
  ["Spring school holidays", "2027-09-27", "2027-10-08"],
  ["Summer school holidays", "2027-12-21", "2028-01-28"],
] as const;

export interface SchoolHolidayBreak {
  name: string;
  start: string;
  end: string;
  previousTerm?: { number: number; date: string };
  nextTerm?: { number: number; date: string };
}

// The activity schedule follows the student break. Keep the published school
// holiday ranges separate for labelling school dates and projecting sessions.
function studentBreak(index: number, calendar: SchoolCalendar): SchoolHolidayBreak {
  const [name, , last] = holidays[index]!;
  const previous = calendar.terms[index]!;
  const next = calendar.terms[index + 1];
  // If the next student term dates are pending, include the adjacent weekend
  // only. The published holiday end does not establish any later staff days.
  const end = next ? addDays(next[2], -1) : weekday(last) === 5 ? addDays(last, 2) : last;
  return {
    name,
    start: addDays(previous[3], 1),
    end,
    previousTerm: { number: previous[0], date: previous[3] },
    nextTerm: next && { number: next[0], date: next[2] },
  };
}

export function currentOrNextSchoolBreak(today: string, calendar = DEFAULT_SCHOOL_CALENDAR): SchoolHolidayBreak | undefined {
  return holidays.map((_, index) => studentBreak(index, calendar)).find(({ start, end }) => start <= end && today <= end);
}

// Statewide public holidays. The August Bank Holiday applies to banks only.
const publicHolidays: Readonly<Record<string, string>> = {
  "2026-01-01": "New Year’s Day", "2027-01-01": "New Year’s Day",
  "2026-01-26": "Australia Day", "2027-01-26": "Australia Day",
  "2026-04-03": "Good Friday", "2027-03-26": "Good Friday",
  "2026-04-04": "Easter Saturday", "2027-03-27": "Easter Saturday",
  "2026-04-05": "Easter Sunday", "2027-03-28": "Easter Sunday",
  "2026-04-06": "Easter Monday", "2027-03-29": "Easter Monday",
  "2026-04-25": "Anzac Day", "2027-04-25": "Anzac Day",
  "2026-04-27": "Anzac Day additional holiday", "2027-04-26": "Anzac Day additional holiday",
  "2026-06-08": "King’s Birthday", "2027-06-14": "King’s Birthday",
  "2026-10-05": "Labour Day", "2027-10-04": "Labour Day",
  "2026-12-25": "Christmas Day", "2027-12-25": "Christmas Day",
  "2026-12-26": "Boxing Day", "2027-12-26": "Boxing Day",
  "2026-12-28": "Boxing Day additional holiday", "2027-12-28": "Boxing Day additional holiday",
  "2027-12-27": "Christmas Day additional holiday",
};

export function termWeek(monday: string, calendar = DEFAULT_SCHOOL_CALENDAR): string | undefined {
  const term = calendar.terms.find(([, start, , end]) => mondayOf(start) <= monday && monday <= mondayOf(end));
  if (!term) return undefined;
  const [number, first] = term;
  return `Term ${number}, Week ${daysBetween(mondayOf(first), monday) / 7 + 1}`;
}

export function schoolDay(day: string, calendar = DEFAULT_SCHOOL_CALENDAR, schoolFeedPupilFree = false) {
  const isWeekday = weekday(day) <= 5;
  const term = calendar.terms.find(([, , first, end]) => first <= day && day <= end);
  const pupilFree = calendar.pupilFreeOverrides[day] ?? (schoolFeedPupilFree || day === "2027-12-20"
    || (isWeekday && calendar.terms.some(([, start, first]) => start <= day && day < first)));
  const holiday = !term && !pupilFree ? holidays.find(([, publishedStart, publishedEnd], index) => {
    const previousEnd = calendar.terms[index]![3];
    const nextStaffStart = calendar.terms[index + 1]?.[1];
    const start = previousEnd === terms[index]![3] ? publishedStart : addDays(previousEnd, 1);
    const end = !nextStaffStart || nextStaffStart === terms[index + 1]?.[1] ? publishedEnd : addDays(nextStaffStart, -1);
    return start <= day && day <= end;
  })?.[0] : undefined;
  return { term, pupilFree, holiday, publicHoliday: publicHolidays[day] };
}
