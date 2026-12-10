import type pg from "pg";
import { z } from "zod";
import { withTransaction, type Queryable } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import type { CampRange, CampSchedule } from "@/lib/listings/sample-camp-dates";

export interface CampScheduleRow {
  kind: CampSchedule["kind"] | null;
  href: string | null;
  link_label: string | null;
  hours: string | null;
  ranges: CampRange[] | null;
}

export function readCampSchedule(row: CampScheduleRow): CampSchedule | undefined {
  if (!row.kind || !row.ranges) return undefined;
  return {
    kind: row.kind,
    ranges: row.ranges,
    href: row.href ?? undefined,
    linkLabel: row.link_label ?? undefined,
    hours: row.hours ?? undefined,
  };
}

export interface EditableCampSchedule {
  schedule: CampSchedule | undefined;
  version: number;
}

export async function getListingCampSchedule(db: Queryable, id: string): Promise<EditableCampSchedule> {
  const { rows } = await db.query<CampScheduleRow & { version: number }>(
    "SELECT kind, href, link_label, hours, ranges, version FROM listing_camp_schedules WHERE listing_id = $1",
    [id],
  );
  const row = rows[0];
  return row ? { schedule: readCampSchedule(row), version: row.version } : { schedule: undefined, version: 0 };
}

export async function seedCampSchedules(db: Queryable): Promise<void> {
  await db.query("SELECT seed_camp_schedules()");
}

export async function loadCampScheduleListings(db: Queryable) {
  const { rows } = await db.query<CampScheduleRow & { id: string; name: string; version: number | null }>(
    `SELECT l.id, r.name, c.kind, c.href, c.link_label, c.hours, c.ranges, c.version
       FROM listings l JOIN listing_revisions r ON r.id = l.live_revision_id
       LEFT JOIN listing_camp_schedules c ON c.listing_id = l.id
      WHERE l.deleted_at IS NULL
        AND (c.listing_id IS NOT NULL OR EXISTS (
          SELECT 1 FROM sessions s WHERE s.revision_id = r.id AND s.period IN ('holidays', 'both')
        ))
      ORDER BY lower(r.name), l.id`,
  );
  return rows.map(row => ({ id: row.id, name: row.name, schedule: readCampSchedule(row), version: row.version ?? 0 }));
}

export const MAX_CAMP_RANGES = 60;
const campDay = z.iso.date().refine(day => day >= "1000-01-01");
const campRangeSchema = z.object({
  kind: z.enum(["dates", "window", "closed"]),
  start: campDay,
  end: campDay,
  venue: z.string().trim().max(120).optional(),
  detail: z.string().trim().max(180).optional(),
});
const editSchema = z.object({
  listingId: z.uuid(),
  version: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(0).max(2_147_483_646)),
  kind: z.enum(["camp", "care"]),
  href: z.union([
    z.literal(""),
    z.string().trim().max(2048).pipe(z.url({ protocol: /^https?$/ })).refine(value => {
      const url = new URL(value);
      return !url.username && !url.password;
    }),
  ]),
  linkLabel: z.string().trim().max(80),
  hours: z.string().trim().max(80),
});

export function parseCampScheduleForm(form: FormData) {
  const parsed = editSchema.safeParse({
    listingId: form.get("listingId"),
    version: form.get("version"),
    kind: form.get("kind"),
    href: form.get("href"),
    linkLabel: form.get("linkLabel"),
    hours: form.get("hours"),
  });
  if (!parsed.success) {
    throw new AppError("bad_request", "Check the listing and schedule details. Use an HTTP or HTTPS link.");
  }
  const { listingId, version, kind, href, linkLabel, hours } = parsed.data;
  if (linkLabel && !href) throw new AppError("bad_request", "Enter a provider link to use a link label.");

  const starts = form.getAll("start");
  const ends = form.getAll("end");
  const kinds = form.getAll("rangeKind");
  const venues = form.getAll("venue");
  const details = form.getAll("detail");
  const newRows = form.getAll("newRange");
  const removed = new Set(form.getAll("removeRange"));
  if (starts.length > MAX_CAMP_RANGES + 1 || [ends, kinds, venues, details, newRows].some(fields => fields.length !== starts.length)) {
    throw new AppError("bad_request", "Check the schedule entries.");
  }
  const ranges: CampRange[] = [];
  for (const [index, start] of starts.entries()) {
    if (removed.has(String(index))) continue;
    const end = ends[index];
    const venue = venues[index];
    const detail = details[index];
    if (newRows[index] === "1" && !start && !end && !venue && !detail && kinds[index] === "dates") continue;
    const range = campRangeSchema.safeParse({ kind: kinds[index], start, end: end || start, venue, detail });
    if (!range.success || range.data.end < range.data.start) {
      throw new AppError("bad_request", `Check the dates in entry ${index + 1}. Enter the first day before the last day.`);
    }
    ranges.push({ ...range.data, venue: range.data.venue || undefined, detail: range.data.detail || undefined });
  }
  if (ranges.length > MAX_CAMP_RANGES) {
    throw new AppError("bad_request", `A listing can have up to ${MAX_CAMP_RANGES} schedule entries.`);
  }
  ranges.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
  const schedule: CampSchedule = { kind, href: href || undefined, linkLabel: linkLabel || undefined, hours: hours || undefined, ranges };
  return { listingId, version, schedule };
}

export async function saveCampSchedule(
  db: pg.Pool,
  { listingId, version, schedule }: ReturnType<typeof parseCampScheduleForm>,
  pendingRevisionId?: string,
) {
  await withTransaction(db, async client => {
    const { rows: [listing] } = await client.query<{ live_revision_id: string | null }>(
      `SELECT live_revision_id FROM listings WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
      [listingId],
    );
    if (!listing || (!pendingRevisionId && !listing.live_revision_id)) {
      throw new AppError("not_found", "Choose an approved listing that is still in the directory.");
    }
    if (pendingRevisionId) {
      const pending = await client.query(
        `SELECT 1 FROM listing_revisions WHERE id = $1 AND listing_id = $2 AND status = 'pending'`,
        [pendingRevisionId, listingId],
      );
      if (listing.live_revision_id || !pending.rowCount) {
        throw new AppError("conflict", "The listing’s approval status changed. Check the latest listing before saving again.");
      }
    }
    const values = [listingId, schedule.kind, schedule.href, schedule.linkLabel, schedule.hours, JSON.stringify(schedule.ranges)];
    const saved = version === 0 ? await client.query(
      `INSERT INTO listing_camp_schedules (listing_id, kind, href, link_label, hours, ranges)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (listing_id) DO NOTHING`, values,
    ) : await client.query(
      `UPDATE listing_camp_schedules SET kind = $2, href = $3, link_label = $4, hours = $5, ranges = $6,
          version = version + 1 WHERE listing_id = $1 AND version = $7`, [...values, version],
    );
    if (!saved.rowCount) throw new AppError("conflict", "Someone changed this schedule. Check the latest dates before saving again.");
  });
}
