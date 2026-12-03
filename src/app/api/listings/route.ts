import { createHash } from "node:crypto";
import { z } from "zod";
import { requestNow, testHooksEnabled, TEST_NOW_HEADER } from "@/lib/clock";
import { isProduction } from "@/lib/config";
import { getDb } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { json, route } from "@/lib/http";
import type { BrowseFilters } from "@/lib/listings/browse-params";
import { countPublicListings, parseBrowseFilters, searchPublicListings, type ListingPage } from "@/lib/listings/public";

/** Largest page the public API returns, so one request can't pull an unbounded result set. */
const MAX_LISTINGS_PAGE = 100;
const MAX_OFFSET = 10_000;

const pageSchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_LISTINGS_PAGE).default(MAX_LISTINGS_PAGE),
  offset: z.coerce.number().int().min(0).max(MAX_OFFSET).default(0),
});

async function listingPage(filters: BrowseFilters, page: ListingPage, now: Date) {
  // One extra row tells us whether there is another page without a count query.
  const rows = await searchPublicListings(getDb(), filters, now, { ...page, limit: page.limit + 1 });
  return {
    listings: rows.slice(0, page.limit),
    ...page,
    // Never point past the largest offset the API accepts.
    hasMore: rows.length > page.limit && page.offset + page.limit <= MAX_OFFSET,
  };
}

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
  const hasClockOverride = testHooksEnabled() && (request.headers.has(TEST_NOW_HEADER) || process.env.E2E_TEST_NOW);
  // Read live data before validating the client's copy so an in-flight
  // request can never repopulate a shared cache after a withdrawal.
  const data = await listingPage(filters, page, now);
  if (url.search || hasClockOverride || !isProduction()) return json(data);
  const body = JSON.stringify(data);
  const hash = createHash("sha256").update(body).digest("base64url");
  const etag = `W/"${hash}"`;
  const headers = { etag, "cache-control": "private, no-cache" };
  const validators = request.headers.get("if-none-match")?.split(",") ?? [];
  if (validators.some((tag) => tag.trim() === "*" || tag.trim().replace(/^W\//, "") === `"${hash}"`)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(body, { headers: { ...headers, "content-type": "application/json; charset=utf-8" } });
});
