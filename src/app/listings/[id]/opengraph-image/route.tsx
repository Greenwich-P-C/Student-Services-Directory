import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";
import sharp from "sharp";
import { organisationName } from "@/components/chrome";
import { PUBLIC_REVALIDATE_ONLY_CACHE } from "@/lib/cache";
import { FEATURED_LABEL } from "@/lib/copy";
import { periodLabel, sessionWhen } from "@/lib/listings/browse-params";
import { getLogo } from "@/lib/listings/logos";
import { getMedia } from "@/lib/listings/media";
import { getPublicListing, type PublicListing } from "@/lib/listings/public";
import { requestContext } from "@/lib/page";

export const runtime = "nodejs";
const size = { width: 1200, height: 630 };

/** Cap decoded pixels (4 MP, e.g. 2000×2000) to prevent image decompression bombs on metered hosts. */
const MAX_DECODE_PIXELS = 4_000_000;
const BANNER_STRIP_WIDTH = 1112;
const BANNER_STRIP_HEIGHT = 216;

let cachedCrestDataUrl: string | null = null;

async function getCrestDataUrl(): Promise<string> {
  if (cachedCrestDataUrl) return cachedCrestDataUrl;
  const buf = await readFile(path.join(process.cwd(), "src/app/apple-icon.png"));
  cachedCrestDataUrl = `data:image/png;base64,${buf.toString("base64")}`;
  return cachedCrestDataUrl;
}

async function toLogoPngDataUrl(input: Buffer, width: number, height: number): Promise<string> {
  const png = await sharp(input, { limitInputPixels: MAX_DECODE_PIXELS, sequentialRead: true })
    .resize(width, height, {
      fit: "contain",
      background: { r: 255, g: 255, b: 255, alpha: 1 },
    })
    .png()
    .toBuffer();
  return `data:image/png;base64,${png.toString("base64")}`;
}

/**
 * Fit the whole 960×300 banner (3.2:1) inside the 1112×216 strip without
 * cropping, then pad the sides with a colour sampled from the banner.
 */
async function getBannerDataUrl(
  db: Parameters<typeof getMedia>[0],
  listing: PublicListing,
  now: Date,
): Promise<string | null> {
  try {
    let buf: Buffer | null = null;
    if (listing.bannerMediaId) {
      const uploaded = await getMedia(db, listing.bannerMediaId, null, now);
      if (uploaded) buf = Buffer.from(uploaded.bytes);
    } else if (listing.sampleArtwork?.banner) {
      buf = await readFile(path.join(process.cwd(), "public/listing-artwork", `${listing.sampleArtwork.banner}.webp`));
    }
    if (!buf) return null;
    const opts = { limitInputPixels: MAX_DECODE_PIXELS, sequentialRead: true } as const;
    const { data } = await sharp(buf, opts)
      .resize(1, 1, { fit: "cover", position: "left" })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const png = await sharp(buf, opts)
      .resize(BANNER_STRIP_WIDTH, BANNER_STRIP_HEIGHT, {
        fit: "contain",
        background: { r: data[0] ?? 255, g: data[1] ?? 255, b: data[2] ?? 255, alpha: 1 },
      })
      .png()
      .toBuffer();
    return `data:image/png;base64,${png.toString("base64")}`;
  } catch {
    return null;
  }
}

async function getProviderLogoDataUrl(
  db: Parameters<typeof getLogo>[0],
  listing: PublicListing,
  now: Date,
): Promise<string | null> {
  try {
    if (listing.logoMediaId) {
      const uploaded = await getMedia(db, listing.logoMediaId, null, now);
      if (uploaded) {
        return await toLogoPngDataUrl(Buffer.from(uploaded.bytes), 72, 72);
      }
    }
    if (listing.logoId) {
      const uploaded = await getLogo(db, listing.logoId, null, now);
      if (uploaded) {
        return await toLogoPngDataUrl(Buffer.from(uploaded.bytes), 72, 72);
      }
    }
    if (listing.sampleArtwork?.logo) {
      const buf = await readFile(path.join(process.cwd(), "public/listing-logos", listing.sampleArtwork.logo));
      return await toLogoPngDataUrl(buf, 72, 72);
    }
  } catch {
    // Fall back gracefully if a logo cannot be decoded or exceeds decode pixel bounds.
  }
  return null;
}

function cleanBodyCopy(listing: PublicListing): string {
  const raw = listing.description.replace(/\s+/g, " ").trim();
  if (!raw) return `Listed in ${listing.category.name} for Greenwich Public School families.`;
  if (raw.length <= 155) return raw;
  const head = raw.slice(0, 155);
  const sentenceEnd = Math.max(head.lastIndexOf(". "), head.lastIndexOf("! "), head.lastIndexOf("? "));
  if (sentenceEnd >= 80) return head.slice(0, sentenceEnd + 1);
  const cut = raw.slice(0, 154);
  const lastSpace = cut.lastIndexOf(" ");
  const base = (lastSpace > 40 ? cut.slice(0, lastSpace) : cut).replace(/[,;:\-–—\s]+$/, "");
  return `${base}…`;
}

function sessionSummary(listing: PublicListing): string | null {
  const first = listing.sessions[0];
  if (!first) return listing.byAppointment ? "By appointment" : null;
  const parts: string[] = [];
  const when = sessionWhen(listing, first, { omitMissing: true });
  if (when) parts.push(when);
  if (first.period) parts.push(periodLabel(first.period));
  if (first.transport === "walking_bus") parts.push("Walking bus");
  else if (first.transport === "pickup") parts.push("School pickup");
  return parts.length > 0 ? parts.join(" · ") : null;
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const { db, now } = await requestContext();
  const listing = await getPublicListing(db, id, now);
  if (!listing) return new Response("Not Found", { status: 404 });

  const [crestSrc, bannerSrc, logoSrc] = await Promise.all([
    getCrestDataUrl(),
    getBannerDataUrl(db, listing, now),
    getProviderLogoDataUrl(db, listing, now),
  ]);

  const org = organisationName();
  const bodyCopy = cleanBodyCopy(listing);
  const schedule = sessionSummary(listing);
  const metaBits = [
    listing.area,
    listing.yearMin !== null && listing.yearMax !== null ? listing.labels.years : null,
  ].filter(Boolean);

  return new ImageResponse(
    (
      <div
        style={{
          width: "1200px",
          height: "630px",
          display: "flex",
          flexDirection: "column",
          backgroundColor: "#f6f8fc",
          fontFamily: "sans-serif",
          color: "#142038",
        }}
      >
        {/* Royal blue P&C header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            backgroundColor: "#16448c",
            color: "#ffffff",
            padding: "14px 44px",
            borderBottom: "5px solid #c88a1e",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
            <img
              src={crestSrc}
              alt=""
              width={48}
              height={48}
              style={{ borderRadius: "9px", backgroundColor: "#ffffff" }}
            />
            <div style={{ display: "flex", flexDirection: "column", gap: "1px" }}>
              <div style={{ display: "flex", fontSize: "15px", fontWeight: 700, letterSpacing: "0.04em", color: "#f4d38a" }}>
                {org.toUpperCase()}
              </div>
              <div style={{ display: "flex", fontSize: "24px", fontWeight: 700, color: "#ffffff" }}>
                Student services directory
              </div>
            </div>
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              padding: "7px 16px",
              borderRadius: "999px",
              backgroundColor: "rgba(255,255,255,0.14)",
              border: "1.5px solid rgba(255,255,255,0.32)",
              fontSize: "18px",
              fontWeight: 600,
              color: "#ffffff",
            }}
          >
            {listing.category.name}
          </div>
        </div>

        {/* Main content card with full-width uncropped panoramic editorial banner */}
        <div
          style={{
            display: "flex",
            flex: 1,
            padding: "18px 44px 14px",
            flexDirection: "column",
            justifyContent: "space-between",
          }}
        >
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              backgroundColor: "#ffffff",
              border: "2px solid #cbd7ea",
              borderTop: listing.featured ? "7px solid #c88a1e" : "7px solid #16448c",
              borderRadius: "18px",
              overflow: "hidden",
              flex: 1,
            }}
          >
            {bannerSrc && (
              <div
                style={{
                  display: "flex",
                  width: "100%",
                  height: `${BANNER_STRIP_HEIGHT}px`,
                  borderBottom: "1.5px solid #dbe4f2",
                  flexShrink: 0,
                }}
              >
                <img
                  src={bannerSrc}
                  alt=""
                  width={BANNER_STRIP_WIDTH}
                  height={BANNER_STRIP_HEIGHT}
                  style={{ width: "100%", height: "100%", objectFit: "contain" }}
                />
              </div>
            )}

            <div
              style={{
                display: "flex",
                flex: 1,
                flexDirection: "column",
                justifyContent: "space-between",
                padding: "16px 26px",
                gap: "8px",
              }}
            >
              <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
                  {logoSrc && (
                    <div
                      style={{
                        display: "flex",
                        width: "60px",
                        height: "60px",
                        borderRadius: "12px",
                        border: "1.5px solid #d7e1f0",
                        backgroundColor: listing.sampleArtwork?.logoBg ?? "#ffffff",
                        alignItems: "center",
                        justifyContent: "center",
                        overflow: "hidden",
                        flexShrink: 0,
                      }}
                    >
                      <img src={logoSrc} alt="" width={54} height={54} style={{ objectFit: "contain" }} />
                    </div>
                  )}
                  <div style={{ display: "flex", flexDirection: "column", gap: "4px", flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                      {listing.featured && (
                        <div
                          style={{
                            display: "flex",
                            padding: "3px 11px",
                            borderRadius: "999px",
                            backgroundColor: "#fef5e0",
                            border: "1.5px solid #c98a1a",
                            color: "#7c4a00",
                            fontSize: "15px",
                            fontWeight: 700,
                          }}
                        >
                          {FEATURED_LABEL}
                        </div>
                      )}
                      {listing.notForProfit && (
                        <div
                          style={{
                            display: "flex",
                            padding: "3px 11px",
                            borderRadius: "999px",
                            backgroundColor: "#e4f3ee",
                            border: "1.5px solid #7fbda9",
                            color: "#165e4c",
                            fontSize: "15px",
                            fontWeight: 700,
                          }}
                        >
                          Not-for-profit
                        </div>
                      )}
                      {metaBits.length > 0 && (
                        <div style={{ display: "flex", fontSize: "17px", color: "#4c5b75", fontWeight: 600 }}>
                          {metaBits.join(" · ")}
                        </div>
                      )}
                    </div>
                    <div
                      style={{
                        display: "flex",
                        fontSize: listing.name.length > 42 ? "28px" : "34px",
                        fontWeight: 700,
                        lineHeight: 1.12,
                        color: "#142038",
                      }}
                    >
                      {listing.name}
                    </div>
                  </div>
                </div>

                <div
                  style={{
                    display: "flex",
                    fontSize: "19px",
                    lineHeight: 1.35,
                    color: "#2b3850",
                  }}
                >
                  {bodyCopy}
                </div>
              </div>

              {schedule && (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    padding: "8px 14px",
                    borderRadius: "10px",
                    backgroundColor: "#edf3fc",
                    border: "1px solid #cbdcf5",
                    color: "#16448c",
                    fontSize: "17px",
                    fontWeight: 700,
                  }}
                >
                  {schedule}
                </div>
              )}
            </div>
          </div>

          {/* Non-endorsement footer */}
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              paddingTop: "10px",
              fontSize: "17px",
              color: "#4c5b75",
            }}
          >
            <div style={{ display: "flex" }}>
              Independent local listings · Not endorsed or verified by the P&amp;C or school
            </div>
            <div style={{ display: "flex", fontWeight: 700, color: "#16448c" }}>
              Filter by day, time &amp; walking bus
            </div>
          </div>
        </div>
      </div>
    ),
    {
      ...size,
      // Revalidate on every fetch so deleted or expired listings immediately stop serving their OG card.
      headers: {
        "cache-control": PUBLIC_REVALIDATE_ONLY_CACHE,
        "cdn-cache-control": PUBLIC_REVALIDATE_ONLY_CACHE,
      },
    },
  );
}
