import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { requestNow } from "@/lib/clock";
import { safeAppBaseUrl } from "@/lib/config";
import { getDb } from "@/lib/db/pool";
import { searchPublicListings } from "@/lib/listings/public";

export const dynamic = "force-dynamic";

/**
 * Dynamic sitemap listing `/` and ONLY currently visible public listings
 * (approved live revision + active current Sydney-year entitlement).
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const baseUrl = safeAppBaseUrl();
  const now = requestNow(await headers());
  const listings = await searchPublicListings(getDb(), {}, now);

  return [
    { url: `${baseUrl}/` },
    ...listings.map((listing) => ({ url: `${baseUrl}/listings/${listing.id}` })),
  ];
}
