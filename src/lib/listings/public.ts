import { z } from "zod";
import { readCampSchedule, type CampScheduleRow } from "@/lib/calendar/camp-store";
import type { Queryable } from "@/lib/db/pool";
import {
  BY_APPOINTMENT_LABEL,
  FEATURED_LABEL,
  formatAbn,
  likedByLabel,
  yearsLabel,
  OCG_PARENT_GUIDANCE_URL,
} from "@/lib/copy";
import { currentListingYear } from "@/lib/time/school-years";
import type { BrowseFilters } from "./browse-params";
import { TRANSPORTS, YEAR_LEVEL_MAX, YEAR_LEVEL_MIN, type Period, type Transport } from "./input";
import { sampleArtwork } from "./sample-artwork";
import { readRegistration, type RegistrationColumns, type RegistrationWindow } from "./registration";
import type { CampSchedule } from "./sample-camp-dates";

export const browseFiltersSchema = z
  .object({
    category: z.coerce.number().int().positive().max(2_147_483_647).optional(),
    weekday: z.coerce.number().int().min(1).max(7).optional(),
    /** Time window: the session must start at or after `from`... */
    from: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
    /** ...and finish at or before `to`. */
    to: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
    transport: z.enum(TRANSPORTS.filter((t) => t !== "none") as ["walking_bus", "pickup"]).optional(),
    yearLevel: z.coerce.number().int().min(YEAR_LEVEL_MIN).max(YEAR_LEVEL_MAX).optional(),
    period: z.enum(["term", "holidays"]).optional(),
  })
  .refine((f) => !f.from || !f.to || f.from < f.to, { message: "The time window is back to front." });

export type { BrowseFilters };

/**
 * Every filter takes one value. In particular the weekday filter is one day at
 * a time (owner decision, 2026-11-20): `?weekday=4&weekday=5` is refused, not
 * silently narrowed to the first day.
 */
export function parseBrowseFilters(params: URLSearchParams): BrowseFilters {
  const raw: Record<string, string> = {};
  for (const key of ["category", "weekday", "from", "to", "transport", "yearLevel", "period"]) {
    const values = params.getAll(key).filter((v) => v !== "");
    if (values.length > 1) {
      throw new z.ZodError([{ code: "custom", path: [key], message: `Choose one ${key} at a time.`, input: values }]);
    }
    if (values[0] !== undefined) raw[key] = values[0];
  }
  return browseFiltersSchema.parse(raw);
}

export interface PublicSession {
  id: string;
  weekday: number | null;
  startTime: string | null;
  endTime: string | null;
  location: string;
  /** Null when the provider didn't say whether it runs in term or the holidays. */
  period: Period | null;
  transport: Transport;
  transportNotes: string | null;
}

export interface PublicListing {
  id: string;
  name: string;
  category: { id: number; name: string };
  description: string;
  area: string;
  contactEmail: string | null;
  contactPhone: string | null;
  website: string | null;
  logoId: string | null;
  logoMediaId: string | null;
  bannerMediaId: string | null;
  tileMediaId: string | null;
  sampleArtwork?: ReturnType<typeof sampleArtwork>;
  campSchedule?: CampSchedule;
  abn: string | null;
  notForProfit: boolean;
  /** Null when the provider didn't state year levels. */
  yearMin: number | null;
  yearMax: number | null;
  byAppointment: boolean;
  registration: RegistrationWindow | null;
  featured: boolean;
  likeCount: number;
  labels: { featured: string | null; byAppointment: string | null; likes: string; abn: string | null; years: string };
  ocgGuidanceUrl: string;
  sessions: PublicSession[];
}

interface ListingRow extends RegistrationColumns, CampScheduleRow {
  id: string;
  revision_id: string;
  owner_email: string;
  name: string;
  category_id: number;
  category_name: string;
  description: string;
  area: string;
  contact_email: string | null;
  contact_phone: string | null;
  website: string | null;
  logo_id: string | null;
  logo_media_id: string | null;
  banner_media_id: string | null;
  tile_media_id: string | null;
  abn: string | null;
  not_for_profit: boolean;
  year_min: number | null;
  year_max: number | null;
  by_appointment: boolean;
  featured: boolean;
  like_count: number;
}

/**
 * The public visibility rule, as SQL over listings `l` joined to its live
 * revision `r`: the listing holds an entitlement (paid, waiver or
 * not-for-profit) for the current Australia/Sydney year (`yearParam`). A free
 * not-for-profit entitlement only counts while the live version is itself a
 * not-for-profit. The single source for browse, detail, likes, logos and the
 * admin view.
 */
export function visibleSql(yearParam: string): string {
  return `l.deleted_at IS NULL AND EXISTS (SELECT 1 FROM entitlements e
                   WHERE e.listing_id = l.id AND e.year = ${yearParam}
                     AND e.revoked_at IS NULL
                     AND (e.tier <> 'nfp' OR r.not_for_profit))`;
}

const VISIBLE = visibleSql("$1");

const SELECT_LISTINGS = `
  SELECT l.id, r.id AS revision_id, b.email AS owner_email, r.name, r.category_id, c.name AS category_name, r.description,
         r.area, r.contact_email, r.contact_phone, r.website, r.logo_id, r.logo_media_id, r.banner_media_id, r.tile_media_id, r.abn, r.not_for_profit,
         r.year_min, r.year_max, r.by_appointment,
         camp.kind, camp.href, camp.link_label, camp.hours, camp.ranges,
         to_char(r.registration_opens_on, 'YYYY-MM-DD') AS registration_opens_on,
         to_char(r.registration_closes_on, 'YYYY-MM-DD') AS registration_closes_on, r.registration_url,
         -- Featured when an active free Featured grant exists (admin-only) or
         -- when Premium was paid for this year and the live revision is Premium.
         EXISTS (
            SELECT 1 FROM entitlements e
             WHERE e.listing_id = l.id AND e.year = $1 AND e.tier = 'premium'
               AND e.revoked_at IS NULL
               AND (e.basis = 'free' OR (e.basis = 'paid' AND r.tier = 'premium'))) AS featured,
         (SELECT count(*)::int FROM likes k
           WHERE k.listing_id = l.id
             AND (EXISTS (SELECT 1 FROM allowlist_phones a WHERE a.phone_hash = k.phone_hash)
                  OR EXISTS (SELECT 1 FROM admins ad WHERE ad.phone_hash = k.phone_hash))) AS like_count
    FROM listings l
    JOIN listing_revisions r ON r.id = l.live_revision_id
    JOIN businesses b ON b.id = l.business_id
    JOIN categories c ON c.id = r.category_id
    LEFT JOIN listing_camp_schedules camp ON camp.listing_id = l.id
   WHERE ${VISIBLE}`;

/** Within a category: Featured alphabetically, then the rest alphabetically. Likes never count. */
const ORDER = `ORDER BY lower(c.name), c.id, featured DESC, lower(r.name), r.name, l.id`;

export interface ListingPage {
  limit: number;
  offset: number;
}

export async function searchPublicListings(
  db: Queryable,
  filters: BrowseFilters = {},
  now: Date = new Date(),
  page?: ListingPage,
): Promise<PublicListing[]> {
  const year = await currentListingYear(db, now);
  const { where, values } = filterClauses(filters, year);
  let paging = "";
  if (page) {
    values.push(page.limit, page.offset);
    paging = `LIMIT $${values.length - 1} OFFSET $${values.length}`;
  }
  const sql = `${SELECT_LISTINGS} ${where} ${ORDER} ${paging}`;
  const { rows } = await db.query<ListingRow>(sql, values);
  return attachSessions(db, rows);
}

/** How many listings these filters would show; one cheap query. */
export async function countPublicListings(
  db: Queryable,
  filters: BrowseFilters = {},
  now: Date = new Date(),
): Promise<number> {
  const year = await currentListingYear(db, now);
  const { where, values } = filterClauses(filters, year);
  const { rows } = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n
       FROM listings l JOIN listing_revisions r ON r.id = l.live_revision_id
      WHERE ${VISIBLE} ${where}`,
    values,
  );
  return rows[0]?.n ?? 0;
}

function filterClauses(filters: BrowseFilters, year: number): { where: string; values: unknown[] } {
  const values: unknown[] = [year];
  const param = (value: unknown) => {
    values.push(value);
    return `$${values.length}`;
  };

  const where: string[] = [];
  if (filters.category !== undefined) where.push(`r.category_id = ${param(filters.category)}`);
  if (filters.yearLevel !== undefined) {
    const p = param(filters.yearLevel);
    where.push(`${p} BETWEEN r.year_min AND r.year_max`);
  }

  // Everything below must hold for the SAME session row.
  const shared: string[] = [];
  if (filters.transport) shared.push(`s.transport = ${param(filters.transport)}`);
  if (filters.period) shared.push(`s.period IN (${param(filters.period)}, 'both')`);
  const timed: string[] = [];
  if (filters.weekday !== undefined) timed.push(`s.weekday = ${param(filters.weekday)}`);
  if (filters.from) timed.push(`s.start_time >= ${param(filters.from)}::time`);
  if (filters.to) timed.push(`s.end_time <= ${param(filters.to)}::time`);

  if (shared.length || timed.length) {
    // A by-appointment listing matches any weekday or time window, but still
    // needs one session that matches every other filter.
    const timedClause = timed.length ? `AND (r.by_appointment OR (${timed.join(" AND ")}))` : "";
    where.push(`EXISTS (
      SELECT 1 FROM sessions s
       WHERE s.revision_id = r.id
         ${shared.length ? `AND ${shared.join(" AND ")}` : ""}
         ${timedClause})`);
  }

  return { where: where.map((w) => `AND ${w}`).join(" "), values };
}

/** A single listing, under exactly the same visibility rule as browse. */
export async function getPublicListing(
  db: Queryable,
  listingId: string,
  now: Date = new Date(),
): Promise<PublicListing | null> {
  if (!z.uuid().safeParse(listingId).success) return null;
  const year = await currentListingYear(db, now);
  const { rows } = await db.query<ListingRow>(`${SELECT_LISTINGS} AND l.id = $2`, [
    year,
    listingId,
  ]);
  const [listing] = await attachSessions(db, rows);
  return listing ?? null;
}

/** True when the listing is publicly visible right now. */
export async function isPubliclyVisible(
  db: Queryable,
  listingId: string,
  now: Date = new Date(),
): Promise<boolean> {
  if (!z.uuid().safeParse(listingId).success) return false;
  const year = await currentListingYear(db, now);
  const { rows } = await db.query(
    `SELECT 1 FROM listings l JOIN listing_revisions r ON r.id = l.live_revision_id
      WHERE l.id = $2 AND ${VISIBLE}`,
    [year, listingId],
  );
  return rows.length > 0;
}

async function attachSessions(db: Queryable, rows: ListingRow[]): Promise<PublicListing[]> {
  if (rows.length === 0) return [];
  const { rows: sessionRows } = await db.query<{
    id: string;
    revision_id: string;
    weekday: number | null;
    start_time: string | null;
    end_time: string | null;
    location: string;
    period: Period | null;
    transport: Transport;
    transport_notes: string | null;
  }>(
    `SELECT id, revision_id, weekday, to_char(start_time, 'HH24:MI') AS start_time,
            to_char(end_time, 'HH24:MI') AS end_time, location, period, transport, transport_notes
       FROM sessions WHERE revision_id = ANY($1::uuid[])
      ORDER BY weekday NULLS LAST, start_time NULLS LAST, id`,
    [rows.map((r) => r.revision_id)],
  );
  const byRevision = new Map<string, PublicSession[]>();
  for (const s of sessionRows) {
    const list = byRevision.get(s.revision_id) ?? [];
    list.push({
      id: s.id,
      weekday: s.weekday,
      startTime: s.start_time,
      endTime: s.end_time,
      location: s.location,
      period: s.period,
      transport: s.transport,
      transportNotes: s.transport_notes,
    });
    byRevision.set(s.revision_id, list);
  }
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    category: { id: r.category_id, name: r.category_name },
    description: r.description,
    area: r.area,
    contactEmail: r.contact_email,
    contactPhone: r.contact_phone,
    website: r.website,
    logoId: r.logo_id,
    logoMediaId: r.logo_media_id,
    bannerMediaId: r.banner_media_id,
    tileMediaId: r.tile_media_id,
    sampleArtwork: sampleArtwork(r.owner_email, r.name),
    campSchedule: readCampSchedule(r),
    abn: r.abn,
    notForProfit: r.not_for_profit,
    yearMin: r.year_min,
    yearMax: r.year_max,
    byAppointment: r.by_appointment,
    registration: readRegistration(r),
    featured: r.featured,
    likeCount: r.like_count,
    labels: {
      featured: r.featured ? FEATURED_LABEL : null,
      byAppointment: r.by_appointment ? BY_APPOINTMENT_LABEL : null,
      likes: likedByLabel(r.like_count),
      abn: r.abn ? `ABN ${formatAbn(r.abn)}` : null,
      years: yearsLabel(r.year_min, r.year_max),
    },
    ocgGuidanceUrl: OCG_PARENT_GUIDANCE_URL,
    sessions: byRevision.get(r.revision_id) ?? [],
  }));
}
