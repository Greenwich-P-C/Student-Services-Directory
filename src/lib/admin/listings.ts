import type { Queryable } from "@/lib/db/pool";
import { visibleSql } from "@/lib/listings/public";
import { currentListingYear } from "@/lib/time/school-years";

export interface AdminListingRow {
  id: string;
  businessEmail: string;
  name: string;
  approved: boolean;
  liveRevisionId: string | null;
  hasPendingRevision: boolean;
  notForProfit: boolean;
  requestedTier: string;
  currentYearEntitlements: { tier: string; basis: string }[];
  isPublic: boolean;
  isFeatured: boolean;
}

/**
 * Every non-deleted listing for the admin console.
 */
export async function listAllListings(db: Queryable, now: Date = new Date()): Promise<AdminListingRow[]> {
  const year = await currentListingYear(db, now);
  const { rows } = await db.query(
    `SELECT l.id, b.email AS business_email,
            coalesce(r.name, pend.name) AS name,
            l.live_revision_id IS NOT NULL AS approved,
            l.live_revision_id,
            pend.id IS NOT NULL AS has_pending,
            coalesce(pend.not_for_profit, r.not_for_profit) AS not_for_profit,
            coalesce(pend.tier, r.tier) AS requested_tier,
            coalesce((SELECT json_agg(json_build_object('tier', e.tier, 'basis', e.basis) ORDER BY e.tier)
                        FROM entitlements e WHERE e.listing_id = l.id AND e.year = $1 AND e.revoked_at IS NULL), '[]') AS ents,
            (r.id IS NOT NULL AND ${visibleSql("$1")}) AS is_public,
            (r.id IS NOT NULL AND ${visibleSql("$1")} AND EXISTS (
               SELECT 1 FROM entitlements e
                WHERE e.listing_id = l.id AND e.year = $1 AND e.tier = 'premium'
                  AND e.revoked_at IS NULL
                  AND (e.basis = 'free' OR (e.basis = 'paid' AND r.tier = 'premium'))
            )) AS is_featured
       FROM listings l
       JOIN businesses b ON b.id = l.business_id
       LEFT JOIN listing_revisions r ON r.id = l.live_revision_id
       LEFT JOIN listing_revisions pend ON pend.listing_id = l.id AND pend.status = 'pending'
      WHERE l.deleted_at IS NULL
      ORDER BY lower(coalesce(r.name, pend.name)), l.id`,
    [year],
  );
  return rows.map((r) => ({
    id: r.id,
    businessEmail: r.business_email,
    name: r.name ?? "(no name)",
    approved: r.approved,
    liveRevisionId: r.live_revision_id ?? null,
    hasPendingRevision: r.has_pending,
    notForProfit: r.not_for_profit ?? false,
    requestedTier: r.requested_tier,
    currentYearEntitlements: r.ents,
    isPublic: r.is_public,
    isFeatured: r.is_featured,
  }));
}
