import type pg from "pg";
import type { Queryable } from "@/lib/db/pool";
import { appBaseUrl, isProduction, type Env, type HeaderGetter } from "@/lib/config";
import { safeNextPath } from "@/lib/public-paths";
import { LEGACY_AUTH_COOKIE_NAMES, pendingWhatsAppCookieName, sessionCookieName } from "./cookies";
import { configuredSender, deliveryOutcome, type MagicLinkSender } from "./senders";
import {
  consumeMagicLinkToken,
  createSession,
  issueMagicLinkToken,
  SESSION_TTL_MS,
  withdrawMagicLinkToken,
} from "./tokens";
export { safeNextPath };

export function magicLinkUrl(token: string, next: string, env: Env = process.env): string {
  const url = new URL("/auth/verify", appBaseUrl(env));
  url.searchParams.set("token", token);
  if (next !== "/") url.searchParams.set("next", next);
  return url.toString();
}

export interface RequestSignInInput {
  email: string;
  next?: unknown;
  env?: Env;
  now?: Date;
  /** The client's IP address from `requesterAddress`, for the per-connection limit. */
  requester?: string | null;
  /** Test hook. */
  sender?: MagicLinkSender;
}

/**
 * The client's IP address, only where the platform sets it: Vercel overwrites
 * these headers at its edge. Elsewhere (local dev, e2e) a client could forge
 * them, so there is no per-connection limit and the other limits still apply.
 */
export function requesterAddress(headers: HeaderGetter, env: Env = process.env): string | null {
  if (!env.VERCEL) return null;
  const raw = headers.get("x-vercel-forwarded-for") ?? headers.get("x-forwarded-for");
  const first = raw?.split(",")[0]?.trim();
  return first && first.length <= 64 ? first : null;
}

/**
 * Issue a magic link for any valid email and hand it to the sender. The
 * response is the same whether or not the email is known, so nobody can probe
 * which emails are parents, businesses or admins. A link that certainly wasn't
 * sent is withdrawn, so it neither works nor uses up any limit. After a
 * timeout the provider may have sent it, so it stays valid and counted.
 */
export async function requestSignIn(db: pg.Pool, input: RequestSignInInput): Promise<void> {
  const env = input.env ?? process.env;
  const now = input.now ?? new Date();
  const sender = input.sender ?? configuredSender(env);
  const issued = await issueMagicLinkToken(db, input.email, now, { requester: input.requester });
  try {
    const url = magicLinkUrl(issued.token, safeNextPath(input.next), env);
    await sender.send({ to: issued.email, url, expiresAt: issued.expiresAt });
  } catch (error) {
    if (deliveryOutcome(error) !== "unknown") {
      await withdrawMagicLinkToken(db, issued.token).catch((cleanup) => {
        console.error("[auth] could not withdraw an undelivered sign-in link:", cleanup);
      });
    }
    throw error;
  }
}

export interface CompletedSignIn {
  email: string;
  sessionSecret: string;
  expiresAt: Date;
}

/** Consume a magic-link token and open a session. Null if the link is no good. */
export async function completeSignIn(
  db: Queryable,
  token: string,
  now: Date = new Date(),
): Promise<CompletedSignIn | null> {
  const email = await consumeMagicLinkToken(db, token, now);
  if (!email) return null;
  const session = await createSession(db, email, now);
  return { email, sessionSecret: session.secret, expiresAt: session.expiresAt };
}

function authCookieHeader(name: string, value: string, maxAge: number, env: Env): string {
  const parts = [
    `${name}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ];
  if (isProduction(env)) parts.push("Secure");
  return parts.join("; ");
}

export function sessionCookieHeaders(secret: string | null, env: Env = process.env): Headers {
  const maxAge = secret === null ? 0 : SESSION_TTL_MS / 1000;
  const headers = new Headers({ "set-cookie": authCookieHeader(sessionCookieName(env), secret ?? "", maxAge, env) });
  // Retire the old cookies so rolling back cannot restore a signed-out browser.
  if (isProduction(env)) {
    for (const name of LEGACY_AUTH_COOKIE_NAMES) {
      headers.append("set-cookie", authCookieHeader(name, "", 0, env));
    }
  }
  return headers;
}

export function clearPendingWhatsAppCookieHeader(env: Env = process.env): string {
  return authCookieHeader(pendingWhatsAppCookieName(env), "", 0, env);
}

export function readCookie(headers: HeaderGetter, name: string): string | undefined {
  const header = headers.get("cookie");
  if (!header) return undefined;
  for (const pair of header.split(";")) {
    const index = pair.indexOf("=");
    if (index === -1) continue;
    if (pair.slice(0, index).trim() === name) return pair.slice(index + 1).trim();
  }
  return undefined;
}
