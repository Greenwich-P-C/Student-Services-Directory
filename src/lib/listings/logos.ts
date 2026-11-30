import { z } from "zod";
import type { Queryable } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { currentListingYear } from "@/lib/time/school-years";
import type { Viewer } from "@/lib/auth/viewer";
import { ensureBusiness } from "./editor";
import { visibleSql } from "./public";

/** 200 KB, matching the database CHECK constraint. */
export const LOGO_MAX_BYTES = 204_800;

type LogoType = "image/png" | "image/jpeg" | "image/webp";

/** Identify the image type from its first bytes; never trust the client's label. */
export function sniffImageType(bytes: Uint8Array): LogoType | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

export async function uploadLogo(db: Queryable, email: string, bytes: Uint8Array): Promise<string> {
  if (bytes.length === 0) throw new AppError("bad_request", "The logo file is empty.");
  if (bytes.length > LOGO_MAX_BYTES) throw new AppError("bad_request", "Logos can be at most 200 KB.");
  const contentType = sniffImageType(bytes);
  if (!contentType) throw new AppError("bad_request", "Upload a PNG, JPEG or WebP image.");
  const businessId = await ensureBusiness(db, email);
  const { rows } = await db.query<{ id: string }>(
    "INSERT INTO logos (business_id, content_type, bytes) VALUES ($1, $2, $3) RETURNING id",
    [businessId, contentType, Buffer.from(bytes)],
  );
  return rows[0]!.id;
}

/**
 * Fetch a logo if this viewer may see it: anyone, when it belongs to the live
 * version of a publicly visible listing; otherwise only its owner or an admin.
 */
export async function getLogo(
  db: Queryable,
  logoId: string,
  viewer: Viewer | null,
  now: Date = new Date(),
): Promise<{ contentType: string; bytes: Buffer; isPublic: boolean } | null> {
  if (!z.uuid().safeParse(logoId).success) return null;
  const year = await currentListingYear(db, now);
  const { rows } = await db.query<{ content_type: string; bytes: Buffer; owner_email: string; is_public: boolean }>(
    `SELECT g.content_type, g.bytes, b.email AS owner_email,
            EXISTS (
              SELECT 1 FROM listings l JOIN listing_revisions r ON r.id = l.live_revision_id
               WHERE r.logo_id = g.id
                 AND ${visibleSql("$2")}
            ) AS is_public
       FROM logos g JOIN businesses b ON b.id = g.business_id
      WHERE g.id = $1`,
    [logoId, year],
  );
  const row = rows[0];
  if (!row) return null;
  if (!row.is_public && !(viewer && (viewer.isAdmin || viewer.email === row.owner_email))) return null;
  return { contentType: row.content_type, bytes: row.bytes, isPublic: row.is_public };
}
