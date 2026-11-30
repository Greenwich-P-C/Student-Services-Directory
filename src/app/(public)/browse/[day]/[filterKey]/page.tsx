import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BrowseView } from "@/components/browse-view";
import { organisationName } from "@/components/chrome";
import { listCategories } from "@/lib/admin/categories";
import { loadSchoolCalendar } from "@/lib/calendar/store";
import { safeAppBaseUrl } from "@/lib/config";
import { getDb } from "@/lib/db/pool";
import { filterListings, readSelection, selectionToFilters } from "@/lib/listings/browse-params";
import { searchPublicListings } from "@/lib/listings/public";
import { MAX_ISR_CATEGORY_ID, SYDNEY_DATE_KEY_RE } from "@/lib/public-paths";
import { buildDirectoryJsonLd, directoryDescription, directoryTitle, robotsMetadata, serializeJsonLd, shareMetadata } from "@/lib/seo";

export const revalidate = 300;
export const dynamicParams = true;

/** Render on-demand at runtime (never during `next build` without DATABASE_URL), then cache via ISR. */
export function generateStaticParams(): { day: string; filterKey: string }[] {
  return [];
}

export function generateMetadata(): Metadata {
  const org = organisationName();
  const verification = process.env.GOOGLE_SITE_VERIFICATION?.trim();
  return {
    title: { absolute: directoryTitle },
    description: directoryDescription,
    alternates: { canonical: "/" },
    robots: robotsMetadata(),
    ...(verification ? { verification: { google: verification } } : {}),
    ...shareMetadata({
      title: "After-school & holiday activities in Greenwich",
      description: directoryDescription,
      url: "/",
      image: "/directory-share-v4.png",
      alt: `${org} Student services directory`,
      org,
    }),
  };
}

function parseFilterKey(rawFilterKey: string) {
  const decoded = decodeURIComponent(rawFilterKey);
  if (decoded === "all") return { selection: {}, valid: true };
  const sp = new URLSearchParams(decoded);
  const raw: Record<string, string | string[]> = {};
  for (const key of new Set(sp.keys())) {
    const values = sp.getAll(key);
    raw[key] = values.length > 1 ? values : values[0]!;
  }
  const { selection, error } = readSelection(raw);
  if (error || (selection.category !== undefined && selection.category > MAX_ISR_CATEGORY_ID)) {
    return { selection: {}, valid: false };
  }
  return { selection, valid: true };
}

export default async function CachedBrowsePage({
  params,
}: {
  params: Promise<{ day: string; filterKey: string }>;
}) {
  const { day, filterKey } = await params;
  if (!SYDNEY_DATE_KEY_RE.test(day)) notFound();

  const { selection, valid } = parseFilterKey(filterKey);
  if (!valid) notFound();

  const db = getDb();
  const now = new Date();
  const [categories, allListings, calendar] = await Promise.all([listCategories(db), searchPublicListings(db, {}, now), loadSchoolCalendar(db)]);
  const filtered = filterListings(allListings, selectionToFilters(selection));
  const jsonLd = buildDirectoryJsonLd(safeAppBaseUrl(), organisationName(), filtered);

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(jsonLd) }}
      />
      <BrowseView
        allListings={allListings}
        calendar={calendar}
        categories={categories}
        initialSelection={selection}
        todayIso={now.toISOString()}
        viewer={{ signedIn: false, canLike: false }}
        likedIds={[]}
      />
    </>
  );
}
