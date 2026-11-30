import type pg from "pg";
import { z } from "zod";
import { isFreeListingsMode } from "@/lib/config";
import { withTransaction, type Queryable } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import {
  loadRevisions,
  lockBusinessMedia,
  reclaimMediaIds,
  reclaimRevisionMedia,
  type ListingRecord,
  type RevisionView,
} from "@/lib/listings/editor";
import { adminListingInputSchema } from "@/lib/listings/input";
import { visibleSql } from "@/lib/listings/public";
import { currentListingYear } from "@/lib/time/school-years";
import { applyFreeFeaturedEntitlement, type ApprovalResult } from "./approvals";

export function parseAdminListingInput(body: unknown): ListingRecord {
  const parsed = adminListingInputSchema.safeParse(body);
  if (!parsed.success) {
    throw new AppError("bad_request", "Check the listing details.", z.flattenError(parsed.error));
  }
  return {
    ...parsed.data,
    wwccConditionAccepted: true,
  };
}

export interface AdminEditableListing {
  listingId: string;
  businessId: string;
  businessEmail: string;
  live: RevisionView | null;
  pending: RevisionView | null;
  isPublic: boolean;
  isFeatured: boolean;
}

export async function getAdminListingForEdit(
  db: Queryable,
  listingId: string,
  now: Date = new Date(),
): Promise<AdminEditableListing | null> {
  if (!z.uuid().safeParse(listingId).success) return null;
  const year = await currentListingYear(db, now);
  const { rows } = await db.query<{
    id: string;
    business_id: string;
    business_email: string;
    live_revision_id: string | null;
    pending_revision_id: string | null;
    is_public: boolean;
    is_featured: boolean;
  }>(
    `SELECT l.id, l.business_id, b.email AS business_email, l.live_revision_id,
            (SELECT id FROM listing_revisions WHERE listing_id = l.id AND status = 'pending' LIMIT 1) AS pending_revision_id,
            CASE WHEN r.id IS NOT NULL AND ${visibleSql("$2")} THEN true ELSE false END AS is_public,
            CASE WHEN r.id IS NOT NULL AND EXISTS (
              SELECT 1 FROM entitlements e
               WHERE e.listing_id = l.id AND e.year = $2 AND e.tier = 'premium'
                 AND e.revoked_at IS NULL
                 AND (e.basis = 'free' OR (e.basis = 'paid' AND r.tier = 'premium'))
            ) THEN true ELSE false END AS is_featured
       FROM listings l
       JOIN businesses b ON b.id = l.business_id
       LEFT JOIN listing_revisions r ON r.id = l.live_revision_id
      WHERE l.id = $1 AND l.deleted_at IS NULL`,
    [listingId, year],
  );
  const row = rows[0];
  if (!row) return null;
  const revIds = [row.live_revision_id, row.pending_revision_id].filter((id): id is string => Boolean(id));
  const revs = await loadRevisions(db, revIds);
  return {
    listingId: row.id,
    businessId: row.business_id,
    businessEmail: row.business_email,
    live: row.live_revision_id ? (revs.get(row.live_revision_id) ?? null) : null,
    pending: row.pending_revision_id ? (revs.get(row.pending_revision_id) ?? null) : null,
    isPublic: row.is_public,
    isFeatured: row.is_featured,
  };
}

async function validateAssetsAndCategory(client: Queryable, businessId: string, input: ListingRecord): Promise<void> {
  if (input.logoId) {
    const { rows } = await client.query("SELECT 1 FROM logos WHERE id = $1 AND business_id = $2", [
      input.logoId,
      businessId,
    ]);
    if (rows.length === 0) throw new AppError("bad_request", "That logo does not belong to this listing.");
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
    if (rows.length === 0) throw new AppError("bad_request", `That ${slot} image does not belong to this listing.`);
  }
  const { rows: category } = await client.query(
    "SELECT 1 FROM categories WHERE id = $1 AND archived_at IS NULL FOR SHARE",
    [input.categoryId],
  );
  if (category.length === 0) throw new AppError("bad_request", "Choose a category from the list.");
}

async function writeSessions(client: Queryable, revisionId: string, sessions: ListingRecord["sessions"]): Promise<void> {
  await client.query("DELETE FROM sessions WHERE revision_id = $1", [revisionId]);
  for (const s of sessions) {
    await client.query(
      `INSERT INTO sessions (revision_id, weekday, start_time, end_time, location, period, transport, transport_notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [revisionId, s.weekday, s.startTime, s.endTime, s.location, s.period, s.transport, s.transportNotes],
    );
  }
}

/**
 * Save admin edits to an existing pending revision without approving or
 * granting entitlements. `grantFeatured` is stored on the pending revision and
 * applied only when the revision is later approved.
 */
export async function adminUpdatePendingRevision(
  db: pg.Pool,
  listingId: string,
  input: ListingRecord,
  options: {
    grantFeatured?: boolean;
    expectedPendingRevisionId?: string | null;
    expectedPendingVersion?: number;
  } = {},
): Promise<{ revisionId: string; editVersion: number }> {
  if (!z.uuid().safeParse(listingId).success) throw new AppError("not_found", "Listing not found.");
  return withTransaction(db, async (client) => {
    const { rows: listRows } = await client.query<{ business_id: string }>(
      "SELECT business_id FROM listings WHERE id = $1 AND deleted_at IS NULL FOR UPDATE",
      [listingId],
    );
    const listing = listRows[0];
    if (!listing) throw new AppError("not_found", "Listing not found.");

    const { rows: pendingRows } = await client.query<{
      id: string;
      grant_featured: boolean | null;
      edit_version: number;
      logo_media_id: string | null;
      banner_media_id: string | null;
      tile_media_id: string | null;
    }>(
      `SELECT id, grant_featured, edit_version, logo_media_id, banner_media_id, tile_media_id
         FROM listing_revisions WHERE listing_id = $1 AND status = 'pending' FOR UPDATE`,
      [listingId],
    );
    const pending = pendingRows[0];
    if (!pending) throw new AppError("conflict", "There is no waiting submission to edit.");
    if (
      options.expectedPendingRevisionId !== undefined &&
      pending.id !== options.expectedPendingRevisionId
    ) {
      throw new AppError(
        "conflict",
        "The provider submitted a newer version while you were editing. Reload to review the latest submission.",
      );
    }
    if (
      options.expectedPendingVersion !== undefined &&
      Number(pending.edit_version) !== options.expectedPendingVersion
    ) {
      throw new AppError(
        "conflict",
        "Another admin saved edits to this waiting submission while you were editing. Reload and try again.",
      );
    }

    await validateAssetsAndCategory(client, listing.business_id, input);
    const grantFeatured = options.grantFeatured !== undefined ? options.grantFeatured : pending.grant_featured;
    const { rows: updatedRows } = await client.query<{ edit_version: number }>(
      `UPDATE listing_revisions
          SET name = $2, category_id = $3, description = $4, area = $5,
              contact_email = $6, contact_phone = $7, website = $8,
              logo_id = $9, logo_media_id = $10, banner_media_id = $11, tile_media_id = $12,
              abn = $13, not_for_profit = $14, tier = $15, year_min = $16, year_max = $17,
              by_appointment = $18, grant_featured = $19, edit_version = edit_version + 1,
              registration_opens_on = $20, registration_closes_on = $21, registration_url = $22
        WHERE id = $1
       RETURNING edit_version`,
      [
        pending.id,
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
        input.byAppointment,
        grantFeatured,
        input.registration?.opensOn ?? null,
        input.registration?.closesOn ?? null,
        input.registration?.url ?? null,
      ],
    );
    await writeSessions(client, pending.id, input.sessions);
    const previousMedia = [pending.logo_media_id, pending.banner_media_id, pending.tile_media_id].filter(
      (id): id is string => Boolean(id),
    );
    if (previousMedia.length > 0) {
      await lockBusinessMedia(client, listing.business_id);
      await reclaimMediaIds(client, listing.business_id, previousMedia);
    }
    return { revisionId: pending.id, editVersion: Number(updatedRows[0]!.edit_version) };
  });
}

/**
 * Atomically save admin edits to a pending revision and approve + publish it.
 */
export async function adminSaveAndApprovePending(
  db: pg.Pool,
  adminEmail: string,
  listingId: string,
  input: ListingRecord,
  options: {
    expectedLiveRevisionId?: string | null;
    expectedPendingRevisionId?: string | null;
    expectedPendingVersion?: number;
    grantFeatured?: boolean;
    freeMode?: boolean;
  } = {},
  now: Date = new Date(),
): Promise<ApprovalResult> {
  if (!z.uuid().safeParse(listingId).success) throw new AppError("not_found", "Listing not found.");
  const freeMode = options.freeMode ?? isFreeListingsMode();
  return withTransaction(db, async (client) => {
    const { rows: listRows } = await client.query<{
      business_id: string;
      business_email: string;
      live_revision_id: string | null;
    }>(
      `SELECT l.business_id, b.email AS business_email, l.live_revision_id
         FROM listings l
         JOIN businesses b ON b.id = l.business_id
        WHERE l.id = $1 AND l.deleted_at IS NULL
          FOR UPDATE OF l`,
      [listingId],
    );
    const row = listRows[0];
    if (!row) throw new AppError("not_found", "Listing not found.");

    const { rows: pendingRows } = await client.query<{
      id: string;
      grant_featured: boolean | null;
      edit_version: number;
      logo_media_id: string | null;
      banner_media_id: string | null;
      tile_media_id: string | null;
    }>(
      `SELECT id, grant_featured, edit_version, logo_media_id, banner_media_id, tile_media_id
         FROM listing_revisions WHERE listing_id = $1 AND status = 'pending' FOR UPDATE`,
      [listingId],
    );
    const pending = pendingRows[0];
    if (!pending) throw new AppError("conflict", "There is no waiting submission to approve.");
    if (
      options.expectedPendingRevisionId !== undefined &&
      pending.id !== options.expectedPendingRevisionId
    ) {
      throw new AppError(
        "conflict",
        "The provider submitted a newer version while you were editing. Reload to review the latest submission.",
      );
    }
    if (
      options.expectedPendingVersion !== undefined &&
      Number(pending.edit_version) !== options.expectedPendingVersion
    ) {
      throw new AppError(
        "conflict",
        "Another admin saved edits to this waiting submission while you were editing. Reload and try again.",
      );
    }
    if (
      options.expectedLiveRevisionId !== undefined &&
      row.live_revision_id !== options.expectedLiveRevisionId
    ) {
      throw new AppError(
        "conflict",
        "The live listing was updated while you were editing. Reload to compare against the latest version.",
      );
    }

    await validateAssetsAndCategory(client, row.business_id, input);
    const effectiveGrantFeatured = options.grantFeatured !== undefined ? options.grantFeatured : pending.grant_featured;
    await client.query(
      `UPDATE listing_revisions
          SET name = $2, category_id = $3, description = $4, area = $5,
              contact_email = $6, contact_phone = $7, website = $8,
              logo_id = $9, logo_media_id = $10, banner_media_id = $11, tile_media_id = $12,
              abn = $13, not_for_profit = $14, tier = $15, year_min = $16, year_max = $17,
              by_appointment = $18, grant_featured = $19, edit_version = edit_version + 1,
              registration_opens_on = $20, registration_closes_on = $21, registration_url = $22
        WHERE id = $1`,
      [
        pending.id,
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
        input.byAppointment,
        effectiveGrantFeatured,
        input.registration?.opensOn ?? null,
        input.registration?.closesOn ?? null,
        input.registration?.url ?? null,
      ],
    );
    await writeSessions(client, pending.id, input.sessions);

    await client.query(
      `UPDATE listing_revisions SET status = 'superseded'
        WHERE id = (SELECT live_revision_id FROM listings WHERE id = $1)`,
      [listingId],
    );
    await client.query(
      `UPDATE listing_revisions
          SET status = 'approved', reviewed_by = $2, reviewed_at = $3, grant_featured = $4
        WHERE id = $1`,
      [pending.id, adminEmail, now, effectiveGrantFeatured],
    );
    await client.query("UPDATE listings SET live_revision_id = $2 WHERE id = $1", [listingId, pending.id]);
    const { rows: rejectedRows } = await client.query<{ id: string }>(
      "SELECT id FROM listing_revisions WHERE listing_id = $1 AND status = 'rejected'",
      [listingId],
    );
    const reclaimRevIds = [
      ...(row.live_revision_id ? [row.live_revision_id] : []),
      ...rejectedRows.map((r) => r.id),
    ];
    const previousPendingMedia = [pending.logo_media_id, pending.banner_media_id, pending.tile_media_id].filter(
      (id): id is string => Boolean(id),
    );
    if (reclaimRevIds.length > 0 || previousPendingMedia.length > 0) {
      await lockBusinessMedia(client, row.business_id);
      if (reclaimRevIds.length > 0) await reclaimRevisionMedia(client, row.business_id, reclaimRevIds);
      if (previousPendingMedia.length > 0) await reclaimMediaIds(client, row.business_id, previousPendingMedia);
    }

    const year = await currentListingYear(client, now);
    if (freeMode) {
      await client.query(
        `INSERT INTO entitlements (listing_id, tier, year, basis, confirmed_by, confirmed_at)
         VALUES ($1, 'standard', $2, 'free', $3, $4)
         ON CONFLICT (listing_id, tier, year) WHERE revoked_at IS NULL DO NOTHING`,
        [listingId, year, adminEmail, now],
      );
      if (effectiveGrantFeatured === true) {
        await applyFreeFeaturedEntitlement(client, listingId, year, true, adminEmail, now);
      } else if (effectiveGrantFeatured === false) {
        await applyFreeFeaturedEntitlement(client, listingId, year, false, adminEmail, now);
      }
    }
    const { rows: pubRows } = await client.query<{ is_public: boolean }>(
      `SELECT (${visibleSql("$2")}) AS is_public
         FROM listings l
         JOIN listing_revisions r ON r.id = l.live_revision_id
        WHERE l.id = $1`,
      [listingId, year],
    );
    return {
      listingId,
      businessEmail: row.business_email,
      listingName: input.name,
      year,
      isPublished: Boolean(pubRows[0]?.is_public),
    };
  });
}

/**
 * Directly edit a live listing: publishes a new approved revision immediately.
 * Featured toggle is applied only when the listing is currently publicly
 * visible (never republishing an expired listing).
 */
export async function adminEditLiveListing(
  db: pg.Pool,
  adminEmail: string,
  listingId: string,
  input: ListingRecord,
  options: { featured?: boolean; expectedLiveRevisionId?: string | null } = {},
  now: Date = new Date(),
): Promise<{ revisionId: string }> {
  if (!z.uuid().safeParse(listingId).success) throw new AppError("not_found", "Listing not found.");
  return withTransaction(db, async (client) => {
    const year = await currentListingYear(client, now);
    const { rows } = await client.query<{
      business_id: string;
      live_revision_id: string | null;
      is_public: boolean;
    }>(
      `SELECT l.business_id, l.live_revision_id,
              CASE WHEN r.id IS NOT NULL AND ${visibleSql("$2")} THEN true ELSE false END AS is_public
         FROM listings l
         LEFT JOIN listing_revisions r ON r.id = l.live_revision_id
        WHERE l.id = $1 AND l.deleted_at IS NULL
          FOR UPDATE OF l`,
      [listingId, year],
    );
    const row = rows[0];
    if (!row) throw new AppError("not_found", "Listing not found.");
    if (!row.live_revision_id) {
      throw new AppError("conflict", "This listing has no live version yet. Approve its waiting submission instead.");
    }
    if (
      options.expectedLiveRevisionId !== undefined &&
      row.live_revision_id !== options.expectedLiveRevisionId
    ) {
      throw new AppError(
        "conflict",
        "This live listing was updated by someone else while you were editing. Reload and try again.",
      );
    }

    await validateAssetsAndCategory(client, row.business_id, input);

    await client.query("UPDATE listing_revisions SET status = 'superseded' WHERE id = $1", [row.live_revision_id]);
    const { rows: inserted } = await client.query<{ id: string }>(
      `INSERT INTO listing_revisions
         (listing_id, status, name, category_id, description, area, contact_email, contact_phone,
          website, logo_id, logo_media_id, banner_media_id, tile_media_id,
          abn, not_for_profit, tier, year_min, year_max, wwcc_condition_accepted,
          by_appointment, grant_featured, submitted_by, submitted_at, reviewed_by, reviewed_at,
          registration_opens_on, registration_closes_on, registration_url)
       VALUES ($1, 'approved', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, true, $18, $19, $20, $21, $20, $21,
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
        input.byAppointment,
        Boolean(options.featured),
        adminEmail,
        now,
        input.registration?.opensOn ?? null,
        input.registration?.closesOn ?? null,
        input.registration?.url ?? null,
      ],
    );
    const revisionId = inserted[0]!.id;
    await writeSessions(client, revisionId, input.sessions);
    await client.query("UPDATE listings SET live_revision_id = $2 WHERE id = $1", [listingId, revisionId]);
    const { rows: rejectedRows } = await client.query<{ id: string }>(
      "SELECT id FROM listing_revisions WHERE listing_id = $1 AND status = 'rejected'",
      [listingId],
    );
    await lockBusinessMedia(client, row.business_id);
    await reclaimRevisionMedia(client, row.business_id, [
      row.live_revision_id,
      ...rejectedRows.map((r) => r.id),
    ]);

    if (options.featured !== undefined && row.is_public) {
      await applyFreeFeaturedEntitlement(client, listingId, year, options.featured, adminEmail, now);
    }

    return { revisionId };
  });
}
