const listingPath = /^\/listings\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export const SESSION_COOKIE = "ssd_session";

/** Bump whenever static artwork bytes in `public/` are replaced so 1-year browser caches bust cleanly. */
export const STATIC_ARTWORK_VERSION = "4";

/** Upper bound on category IDs eligible for per-filter ISR entries; larger IDs stay dynamic. */
export const MAX_ISR_CATEGORY_ID = 50;

export const SYDNEY_DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

const sydneyDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Australia/Sydney",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Current calendar date in Australia/Sydney as `YYYY-MM-DD`, used to roll ISR keys at exact Sydney midnight. */
export function sydneyDateKey(date: Date = new Date()): string {
  return sydneyDateFormatter.format(date);
}

export function publishedListingId(pathname: string): string | undefined {
  return listingPath.exec(pathname)?.[1]?.toLowerCase();
}

/** Only same-site relative paths survive; anything else becomes "/". */
export function safeNextPath(next: unknown): string {
  if (typeof next !== "string" || !next.startsWith("/") || next.startsWith("//")) return "/";
  if (next.includes("\\") || /[\u0000-\u001f]/.test(next) || next.length > 500) return "/";
  return next;
}

/** Sanitize a browse return path (`?from=/?day=thu...`) so detail links keep active filters safely. */
export function safeReturnPath(raw: string | null | undefined): string {
  if (!raw) return "/";
  const safe = safeNextPath(raw);
  // Only return to the browse root (with optional query string), never external or unrelated paths.
  if (safe === "/" || safe.startsWith("/?")) return safe;
  return "/";
}
