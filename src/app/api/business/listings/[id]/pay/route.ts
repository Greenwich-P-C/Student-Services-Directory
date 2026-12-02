import { requireEmailViewer } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { json, idRoute } from "@/lib/http";
import { payUrlForOwnListing } from "@/lib/listings/pay";

/** GET ?tier=standard|premium -> { url } for that tier's Stripe Payment Link. */
export const GET = idRoute(async (request: Request, id: string) => {
  const db = getDb();
  const viewer = await requireEmailViewer(db, request.headers);
  const tier = new URL(request.url).searchParams.get("tier");
  if (tier !== "standard" && tier !== "premium") throw new AppError("bad_request", "Choose standard or premium.");
  return json({ url: await payUrlForOwnListing(db, viewer.email, id, tier) });
});
