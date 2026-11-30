import type { MetadataRoute } from "next";
import { allowSearchIndexing, safeAppBaseUrl } from "@/lib/config";

export const dynamic = "force-dynamic";

/**
 * Allow crawling of public directory pages so crawlers can read `<meta name="robots">`
 * and `X-Robots-Tag: noindex, nofollow` in non-indexed mode (never pairing `Disallow: /`
 * with `noindex`). Only advertise `sitemap.xml` when indexing is enabled.
 */
export default function robots(): MetadataRoute.Robots {
  const indexable = allowSearchIndexing();
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/admin", "/business", "/auth", "/sign-in", "/api"],
    },
    ...(indexable ? { sitemap: `${safeAppBaseUrl()}/sitemap.xml` } : {}),
  };
}
