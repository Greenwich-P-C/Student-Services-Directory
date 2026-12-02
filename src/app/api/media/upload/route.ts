import { z } from "zod";
import { requireEmailViewer } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { json, route } from "@/lib/http";
import { MEDIA_UPLOAD_MAX_BYTES, parseMediaSlot, uploadMedia } from "@/lib/listings/media";

/**
 * Upload one cropped image slot (`logo`, `banner`, or `tile`) as either
 * multipart/form-data (`file` + `slot`) or raw request body (`?slot=...`).
 * Admins editing a listing may pass `listingId` so ownership attaches to that
 * listing's business.
 */
export const POST = route(async (request: Request) => {
  const db = getDb();
  const viewer = await requireEmailViewer(db, request.headers);
  const url = new URL(request.url);
  const contentType = request.headers.get("content-type") ?? "";

  let slotParam = url.searchParams.get("slot");
  let listingIdParam = url.searchParams.get("listingId");
  let bytes: Uint8Array;

  if (contentType.toLowerCase().includes("multipart/form-data")) {
    const form = await request.formData();
    const formSlot = form.get("slot");
    if (typeof formSlot === "string" && formSlot) slotParam = formSlot;
    const formListingId = form.get("listingId");
    if (typeof formListingId === "string" && formListingId) listingIdParam = formListingId;
    const file = form.get("file");
    if (!(file instanceof File)) throw new AppError("bad_request", "Choose an image file to upload.");
    if (file.size > MEDIA_UPLOAD_MAX_BYTES) {
      throw new AppError("bad_request", "Images must be at most 2.5 MB before optimisation.");
    }
    bytes = new Uint8Array(await file.arrayBuffer());
  } else {
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > MEDIA_UPLOAD_MAX_BYTES) {
      throw new AppError("bad_request", "Images must be at most 2.5 MB before optimisation.");
    }
    bytes = new Uint8Array(await request.arrayBuffer());
  }

  const slot = parseMediaSlot(slotParam);
  let ownerBusinessId: string | undefined;
  if (listingIdParam) {
    if (!viewer.isAdmin) throw new AppError("forbidden", "Only P&C admins can upload media for another listing.");
    if (!z.uuid().safeParse(listingIdParam).success) throw new AppError("not_found", "Listing not found.");
    const { rows } = await db.query<{ business_id: string }>(
      "SELECT business_id FROM listings WHERE id = $1 AND deleted_at IS NULL",
      [listingIdParam],
    );
    if (rows.length === 0) throw new AppError("not_found", "Listing not found.");
    ownerBusinessId = rows[0]!.business_id;
  }

  const uploaded = await uploadMedia(db, viewer.email, slot, bytes, { ownerBusinessId });
  return json({ ok: true, ...uploaded }, { status: 201 });
});
