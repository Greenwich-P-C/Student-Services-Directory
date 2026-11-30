import { z } from "zod";
import { requestNow } from "@/lib/clock";
import { getDb } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { json, route } from "@/lib/http";
import { countPublicListings, parseBrowseFilters, searchPublicListings } from "@/lib/listings/public";

/** Public browse. Query: category, weekday, from, to, transport, yearLevel, period, countOnly. */
export const GET = route(async (request: Request) => {
  const url = new URL(request.url);
  let filters;
  try {
    filters = parseBrowseFilters(url.searchParams);
  } catch (error) {
    if (error instanceof z.ZodError) throw new AppError("bad_request", "Check the filters.", z.flattenError(error));
    throw error;
  }
  const now = requestNow(request.headers);
  if (url.searchParams.get("countOnly") === "1") {
    return json({ count: await countPublicListings(getDb(), filters, now) });
  }
  return json({ listings: await searchPublicListings(getDb(), filters, now) });
});
