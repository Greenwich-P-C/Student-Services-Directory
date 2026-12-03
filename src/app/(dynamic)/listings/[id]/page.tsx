import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { organisationName } from "@/components/chrome";
import { ListingCard } from "@/components/listing-card";
import { safeAppBaseUrl } from "@/lib/config";
import { likedListingIds } from "@/lib/likes";
import { getPublicListing } from "@/lib/listings/public";
import { requestContext } from "@/lib/page";
import { buildListingDescription, buildListingJsonLd, robotsMetadata, safeReturnPath, serializeJsonLd, shareMetadata } from "@/lib/seo";

const loadLiveListing = cache(async (id: string) => {
  const ctx = await requestContext();
  const listing = await getPublicListing(ctx.db, id, ctx.now);
  return { ...ctx, listing };
});

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const { listing } = await loadLiveListing(id);
  if (!listing) {
    return {
      title: "Listing not found",
      robots: { index: false, follow: false },
    };
  }
  const description = buildListingDescription(listing);
  const canonical = `/listings/${listing.id}`;
  const org = organisationName();

  return {
    title: { absolute: `${listing.name} | ${listing.area}` },
    description,
    alternates: { canonical },
    robots: robotsMetadata(),
    ...shareMetadata({
      title: listing.name,
      description,
      url: canonical,
      image: `${canonical}/opengraph-image?v=4`,
      alt: `${listing.name} in the ${org} directory`,
      org,
    }),
  };
}

export default async function LiveListingPage({ params, searchParams }: Props) {
  const { id } = await params;
  const query = await searchParams;
  const { db, now, viewer, listing } = await loadLiveListing(id);
  if (!listing) notFound();
  const liked = viewer ? (await likedListingIds(db, viewer.phoneHash, [listing.id])).has(listing.id) : false;
  const returnHref = safeReturnPath(typeof query.from === "string" ? query.from : undefined);
  const hasFilters = returnHref !== "/";
  const jsonLd = buildListingJsonLd(safeAppBaseUrl(), listing);

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(jsonLd) }}
      />
      <div className="page page-narrow" data-analytics-public-listing>
        <p className="back-nav">
          <Link className="back-link" href={returnHref}>
            {hasFilters ? "← Back to filtered listings" : "← All listings"}
          </Link>
        </p>
        {viewer?.phoneHash && !viewer.isApprovedParent ? (
          <p className="flash flash-info" role="status">
            Your WhatsApp number isn&rsquo;t recognised as a current parent on the P&amp;C&rsquo;s list, so you
            can&rsquo;t like listings. Changed your number?{" "}
            <a href="https://greenwich-p.schools.nsw.gov.au/p-c">Ask the P&amp;C to update it</a>.
          </p>
        ) : (
          query.notice === "not-on-list" && (
            <p className="flash flash-info" role="status">
              Only parents on the P&amp;C&rsquo;s parent list can like listings, after signing in with WhatsApp from the
              number the P&amp;C has for you.
            </p>
          )
        )}
        <ListingCard
          listing={listing}
          filters={{}}
          today={now}
          back={hasFilters ? `/listings/${listing.id}?from=${encodeURIComponent(returnHref)}` : `/listings/${listing.id}`}
          headingLevel={1}
          detailed
          priority
          like={{ signedIn: !!viewer, canLike: !!viewer?.isApprovedParent, liked }}
        />
      </div>
    </>
  );
}
