import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BrowseView } from "@/components/browse-view";
import { organisationName } from "@/components/chrome";
import { listCategories } from "@/lib/admin/categories";
import { loadSchoolCalendar } from "@/lib/calendar/store";
import { safeAppBaseUrl } from "@/lib/config";
import { likedListingIds } from "@/lib/likes";
import {
  FILTER_FORM_BASELINE,
  filterListings,
  readSelection,
  SELECTION_KEYS,
  selectionHref,
  selectionToFilters,
} from "@/lib/listings/browse-params";
import { searchPublicListings } from "@/lib/listings/public";
import { requestContext } from "@/lib/page";
import { buildDirectoryJsonLd, directoryDescription, directoryTitle, robotsMetadata, serializeJsonLd, shareMetadata } from "@/lib/seo";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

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

export default async function BrowsePage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const { selection, error } = readSelection(params);
  const notice = typeof params.notice === "string" ? params.notice : undefined;

  // Canonicalise native GET submissions and old links with both a holiday period and a weekday.
  if (!error) {
    const hasEmptyFilterParam = SELECTION_KEYS.some((key) => {
      const raw = params[key];
      return raw === "" || (Array.isArray(raw) && raw.some((v) => v === ""));
    });
    if (hasEmptyFilterParam || params[FILTER_FORM_BASELINE] !== undefined || (selection.period === "holidays" && params.day !== undefined)) {
      const clean = selectionHref(selection);
      if (notice) {
        const sep = clean.includes("?") ? "&" : "?";
        redirect(`${clean}${sep}notice=${encodeURIComponent(notice)}`);
      }
      redirect(clean);
    }
  }

  const { db, now, viewer } = await requestContext();
  const [categories, allListings, calendar] = await Promise.all([listCategories(db), searchPublicListings(db, {}, now), loadSchoolCalendar(db)]);
  const filters = selectionToFilters(selection);
  const filtered = filterListings(allListings, filters);
  const liked = viewer ? await likedListingIds(db, viewer.phoneHash, allListings.map((l) => l.id)) : new Set<string>();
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
        initialError={error}
        initialNotice={notice}
        todayIso={now.toISOString()}
        viewer={{
          signedIn: Boolean(viewer),
          canLike: Boolean(viewer?.isApprovedParent),
          unrecognisedParent: Boolean(viewer?.phoneHash && !viewer.isApprovedParent),
        }}
        likedIds={[...liked]}
      />
    </>
  );
}
