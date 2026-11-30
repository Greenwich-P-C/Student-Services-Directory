import { requestNow } from "@/lib/clock";
import { getDb } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { json, idRoute } from "@/lib/http";
import { getPublicListing } from "@/lib/listings/public";

export const GET = idRoute(async (request: Request, id: string) => {
  const listing = await getPublicListing(getDb(), id, requestNow(request.headers));
  if (!listing) throw new AppError("not_found", "Listing not found.");
  return json({ listing });
});
