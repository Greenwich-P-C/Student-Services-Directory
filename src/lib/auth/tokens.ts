import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type pg from "pg";
import { withTransaction, type Queryable } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { normalizeEmail } from "@/lib/email";
import { emailHashKey, hashEmail, openEmail, sealEmail } from "@/lib/email-hash";

/** Magic links work once, for 15 minutes. */
export const MAGIC_LINK_TTL_MS = 15 * 60 * 1000;
/** Sign-ins last a year, so parents rarely need to sign in again. */
export const SESSION_TTL_MS = 365 * 24 * 60 * 60 * 1000;
/** At most this many links per email per throttle window. */
export const MAGIC_LINK_LIMIT = 5;
export const MAGIC_LINK_WINDOW_MS = 15 * 60 * 1000;
/** At most this many links per requesting IP address per hour (Vercel only). */
export const MAGIC_LINK_REQUESTER_LIMIT = 20;
export const MAGIC_LINK_REQUESTER_WINDOW_MS = 60 * 60 * 1000;
/**
 * Sign-in link budget per UTC day and month. Resend's free tier allows
 * 100/day and 3,000/month; directory notifications reserve 35/day and
 * 1,000/month of that (src/lib/email/notifications.ts), leaving headroom.
 */
export const MAGIC_LINK_DAILY_CAP = 60;
export const MAGIC_LINK_MONTHLY_CAP = 1_900;
/** Advisory lock key serialising magic_link_quota reservations. */
const MAGIC_LINK_QUOTA_LOCK_KEY = 727003;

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
 *
 * A parent's WhatsApp session is different: its cookie is the bare secret,
 * and the row holds the phone's keyed hash instead (see createPhoneSession).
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

/** Keyed hash of a requester's IP address, as stored in auth_tokens.requester_hash. */
export function hashRequester(address: string): Buffer {
  return createHmac("sha256", emailHashKey()).update(`requester:${address}`, "utf8").digest();
}

function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function utcMonthBounds(now: Date): { start: string; nextStart: string } {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  return {
    start: new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10),
    nextStart: new Date(Date.UTC(y, m + 1, 1)).toISOString().slice(0, 10),
  };
}

export interface IssueMagicLinkOptions {
  /** The requesting client's IP address, when the platform vouches for it. */
  requester?: string | null;
}

/**
 * Store a new single-use token for `email` and return its bearer string.
 * Three limits apply, all checked and reserved in one transaction so
 * concurrent requests can't slip past them together: per email, per
 * requesting IP address (when known) and a site-wide daily/monthly email
 * budget.
 */
export async function issueMagicLinkToken(
  db: pg.Pool,
  rawEmail: string,
  now: Date = new Date(),
  options: IssueMagicLinkOptions = {},
): Promise<IssuedMagicLink> {
  const email = normalizeEmail(rawEmail);
  if (!email) throw new AppError("bad_request", "Enter a valid email address.");

  const secret = newSecret();
  const emailHash = hashEmail(email);
  const requesterHash = options.requester ? hashRequester(options.requester) : null;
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

    // Always taken after the per-email lock, so the two can't deadlock.
    await client.query("SELECT pg_advisory_xact_lock($1)", [MAGIC_LINK_QUOTA_LOCK_KEY]);
    // Housekeeping: drop tokens that expired more than a day ago. It runs
    // before the reservation inside this transaction, so if it fails or the
    // request dies waiting on it, nothing has been reserved.
    await client.query("DELETE FROM auth_tokens WHERE expires_at < $1", [
      new Date(now.getTime() - 24 * 60 * 60 * 1000),
    ]);
    if (requesterHash) {
      const { rows: fromRequester } = await client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM auth_tokens WHERE requester_hash = $1 AND created_at > $2",
        [requesterHash, new Date(now.getTime() - MAGIC_LINK_REQUESTER_WINDOW_MS)],
      );
      if ((fromRequester[0]?.n ?? 0) >= MAGIC_LINK_REQUESTER_LIMIT) {
        throw new AppError("rate_limited", "Too many sign-in links requested from this connection. Try again in an hour.");
      }
    }
    const day = utcDay(now);
    const { start, nextStart } = utcMonthBounds(now);
    const { rows: quota } = await client.query<{ day_used: number; month_used: number }>(
      `SELECT
         COALESCE((SELECT links_sent FROM magic_link_quota WHERE utc_day = $1::date), 0)::int AS day_used,
         COALESCE((SELECT SUM(links_sent) FROM magic_link_quota WHERE utc_day >= $2::date AND utc_day < $3::date), 0)::int AS month_used`,
      [day, start, nextStart],
    );
    const { day_used, month_used } = quota[0] ?? { day_used: 0, month_used: 0 };
    if (day_used >= MAGIC_LINK_DAILY_CAP || month_used >= MAGIC_LINK_MONTHLY_CAP) {
      console.warn("[auth] sign-in link budget reached; refusing new links until it resets");
      throw new AppError("rate_limited", "Sign-in emails are paused because too many were requested. Try again later.");
    }

    await client.query(
      "INSERT INTO auth_tokens (token_hash, email_hash, requester_hash, created_at, expires_at) VALUES ($1, $2, $3, $4, $5)",
      [hashSecret(secret), emailHash, requesterHash, now, expiresAt],
    );
    await client.query(
      `INSERT INTO magic_link_quota (utc_day, links_sent) VALUES ($1::date, 1)
       ON CONFLICT (utc_day) DO UPDATE SET links_sent = magic_link_quota.links_sent + 1`,
      [day],
    );
  });
  // Nothing may run between this commit and the send except building the URL,
  // which requestSignIn guards with a withdrawal.
  return { email, token: bearerFor(secret, email), expiresAt };
}

/**
 * Undo `issueMagicLinkToken` for a link that was never delivered: delete the
 * unused token, so it neither works nor counts against any limit, and give
 * its slot back to the day's email budget.
 */
export async function withdrawMagicLinkToken(db: pg.Pool, bearer: string): Promise<void> {
  const tokenHash = bearerSecretHash(bearer);
  if (!tokenHash) return;
  await withTransaction(db, async (client) => {
    const { rows } = await client.query<{ created_at: Date }>(
      "DELETE FROM auth_tokens WHERE token_hash = $1 AND used_at IS NULL RETURNING created_at",
      [tokenHash],
    );
    if (!rows[0]) return;
    await client.query("SELECT pg_advisory_xact_lock($1)", [MAGIC_LINK_QUOTA_LOCK_KEY]);
    await client.query(
      "UPDATE magic_link_quota SET links_sent = GREATEST(links_sent - 1, 0) WHERE utc_day = $1::date",
      [utcDay(rows[0].created_at)],
    );
  });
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

/**
 * A WhatsApp session. Its cookie is the bare secret: the database row holds
 * the phone's keyed hash, so nothing about the number travels with the
 * person. `proofSeq` is the `whatsapp_proof_seq` value its code was issued
 * with; admin rights need a code issued after the admin's number was set
 * (see migration 0014). Without it the session can only like listings.
 */
export async function createPhoneSession(
  db: Queryable,
  phoneHash: Buffer,
  now: Date = new Date(),
  proofSeq: number | string | null = null,
): Promise<CreatedSession> {
  const secret = newSecret();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  await db.query(
    `INSERT INTO auth_sessions (token_hash, phone_hash, created_at, expires_at, phone_proof_seq)
     VALUES ($1, $2, $3, $4, $5::bigint)`,
    [hashSecret(secret), phoneHash, now, expiresAt, proofSeq],
  );
  return { secret, expiresAt };
}

/**
 * Who a session cookie belongs to: an email (business or admin) or a phone
 * (parent or admin). A phone session carries its code's proof sequence
 * value, because admin rights need a code issued after
 * the admin's number was set. Null for sessions made without one.
 */
export type SessionIdentity =
  | { kind: "email"; email: string }
  | { kind: "phone"; phoneHash: Buffer; proofSeq: number | null };

export async function sessionIdentity(
  db: Queryable,
  bearer: string | undefined,
  now: Date = new Date(),
): Promise<SessionIdentity | null> {
  if (typeof bearer === "string" && SECRET_PATTERN.test(bearer)) {
    const { rows } = await db.query<{ phone_hash: Buffer | null; phone_proof_seq: number | null }>(
      "SELECT phone_hash, phone_proof_seq FROM auth_sessions WHERE token_hash = $1 AND expires_at > $2",
      [hashSecret(bearer), now],
    );
    const row = rows[0];
    return row?.phone_hash ? { kind: "phone", phoneHash: row.phone_hash, proofSeq: row.phone_proof_seq } : null;
  }
  const email = await sessionEmail(db, bearer, now);
  return email ? { kind: "email", email } : null;
}

export async function sessionEmail(
  db: Queryable,
  bearer: string | undefined,
  now: Date = new Date(),
): Promise<string | null> {
  const parts = splitBearer(bearer);
  if (!parts) return null;
  const { rows } = await db.query<{ email_hash: Buffer | null }>(
    "SELECT email_hash FROM auth_sessions WHERE token_hash = $1 AND expires_at > $2",
    [hashSecret(parts.secret), now],
  );
  const emailHash = rows[0]?.email_hash;
  return emailHash ? emailFromBearer(parts, emailHash) : null;
}

export async function deleteSession(db: Queryable, bearer: string | undefined): Promise<void> {
  const hash =
    typeof bearer === "string" && SECRET_PATTERN.test(bearer) ? hashSecret(bearer) : bearerSecretHash(bearer);
  if (!hash) return;
  await db.query("DELETE FROM auth_sessions WHERE token_hash = $1", [hash]);
}

/**
 * Delete every session for the account behind this bearer ("sign out
 * everywhere"). A bearer that doesn't open a live session does nothing.
 */
export async function deleteAllSessions(
  db: Queryable,
  bearer: string | undefined,
  now: Date = new Date(),
): Promise<number> {
  const identity = await sessionIdentity(db, bearer, now);
  if (!identity) return 0;
  const { rowCount } =
    identity.kind === "email"
      ? await db.query("DELETE FROM auth_sessions WHERE email_hash = $1", [hashEmail(identity.email)])
      : await db.query("DELETE FROM auth_sessions WHERE phone_hash = $1", [identity.phoneHash]);
  return rowCount ?? 0;
}
