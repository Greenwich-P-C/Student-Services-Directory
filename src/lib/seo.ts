import type { Metadata } from "next";
import { allowSearchIndexing, type Env } from "@/lib/config";
import type { PublicListing } from "@/lib/listings/public";
import { safeReturnPath, STATIC_ARTWORK_VERSION } from "@/lib/public-paths";

export { safeReturnPath };

export const directoryName = "Greenwich Student Services Directory";
export const directoryTitle = "After-school activities & holiday programs in Greenwich";
export const directoryDescription =
  "Find local sports, music lessons, tutoring, clubs and school holiday programs for Greenwich Public School families. Run by the school’s P&C.";

export function shareMetadata({ title, description, url, image, alt, org }: {
  title: string;
  description: string;
  url: string;
  image: string;
  alt: string;
  org: string;
}): Pick<Metadata, "openGraph" | "twitter"> {
  return {
    openGraph: {
      type: "website",
      locale: "en_AU",
      siteName: org,
      title,
      description,
      url,
      images: [{ url: image, type: "image/png", width: 1200, height: 630, alt }],
    },
    twitter: { card: "summary_large_image", title, description, images: [{ url: image, alt }] },
  };
}

export function robotsMetadata(env: Env = process.env): Metadata["robots"] {
  if (allowSearchIndexing(env)) {
    return { index: true, follow: true, "max-image-preview": "large" };
  }
  return {
    index: false,
    follow: false,
    googleBot: { index: false, follow: false },
  };
}

/** Truncate share descriptions cleanly at a sentence or word boundary — never mid-word or mid-number. */
function truncateCleanly(text: string, max = 160): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  // Prefer a complete sentence ending in the second half of the budget.
  const sentenceEnd = Math.max(head.lastIndexOf(". "), head.lastIndexOf("! "), head.lastIndexOf("? "));
  if (sentenceEnd >= Math.floor(max * 0.55)) {
    return head.slice(0, sentenceEnd + 1);
  }
  const cut = text.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(" ");
  const base = (lastSpace > 40 ? cut.slice(0, lastSpace) : cut).replace(/[,;:\-–—\s]+$/, "");
  return `${base}…`;
}

/** Concise parent-friendly summary for `<meta name="description">` and Open Graph tags. */
export function buildListingDescription(listing: PublicListing): string {
  const bits = [listing.category.name, listing.area];
  if (listing.yearMin !== null && listing.yearMax !== null) bits.push(listing.labels.years);
  const prefix = bits.join(" · ");
  const body = listing.description.replace(/\s+/g, " ").trim();
  if (!body) return `${listing.name} (${prefix}) — listed in the Greenwich Public School P&C Student services directory.`;
  return truncateCleanly(`${prefix} — ${body}`, 160);
}

export function buildDirectoryJsonLd(baseUrl: string, orgName: string, listings: PublicListing[]) {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        name: directoryName,
        alternateName: `${orgName} Student Services`,
        url: `${baseUrl}/`,
        description: directoryDescription,
        inLanguage: "en-AU",
        publisher: { "@id": `${baseUrl}/#pc` },
      },
      {
        "@type": "Organization",
        "@id": `${baseUrl}/#pc`,
        name: orgName,
        url: `${baseUrl}/`,
        logo: `${baseUrl}/pc-logo.webp?v=${STATIC_ARTWORK_VERSION}`,
      },
      {
        "@type": "ItemList",
        name: "Student services directory listings",
        numberOfItems: listings.length,
        itemListElement: listings.map((listing, index) => ({
          "@type": "ListItem",
          position: index + 1,
          name: listing.name,
          url: `${baseUrl}/listings/${listing.id}`,
        })),
      },
    ],
  };
}

export function buildListingJsonLd(baseUrl: string, listing: PublicListing) {
  const data: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Service",
    name: listing.name,
    serviceType: listing.category.name,
    description: listing.description || buildListingDescription(listing),
    url: `${baseUrl}/listings/${listing.id}`,
    areaServed: {
      "@type": "Place",
      name: listing.area,
    },
    provider: {
      "@type": listing.notForProfit ? "NGO" : "LocalBusiness",
      name: listing.name,
      ...(listing.website ? { url: listing.website } : {}),
      ...(listing.contactPhone ? { telephone: listing.contactPhone } : {}),
      ...(listing.contactEmail ? { email: listing.contactEmail } : {}),
      ...(listing.abn ? { taxID: listing.abn } : {}),
    },
  };
  return data;
}

/**
 * Serialize JSON-LD safely for insertion inside a `<script type="application/ld+json">` element.
 * Escapes HTML-significant characters (`<`, `>`, `&`) and JS line separators so provider-editable
 * content can never break out of the script tag or inject HTML/script.
 */
export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}
