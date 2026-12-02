import { approveRevision } from "@/lib/admin/approvals";
import { requireAdmin } from "@/lib/auth/viewer";
import { revalidatePublicDirectory } from "@/lib/cache";
import { getDb } from "@/lib/db/pool";
import { notifyBusinessOfDecision } from "@/lib/email/notifications";
import { AppError } from "@/lib/errors";
import { json, idRoute } from "@/lib/http";

export const POST = idRoute(async (request: Request, id: string) => {
  const db = getDb();
  const admin = await requireAdmin(db, request.headers);
  const text = await request.text();
  if (!text.trim()) {
    throw new AppError("bad_request", "Request body with expectedPendingVersion is required.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AppError("bad_request", "Invalid JSON body.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AppError("bad_request", "Expected a JSON object.");
  }
  const body = parsed as Record<string, unknown>;
  if (
    typeof body.expectedPendingVersion !== "number" ||
    !Number.isInteger(body.expectedPendingVersion) ||
    body.expectedPendingVersion < 1
  ) {
    throw new AppError("bad_request", "expectedPendingVersion must be a positive integer.");
  }
  const expectedPendingVersion = body.expectedPendingVersion;
  let expectedLiveRevisionId: string | null | undefined;
  if ("expectedLiveRevisionId" in body) {
    expectedLiveRevisionId = typeof body.expectedLiveRevisionId === "string" ? body.expectedLiveRevisionId : null;
  }
  let grantFeatured: boolean | undefined;
  if (typeof body.grantFeatured === "boolean") {
    grantFeatured = body.grantFeatured;
  }
  const result = await approveRevision(db, admin.adminEmail, id, new Date(), {
    expectedLiveRevisionId,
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
  revalidatePublicDirectory(result.listingId);
  return json({ ok: true });
});
