import { requireAdmin } from "@/lib/auth/viewer";
import { revalidatePublicDirectory } from "@/lib/cache";
import {
  adminEditLiveListing,
  adminSaveAndApprovePending,
  adminUpdatePendingRevision,
  getAdminListingForEdit,
  parseAdminListingInput,
} from "@/lib/admin/editor";
import { getDb } from "@/lib/db/pool";
import { notifyBusinessOfDecision } from "@/lib/email/notifications";
import { AppError } from "@/lib/errors";
import { idRoute, json, readJson } from "@/lib/http";

export const GET = idRoute(async (request: Request, id: string) => {
  const db = getDb();
  await requireAdmin(db, request.headers);
  const listing = await getAdminListingForEdit(db, id);
  if (!listing) throw new AppError("not_found", "Listing not found.");
  return json({ listing });
});

export const PATCH = idRoute(async (request: Request, id: string) => {
  const db = getDb();
  const admin = await requireAdmin(db, request.headers);
  const body = (await readJson(request)) as Record<string, unknown>;
  const target = body.target === "live" ? "live" : "pending";
  const input = parseAdminListingInput(body);
  const expectedLiveRevisionId =
    body.expectedLiveRevisionId === undefined
      ? undefined
      : typeof body.expectedLiveRevisionId === "string"
        ? body.expectedLiveRevisionId
        : null;
  if (target === "live") {
    const featured = typeof body.featured === "boolean" ? body.featured : undefined;
    const { revisionId } = await adminEditLiveListing(db, admin.adminEmail, id, input, {
      featured,
      expectedLiveRevisionId,
    });
    revalidatePublicDirectory(id);
    return json({ ok: true, revisionId });
  }

  if (typeof body.expectedPendingRevisionId !== "string" || !body.expectedPendingRevisionId.trim()) {
    throw new AppError("bad_request", "expectedPendingRevisionId is required when modifying a pending submission.");
  }
  if (
    typeof body.expectedPendingVersion !== "number" ||
    !Number.isInteger(body.expectedPendingVersion) ||
    body.expectedPendingVersion < 1
  ) {
    throw new AppError("bad_request", "expectedPendingVersion must be a positive integer.");
  }
  const expectedPendingRevisionId = body.expectedPendingRevisionId;
  const expectedPendingVersion = body.expectedPendingVersion;

  const grantFeatured = typeof body.grantFeatured === "boolean" ? body.grantFeatured : undefined;
  if (body.approve === true) {
    const result = await adminSaveAndApprovePending(db, admin.adminEmail, id, input, {
      expectedLiveRevisionId,
      expectedPendingRevisionId,
      expectedPendingVersion,
      grantFeatured,
    });
    await notifyBusinessOfDecision(db, {
      listingId: result.listingId,
      listingName: result.listingName,
      businessEmail: result.businessEmail,
      decision: "approved",
      isPublished: result.isPublished,
    });
    revalidatePublicDirectory(id);
    return json({ ok: true, ...result });
  }

  const { revisionId, editVersion } = await adminUpdatePendingRevision(db, id, input, {
    grantFeatured,
    expectedPendingRevisionId,
    expectedPendingVersion,
  });
  return json({ ok: true, revisionId, editVersion });
});
