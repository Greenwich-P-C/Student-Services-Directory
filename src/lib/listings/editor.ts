import type pg from "pg";
import { z } from "zod";
import { withTransaction, type Queryable } from "@/lib/db/pool";
import { AppError, pgCode } from "@/lib/errors";
import { listingInputSchema, type ListingInput, type Period, type SessionInput } from "./input";
import { readRegistration, type RegistrationColumns, type RegistrationWindow } from "./registration";

/** A session as stored: `period` may be unstated (null) for seeded flyer data. */
export type SessionRecord = Omit<SessionInput, "period"> & { period: Period | null };

/**
 * A listing revision as stored. The editor's input always states year levels
 * and periods, but seeded flyer data may leave them unstated (null), and
 * filters then skip them rather than assume a value.
 */
export type ListingRecord = Omit<
  ListingInput,
  "yearMin" | "yearMax" | "sessions" | "logoMediaId" | "bannerMediaId" | "tileMediaId" | "registration"
> & {
  yearMin: number | null;
  yearMax: number | null;
  logoMediaId?: string | null;
  bannerMediaId?: string | null;
  tileMediaId?: string | null;
  registration?: RegistrationWindow | null;
  sessions: SessionRecord[];
};

/** The business account for `email`, created on first use. */
export async function ensureBusiness(db: Queryable, email: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO businesses (email) VALUES ($1)
     ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
     RETURNING id`,
    [email],
  );
  return rows[0]!.id;
}

/**
 * Serialize per-business media attachment, upload quota enforcement, and
 * business-scoped orphan pruning so cleanup can never delete an asset being
 * attached concurrently.
 */
export async function lockBusinessMedia(client: Queryable, businessId: string): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('business-media:' || $1))", [businessId]);
}

/**
 * Immediately delete any `listing_media` rows in `mediaIds` owned by `businessId`
 * that are no longer referenced by any revision. Caller must hold
 * `lockBusinessMedia(client, businessId)`.
 */
export async function reclaimMediaIds(
  client: Queryable,
  businessId: string,
  mediaIds: (string | null | undefined)[],
): Promise<number> {
  const unique = Array.from(new Set(mediaIds.filter((id): id is string => Boolean(id))));
  if (unique.length === 0) return 0;
  const { rowCount } = await client.query(
    `DELETE FROM listing_media m
      WHERE m.business_id = $1
        AND m.id = ANY($2::uuid[])
        AND NOT EXISTS (
          SELECT 1 FROM listing_revisions r
           WHERE r.logo_media_id = m.id OR r.banner_media_id = m.id OR r.tile_media_id = m.id
        )`,
    [businessId, unique],
  );
  return rowCount ?? 0;
}

/**
 * Detach media references from historical (superseded, rejected, withdrawn, or
 * deleted) revisions and immediately reclaim any `listing_media` rows that are
 * no longer referenced by any remaining revision. Caller must hold
 * `lockBusinessMedia(client, businessId)`.
 */
export async function reclaimRevisionMedia(
  client: Queryable,
  businessId: string,
  revisionIds: string[],
): Promise<number> {
  if (revisionIds.length === 0) return 0;
  const { rows: oldRefs } = await client.query<{
    logo_media_id: string | null;
    banner_media_id: string | null;
    tile_media_id: string | null;
  }>(
    `SELECT logo_media_id, banner_media_id, tile_media_id
       FROM listing_revisions
      WHERE id = ANY($1::uuid[])`,
    [revisionIds],
  );
  const candidateIds = oldRefs.flatMap((r) => [r.logo_media_id, r.banner_media_id, r.tile_media_id]);
  if (!candidateIds.some(Boolean)) return 0;
  await client.query(
    `UPDATE listing_revisions
        SET logo_media_id = NULL, banner_media_id = NULL, tile_media_id = NULL
      WHERE id = ANY($1::uuid[])`,
    [revisionIds],
  );
  return reclaimMediaIds(client, businessId, candidateIds);
}

export function parseListingInput(body: unknown): ListingInput {
  const parsed = listingInputSchema.safeParse(body);
  if (!parsed.success) {
    throw new AppError("bad_request", "Check the listing details.", z.flattenError(parsed.error));
  }
  return parsed.data;
}

async function insertRevision(
  client: Queryable,
  listingId: string,
  businessId: string,
  input: ListingRecord,
  submittedBy: string,
  now: Date,
): Promise<string> {
  if (input.logoId) {
    const { rows } = await client.query("SELECT 1 FROM logos WHERE id = $1 AND business_id = $2", [
      input.logoId,
      businessId,
    ]);
    if (rows.length === 0) throw new AppError("bad_request", "That logo isn't yours.");
  }
  const mediaChecks: [string | null | undefined, "logo" | "banner" | "tile"][] = [
    [input.logoMediaId, "logo"],
    [input.bannerMediaId, "banner"],
    [input.tileMediaId, "tile"],
  ];
  if (mediaChecks.some(([mediaId]) => Boolean(mediaId))) {
    await lockBusinessMedia(client, businessId);
  }
  for (const [mediaId, slot] of mediaChecks) {
    if (!mediaId) continue;
    const { rows } = await client.query(
      "SELECT 1 FROM listing_media WHERE id = $1 AND business_id = $2 AND slot = $3",
      [mediaId, businessId, slot],
    );
    if (rows.length === 0) throw new AppError("bad_request", `That ${slot} image isn't yours.`);
  }
  // Share-lock the category so an admin can't archive it under this revision.
  const { rows: category } = await client.query(
    "SELECT 1 FROM categories WHERE id = $1 AND archived_at IS NULL FOR SHARE",
    [input.categoryId],
  );
  if (category.length === 0) throw new AppError("bad_request", "Choose a category from the list.");
  let revisionId: string;
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO listing_revisions
         (listing_id, status, name, category_id, description, area, contact_email, contact_phone,
          website, logo_id, logo_media_id, banner_media_id, tile_media_id,
          abn, not_for_profit, tier, year_min, year_max, wwcc_condition_accepted,
          by_appointment, submitted_by, submitted_at, registration_opens_on, registration_closes_on, registration_url)
       VALUES ($1, 'pending', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21,
               $22, $23, $24)
       RETURNING id`,
      [
        listingId,
        input.name,
        input.categoryId,
        input.description,
        input.area,
        input.contactEmail,
        input.contactPhone,
        input.website,
        input.logoId,
        input.logoMediaId ?? null,
        input.bannerMediaId ?? null,
        input.tileMediaId ?? null,
        input.abn,
        input.notForProfit,
        input.tier,
        input.yearMin,
        input.yearMax,
        input.wwccConditionAccepted,
        input.byAppointment,
        submittedBy,
        now,
        input.registration?.opensOn ?? null,
        input.registration?.closesOn ?? null,
        input.registration?.url ?? null,
      ],
    );
    revisionId = rows[0]!.id;
  } catch (error) {
    if (pgCode(error) === "23503") throw new AppError("bad_request", "Choose a category from the list.");
    throw error;
  }
  for (const s of input.sessions) {
    await client.query(
      `INSERT INTO sessions (revision_id, weekday, start_time, end_time, location, period, transport, transport_notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [revisionId, s.weekday, s.startTime, s.endTime, s.location, s.period, s.transport, s.transportNotes],
    );
  }
  return revisionId;
}

/** A new listing waits, hidden, for an admin to approve its first revision. */
export async function createListing(
  db: pg.Pool,
  email: string,
  input: ListingRecord,
  now: Date = new Date(),
): Promise<{ listingId: string; revisionId: string }> {
  return withTransaction(db, async (client) => {
    const businessId = await ensureBusiness(client, email);
    const { rows } = await client.query<{ id: string }>(
      "INSERT INTO listings (business_id, created_at) VALUES ($1, $2) RETURNING id",
      [businessId, now],
    );
    const listingId = rows[0]!.id;
    const revisionId = await insertRevision(client, listingId, businessId, input, email, now);
    return { listingId, revisionId };
  });
}

async function lockOwnedListing(
  client: Queryable,
  email: string,
  listingId: string,
): Promise<{ businessId: string }> {
  if (!z.uuid().safeParse(listingId).success) throw new AppError("not_found", "Listing not found.");
  const { rows } = await client.query<{ business_id: string }>(
    `SELECT l.business_id FROM listings l JOIN businesses b ON b.id = l.business_id
      WHERE l.id = $1 AND b.email = $2 AND l.deleted_at IS NULL FOR UPDATE OF l`,
    [listingId, email],
  );
  // Someone else's or a deleted listing looks exactly like a missing one.
  if (rows.length === 0) throw new AppError("not_found", "Listing not found.");
  return { businessId: rows[0]!.business_id };
}

/**
 * Immediately soft-delete an owned listing: hides it from public browse,
 * detail, sitemap, OG and media routes, withdraws any pending revision, and
 * preserves audit/entitlement history.
 */
export async function deleteOwnListing(
  db: pg.Pool,
  email: string,
  listingId: string,
  now: Date = new Date(),
): Promise<void> {
  await withTransaction(db, async (client) => {
    const { businessId } = await lockOwnedListing(client, email, listingId);
    await lockBusinessMedia(client, businessId);
    await client.query(
      "UPDATE listing_revisions SET status = 'withdrawn' WHERE listing_id = $1 AND status = 'pending'",
      [listingId],
    );
    await client.query(
      "UPDATE listings SET deleted_at = $2, deleted_by = $3 WHERE id = $1",
      [listingId, now, email],
    );
    const { rows: revRows } = await client.query<{ id: string }>(
      "SELECT id FROM listing_revisions WHERE listing_id = $1",
      [listingId],
    );
    await reclaimRevisionMedia(
      client,
      businessId,
      revRows.map((r) => r.id),
    );
  });
}

/**
 * Submit an edit. It becomes the single pending revision for the listing
 * (replacing any earlier pending one); the approved version stays live until
 * an admin approves this one.
 */
export async function submitRevision(
  db: pg.Pool,
  email: string,
  listingId: string,
  input: ListingRecord,
  now: Date = new Date(),
): Promise<{ revisionId: string }> {
  return withTransaction(db, async (client) => {
    const { businessId } = await lockOwnedListing(client, email, listingId);
    await lockBusinessMedia(client, businessId);
    const { rows: withdrawnRows } = await client.query<{ id: string }>(
      "UPDATE listing_revisions SET status = 'withdrawn' WHERE listing_id = $1 AND status = 'pending' RETURNING id",
      [listingId],
    );
    const { rows: rejectedRows } = await client.query<{ id: string }>(
      "SELECT id FROM listing_revisions WHERE listing_id = $1 AND status = 'rejected'",
      [listingId],
    );
    const revisionId = await insertRevision(client, listingId, businessId, input, email, now);
    await reclaimRevisionMedia(client, businessId, [
      ...withdrawnRows.map((r) => r.id),
      ...rejectedRows.map((r) => r.id),
    ]);
    return { revisionId };
  });
}

export interface RevisionView extends ListingRecord {
  id: string;
  status: string;
  grantFeatured: boolean | null;
  editVersion: number;
  submittedAt: Date;
  reviewedAt: Date | null;
  reviewNote: string | null;
}

export interface OwnListing {
  id: string;
  live: RevisionView | null;
  pending: RevisionView | null;
  /** Most recent rejected revision newer than the live one, if any. */
  lastRejected: RevisionView | null;
  entitlements: { tier: string; year: number; basis: string }[];
}

export async function loadRevisions(db: Queryable, revisionIds: string[]): Promise<Map<string, RevisionView>> {
  const out = new Map<string, RevisionView>();
  if (revisionIds.length === 0) return out;
  const { rows } = await db.query<pg.QueryResultRow & RegistrationColumns>(
    `SELECT id, status, name, category_id, description, area, contact_email, contact_phone, website,
            logo_id, logo_media_id, banner_media_id, tile_media_id,
            abn, not_for_profit, tier, year_min, year_max, wwcc_condition_accepted,
            by_appointment, grant_featured, edit_version, submitted_at, reviewed_at, review_note,
            to_char(registration_opens_on, 'YYYY-MM-DD') AS registration_opens_on,
            to_char(registration_closes_on, 'YYYY-MM-DD') AS registration_closes_on, registration_url
       FROM listing_revisions WHERE id = ANY($1::uuid[])`,
    [revisionIds],
  );
  const { rows: sessions } = await db.query(
    `SELECT revision_id, weekday, to_char(start_time, 'HH24:MI') AS start_time,
            to_char(end_time, 'HH24:MI') AS end_time, location, period, transport, transport_notes
       FROM sessions WHERE revision_id = ANY($1::uuid[])
      ORDER BY weekday NULLS LAST, start_time NULLS LAST, id`,
    [revisionIds],
  );
  for (const r of rows) {
    out.set(r.id, {
      id: r.id,
      status: r.status,
      name: r.name,
      categoryId: r.category_id,
      description: r.description,
      area: r.area,
      contactEmail: r.contact_email,
      contactPhone: r.contact_phone,
      website: r.website,
      logoId: r.logo_id,
      logoMediaId: r.logo_media_id ?? null,
      bannerMediaId: r.banner_media_id ?? null,
      tileMediaId: r.tile_media_id ?? null,
      abn: r.abn,
      notForProfit: r.not_for_profit,
      tier: r.tier,
      yearMin: r.year_min,
      yearMax: r.year_max,
      wwccConditionAccepted: r.wwcc_condition_accepted,
      byAppointment: r.by_appointment,
      registration: readRegistration(r),
      grantFeatured: r.grant_featured === null || r.grant_featured === undefined ? null : Boolean(r.grant_featured),
      editVersion: Number(r.edit_version ?? 1),
      submittedAt: r.submitted_at,
      reviewedAt: r.reviewed_at,
      reviewNote: r.review_note,
      sessions: sessions
        .filter((s) => s.revision_id === r.id)
        .map((s) => ({
          weekday: s.weekday,
          startTime: s.start_time,
          endTime: s.end_time,
          location: s.location,
          period: s.period,
          transport: s.transport,
          transportNotes: s.transport_notes,
        })),
    });
  }
  return out;
}

/** Every listing the business owns (or just `onlyListingId`), with live and pending versions. */
export async function listOwnListings(
  db: Queryable,
  email: string,
  onlyListingId?: string,
): Promise<OwnListing[]> {
  const { rows } = await db.query<{
    id: string;
    live_revision_id: string | null;
    pending_id: string | null;
    rejected_id: string | null;
    entitlements: { tier: string; year: number; basis: string }[];
  }>(
    `SELECT l.id, l.live_revision_id,
            (SELECT id FROM listing_revisions WHERE listing_id = l.id AND status = 'pending') AS pending_id,
            (SELECT id FROM listing_revisions
              WHERE listing_id = l.id AND status = 'rejected'
                AND seq > coalesce((SELECT seq FROM listing_revisions WHERE id = l.live_revision_id), 0)
              ORDER BY seq DESC LIMIT 1) AS rejected_id,
            coalesce((SELECT json_agg(json_build_object('tier', e.tier, 'year', e.year, 'basis', e.basis) ORDER BY e.year, e.tier)
                        FROM entitlements e WHERE e.listing_id = l.id AND e.revoked_at IS NULL), '[]') AS entitlements
       FROM listings l JOIN businesses b ON b.id = l.business_id
      WHERE b.email = $1 AND l.deleted_at IS NULL AND ($2::uuid IS NULL OR l.id = $2)
      ORDER BY l.created_at, (SELECT min(seq) FROM listing_revisions WHERE listing_id = l.id), l.id`,
    [email, onlyListingId ?? null],
  );
  const ids = rows.flatMap((r) => [r.live_revision_id, r.pending_id, r.rejected_id].filter((x): x is string => !!x));
  const revisions = await loadRevisions(db, ids);
  return rows.map((r) => ({
    id: r.id,
    live: r.live_revision_id ? (revisions.get(r.live_revision_id) ?? null) : null,
    pending: r.pending_id ? (revisions.get(r.pending_id) ?? null) : null,
    lastRejected: r.rejected_id ? (revisions.get(r.rejected_id) ?? null) : null,
    entitlements: r.entitlements,
  }));
}

export async function getOwnListing(db: Queryable, email: string, listingId: string): Promise<OwnListing> {
  if (!z.uuid().safeParse(listingId).success) throw new AppError("not_found", "Listing not found.");
  const [listing] = await listOwnListings(db, email, listingId);
  if (!listing) throw new AppError("not_found", "Listing not found.");
  return listing;
}

/**
 * The revision of an owned listing that a payment should match: the pending
 * one if any, else the live one, else (never approved) the newest that wasn't
 * withdrawn. A rejected edit never outranks the live version.
 */
export async function latestOwnRevision(
  db: Queryable,
  email: string,
  listingId: string,
): Promise<{ listingId: string; tier: "standard" | "premium"; notForProfit: boolean }> {
  if (!z.uuid().safeParse(listingId).success) throw new AppError("not_found", "Listing not found.");
  const { rows } = await db.query<{ tier: "standard" | "premium"; not_for_profit: boolean }>(
    `SELECT r.tier, r.not_for_profit
       FROM listings l
       JOIN businesses b ON b.id = l.business_id
       JOIN listing_revisions r ON r.listing_id = l.id AND r.status <> 'withdrawn'
      WHERE l.id = $1 AND b.email = $2 AND l.deleted_at IS NULL
      ORDER BY (r.status = 'pending') DESC, (r.id = l.live_revision_id) DESC, r.seq DESC
      LIMIT 1`,
    [listingId, email],
  );
  if (!rows[0]) throw new AppError("not_found", "Listing not found.");
  return { listingId, tier: rows[0].tier, notForProfit: rows[0].not_for_profit };
}
