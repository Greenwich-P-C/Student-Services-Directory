import { requireEmailViewer } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db/pool";
import { notifyAdminsOfSubmission } from "@/lib/email/notifications";
import { json, readJson, route } from "@/lib/http";
import { createListing, listOwnListings, parseListingInput } from "@/lib/listings/editor";

/** The signed-in business's own listings. */
export const GET = route(async (request: Request) => {
  const db = getDb();
  const viewer = await requireEmailViewer(db, request.headers);
  return json({ listings: await listOwnListings(db, viewer.email) });
});

/** Create a listing. It stays hidden until an admin approves it. */
export const POST = route(async (request: Request) => {
  const db = getDb();
  const viewer = await requireEmailViewer(db, request.headers);
  const input = parseListingInput(await readJson(request));
  const created = await createListing(db, viewer.email, input);
  await notifyAdminsOfSubmission(db, {
    listingId: created.listingId,
    listingName: input.name,
    businessEmail: viewer.email,
    kind: "new",
  });
  return json({ ok: true, ...created }, { status: 201 });
});
