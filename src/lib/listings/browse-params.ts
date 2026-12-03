/**
 * The browse page's URL parameters: friendly, shareable values that map onto
 * the API filters. Every filter takes one value (owner: one weekday at a time).
 *
 * Kept free of server-only dependencies (including zod) so client components
 * can filter listings in memory without bloating the browser bundle.
 */
import type { PublicListing, PublicSession } from "./public";

/**
 * Public browse filters. Session filters (weekday, time window, transport,
 * term/holidays) must all match within ONE session of the listing.
 */
export interface BrowseFilters {
  category?: number;
  weekday?: number;
  /** Time window: the session must start at or after `from`... */
  from?: string;
  /** ...and finish at or before `to`. */
  to?: string;
  transport?: "walking_bus" | "pickup";
  yearLevel?: number;
  period?: "term" | "holidays";
}

type DirectoryFilters = BrowseFilters & { startBy?: string };

export const DAYS = [
  { key: "mon", n: 1, short: "Mon", long: "Monday" },
  { key: "tue", n: 2, short: "Tue", long: "Tuesday" },
  { key: "wed", n: 3, short: "Wed", long: "Wednesday" },
  { key: "thu", n: 4, short: "Thu", long: "Thursday" },
  { key: "fri", n: 5, short: "Fri", long: "Friday" },
  { key: "sat", n: 6, short: "Sat", long: "Saturday" },
  { key: "sun", n: 7, short: "Sun", long: "Sunday" },
] as const;

export const TIME_PRESETS = [
  { key: "morning", from: "07:00", to: "12:00", label: "Morning 7am–12pm" },
  { key: "after-school", from: "15:00", to: "17:00", label: "After school starts 3–5pm" },
  { key: "evening", from: "17:00", to: "19:00", label: "Evening 5–7pm" },
] as const;

export const TRANSPORT_OPTIONS = [
  { key: "walking_bus", label: "Walking bus from school" },
  { key: "pickup", label: "Pickup from school" },
] as const;

export const PERIOD_OPTIONS = [
  { key: "term", label: "Term time" },
  { key: "holidays", label: "School holidays" },
] as const;

/** Year-level chips: Kindergarten to Year 6 (a primary school). */
export const YEAR_OPTIONS = [0, 1, 2, 3, 4, 5, 6] as const;
export const UNAVAILABLE_CATEGORY_LABEL = "Category unavailable";

export interface BrowseSelection {
  category?: number;
  day?: (typeof DAYS)[number]["key"];
  time?: (typeof TIME_PRESETS)[number]["key"];
  transport?: (typeof TRANSPORT_OPTIONS)[number]["key"];
  year?: number;
  period?: (typeof PERIOD_OPTIONS)[number]["key"];
}

export const SELECTION_KEYS = ["category", "day", "time", "transport", "year", "period"] as const;
export type SelectionKey = (typeof SELECTION_KEYS)[number];
export const FILTER_FORM_BASELINE = "filterFrom";

type Params = Record<string, string | string[] | undefined>;

export function withPeriod(selection: BrowseSelection, period: BrowseSelection["period"]): BrowseSelection {
  const next = { ...selection };
  if (period === undefined) delete next.period;
  else next.period = period;
  if (period === "holidays" || (period === undefined && selection.period === "term")) delete next.day;
  return next;
}

export function removeFilter(selection: BrowseSelection, key: SelectionKey): BrowseSelection {
  if (key === "period") return withPeriod(selection, undefined);
  const next = { ...selection };
  delete next[key];
  return next;
}

/** Read the URL. A repeated or unknown value is an error, never a silent guess. */
export function readSelection(params: Params, changedControl?: string): { selection: BrowseSelection; error?: string } {
  const selection: BrowseSelection = {};
  for (const key of SELECTION_KEYS) {
    const raw = params[key];
    if (raw === undefined || raw === "") continue;
    if (Array.isArray(raw)) {
      const values = raw.filter((v) => v !== "");
      if (values.length > 1) return { selection: {}, error: `Choose one ${key === "day" ? "day" : key} at a time.` };
      if (values.length === 0) continue;
    }
    const value = Array.isArray(raw) ? raw.find((v) => v !== "")! : raw;
    switch (key) {
      case "category": {
        const n = Number(value);
        if (!Number.isInteger(n) || n <= 0 || n > 2_147_483_647) return { selection: {}, error: "Unknown category." };
        selection.category = n;
        break;
      }
      case "day": {
        const day = DAYS.find((d) => d.key === value);
        if (!day) return { selection: {}, error: "Unknown day." };
        selection.day = day.key;
        break;
      }
      case "time": {
        const time = TIME_PRESETS.find((t) => t.key === value);
        if (!time) return { selection: {}, error: "Unknown time." };
        selection.time = time.key;
        break;
      }
      case "transport": {
        const t = TRANSPORT_OPTIONS.find((o) => o.key === value);
        if (!t) return { selection: {}, error: "Unknown transport option." };
        selection.transport = t.key;
        break;
      }
      case "year": {
        const n = value === "K" ? 0 : Number(value);
        if (!YEAR_OPTIONS.includes(n as (typeof YEAR_OPTIONS)[number])) return { selection: {}, error: "Unknown year level." };
        selection.year = n;
        break;
      }
      case "period": {
        const p = PERIOD_OPTIONS.find((o) => o.key === value);
        if (!p) return { selection: {}, error: "Unknown term or holidays option." };
        selection.period = p.key;
        break;
      }
    }
  }
  const baseline = params[FILTER_FORM_BASELINE];
  const [previousPeriod, previousDay] = typeof baseline === "string" ? baseline.split(":") : [];
  // A native GET or pre-hydration edit carries the schedule that was rendered.
  // From holidays, a submitted weekday is new. From term or all activities,
  // an explicit holiday choice takes precedence over a pending weekday.
  const pickedDay = changedControl === "day" || (
    changedControl === undefined && typeof baseline === "string" &&
    (previousPeriod === "holidays" || (selection.period !== "holidays" && selection.day !== previousDay))
  );
  const period = selection.day && pickedDay ? "term" : selection.period;
  if (period === undefined && previousPeriod === "term") delete selection.day;
  return { selection: withPeriod(selection, period) };
}

export function selectionToFilters(selection: BrowseSelection): DirectoryFilters {
  const time = TIME_PRESETS.find((t) => t.key === selection.time);
  const filters: DirectoryFilters = {};
  if (selection.category !== undefined) filters.category = selection.category;
  const weekday = DAYS.find((d) => d.key === selection.day)?.n;
  if (weekday !== undefined) filters.weekday = weekday;
  if (time) {
    filters.from = time.from;
    if (time.key === "after-school") filters.startBy = time.to;
    else filters.to = time.to;
  }
  if (selection.transport !== undefined) filters.transport = selection.transport;
  if (selection.year !== undefined) filters.yearLevel = selection.year;
  if (selection.period !== undefined) filters.period = selection.period;
  return filters;
}

/** A browse URL for this selection, optionally without one filter. */
export function selectionHref(selection: BrowseSelection, without?: SelectionKey): string {
  const next = without ? removeFilter(selection, without) : selection;
  const params = new URLSearchParams();
  for (const key of SELECTION_KEYS) {
    const value = next[key];
    if (value === undefined) continue;
    params.set(key, key === "year" ? (value === 0 ? "K" : String(value)) : String(value));
  }
  const query = params.toString();
  return query ? `/?${query}` : "/";
}

export function activeKeys(selection: BrowseSelection): SelectionKey[] {
  return SELECTION_KEYS.filter((k) => selection[k] !== undefined);
}

export function yearName(y: number): string {
  return y === 0 ? "Kindergarten" : `Year ${y}`;
}

/** Human label for one active filter, for the removable chips. */
export function chipLabel(key: SelectionKey, selection: BrowseSelection, categories: { id: number; name: string }[]): string {
  switch (key) {
    case "category":
      return categories.find((c) => c.id === selection.category)?.name ?? UNAVAILABLE_CATEGORY_LABEL;
    case "day":
      return DAYS.find((d) => d.key === selection.day)?.long ?? "Day";
    case "time":
      return TIME_PRESETS.find((t) => t.key === selection.time)?.label ?? "Time";
    case "transport":
      return TRANSPORT_OPTIONS.find((t) => t.key === selection.transport)?.label ?? "Transport";
    case "year":
      return yearName(selection.year ?? 0);
    case "period":
      return PERIOD_OPTIONS.find((p) => p.key === selection.period)?.label ?? "Term or holidays";
  }
}

/**
 * Whether one session is the reason a listing matched the session filters.
 * Transport and term/holidays must match the session; weekday and time must
 * too, unless the listing is by appointment. After school bounds the start
 * time. Explicit time windows keep the same semantics as searchPublicListings.
 */
export function sessionMatches(listing: PublicListing, session: PublicSession, filters: DirectoryFilters): boolean {
  if (!hasSessionFilter(filters)) return false;
  if (filters.transport && session.transport !== filters.transport) return false;
  if (filters.period && session.period !== filters.period && session.period !== "both") return false;
  if (listing.byAppointment) return true;
  if (filters.weekday !== undefined && session.weekday !== filters.weekday) return false;
  if (filters.from && (session.startTime === null || session.startTime < filters.from)) return false;
  if (filters.startBy && (session.startTime === null || session.startTime > filters.startBy)) return false;
  if (filters.to && (session.endTime === null || session.endTime > filters.to)) return false;
  return true;
}

function hasSessionFilter(filters: DirectoryFilters): boolean {
  return filters.weekday !== undefined || Boolean(filters.transport || filters.period || filters.from || filters.to || filters.startBy);
}

/**
 * Session filters must all hold on one session. By-appointment listings match
 * any weekday or time while still requiring a session matching transport/period.
 */
export function listingMatchesFilters(listing: PublicListing, filters: DirectoryFilters): boolean {
  if (filters.category !== undefined && listing.category.id !== filters.category) return false;
  if (filters.yearLevel !== undefined) {
    if (listing.yearMin === null || listing.yearMax === null) return false;
    if (filters.yearLevel < listing.yearMin || filters.yearLevel > listing.yearMax) return false;
  }
  if (!hasSessionFilter(filters)) return true;
  return listing.sessions.some((session) => sessionMatches(listing, session, filters));
}

export function filterListings(listings: PublicListing[], filters: DirectoryFilters): PublicListing[] {
  return listings.filter((listing) => listingMatchesFilters(listing, filters));
}

function clock(hhmm: string): { text: string; pm: boolean } {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  const pm = h >= 12;
  const hour = h % 12 === 0 ? 12 : h % 12;
  return { text: m === 0 ? `${hour}` : `${hour}:${String(m).padStart(2, "0")}`, pm };
}

/** "3:15–4:15pm", "9:30am–12pm". */
export function timeRange(start: string, end: string): string {
  const a = clock(start);
  const b = clock(end);
  return a.pm === b.pm ? `${a.text}–${b.text}${b.pm ? "pm" : "am"}` : `${a.text}${a.pm ? "pm" : "am"}–${b.text}${b.pm ? "pm" : "am"}`;
}

/** The bold "when" part of a session line. */
export function sessionWhen(
  listing: Pick<PublicListing, "byAppointment">,
  session: PublicSession,
  { omitMissing = false } = {},
): string {
  if (listing.byAppointment && session.weekday === null) return "By appointment, any day";
  const day = session.weekday ? DAYS[session.weekday - 1]!.short : null;
  const times = session.startTime && session.endTime ? timeRange(session.startTime, session.endTime) : null;
  if (day && times) return `${day} ${times}`;
  if (day) return day;
  if (omitMissing) return times ?? "";
  if (times) return `${times}, days not stated`;
  return "Days and times not stated";
}

export function periodLabel(period: PublicSession["period"]): string {
  switch (period) {
    case "term":
      return "Term time";
    case "holidays":
      return "School holidays";
    case "both":
      return "Term time and holidays";
    default:
      return "Term or holidays not stated";
  }
}
