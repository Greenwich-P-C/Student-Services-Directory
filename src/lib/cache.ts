import { revalidatePath } from "next/cache";
import { sydneyDateKey } from "@/lib/public-paths";

/**
 * Shared CDN caching headers compatible with both Vercel's Edge Network and
 * Cloudflare CDN (RFC 9213 `CDN-Cache-Control`).
 *
 * Public ISR HTML pages intentionally omit a manual `CDN-Cache-Control`
 * override so Next.js's built-in ISR cache tags (`revalidatePath`) remain the
 * single source of truth for Vercel Edge caching and immediate withdrawal purge.
 */
export const PUBLIC_STATIC_CDN_CACHE = "public, max-age=300, stale-while-revalidate=3600";
export const PUBLIC_REVALIDATE_ONLY_CACHE = "public, max-age=0, must-revalidate";
export const PRIVATE_NO_STORE = "private, no-cache, no-store, max-age=0, must-revalidate";

/**
 * Purge Next.js ISR and edge caches after any mutation that affects public
 * listings, categories, likes or school-year boundaries. Safe to call in tests
 * outside a Next.js request context.
 */
export function revalidatePublicDirectory(listingId?: string): void {
  const today = sydneyDateKey();
  const normalizedId = listingId?.toLowerCase();
  try {
    revalidatePath("/");
    revalidatePath(`/browse/${today}/all`);
    // Next.js derives pattern tags from the page definition path, which includes
    // route-group segments (`/(public)/...`). Pass the exact group-qualified
    // pattern so warmed filtered browse ISR pages purge immediately.
    revalidatePath("/(public)/browse/[day]/[filterKey]", "page");
    revalidatePath("/sitemap.xml");
    if (normalizedId) {
      revalidatePath(`/listings/${normalizedId}`);
    } else {
      revalidatePath("/(dynamic)/listings/[id]", "page");
    }
  } catch {
    // Outside a Next.js server request context (e.g. Vitest unit tests).
  }
}
