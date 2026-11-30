/**
 * Environment configuration. Every value is read at call time so tests and
 * preview deployments can change it without a rebuild.
 */

export type Env = Record<string, string | undefined>;

/** Anything with a Headers-style get(): a Request's headers or Next's headers(). */
export type HeaderGetter = { get(name: string): string | null };

/** Base URL for links in emails. Never derived from the request's Host header. */
export function appBaseUrl(env: Env = process.env): string {
  const configured = env.APP_BASE_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  if (env.VERCEL_URL) return `https://${env.VERCEL_URL}`;
  if (env.NODE_ENV === "production") throw new Error("APP_BASE_URL is not set");
  return "http://localhost:3000";
}

function validHttpUrl(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/**
 * Base URL for metadata, canonical links and sitemaps. Falls back safely when
 * `APP_BASE_URL` is absent or malformed during build-time prerendering or runtime.
 */
export function safeAppBaseUrl(env: Env = process.env): string {
  const configured = validHttpUrl(env.APP_BASE_URL);
  if (configured) return configured;
  const vercelHost = env.VERCEL_URL?.trim();
  if (vercelHost) {
    const vercelUrl = validHttpUrl(vercelHost.startsWith("http") ? vercelHost : `https://${vercelHost}`);
    if (vercelUrl) return vercelUrl;
  }
  return "http://localhost:3000";
}

/**
 * Index the P&C production site by default. Keep other projects and previews
 * out of search. The production flag can pause indexing on the P&C domain.
 */
export function allowSearchIndexing(env: Env = process.env): boolean {
  if (!env.VERCEL_ENV) return env.ROBOTS_ALLOW_INDEX === "true";
  return env.VERCEL_ENV === "production"
    && validHttpUrl(env.APP_BASE_URL) === "https://greenwichpnc.org.au"
    && (env.ROBOTS_ALLOW_INDEX === undefined || env.ROBOTS_ALLOW_INDEX === "true");
}

export function analyticsMeasurementId(env: Env = process.env): string | undefined {
  const id = env.GOOGLE_ANALYTICS_ID?.trim();
  return env.VERCEL_ENV === "production" && id && /^G-[A-Z0-9]+$/.test(id) ? id : undefined;
}

export function isProduction(env: Env = process.env): boolean {
  return env.NODE_ENV === "production";
}

/**
 * Free-to-list mode (owner decision, 2026-11-27): listings are free for now
 * and publish automatically on admin approval. Set FREE_LISTINGS_MODE=false
 * to re-enable paid/manual entitlement mode.
 */
export function isFreeListingsMode(env: Env = process.env): boolean {
  return env.FREE_LISTINGS_MODE?.trim().toLowerCase() !== "false";
}
