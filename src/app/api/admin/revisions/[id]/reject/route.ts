import { rejectRevision } from "@/lib/admin/approvals";
import { requireAdmin } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db/pool";
import { notifyBusinessOfDecision } from "@/lib/email/notifications";
import { AppError } from "@/lib/errors";
import { json, readJson, idRoute } from "@/lib/http";

/** Body: { expectedPendingVersion, note? } shown to the business. */
export const POST = idRoute(async (request: Request, id: string) => {
  const db = getDb();
  const admin = await requireAdmin(db, request.headers);
  const body = (await readJson(request)) as { note?: unknown; expectedPendingVersion?: unknown };
  if (
    typeof body.expectedPendingVersion !== "number" ||
    !Number.isInteger(body.expectedPendingVersion) ||
    body.expectedPendingVersion < 1
  ) {
    throw new AppError("bad_request", "expectedPendingVersion must be a positive integer.");
  }
  const result = await rejectRevision(
    db,
    admin.adminEmail,
    id,
    typeof body.note === "string" ? body.note : null,
    new Date(),
    { expectedPendingVersion: body.expectedPendingVersion },
  );
  await notifyBusinessOfDecision(db, {
    listingId: result.listingId,
    listingName: result.listingName,
    businessEmail: result.businessEmail,
    decision: "rejected",
    note: result.reviewNote,
  });
  return json({ ok: true });
});
