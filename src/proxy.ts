import { createHmac } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { sessionCookieName } from "@/lib/auth/cookies";
import { PUBLIC_REVALIDATE_ONLY_CACHE, PUBLIC_STATIC_CDN_CACHE } from "@/lib/cache";
import { testHooksEnabled } from "@/lib/clock";
import { allowSearchIndexing } from "@/lib/config";
import { emailHashKey } from "@/lib/email-hash";
import { FILTER_FORM_BASELINE, readSelection, SELECTION_KEYS, selectionHref } from "@/lib/listings/browse-params";
import {
  MAX_ISR_CATEGORY_ID,
  publishedListingId,
  SYDNEY_DATE_KEY_RE,
  sydneyDateKey,
} from "@/lib/public-paths";

const INTERNAL_REWRITE_HEADER = "x-ssd-internal-rewrite";

/**
 * Deterministic across serverless instances of the same deployment while not
 * computable without the server's secret, so direct requests to internal
 * rewrite routes 404. Keyed with EMAIL_HASH_KEY (required in production; see
 * instrumentation.ts) and bound to the deployment.
 */
function internalRewriteToken(): string {
  return createHmac("sha256", emailHashKey())
    .update(`ssd-internal-rewrite:${process.env.VERCEL_DEPLOYMENT_ID ?? "local"}`)
    .digest("hex");
}

function browseFilterKey(searchParams: URLSearchParams): string | null {
  if (searchParams.has("notice") || searchParams.has(FILTER_FORM_BASELINE)) return null;
  if (searchParams.get("period") === "holidays" && searchParams.has("day")) return null;
  const raw: Record<string, string | string[]> = {};
  for (const key of SELECTION_KEYS) {
    const values = searchParams.getAll(key);
    if (values.length === 0) continue;
    // Empty GET form values (e.g. `?category=&day=thu`) go to the dynamic route to redirect cleanly.
    if (values.some((v) => v === "")) return null;
    raw[key] = values.length > 1 ? values : values[0]!;
  }
  const { selection, error } = readSelection(raw);
  if (error) return null;
  // Keep arbitrary/retired 32-bit category IDs on the dynamic route so crawlers
  // cannot create unbounded full-directory ISR cache entries.
  if (selection.category !== undefined && selection.category > MAX_ISR_CATEGORY_ID) return null;
  const href = selectionHref(selection);
  return href.startsWith("/?") ? href.slice(2) : "all";
}

function isInternalBrowsePath(pathname: string): boolean {
  const parts = pathname.split("/");
  // /browse/<YYYY-MM-DD>/<filterKey>
  return parts.length === 4 && parts[1] === "browse" && SYDNEY_DATE_KEY_RE.test(parts[2]!) && parts[3]!.length > 0;
}

/**
 * Route anonymous public browse traffic to Sydney-date-keyed ISR pages (purged
 * immediately via `revalidatePath` on mutations and rolling over at 00:00
 * Australia/Sydney on Term 1 Day 1 and camp-date midnights), while keeping
 * listing detail pages, signed-in requests, E2E clock overrides, error/empty-param
 * redirects, out-of-range category IDs and account pages dynamic and non-cacheable
 * so withdrawn listings immediately 404 even on same-tab client navigations.
 */
export function proxy(request: NextRequest) {
  const { pathname, searchParams } = request.nextUrl;
  const token = internalRewriteToken();
  const isInternalRewrite = request.headers.get(INTERNAL_REWRITE_HEADER) === token;

  // Internal rewrite targets must never be directly reachable from outside.
  if (pathname === "/browse" || pathname.startsWith("/browse/")) {
    if (!isInternalRewrite) {
      return new NextResponse("Not Found", {
        status: 404,
        headers: {
          "X-Robots-Tag": "noindex, nofollow",
          "CDN-Cache-Control": "private, no-store",
        },
      });
    }
    const response = NextResponse.next();
    const isPublicInternal = isInternalBrowsePath(pathname);
    if (!isPublicInternal) {
      response.headers.set("CDN-Cache-Control", "private, no-store");
    }
    if (!allowSearchIndexing() || !isPublicInternal) {
      response.headers.set("X-Robots-Tag", "noindex, nofollow");
    }
    return response;
  }

  const hasSession = request.cookies.has(sessionCookieName());
  const hasTestClock = testHooksEnabled() && request.headers.has("x-test-now");
  const isPersonalized = hasSession || hasTestClock;

  const imageSuffix = "/opengraph-image";
  const isPublicListing = Boolean(publishedListingId(pathname));
  const isPublicImage =
    pathname === "/directory-share-v4.png" ||
    (pathname.endsWith(imageSuffix) && Boolean(publishedListingId(pathname.slice(0, -imageSuffix.length))));
  const isCrawlMeta = pathname === "/sitemap.xml" || pathname === "/robots.txt";

  let response: NextResponse;
  let cdnCacheControl: string | null = "private, no-store";

  if (pathname === "/") {
    const filterKey = !isPersonalized ? browseFilterKey(searchParams) : null;
    if (filterKey !== null) {
      const target = request.nextUrl.clone();
      target.pathname = `/browse/${sydneyDateKey()}/${encodeURIComponent(filterKey)}`;
      const rsc = searchParams.get("_rsc");
      target.search = rsc ? `?_rsc=${encodeURIComponent(rsc)}` : "";
      const requestHeaders = new Headers(request.headers);
      requestHeaders.set(INTERNAL_REWRITE_HEADER, token);
      response = NextResponse.rewrite(target, { request: { headers: requestHeaders } });
      // Omit manual `CDN-Cache-Control` so Next.js ISR tags control Vercel Edge
      // caching and `revalidatePath` purges withdrawals immediately.
      cdnCacheControl = null;
    } else {
      response = NextResponse.next();
    }
  } else {
    response = NextResponse.next();
    if (!hasTestClock) {
      if (pathname === "/directory-share-v4.png" || pathname === "/robots.txt") {
        cdnCacheControl = PUBLIC_STATIC_CDN_CACHE;
      } else if (pathname === "/sitemap.xml") {
        cdnCacheControl = PUBLIC_REVALIDATE_ONLY_CACHE;
      }
    }
  }

  if (cdnCacheControl !== null) {
    response.headers.set("CDN-Cache-Control", cdnCacheControl);
  }

  if (!allowSearchIndexing() || (pathname !== "/" && !isPublicListing && !isPublicImage && !isCrawlMeta)) {
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
  }

  return response;
}

export const config = {
  // Match pages, share images, sitemap and robots. Skip framework internals, API and other static files.
  matcher: ["/((?!_next/|api/|.+\\.\\w+$).*)", "/directory-share-v4.png", "/sitemap.xml", "/robots.txt"],
};
