import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type pg from "pg";
import { withTransaction, type Queryable } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { normalizeEmail } from "@/lib/email";
import { hashEmail, openEmail, sealEmail } from "@/lib/email-hash";

/** Magic links work once, for 15 minutes. */
export const MAGIC_LINK_TTL_MS = 15 * 60 * 1000;
/** Sign-ins last a year, so parents rarely need to sign in again. */
export const SESSION_TTL_MS = 365 * 24 * 60 * 60 * 1000;
/** At most this many links per email per throttle window. */
export const MAGIC_LINK_LIMIT = 5;
export const MAGIC_LINK_WINDOW_MS = 15 * 60 * 1000;

export function newSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSecret(secret: string): Buffer {
  return createHash("sha256").update(secret, "utf8").digest();
}

/*
 * A sign-in link token and a session cookie are both a bearer string,
 * "<secret>.<sealed email>". The database stores only a hash of the secret
 * and the keyed hash of the email, never the email in any form (owner
 * decision, 2026-11-30). The email travels with the person it belongs to,
 * sealed under their own secret, so the app can still show who is signed in
 * and open a business account.
 */

const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** Room for the longest accepted address once sealed and encoded. */
const MAX_BEARER_LENGTH = 1600;

function bearerFor(secret: string, email: string): string {
  return `${secret}.${sealEmail(secret, email).toString("base64url")}`;
}

function splitBearer(bearer: unknown): { secret: string; sealed: Buffer } | null {
  if (typeof bearer !== "string" || bearer.length > MAX_BEARER_LENGTH) return null;
  const dot = bearer.indexOf(".");
  if (dot === -1) return null;
  const secret = bearer.slice(0, dot);
  const sealed = bearer.slice(dot + 1);
  if (!SECRET_PATTERN.test(secret) || !/^[A-Za-z0-9_-]+$/.test(sealed)) return null;
  return { secret, sealed: Buffer.from(sealed, "base64url") };
}

/** The hash of the bearer's secret, as stored. Null for a malformed bearer. */
export function bearerSecretHash(bearer: unknown): Buffer | null {
  const parts = splitBearer(bearer);
  return parts ? hashSecret(parts.secret) : null;
}

/**
 * The email sealed in the bearer, accepted only when it matches the hash the
 * database recorded for that secret. Someone holding a secret can seal any
 * address under it, so the stored hash is what binds the bearer to one email.
 */
function emailFromBearer(parts: { secret: string; sealed: Buffer }, storedHash: Buffer): string | null {
  const opened = openEmail(parts.secret, parts.sealed);
  // A holder of the secret can seal any string; anything that isn't a
  // normalised address is just an invalid bearer, not a server error.
  const email = opened === null ? null : normalizeEmail(opened);
  if (!email || email !== opened) return null;
  const actual = hashEmail(email);
  return actual.length === storedHash.length && timingSafeEqual(actual, storedHash) ? email : null;
}

export interface IssuedMagicLink {
  email: string;
  /** The bearer string for the link. */
  token: string;
  expiresAt: Date;
}

/**
 * Store a new single-use token for `email` and return its bearer string. The
 * count and insert run under a per-email transaction lock, so concurrent
 * requests can't slip past the limit together.
 */
export async function issueMagicLinkToken(
  db: pg.Pool,
  rawEmail: string,
  now: Date = new Date(),
): Promise<IssuedMagicLink> {
  const email = normalizeEmail(rawEmail);
  if (!email) throw new AppError("bad_request", "Enter a valid email address.");

  const secret = newSecret();
  const emailHash = hashEmail(email);
  const expiresAt = new Date(now.getTime() + MAGIC_LINK_TTL_MS);
  await withTransaction(db, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(727002, hashtext($1))", [emailHash.toString("hex")]);
    const since = new Date(now.getTime() - MAGIC_LINK_WINDOW_MS);
    const { rows } = await client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM auth_tokens WHERE email_hash = $1 AND created_at > $2",
      [emailHash, since],
    );
    if ((rows[0]?.n ?? 0) >= MAGIC_LINK_LIMIT) {
      throw new AppError("rate_limited", "Too many sign-in links requested. Try again in 15 minutes.");
    }
    await client.query(
      "INSERT INTO auth_tokens (token_hash, email_hash, created_at, expires_at) VALUES ($1, $2, $3, $4)",
      [hashSecret(secret), emailHash, now, expiresAt],
    );
  });
  // Housekeeping: drop tokens that expired more than a day ago.
  await db.query("DELETE FROM auth_tokens WHERE expires_at < $1", [
    new Date(now.getTime() - 24 * 60 * 60 * 1000),
  ]);
  return { email, token: bearerFor(secret, email), expiresAt };
}

/**
 * Mark the token used and return its email, atomically. Returns null for an
 * unknown, already-used, expired or tampered token.
 */
export async function consumeMagicLinkToken(
  db: Queryable,
  token: string,
  now: Date = new Date(),
): Promise<string | null> {
  const parts = splitBearer(token);
  if (!parts) return null;
  const tokenHash = hashSecret(parts.secret);
  // Check the sealed email before spending the token, so a damaged copy of a
  // link can't use up the real one.
  const { rows: found } = await db.query<{ email_hash: Buffer }>(
    "SELECT email_hash FROM auth_tokens WHERE token_hash = $1 AND used_at IS NULL AND expires_at > $2",
    [tokenHash, now],
  );
  const email = found[0] ? emailFromBearer(parts, found[0].email_hash) : null;
  if (!email) return null;
  // The conditional update is what makes the link single-use under races.
  const { rowCount } = await db.query(
    "UPDATE auth_tokens SET used_at = $2 WHERE token_hash = $1 AND used_at IS NULL AND expires_at > $2",
    [tokenHash, now],
  );
  return rowCount ? email : null;
}

export interface CreatedSession {
  /** The bearer string for the session cookie. */
  secret: string;
  expiresAt: Date;
}

export async function createSession(
  db: Queryable,
  email: string,
  now: Date = new Date(),
): Promise<CreatedSession> {
  const secret = newSecret();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  await db.query(
    "INSERT INTO auth_sessions (token_hash, email_hash, created_at, expires_at) VALUES ($1, $2, $3, $4)",
    [hashSecret(secret), hashEmail(email), now, expiresAt],
  );
  return { secret: bearerFor(secret, email), expiresAt };
}

export async function sessionEmail(
  db: Queryable,
  bearer: string | undefined,
  now: Date = new Date(),
): Promise<string | null> {
  const parts = splitBearer(bearer);
  if (!parts) return null;
  const { rows } = await db.query<{ email_hash: Buffer }>(
    "SELECT email_hash FROM auth_sessions WHERE token_hash = $1 AND expires_at > $2",
    [hashSecret(parts.secret), now],
  );
  return rows[0] ? emailFromBearer(parts, rows[0].email_hash) : null;
}

export async function deleteSession(db: Queryable, bearer: string | undefined): Promise<void> {
  const hash = bearerSecretHash(bearer);
  if (!hash) return;
  await db.query("DELETE FROM auth_sessions WHERE token_hash = $1", [hash]);
}
