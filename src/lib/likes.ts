import { z } from "zod";
import type { Queryable } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import type { Viewer } from "@/lib/auth/viewer";
import { isPubliclyVisible } from "@/lib/listings/public";

export const NOT_ON_ALLOWLIST_MESSAGE =
  "Only parents on the school's family list can like listings. If you filled in the family form, sign in with the email you gave there.";

/**
 * Like a visible listing. Only emails on the list of current parents may
 * like; a repeat like changes nothing. Likes store the email's hash, not the
 * email, and carry across school years while the parent stays on the list.
 */
export async function likeListing(
  db: Queryable,
  viewer: Viewer,
  listingId: string,
  now: Date = new Date(),
): Promise<void> {
  if (!viewer.isApprovedParent) throw new AppError("forbidden", NOT_ON_ALLOWLIST_MESSAGE);
  if (!(await isPubliclyVisible(db, listingId, now))) throw new AppError("not_found", "Listing not found.");
  // Re-check the list in the write itself, in case the parent was removed
  // since the viewer was read.
  const { rowCount } = await db.query(
    `INSERT INTO likes (listing_id, email_hash, created_at)
     SELECT $1, $2, $3
      WHERE EXISTS (SELECT 1 FROM allowlist_emails WHERE email_hash = $2)
     ON CONFLICT DO NOTHING`,
    [listingId, viewer.emailHash, now],
  );
  if (rowCount === 0) {
    const { rows } = await db.query("SELECT 1 FROM likes WHERE listing_id = $1 AND email_hash = $2", [
      listingId,
      viewer.emailHash,
    ]);
    if (rows.length === 0) throw new AppError("forbidden", NOT_ON_ALLOWLIST_MESSAGE);
  }
}

/** Remove this email's like. Allowed even after the email leaves the list. */
export async function unlikeListing(db: Queryable, viewer: Viewer, listingId: string): Promise<void> {
  if (!z.uuid().safeParse(listingId).success) throw new AppError("not_found", "Listing not found.");
  await db.query("DELETE FROM likes WHERE listing_id = $1::uuid AND email_hash = $2", [
    listingId,
    viewer.emailHash,
  ]);
}

/** Which of these listings the viewer has liked. */
export async function likedListingIds(
  db: Queryable,
  emailHash: Buffer,
  listingIds: string[],
): Promise<Set<string>> {
  if (listingIds.length === 0) return new Set();
  const { rows } = await db.query<{ listing_id: string }>(
    "SELECT listing_id FROM likes WHERE email_hash = $1 AND listing_id = ANY($2::uuid[])",
    [emailHash, listingIds],
  );
  return new Set(rows.map((r) => r.listing_id));
}
