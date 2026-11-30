import { z } from "zod";
import { requestNow } from "@/lib/clock";
import { getDb } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { json, route } from "@/lib/http";
import { countPublicListings, parseBrowseFilters, searchPublicListings } from "@/lib/listings/public";

/** Largest page the public API returns, so one request can't pull an unbounded result set. */
const MAX_LISTINGS_PAGE = 100;
const MAX_OFFSET = 10_000;

const pageSchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_LISTINGS_PAGE).default(MAX_LISTINGS_PAGE),
  offset: z.coerce.number().int().min(0).max(MAX_OFFSET).default(0),
});

/**
 * Public browse. Query: category, weekday, from, to, transport, yearLevel,
 * period, countOnly, limit (1-100, default 100), offset. `hasMore` says
 * whether another page follows.
 */
export const GET = route(async (request: Request) => {
  const url = new URL(request.url);
  let filters;
  let page;
  try {
    filters = parseBrowseFilters(url.searchParams);
    page = pageSchema.parse({
      limit: url.searchParams.get("limit") || undefined,
      offset: url.searchParams.get("offset") || undefined,
    });
  } catch (error) {
    if (error instanceof z.ZodError) throw new AppError("bad_request", "Check the filters.", z.flattenError(error));
    throw error;
  }
  const now = requestNow(request.headers);
  if (url.searchParams.get("countOnly") === "1") {
    return json({ count: await countPublicListings(getDb(), filters, now) });
  }
  // One extra row tells us whether there is another page without a count query.
  const rows = await searchPublicListings(getDb(), filters, now, { limit: page.limit + 1, offset: page.offset });
  return json({
    listings: rows.slice(0, page.limit),
    limit: page.limit,
    offset: page.offset,
    // Never point past the largest offset the API accepts.
    hasMore: rows.length > page.limit && page.offset + page.limit <= MAX_OFFSET,
  });
});
