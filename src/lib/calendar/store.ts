import type pg from "pg";
import { withTransaction, type Queryable } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { writeSchoolYearStartAdmin } from "@/lib/time/school-years";
import { schoolCalendarWithOverrides, type CalendarTermOverride, type SchoolCalendar } from "./school-dates";
import { SCHOOL_EVENTS_PAGE, type SchoolEvent } from "./school-feed";

export async function loadSchoolCalendar(db: Queryable): Promise<SchoolCalendar> {
  const { rows: [data] } = await db.query<{
    terms: CalendarTermOverride[];
    term1: Record<number, string>;
    pupil_free: Record<string, boolean>;
  }>(`SELECT
    (SELECT COALESCE(json_agg(json_build_object('year', year, 'term', term,
      'staffStart', to_char(staff_start, 'YYYY-MM-DD'), 'studentStart', to_char(student_start, 'YYYY-MM-DD'),
      'studentEnd', to_char(student_end, 'YYYY-MM-DD'))), '[]')
      FROM calendar_term_dates) AS terms,
    (SELECT COALESCE(json_object_agg(year::text, to_char(term1_start, 'YYYY-MM-DD')), '{}') FROM school_years) AS term1,
    (SELECT COALESCE(json_object_agg(to_char(day, 'YYYY-MM-DD'), is_pupil_free), '{}') FROM calendar_pupil_free_overrides) AS pupil_free`);
  return schoolCalendarWithOverrides(data!.terms, data!.term1, data!.pupil_free);
}

const CALENDAR_TERM_LOCK = 734293;

export async function saveCalendarTerm(db: pg.Pool, input: {
  year: number; term: number; staffStart: string; studentStart: string; studentEnd: string; confirmActive: boolean;
}, clock?: () => Date): Promise<void> {
  const { year, term, staffStart, studentStart, studentEnd, confirmActive } = input;
  await withTransaction(db, async client => {
    await client.query("SELECT pg_advisory_xact_lock($1)", [CALENDAR_TERM_LOCK]);
    const calendar = await loadSchoolCalendar(client);
    const index = calendar.terms.findIndex(row => row[0] === term && Number(row[2].slice(0, 4)) === year);
    if (index < 0) throw new AppError("bad_request", "Choose an existing school term.");
    if (staffStart > studentStart || studentStart > studentEnd) {
      throw new AppError("bad_request", "Enter the staff start, first student day and last student day in order.");
    }
    if ([staffStart, studentStart, studentEnd].some(date => !date.startsWith(`${year}-`))) {
      throw new AppError("bad_request", `All dates must be in ${year}.`);
    }
    const previous = calendar.terms[index - 1];
    const next = calendar.terms[index + 1];
    if ((previous && staffStart <= previous[3]) || (next && studentEnd >= next[1])) {
      throw new AppError("bad_request", "These dates overlap another term.");
    }
    if (calendar.pupilFreeOverrides[studentStart] || calendar.pupilFreeOverrides[studentEnd]) {
      throw new AppError("bad_request", "The first and last student days must be attendance days. Check the pupil-free dates.");
    }
    if (term === 1 && studentStart !== calendar.terms[index]![2]) {
      await writeSchoolYearStartAdmin(client, year, studentStart, clock, confirmActive);
    }
    await client.query(
      `INSERT INTO calendar_term_dates (year, term, staff_start, student_start, student_end)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (year, term) DO UPDATE
       SET staff_start = EXCLUDED.staff_start, student_start = EXCLUDED.student_start, student_end = EXCLUDED.student_end`,
      [year, term, staffStart, term === 1 ? null : studentStart, studentEnd],
    );
  });
}

export interface CalendarPcEvent {
  id: string;
  day: string;
  title: string;
  startTime: string | null;
}

export function schoolEventKey({ day, title }: Pick<SchoolEvent, "day" | "title">): string {
  return `${day}:${title.toLowerCase()}`;
}

export async function loadCalendarEventEdits(db: Queryable, year: number) {
  const first = `${year}-01-01`;
  const next = `${year + 1}-01-01`;
  const [local, hidden] = await Promise.all([
    db.query<CalendarPcEvent>(`SELECT id, to_char(day, 'YYYY-MM-DD') AS day, title, to_char(start_time, 'HH24:MI') AS "startTime"
      FROM calendar_pc_events WHERE day >= $1 AND day < $2 ORDER BY day, start_time, title`, [first, next]),
    db.query<{ day: string; title: string }>(`SELECT to_char(day, 'YYYY-MM-DD') AS day, title_key AS title
      FROM calendar_hidden_pc_events WHERE day >= $1 AND day < $2`, [first, next]),
  ]);
  return { local: local.rows, hidden: new Set(hidden.rows.map(schoolEventKey)) };
}

export function applyCalendarEventEdits(
  feed: SchoolEvent[], { local, hidden }: Awaited<ReturnType<typeof loadCalendarEventEdits>>,
): SchoolEvent[] {
  const included = feed.filter(event => event.kind !== "pc" || !hidden.has(schoolEventKey(event)));
  return [
    ...included.map(event => ({ ...event, href: SCHOOL_EVENTS_PAGE })),
    ...local.map(event => ({ day: event.day, title: event.title, startTime: event.startTime, kind: "pc" as const })),
  ];
}

export async function savePcEvent(db: Queryable, admin: string, input: Omit<CalendarPcEvent, "id"> & { id?: string }) {
  if (input.id) {
    const result = await db.query(`UPDATE calendar_pc_events SET day = $1, title = $2, start_time = $3, updated_by = $4,
      updated_at = now() WHERE id = $5`, [input.day, input.title, input.startTime, admin, input.id]);
    if (result.rowCount === 0) throw new AppError("not_found", "Calendar event not found.");
    return;
  }
  await db.query("INSERT INTO calendar_pc_events (day, title, start_time, updated_by) VALUES ($1, $2, $3, $4)",
    [input.day, input.title, input.startTime, admin]);
}

export async function removePcEvent(db: Queryable, id: string) {
  await db.query("DELETE FROM calendar_pc_events WHERE id = $1", [id]);
}

export async function setImportedEventHidden(db: Queryable, day: string, title: string, hidden: boolean) {
  if (hidden) {
    await db.query("INSERT INTO calendar_hidden_pc_events (day, title_key) VALUES ($1, $2) ON CONFLICT DO NOTHING", [day, title.toLowerCase()]);
  } else {
    await db.query("DELETE FROM calendar_hidden_pc_events WHERE day = $1 AND title_key = $2", [day, title.toLowerCase()]);
  }
}

export async function setCalendarPupilFree(db: pg.Pool, day: string, pupilFree: boolean | null) {
  await withTransaction(db, async client => {
    await client.query("SELECT pg_advisory_xact_lock($1)", [CALENDAR_TERM_LOCK]);
    if (pupilFree) {
      const calendar = await loadSchoolCalendar(client);
      if (calendar.terms.some(([, , first, last]) => day === first || day === last)) {
        throw new AppError("bad_request", "Change the term’s first or last student day before marking this date pupil-free.");
      }
    }
    if (pupilFree === null) {
      await client.query("DELETE FROM calendar_pupil_free_overrides WHERE day = $1", [day]);
    } else {
      await client.query(`INSERT INTO calendar_pupil_free_overrides (day, is_pupil_free) VALUES ($1, $2)
        ON CONFLICT (day) DO UPDATE SET is_pupil_free = EXCLUDED.is_pupil_free`, [day, pupilFree]);
    }
  });
}
