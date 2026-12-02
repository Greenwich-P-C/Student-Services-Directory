import { requireEmailViewer } from "@/lib/auth/viewer";
import { revalidatePublicDirectory } from "@/lib/cache";
import { getDb } from "@/lib/db/pool";
import { notifyAdminsOfSubmission } from "@/lib/email/notifications";
import { json, readJson, idRoute } from "@/lib/http";
import { deleteOwnListing, getOwnListing, parseListingInput, submitRevision } from "@/lib/listings/editor";

export const GET = idRoute(async (request: Request, id: string) => {
  const db = getDb();
  const viewer = await requireEmailViewer(db, request.headers);
  return json({ listing: await getOwnListing(db, viewer.email, id) });
});

/** Submit an edit. The approved version stays live until an admin approves it. */
export const PUT = idRoute(async (request: Request, id: string) => {
  const db = getDb();
  const viewer = await requireEmailViewer(db, request.headers);
  const input = parseListingInput(await readJson(request));
  const result = await submitRevision(db, viewer.email, id, input);
  await notifyAdminsOfSubmission(db, {
    listingId: id,
    listingName: input.name,
    businessEmail: viewer.email,
    kind: "edit",
  });
  return json({ ok: true, ...result });
});

/** Immediately soft-delete an owned listing and withdraw any pending revision. */
export const DELETE = idRoute(async (request: Request, id: string) => {
  const db = getDb();
  const viewer = await requireEmailViewer(db, request.headers);
  await deleteOwnListing(db, viewer.email, id);
  revalidatePublicDirectory(id);
  return json({ ok: true });
});
