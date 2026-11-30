import { createHash } from "node:crypto";
import type pg from "pg";
import sharp from "sharp";
import { z } from "zod";
import type { Viewer } from "@/lib/auth/viewer";
import { withTransaction, type Queryable } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { currentListingYear } from "@/lib/time/school-years";
import { ensureBusiness, lockBusinessMedia } from "./editor";
import { sniffImageType } from "./logos";
import { visibleSql } from "./public";

export const MEDIA_SLOTS = ["logo", "banner", "tile"] as const;
export type MediaSlot = (typeof MEDIA_SLOTS)[number];

export const MEDIA_SPECS: Record<MediaSlot, { width: number; height: number; label: string }> = {
  logo: { width: 256, height: 256, label: "Logo (square)" },
  banner: { width: 960, height: 300, label: "Banner (wide)" },
  tile: { width: 800, height: 600, label: "Tile (4:3)" },
};

/** Max raw upload per slot (well under Vercel Hobby's 4.5 MB request body limit). */
export const MEDIA_UPLOAD_MAX_BYTES = 2_500_000;
/** Max stored WebP size in Postgres (matches DB CHECK constraint: 300 KB). */
export const MEDIA_STORED_MAX_BYTES = 307_200;
/** Cap decoded pixels (4 MP) to prevent decompression bombs. */
export const MAX_DECODE_PIXELS = 4_000_000;
/** Max unattached (orphaned) media uploads allowed per business at once. */
export const MAX_ORPHAN_MEDIA_PER_BUSINESS = 12;
/** Max total stored media assets per business across all revisions (bounds Neon storage). */
export const MAX_TOTAL_MEDIA_PER_BUSINESS = 30;
/** Opportunistically expire unreferenced media older than 24 hours. */
export const ORPHAN_MEDIA_TTL_MS = 24 * 60 * 60 * 1000;

export function parseMediaSlot(raw: string | null | undefined): MediaSlot {
  const parsed = z.enum(MEDIA_SLOTS).safeParse(raw);
  if (!parsed.success) throw new AppError("bad_request", "Choose a valid image slot (logo, banner or tile).");
  return parsed.data;
}

export interface UploadedMedia {
  id: string;
  slot: MediaSlot;
  width: number;
  height: number;
  bytesLength: number;
  sha256: string;
  url: string;
}

/**
 * Validate, resize, strip EXIF, encode to WebP, and store in `listing_media`.
 * Admins editing another business's listing can pass `ownerBusinessId` so the
 * uploaded asset belongs to that listing's business.
 */
export async function uploadMedia(
  db: pg.Pool,
  uploaderEmail: string,
  slot: MediaSlot,
  bytes: Uint8Array,
  options: { ownerBusinessId?: string } = {},
): Promise<UploadedMedia> {
  if (bytes.length === 0) throw new AppError("bad_request", "The image file is empty.");
  if (bytes.length > MEDIA_UPLOAD_MAX_BYTES) {
    throw new AppError("bad_request", "Images must be at most 2.5 MB before optimisation.");
  }
  if (!sniffImageType(bytes)) {
    throw new AppError("bad_request", "Upload a PNG, JPEG or WebP image.");
  }

  const spec = MEDIA_SPECS[slot];
  let encoded: Buffer | null = null;
  try {
    for (const quality of [82, 68, 55]) {
      const candidate = await sharp(bytes, { limitInputPixels: MAX_DECODE_PIXELS, sequentialRead: true })
        .rotate()
        .resize(spec.width, spec.height, { fit: "cover", position: "centre" })
        .webp({ quality, effort: 4 })
        .toBuffer();
      if (candidate.length <= MEDIA_STORED_MAX_BYTES) {
        encoded = candidate;
        break;
      }
    }
  } catch {
    throw new AppError("bad_request", "That image couldn't be processed. Try a smaller PNG, JPEG or WebP file.");
  }

  if (!encoded || encoded.length === 0) {
    throw new AppError("bad_request", "That image is too complex to fit under 300 KB after optimisation.");
  }

  const sha256 = createHash("sha256").update(encoded).digest("hex");
  const businessId = options.ownerBusinessId ?? (await ensureBusiness(db, uploaderEmail));

  const id = await withTransaction(db, async (client) => {
    await lockBusinessMedia(client, businessId);
    // Prune ONLY this business's old unattached uploads while holding its media lock.
    await cleanupBusinessOrphanedMedia(client, businessId, new Date(Date.now() - ORPHAN_MEDIA_TTL_MS));

    const { rows: countRows } = await client.query<{ orphans: number; total: number }>(
      `SELECT
         count(*) FILTER (
           WHERE NOT EXISTS (
             SELECT 1 FROM listing_revisions r
              WHERE r.logo_media_id = m.id OR r.banner_media_id = m.id OR r.tile_media_id = m.id
           )
         )::int AS orphans,
         count(*)::int AS total
         FROM listing_media m
        WHERE m.business_id = $1`,
      [businessId],
    );
    const counts = countRows[0] ?? { orphans: 0, total: 0 };
    if (counts.orphans >= MAX_ORPHAN_MEDIA_PER_BUSINESS) {
      throw new AppError(
        "rate_limited",
        "You have too many unsaved uploaded images. Save or finish your listing before uploading more.",
      );
    }
    if (counts.total >= MAX_TOTAL_MEDIA_PER_BUSINESS) {
      throw new AppError(
        "rate_limited",
        "You have reached the image storage limit for this account. Remove unused images before uploading more.",
      );
    }

    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO listing_media (business_id, slot, content_type, width, height, bytes, sha256)
       VALUES ($1, $2, 'image/webp', $3, $4, $5, $6)
       RETURNING id`,
      [businessId, slot, spec.width, spec.height, encoded, sha256],
    );
    return rows[0]!.id;
  });
  return {
    id,
    slot,
    width: spec.width,
    height: spec.height,
    bytesLength: encoded.length,
    sha256,
    url: `/api/media/${id}`,
  };
}

export interface StoredMedia {
  contentType: string;
  bytes: Buffer;
  sha256: string;
  slot: MediaSlot;
  isPublic: boolean;
}

/**
 * Fetch a stored media asset if this viewer may see it:
 * - Publicly visible live revision of a non-deleted, current-school-year listing -> anyone.
 * - Otherwise -> only the owning business or a P&C admin.
 */
export async function getMedia(
  db: Queryable,
  mediaId: string,
  viewer: Viewer | null,
  now: Date = new Date(),
): Promise<StoredMedia | null> {
  if (!z.uuid().safeParse(mediaId).success) return null;
  const year = await currentListingYear(db, now);
  const { rows } = await db.query<{
    content_type: string;
    bytes: Buffer;
    sha256: string;
    slot: MediaSlot;
    owner_email: string;
    is_public: boolean;
  }>(
    `SELECT m.content_type, m.bytes, m.sha256, m.slot, b.email AS owner_email,
            EXISTS (
              SELECT 1 FROM listings l JOIN listing_revisions r ON r.id = l.live_revision_id
               WHERE (r.logo_media_id = m.id OR r.banner_media_id = m.id OR r.tile_media_id = m.id)
                 AND ${visibleSql("$2")}
            ) AS is_public
       FROM listing_media m
       JOIN businesses b ON b.id = m.business_id
      WHERE m.id = $1`,
    [mediaId, year],
  );
  const row = rows[0];
  if (!row) return null;
  if (!row.is_public && !(viewer && (viewer.isAdmin || viewer.email === row.owner_email))) {
    return null;
  }
  return {
    contentType: row.content_type,
    bytes: row.bytes,
    sha256: row.sha256,
    slot: row.slot,
    isPublic: row.is_public,
  };
}

/**
 * Delete uploaded media rows for a single business older than `olderThan` that
 * no revision references. Caller must hold `lockBusinessMedia(client, businessId)`.
 */
export async function cleanupBusinessOrphanedMedia(
  client: Queryable,
  businessId: string,
  olderThan: Date,
): Promise<number> {
  const { rowCount } = await client.query(
    `DELETE FROM listing_media m
      WHERE m.business_id = $1
        AND m.created_at < $2
        AND NOT EXISTS (
          SELECT 1 FROM listing_revisions r
           WHERE r.logo_media_id = m.id OR r.banner_media_id = m.id OR r.tile_media_id = m.id
        )`,
    [businessId, olderThan],
  );
  return rowCount ?? 0;
}

/** Delete uploaded media rows older than `olderThan` that no revision references. */
export async function cleanupOrphanedMedia(db: pg.Pool, olderThan: Date): Promise<number> {
  const { rows: businesses } = await db.query<{ business_id: string }>(
    `SELECT DISTINCT m.business_id
       FROM listing_media m
      WHERE m.created_at < $1
        AND NOT EXISTS (
          SELECT 1 FROM listing_revisions r
           WHERE r.logo_media_id = m.id OR r.banner_media_id = m.id OR r.tile_media_id = m.id
        )`,
    [olderThan],
  );
  let total = 0;
  for (const { business_id } of businesses) {
    total += await withTransaction(db, async (client) => {
      await lockBusinessMedia(client, business_id);
      return cleanupBusinessOrphanedMedia(client, business_id, olderThan);
    });
  }
  return total;
}
