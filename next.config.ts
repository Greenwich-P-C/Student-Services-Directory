import type { NextConfig } from "next";

const STATIC_ASSET_HEADERS = [
  {
    key: "Cache-Control",
    value: "public, max-age=31536000, s-maxage=31536000, stale-while-revalidate=86400",
  },
  {
    key: "CDN-Cache-Control",
    value: "public, max-age=31536000, stale-while-revalidate=86400",
  },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  serverExternalPackages: ["pg"],
  // Stop `next dev` rewriting AGENTS.md; the repo's agent guide is owner-written.
  agentRules: false,
  // Emit async metadata into <head> for all user agents (including Lighthouse and crawlers),
  // never streaming <meta name="description"> into <body>.
  htmlLimitedBots: /.*/,
  async headers() {
    return [
      { source: "/pc-logo.webp", headers: STATIC_ASSET_HEADERS },
      { source: "/pc-logo-96.webp", headers: STATIC_ASSET_HEADERS },
      { source: "/directory-share-v4.png", headers: STATIC_ASSET_HEADERS },
      { source: "/listing-artwork/:path*", headers: STATIC_ASSET_HEADERS },
      { source: "/listing-logos/:path*", headers: STATIC_ASSET_HEADERS },
      // The sign-in link's URL carries its token, so only the origin may go
      // out as a referrer. Not "no-referrer": that sends `Origin: null` on the
      // form post, and Next refuses the server action.
      { source: "/auth/verify", headers: [{ key: "Referrer-Policy", value: "strict-origin" }] },
    ];
  },
  async redirects() {
    return [
      { source: "/opengraph-image.png", destination: "/directory-share-v4.png", permanent: true },
      { source: "/directory-share-v2.png", destination: "/directory-share-v4.png", permanent: true },
      { source: "/directory-share-v3.png", destination: "/directory-share-v4.png", permanent: true },
    ];
  },
  experimental: {
    // Inline the small (~9 KB) global stylesheet into <head> to remove render-blocking CSS round-trips.
    inlineCss: true,
    // The allowlist CSV can be up to 2 MB (ALLOWLIST_CSV_MAX_BYTES).
    serverActions: { bodySizeLimit: "3mb" },
  },
};

export default nextConfig;
