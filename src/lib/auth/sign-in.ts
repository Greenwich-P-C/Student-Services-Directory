import type pg from "pg";
import type { Queryable } from "@/lib/db/pool";
import { appBaseUrl, isProduction, type Env, type HeaderGetter } from "@/lib/config";
import { safeNextPath, SESSION_COOKIE } from "@/lib/public-paths";
import { configuredSender, type MagicLinkSender } from "./senders";
import { consumeMagicLinkToken, createSession, issueMagicLinkToken, SESSION_TTL_MS } from "./tokens";

export { safeNextPath, SESSION_COOKIE };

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
  /** Test hook. */
  sender?: MagicLinkSender;
}

/**
 * Issue a magic link for any valid email and hand it to the sender. The
 * response is the same whether or not the email is known, so nobody can probe
 * which emails are parents, businesses or admins.
 */
export async function requestSignIn(db: pg.Pool, input: RequestSignInInput): Promise<void> {
  const env = input.env ?? process.env;
  const now = input.now ?? new Date();
  const sender = input.sender ?? configuredSender(env);
  const issued = await issueMagicLinkToken(db, input.email, now);
  const url = magicLinkUrl(issued.token, safeNextPath(input.next), env);
  await sender.send({ to: issued.email, url, expiresAt: issued.expiresAt });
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

export function sessionCookieHeader(secret: string, env: Env = process.env): string {
  const parts = [
    `${SESSION_COOKIE}=${secret}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (isProduction(env)) parts.push("Secure");
  return parts.join("; ");
}

export function clearSessionCookieHeader(env: Env = process.env): string {
  const parts = [`${SESSION_COOKIE}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (isProduction(env)) parts.push("Secure");
  return parts.join("; ");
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
