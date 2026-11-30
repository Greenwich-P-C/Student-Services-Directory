import type pg from "pg";
import { z } from "zod";
import { isFreeListingsMode } from "@/lib/config";
import { withTransaction, type Queryable } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { loadRevisions, lockBusinessMedia, reclaimRevisionMedia, type RevisionView } from "@/lib/listings/editor";
import { visibleSql } from "@/lib/listings/public";
import { currentListingYear } from "@/lib/time/school-years";

export interface PendingItem {
  listingId: string;
  businessEmail: string;
  kind: "new" | "edit";
  isFeatured: boolean;
  pending: RevisionView;
  live: RevisionView | null;
}

/** Every revision waiting for review on non-deleted listings, oldest first. */
export async function listPendingRevisions(db: Queryable, now: Date = new Date()): Promise<PendingItem[]> {
  const year = await currentListingYear(db, now);
  const { rows } = await db.query<{
    listing_id: string;
    business_email: string;
    pending_id: string;
    live_revision_id: string | null;
    is_featured: boolean;
  }>(
    `SELECT p.listing_id, b.email AS business_email, p.id AS pending_id, l.live_revision_id,
            CASE WHEN r.id IS NOT NULL AND ${visibleSql("$1")} AND EXISTS (
              SELECT 1 FROM entitlements e
               WHERE e.listing_id = l.id AND e.year = $1 AND e.tier = 'premium'
                 AND e.revoked_at IS NULL
                 AND (e.basis = 'free' OR (e.basis = 'paid' AND r.tier = 'premium'))
            ) THEN true ELSE false END AS is_featured
       FROM listing_revisions p
       JOIN listings l ON l.id = p.listing_id
       JOIN businesses b ON b.id = l.business_id
       LEFT JOIN listing_revisions r ON r.id = l.live_revision_id
      WHERE p.status = 'pending' AND l.deleted_at IS NULL
      ORDER BY p.submitted_at, p.id`,
    [year],
  );
  const revisions = await loadRevisions(
    db,
    rows.flatMap((r) => [r.pending_id, r.live_revision_id].filter((x): x is string => !!x)),
  );
  return rows.map((r) => ({
    listingId: r.listing_id,
    businessEmail: r.business_email,
    kind: r.live_revision_id ? "edit" : "new",
    isFeatured: r.is_featured,
    pending: revisions.get(r.pending_id)!,
    live: r.live_revision_id ? (revisions.get(r.live_revision_id) ?? null) : null,
  }));
}

async function lockPending(
  client: Queryable,
  revisionId: string,
): Promise<{
  listingId: string;
  businessId: string;
  liveRevisionId: string | null;
  grantFeatured: boolean | null;
  editVersion: number;
  businessEmail: string;
  listingName: string;
}> {
  if (!z.uuid().safeParse(revisionId).success) throw new AppError("not_found", "Revision not found.");
  const { rows } = await client.query<{
    listing_id: string;
    business_id: string;
    status: string;
    live_revision_id: string | null;
    deleted_at: Date | null;
    grant_featured: boolean | null;
    edit_version: number;
    business_email: string;
    name: string;
  }>(
    `SELECT r.listing_id, l.business_id, r.status, l.live_revision_id, l.deleted_at, r.grant_featured, r.edit_version,
            b.email AS business_email, r.name
       FROM listing_revisions r
       JOIN listings l ON l.id = r.listing_id
       JOIN businesses b ON b.id = l.business_id
      WHERE r.id = $1 FOR UPDATE OF l, r`,
    [revisionId],
  );
  const row = rows[0];
  if (!row || row.deleted_at !== null) throw new AppError("not_found", "Revision not found.");
  if (row.status !== "pending") throw new AppError("conflict", "That revision is no longer waiting for review.");
  return {
    listingId: row.listing_id,
    businessId: row.business_id,
    liveRevisionId: row.live_revision_id,
    grantFeatured: row.grant_featured === null ? null : Boolean(row.grant_featured),
    editVersion: Number(row.edit_version ?? 1),
    businessEmail: row.business_email,
    listingName: row.name,
  };
}

/**
 * Apply an admin Featured choice for `(listingId, year)` inside an active
 * transaction. Preserves existing paid and waiver records via `revoked_at`.
 */
export async function applyFreeFeaturedEntitlement(
  client: Queryable,
  listingId: string,
  year: number,
  featured: boolean,
  adminEmail: string,
  now: Date,
): Promise<void> {
  if (featured) {
    const { rows } = await client.query<{ id: string; basis: string }>(
      `SELECT id, basis FROM entitlements
        WHERE listing_id = $1 AND tier = 'premium' AND year = $2 AND revoked_at IS NULL
        FOR UPDATE`,
      [listingId, year],
    );
    const active = rows[0];
    if (active && (active.basis === "paid" || active.basis === "free")) return;
    if (active && active.basis === "waiver") {
      await client.query("UPDATE entitlements SET revoked_at = $2, revoked_by = $3 WHERE id = $1", [
        active.id,
        now,
        adminEmail,
      ]);
    }
    await client.query(
      `INSERT INTO entitlements (listing_id, tier, year, basis, confirmed_by, confirmed_at)
       VALUES ($1, 'premium', $2, 'free', $3, $4)
       ON CONFLICT (listing_id, tier, year) WHERE revoked_at IS NULL DO NOTHING`,
      [listingId, year, adminEmail, now],
    );
  } else {
    await client.query(
      `UPDATE entitlements
          SET revoked_at = $3, revoked_by = $4
        WHERE listing_id = $1 AND tier = 'premium' AND year = $2
          AND basis = 'free' AND revoked_at IS NULL`,
      [listingId, year, now, adminEmail],
    );
    // Keep the live listing visible as Standard when un-featuring in free mode.
    await client.query(
      `INSERT INTO entitlements (listing_id, tier, year, basis, confirmed_by, confirmed_at)
       VALUES ($1, 'standard', $2, 'free', $3, $4)
       ON CONFLICT (listing_id, tier, year) WHERE revoked_at IS NULL DO NOTHING`,
      [listingId, year, adminEmail, now],
    );
  }
}

export interface ApproveOptions {
  /** Guard against approving a stale pending revision after a newer live admin edit. */
  expectedLiveRevisionId?: string | null;
  /** Guard against approving after another admin edited this pending revision in place. */
  expectedPendingVersion?: number;
  /** Override free-mode auto-entitlement (used by synthetic seed). */
  freeMode?: boolean;
  /** Override pending revision's grant_featured flag atomically on approval. */
  grantFeatured?: boolean;
}

export interface ApprovalResult {
  listingId: string;
  businessEmail: string;
  listingName: string;
  year: number;
  isPublished: boolean;
}

/**
 * Approve a pending revision: it replaces the live version. In free-to-list mode,
 * also atomically grants a current-school-year free standard entitlement (and
 * applies any admin Featured selection) inside the same transaction.
 */
export async function approveRevision(
  db: pg.Pool,
  adminEmail: string,
  revisionId: string,
  now: Date = new Date(),
  options: ApproveOptions = {},
): Promise<ApprovalResult> {
  const freeMode = options.freeMode ?? isFreeListingsMode();
  return withTransaction(db, async (client) => {
    const locked = await lockPending(client, revisionId);
    if (
      options.expectedPendingVersion !== undefined &&
      locked.editVersion !== options.expectedPendingVersion
    ) {
      throw new AppError(
        "conflict",
        "Another admin edited this waiting submission while you were reviewing. Reload to review the latest changes.",
      );
    }
    if (
      options.expectedLiveRevisionId !== undefined &&
      locked.liveRevisionId !== options.expectedLiveRevisionId
    ) {
      throw new AppError(
        "conflict",
        "The live listing was updated while you were reviewing. Reload to compare against the latest version.",
      );
    }
    const effectiveGrantFeatured = options.grantFeatured ?? locked.grantFeatured;
    await client.query(
      `UPDATE listing_revisions SET status = 'superseded'
        WHERE id = (SELECT live_revision_id FROM listings WHERE id = $1)`,
      [locked.listingId],
    );
    await client.query(
      `UPDATE listing_revisions
          SET status = 'approved', reviewed_by = $2, reviewed_at = $3, grant_featured = $4
        WHERE id = $1`,
      [revisionId, adminEmail, now, effectiveGrantFeatured],
    );
    await client.query("UPDATE listings SET live_revision_id = $2 WHERE id = $1", [
      locked.listingId,
      revisionId,
    ]);
    const { rows: rejectedRows } = await client.query<{ id: string }>(
      "SELECT id FROM listing_revisions WHERE listing_id = $1 AND status = 'rejected'",
      [locked.listingId],
    );
    const reclaimIds = [
      ...(locked.liveRevisionId ? [locked.liveRevisionId] : []),
      ...rejectedRows.map((r) => r.id),
    ];
    if (reclaimIds.length > 0) {
      await lockBusinessMedia(client, locked.businessId);
      await reclaimRevisionMedia(client, locked.businessId, reclaimIds);
    }
    const year = await currentListingYear(client, now);
    if (freeMode) {
      await client.query(
        `INSERT INTO entitlements (listing_id, tier, year, basis, confirmed_by, confirmed_at)
         VALUES ($1, 'standard', $2, 'free', $3, $4)
         ON CONFLICT (listing_id, tier, year) WHERE revoked_at IS NULL DO NOTHING`,
        [locked.listingId, year, adminEmail, now],
      );
      if (effectiveGrantFeatured === true) {
        await applyFreeFeaturedEntitlement(client, locked.listingId, year, true, adminEmail, now);
      } else if (effectiveGrantFeatured === false) {
        await applyFreeFeaturedEntitlement(client, locked.listingId, year, false, adminEmail, now);
      }
    }
    const { rows: pubRows } = await client.query<{ is_public: boolean }>(
      `SELECT (${visibleSql("$2")}) AS is_public
         FROM listings l
         JOIN listing_revisions r ON r.id = l.live_revision_id
        WHERE l.id = $1`,
      [locked.listingId, year],
    );
    return {
      listingId: locked.listingId,
      businessEmail: locked.businessEmail,
      listingName: locked.listingName,
      year,
      isPublished: Boolean(pubRows[0]?.is_public),
    };
  });
}

/** Reject a pending revision: the live version (if any) stays exactly as it was. */
export async function rejectRevision(
  db: pg.Pool,
  adminEmail: string,
  revisionId: string,
  note: string | null,
  now: Date = new Date(),
  options: { expectedPendingVersion?: number } = {},
): Promise<{ listingId: string; businessEmail: string; listingName: string; reviewNote: string | null }> {
  return withTransaction(db, async (client) => {
    const locked = await lockPending(client, revisionId);
    if (
      options.expectedPendingVersion !== undefined &&
      locked.editVersion !== options.expectedPendingVersion
    ) {
      throw new AppError(
        "conflict",
        "Another admin edited this waiting submission while you were reviewing. Reload to review the latest changes.",
      );
    }
    const cleanNote = note?.trim() ? note.trim().slice(0, 1000) : null;
    await client.query(
      `UPDATE listing_revisions SET status = 'rejected', reviewed_by = $2, reviewed_at = $3, review_note = $4
        WHERE id = $1`,
      [revisionId, adminEmail, now, cleanNote],
    );
    // Keep the newly rejected revision's media intact for the provider's
    // resubmission draft; reclaim media only from any older rejected revisions.
    const { rows: olderRejected } = await client.query<{ id: string }>(
      "SELECT id FROM listing_revisions WHERE listing_id = $1 AND status = 'rejected' AND id <> $2",
      [locked.listingId, revisionId],
    );
    if (olderRejected.length > 0) {
      await lockBusinessMedia(client, locked.businessId);
      await reclaimRevisionMedia(
        client,
        locked.businessId,
        olderRejected.map((r) => r.id),
      );
    }
    return {
      listingId: locked.listingId,
      businessEmail: locked.businessEmail,
      listingName: locked.listingName,
      reviewNote: cleanNote,
    };
  });
}

/**
 * Admin Featured toggle for a currently public live listing.
 * Refuses expired, unapproved, or deleted listings so toggling Featured can
 * never republish an expired listing without a renewal approval.
 */
export async function setListingFeatured(
  db: pg.Pool,
  adminEmail: string,
  listingId: string,
  featured: boolean,
  now: Date = new Date(),
): Promise<void> {
  if (!z.uuid().safeParse(listingId).success) throw new AppError("not_found", "Listing not found.");
  await withTransaction(db, async (client) => {
    const year = await currentListingYear(client, now);
    const { rows } = await client.query<{ is_public: boolean }>(
      `SELECT (${visibleSql("$2")}) AS is_public
         FROM listings l
         LEFT JOIN listing_revisions r ON r.id = l.live_revision_id
        WHERE l.id = $1 AND l.deleted_at IS NULL
        FOR UPDATE OF l`,
      [listingId, year],
    );
    const row = rows[0];
    if (!row) throw new AppError("not_found", "Listing not found.");
    if (!row.is_public) {
      throw new AppError(
        "conflict",
        "Only currently live listings can be marked Featured. Expired listings must be resubmitted and approved first.",
      );
    }
    await applyFreeFeaturedEntitlement(client, listingId, year, featured, adminEmail, now);
  });
}
