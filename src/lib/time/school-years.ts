import type pg from "pg";
import { withTransaction, type Queryable } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import {
  DEFAULT_TERM1_STARTS,
  effectiveTerm1StartDate,
  listingYear,
  listingYearStart,
} from "./sydney";

export interface SchoolYearRecord {
  year: number;
  term1Start: string; // YYYY-MM-DD
  source: "seed" | "nsw_doe" | "admin";
  syncedAt: Date;
}

const MONTHS: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
};

function formatDateValue(value: Date | string): string {
  if (typeof value === "string") return value.slice(0, 10);
  const y = value.getUTCFullYear();
  const m = String(value.getUTCMonth() + 1).padStart(2, "0");
  const d = String(value.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Load all stored Term 1 start dates from Postgres, merged with built-in seeds. */
export async function loadSchoolYearStarts(db: Queryable): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  for (const [y, d] of Object.entries(DEFAULT_TERM1_STARTS)) {
    map.set(Number(y), d);
  }
  const { rows } = await db.query<{ year: number; term1_start: Date | string }>(
    "SELECT year, to_char(term1_start, 'YYYY-MM-DD') AS term1_start FROM school_years",
  );
  for (const row of rows) {
    map.set(Number(row.year), formatDateValue(row.term1_start));
  }
  return map;
}

/** Current Australia/Sydney listing year using stored `school_years` + 1 Feb fallback. */
export async function currentListingYear(db: Queryable, now: Date = new Date()): Promise<number> {
  const starts = await loadSchoolYearStarts(db);
  return listingYear(now, starts);
}

/** List all persisted school year rows, newest first. */
export async function listSchoolYears(db: Queryable): Promise<SchoolYearRecord[]> {
  const { rows } = await db.query<{
    year: number;
    term1_start: string;
    source: "seed" | "nsw_doe" | "admin";
    synced_at: Date;
  }>(
    "SELECT year, to_char(term1_start, 'YYYY-MM-DD') AS term1_start, source, synced_at FROM school_years ORDER BY year DESC",
  );
  return rows.map((r) => ({
    year: Number(r.year),
    term1Start: r.term1_start,
    source: r.source,
    syncedAt: r.synced_at,
  }));
}

/**
 * Parse Eastern Division Term 1 student start date from NSW Dept of Education
 * calendar HTML or iCal (.ics) text. Returns YYYY-MM-DD or null if not found.
 * Supports both dated ("3 February 2027") and yearless ("Wednesday 3 February
 * to Friday 9 April") ranges when the page corresponds to `year`.
 */
export function parseNswDoeTerm1Start(body: string, year: number): string | null {
  // 1) Try iCal VEVENT matching Term 1 Eastern Division student START within a single VEVENT.
  const vevents = body.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/gi) ?? [];
  for (const ev of vevents) {
    const summaryMatch = /^SUMMARY(?:;[^:\r\n]*)?:([^\r\n]+)/im.exec(ev);
    const dtStartMatch = /^DTSTART(?:;[^:\r\n]*)?:(\d{4})(\d{2})(\d{2})/im.exec(ev);
    if (!summaryMatch || !dtStartMatch) continue;
    const summary = summaryMatch[1]!;
    if (/western|staff|development/i.test(summary)) continue;
    if (/\b(?:end|ends|last\s+day|finishes|concludes)\b/i.test(summary)) continue;
    if (!/\b(?:start|starts|first\s+day|begins|commences|returns?)\b/i.test(summary)) continue;
    if (!/Term\s*1\b/i.test(summary) || !/eastern/i.test(summary) || !/students?\b/i.test(summary)) continue;
    const monthNum = Number(dtStartMatch[2]);
    if (Number(dtStartMatch[1]) === year && (monthNum === 1 || monthNum === 2)) {
      return `${dtStartMatch[1]}-${dtStartMatch[2]}-${dtStartMatch[3]}`;
    }
  }

  // 2) Try NSW DoE webpage text: strictly inside the Eastern division section
  // (never crossing into Western division) and requiring explicit student start evidence.
  // For HTML, preserve explicit <pre> line breaks, collapse raw source line wraps,
  // then turn every HTML block/separator tag into newlines so rendered boundaries
  // stay intact without breaking wrapped paragraphs or indented table rows.
  const hasHtmlTags = /<[a-z!/][^>]*>/i.test(body);
  const plain = (
    hasHtmlTags
      ? body
          .replace(/<pre\b[^>]*>[\s\S]*?<\/pre\s*>/gi, (block) => block.replace(/\r\n?|\n/g, "<br>"))
          .replace(/\s+/g, " ")
          .replace(
            /<\/?(?:p|div|li|ul|ol|tr|h[1-6]|br|hr|pre|blockquote|figure|figcaption|table|thead|tbody|tfoot|dl|dd|dt|section|article|header|footer|main|nav|aside|details|summary)\b[^>]*>/gi,
            "\n",
          )
          .replace(/<[^>]+>/g, " ")
      : body
  )
    .replace(/[^\S\n]+/g, " ")
    .replace(/[^\S\n]*\n[^\S\n]*/g, "\n")
    .replace(/\n+/g, "\n");
  const easternIdx = plain.search(/eastern[^\S\n]+division/i);
  if (easternIdx < 0) return null;
  const afterEastern = plain.slice(easternIdx, easternIdx + 2500);
  const westernIdx = afterEastern.search(/western\s+division/i);
  const scope = westernIdx >= 0 ? afterEastern.slice(0, westernIdx) : afterEastern;
  const pageMentionsYear = new RegExp(`\\b${year}\\b`).test(plain);

  const matchFirstDate = (text: string, prefixRe: RegExp): string | null => {
    const m = prefixRe.exec(text);
    if (!m) return null;
    const dayNum = Number(m[1]);
    const monthNum = MONTHS[m[2]!.toLowerCase()];
    const matchedYear = m[3] ? Number(m[3]) : null;
    // NSW Eastern Division Term 1 student Day 1 is always in January or February.
    if (!monthNum || (monthNum !== 1 && monthNum !== 2) || dayNum < 1 || dayNum > 31) return null;
    if (matchedYear !== null) {
      if (matchedYear !== year) return null;
    } else if (!pageMentionsYear) {
      return null;
    }
    return `${year}-${String(monthNum).padStart(2, "0")}-${String(dayNum).padStart(2, "0")}`;
  };

  const truncateAt = (text: string, stopRe: RegExp): string => {
    const idx = text.search(stopRe);
    return idx >= 0 ? text.slice(0, idx) : text;
  };

  // Layout A (published NSW Education pages): "First to last days for students"
  // heading appears BEFORE the "Term 1" row inside the Eastern division section.
  // Positive heading/date triggers stay line-confined (`[^\S\n]`) so separate
  // HTML blocks cannot combine into a false heading, while exclusion cutoffs
  // (`western\s+division`, `(?:staff|school)\s+development`, `Term\s*2`) allow
  // `\s` so split headings never bypass a cutoff.
  const studentHeadingIdx = scope.search(
    /(?:first[^\S\n]+to[^\S\n]+last[^\S\n]+days[^\S\n]+for[^\S\n]+students|student[^\S\n]+term[^\S\n]+dates|students[^\S\n]+attend)/i,
  );
  if (studentHeadingIdx >= 0) {
    const afterHeading = scope.slice(studentHeadingIdx, studentHeadingIdx + 700);
    const studentSection = truncateAt(afterHeading, /(?:staff|school)\s+development/i);
    const t1Idx = studentSection.search(/Term[^\S\n]*1\b/i);
    if (t1Idx >= 0) {
      const t1Row = truncateAt(studentSection.slice(t1Idx, t1Idx + 240), /Term\s*2\b/i);
      const fromHeadingSection = matchFirstDate(
        t1Row,
        /Term[^\S\n]*1\b[^.\n]{0,120}?(\d{1,2})[^\S\n]+(January|February)(?:[^\S\n]+(\d{4}))?\b/i,
      );
      if (fromHeadingSection) return fromHeadingSection;
    }
    // If the page explicitly uses the student-heading layout and Term 1 has no
    // valid Jan/Feb student date there, do not fall through into development days.
    return null;
  }

  const term1Idx = scope.search(/Term[^\S\n]*1\b/i);
  if (term1Idx < 0) return null;
  const rawTerm1Scope = truncateAt(scope.slice(term1Idx, term1Idx + 600), /Term\s*2\b/i);
  // Strip any "School/Staff development days..." sentence/line (replacing with a
  // newline boundary so surrounding sentences are never glued together).
  const term1Scope = rawTerm1Scope.replace(/(?:staff|school)\s+development[^.\n]*(?:\.|$)/gim, "\n");

  // Layout B: "Term 1 ... Students: Wednesday 3 February to Friday 9 April"
  // Horizontal whitespace only (`[^\S\n]`) so matches never cross rendered block boundaries.
  const fromAfterStudents = matchFirstDate(
    term1Scope,
    /students?\b(?![^\S\n]+(?:do[^\S\n]+not|don['’]t)[^\S\n]+attend)[^\S\n]*(?:[:—–-]|start\w*|begin\w*|return\w*|attend\w*)[^\S\n]*(?:(?:on|from)[^\S\n]+)?(?:(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)[^\S\n]+)?(\d{1,2})[^\S\n]+(January|February)(?:[^\S\n]+(\d{4}))?\b/i,
  );
  if (fromAfterStudents) return fromAfterStudents;

  // Layout C: "Term 1 starts 4 February 2028 for students."
  return matchFirstDate(
    term1Scope,
    /Term[^\S\n]*1\b[^.\n]{0,120}?(\d{1,2})[^\S\n]+(January|February)(?:[^\S\n]+(\d{4}))?\b[^.\n]{0,40}?students?\b(?![^\S\n]+(?:do[^\S\n]+not|don['’]t)[^\S\n]+attend)/i,
  );
}

export interface SyncSchoolYearResult {
  status: "updated" | "frozen" | "unavailable";
  reason?: "active" | "admin_override";
  year: number;
  term1Start: string;
}

const SCHOOL_YEAR_LOCK_KEY = 734292;

/**
 * Sync a school year's Term 1 Day 1 start date from NSW Dept of Education.
 * Boundary stability (RR2-02): once a year's effective start boundary (whether
 * stored in `school_years` OR the 1 February fallback with no row yet) has
 * already taken effect (`now >= effectiveStart`), automatic sync NEVER moves
 * that boundary backwards or alters it. Enforced in SQL at the write itself
 * under `pg_advisory_xact_lock` so clock skew or rollover during wait cannot
 * move an active boundary.
 */
export async function syncSchoolYearFromNswDoe(
  db: pg.Pool,
  year: number,
  now?: Date | (() => Date),
  fetchFn: typeof fetch = fetch,
): Promise<SyncSchoolYearResult> {
  if (!Number.isInteger(year) || year < 2000 || year > 2200) {
    throw new AppError("bad_request", "Invalid school year.");
  }
  const hasCustomClock = now !== undefined;
  const readNow = (): Date => (typeof now === "function" ? now() : (now ?? new Date()));
  const preStarts = await loadSchoolYearStarts(db);
  const preEffective = effectiveTerm1StartDate(year, preStarts);
  if (readNow().getTime() >= listingYearStart(year, preStarts).getTime()) {
    return withTransaction(db, async (client) => {
      await client.query("SELECT pg_advisory_xact_lock($1)", [SCHOOL_YEAR_LOCK_KEY + year]);
      const freshStarts = await loadSchoolYearStarts(client);
      const freshEffective = effectiveTerm1StartDate(year, freshStarts);
      const clockArg = hasCustomClock ? readNow() : null;
      await client.query(
        `INSERT INTO school_years (year, term1_start, source, synced_at)
         VALUES ($1, $2::date, 'seed', COALESCE($3::timestamptz, clock_timestamp()))
         ON CONFLICT (year) DO NOTHING`,
        [year, freshEffective, clockArg],
      );
      return { status: "frozen" as const, reason: "active" as const, year, term1Start: freshEffective };
    });
  }

  const urls = [
    `https://education.nsw.gov.au/schooling/calendars/${year}-term-dates`,
    `https://education.nsw.gov.au/schooling/calendars/${year}`,
  ];
  let parsedDate: string | null = null;
  for (const url of urls) {
    try {
      const res = await fetchFn(url, { signal: AbortSignal.timeout(8_000) });
      if (!res.ok) continue;
      const text = await res.text();
      parsedDate = parseNswDoeTerm1Start(text, year);
      if (parsedDate) break;
    } catch {
      // Try next URL or fall back cleanly.
    }
  }

  if (!parsedDate) {
    return { status: "unavailable", year, term1Start: preEffective };
  }

  return withTransaction(db, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock($1)", [SCHOOL_YEAR_LOCK_KEY + year]);
    const freshStarts = await loadSchoolYearStarts(client);
    const freshEffective = effectiveTerm1StartDate(year, freshStarts);
    const cutoff = listingYearStart(year, freshStarts);
    const clockArg = hasCustomClock ? readNow() : null;

    // Enforce the rollover cutoff atomically at the write itself using Postgres
    // `clock_timestamp()` (or the test-injected clock when supplied).
    const { rows } = await client.query<{ term1_start: string }>(
      `INSERT INTO school_years (year, term1_start, source, synced_at)
       SELECT $1, $2::date, 'nsw_doe', COALESCE($3::timestamptz, clock_timestamp())
        WHERE COALESCE($3::timestamptz, clock_timestamp()) < $4::timestamptz
       ON CONFLICT (year) DO UPDATE
          SET term1_start = EXCLUDED.term1_start,
              source = 'nsw_doe',
              synced_at = EXCLUDED.synced_at
        WHERE school_years.source <> 'admin'
          AND COALESCE($3::timestamptz, clock_timestamp()) < $4::timestamptz
       RETURNING to_char(term1_start, 'YYYY-MM-DD') AS term1_start`,
      [year, parsedDate, clockArg, cutoff],
    );
    if (rows.length > 0) {
      return { status: "updated" as const, year, term1Start: rows[0]!.term1_start };
    }

    const { rows: stateRows } = await client.query<{ source: string | null; crossed: boolean }>(
      `SELECT (SELECT source FROM school_years WHERE year = $1) AS source,
              (COALESCE($2::timestamptz, clock_timestamp()) >= $3::timestamptz) AS crossed`,
      [year, clockArg, cutoff],
    );
    if (stateRows[0]?.crossed) {
      await client.query(
        `INSERT INTO school_years (year, term1_start, source, synced_at)
         VALUES ($1, $2::date, 'seed', COALESCE($3::timestamptz, clock_timestamp()))
         ON CONFLICT (year) DO NOTHING`,
        [year, freshEffective, clockArg],
      );
      return { status: "frozen" as const, reason: "active" as const, year, term1Start: freshEffective };
    }
    return { status: "frozen" as const, reason: "admin_override" as const, year, term1Start: freshEffective };
  });
}

/**
 * Manual admin override for a school year's Term 1 start date.
 * If the year's effective boundary has already taken effect, requires `confirmActive = true`.
 * Cutoff is enforced at the SQL write itself inside the advisory lock.
 */
export async function setSchoolYearStartAdmin(
  db: pg.Pool,
  year: number,
  isoDate: string,
  now?: Date | (() => Date),
  confirmActive = false,
): Promise<SchoolYearRecord> {
  return withTransaction(db, client => writeSchoolYearStartAdmin(client, year, isoDate, now, confirmActive));
}

/** Write the rollover date inside a caller's transaction. */
export async function writeSchoolYearStartAdmin(
  client: Queryable,
  year: number,
  isoDate: string,
  now?: Date | (() => Date),
  confirmActive = false,
): Promise<SchoolYearRecord> {
  if (!Number.isInteger(year) || year < 2000 || year > 2200) {
    throw new AppError("bad_request", "Choose a valid school year.");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate) || Number(isoDate.slice(0, 4)) !== year) {
    throw new AppError("bad_request", `Enter a date in ${year} (YYYY-MM-DD).`);
  }
  const hasCustomClock = now !== undefined;
  const readNow = (): Date => (typeof now === "function" ? now() : (now ?? new Date()));
  await client.query("SELECT pg_advisory_xact_lock($1)", [SCHOOL_YEAR_LOCK_KEY + year]);
  const existingStarts = await loadSchoolYearStarts(client);
  const cutoff = listingYearStart(year, existingStarts);
  const clockArg = hasCustomClock ? readNow() : null;
  const { rows } = await client.query<{
    year: number;
    term1_start: string;
    source: "seed" | "nsw_doe" | "admin";
    synced_at: Date;
  }>(
    `INSERT INTO school_years (year, term1_start, source, synced_at)
     SELECT $1, $2::date, 'admin', COALESCE($3::timestamptz, clock_timestamp())
      WHERE $5::boolean OR COALESCE($3::timestamptz, clock_timestamp()) < $4::timestamptz
     ON CONFLICT (year) DO UPDATE
        SET term1_start = EXCLUDED.term1_start,
            source = 'admin',
            synced_at = EXCLUDED.synced_at
      WHERE $5::boolean OR COALESCE($3::timestamptz, clock_timestamp()) < $4::timestamptz
     RETURNING year, to_char(term1_start, 'YYYY-MM-DD') AS term1_start, source, synced_at`,
    [year, isoDate, clockArg, cutoff, confirmActive],
  );
  if (rows.length === 0) {
    throw new AppError(
      "conflict",
      `${year} has already started. Confirm explicitly before changing an active school-year boundary.`,
    );
  }
  return {
    year: Number(rows[0]!.year),
    term1Start: rows[0]!.term1_start,
    source: rows[0]!.source,
    syncedAt: rows[0]!.synced_at,
  };
}
