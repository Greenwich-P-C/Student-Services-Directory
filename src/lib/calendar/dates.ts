const DAY_MS = 86_400_000;
export const FIRST_CALENDAR_MONTH = "2026-01";
export const LAST_CALENDAR_MONTH = "2027-12";

export function calendarDay(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

export function addDays(day: string, count: number): string {
  return new Date(calendarDay(day).getTime() + count * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(first: string, last: string): number {
  return (calendarDay(last).getTime() - calendarDay(first).getTime()) / DAY_MS;
}

export function weekday(day: string): number {
  return calendarDay(day).getUTCDay() || 7;
}

export function mondayOf(day: string): string {
  return addDays(day, 1 - weekday(day));
}

export function shiftMonth(month: string, offset: number): string {
  const date = calendarDay(`${month}-01`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
}

export function selectedMonth(value: unknown, today: string): string {
  const month = typeof value === "string" && /^\d{4}-(?:0[1-9]|1[0-2])$/.test(value) ? value : today.slice(0, 7);
  if (month < FIRST_CALENDAR_MONTH) return FIRST_CALENDAR_MONTH;
  return month > LAST_CALENDAR_MONTH ? LAST_CALENDAR_MONTH : month;
}

const longDate = new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "short", timeZone: "UTC" });
const dateWithWeekday = new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
export const monthLabel = new Intl.DateTimeFormat("en-AU", { month: "long", year: "numeric", timeZone: "UTC" });
export const weekdayLabel = new Intl.DateTimeFormat("en-AU", { weekday: "short", timeZone: "UTC" });

export function formatDateRange(formatter: Intl.DateTimeFormat, start: Date, end: Date): string {
  // The server and browser can use different ICU spacing for the same range.
  return formatter.formatRange(start, end).replace(/[\u00a0\u2009\u202f]/g, " ");
}

export function dateSpan(start: string, end: string = start): string {
  return formatDateRange(longDate, calendarDay(start), calendarDay(end));
}

export function weekdayDateSpan(start: string, end: string = start): string {
  return formatDateRange(dateWithWeekday, calendarDay(start), calendarDay(end));
}
