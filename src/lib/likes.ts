import { z } from "zod";
import type { Queryable } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import type { Viewer } from "@/lib/auth/viewer";
import { isPubliclyVisible } from "@/lib/listings/public";

export const NOT_ON_ALLOWLIST_MESSAGE =
  "Only parents on the P&C's parent list can like listings. Sign in with WhatsApp from the number the P&C has for you.";

export const EMAIL_SIGN_IN_CANNOT_LIKE_MESSAGE =
  "Parents like listings after signing in with WhatsApp. Sign out, then sign in with WhatsApp.";

/**
 * Like a visible listing. Only parents signed in with WhatsApp whose number
 * is on the list of current parents or on the admin list may like; a repeat
 * like changes nothing. Likes store the phone's keyed hash, not the number,
 * and carry across school years while the number stays on either list.
 */
export async function likeListing(
  db: Queryable,
  viewer: Viewer,
  listingId: string,
  now: Date = new Date(),
): Promise<void> {
  if (!viewer.phoneHash) throw new AppError("forbidden", EMAIL_SIGN_IN_CANNOT_LIKE_MESSAGE);
  if (!viewer.isApprovedParent) throw new AppError("forbidden", NOT_ON_ALLOWLIST_MESSAGE);
  if (!(await isPubliclyVisible(db, listingId, now))) throw new AppError("not_found", "Listing not found.");
  // Re-check both lists in the write itself, in case the parent or admin was
  // removed since the viewer was read. The phone hash also goes into email_hash,
  // which keeps the table's original key until a contract migration drops it (0013).
  const { rowCount } = await db.query(
    `INSERT INTO likes (listing_id, phone_hash, email_hash, created_at)
     SELECT $1, $2, $2, $3
      WHERE EXISTS (SELECT 1 FROM allowlist_phones WHERE phone_hash = $2)
         OR EXISTS (SELECT 1 FROM admins WHERE phone_hash = $2)
     ON CONFLICT DO NOTHING`,
    [listingId, viewer.phoneHash, now],
  );
  if (rowCount === 0) {
    const { rows } = await db.query("SELECT 1 FROM likes WHERE listing_id = $1 AND phone_hash = $2", [
      listingId,
      viewer.phoneHash,
    ]);
    if (rows.length === 0) throw new AppError("forbidden", NOT_ON_ALLOWLIST_MESSAGE);
  }
}

/** Remove this parent's like. Allowed even after they leave the list. */
export async function unlikeListing(db: Queryable, viewer: Viewer, listingId: string): Promise<void> {
  if (!z.uuid().safeParse(listingId).success) throw new AppError("not_found", "Listing not found.");
  if (!viewer.phoneHash) return;
  await db.query("DELETE FROM likes WHERE listing_id = $1::uuid AND phone_hash = $2", [
    listingId,
    viewer.phoneHash,
  ]);
}

/** Which of these listings the viewer has liked. Email sign-ins never have likes. */
export async function likedListingIds(
  db: Queryable,
  phoneHash: Buffer | null,
  listingIds: string[],
): Promise<Set<string>> {
  if (!phoneHash || listingIds.length === 0) return new Set();
  const { rows } = await db.query<{ listing_id: string }>(
    "SELECT listing_id FROM likes WHERE phone_hash = $1 AND listing_id = ANY($2::uuid[])",
    [phoneHash, listingIds],
  );
  return new Set(rows.map((r) => r.listing_id));
}
