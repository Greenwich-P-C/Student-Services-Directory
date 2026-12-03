import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import type pg from "pg";
import type { Env } from "@/lib/config";
import { withTransaction, type Queryable } from "@/lib/db/pool";
import { emailHashKey } from "@/lib/email-hash";
import { AppError, pgCode } from "@/lib/errors";
import { hashPhone, normalizePhone } from "@/lib/phone";
import { createPhoneSession, hashSecret, newSecret, sessionIdentity } from "./tokens";

/*
 * Parents sign in by sending us a WhatsApp message (owner decision,
 * 2026-12-01). The browser asks for a short code, the parent sends it from
 * WhatsApp to the P&C's business number, and Meta's webhook tells us which
 * number sent it. Messages a person sends to a business cost nothing, so the
 * P&C never pays for a sign-in.
 *
 * The browser keeps a secret in a short-lived cookie that also carries the
 * code, so the waiting page can show it again. The database stores only
 * hashes of the secret, the code and the phone number.
 */

/** How long a code waits for its WhatsApp message, and then for the browser to collect it. */
export const WHATSAPP_CODE_TTL_MS = 10 * 60 * 1000;
/**
 * At most this many codes waiting for their message per caller (IP address).
 * Finished sign-ins don't count, so a room of parents on one school Wi-Fi can
 * keep signing in. The site-wide cap counts rows still stored that were
 * created in the window, matched-but-uncollected ones included; a collected
 * sign-in deletes its row and stops counting. One sender who sends thousands
 * of real WhatsApp messages without collecting could still fill it. A bot
 * check such as Turnstile is the next step if that ever happens.
 */
export const WHATSAPP_CALLER_LIMIT = 30;
/** Refuse new codes while this many rows from the last window are stored: a cap on what a flood can store. */
export const WHATSAPP_START_LIMIT = 5000;
/** Allowed difference between Meta's clock and ours when checking a message was sent after its code. */
export const WHATSAPP_CLOCK_SKEW_S = 60;

/** No 0/O or 1/I/L, so a code typed by hand is hard to get wrong. */
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const CODE_PATTERN = new RegExp(`(?:^|[^A-Z0-9])([${CODE_ALPHABET}]{3})-?([${CODE_ALPHABET}]{3})(?![A-Z0-9])`);

function newCode(): string {
  let code = "";
  for (let i = 0; i < 6; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `${code.slice(0, 3)}-${code.slice(3)}`;
}

/** The code in a WhatsApp message, in "ABC-DEF" form, or null. */
export function codeFromMessage(text: unknown): string | null {
  if (typeof text !== "string" || text.length > 1000) return null;
  const match = CODE_PATTERN.exec(text.toUpperCase());
  return match ? `${match[1]}-${match[2]}` : null;
}

export function signInMessageText(code: string): string {
  return `Sign me in to the directory: ${code}`;
}

/** The business number's digits for wa.me, from WHATSAPP_BUSINESS_NUMBER. Null when unset or invalid. */
export function whatsAppBusinessNumber(env: Env = process.env): string | null {
  const phone = normalizePhone(env.WHATSAPP_BUSINESS_NUMBER?.trim() ?? "");
  return phone;
}

/** A click-to-chat link that opens WhatsApp with the message typed in. */
export function whatsAppLink(code: string, env: Env = process.env): string | null {
  const phone = whatsAppBusinessNumber(env);
  if (!phone) return null;
  return `https://wa.me/${phone.slice(1)}?text=${encodeURIComponent(signInMessageText(code))}`;
}

/**
 * Simulated messages for local development and end-to-end tests. Never on
 * Vercel, and never in a production build unless E2E test hooks are on.
 */
export function whatsAppSimulationEnabled(env: Env = process.env): boolean {
  if (env.VERCEL) return false;
  return env.NODE_ENV !== "production" || env.E2E_TEST_HOOKS === "1";
}

export interface StartedWhatsAppSignIn {
  code: string;
  /** Cookie value: the browser's secret and the code it was shown. */
  cookie: string;
  expiresAt: Date;
}

/** Keyed hash of a caller's address, so the table never holds an IP as text. */
export function hashCaller(address: string, env: Env = process.env): Buffer {
  return createHmac("sha256", emailHashKey(env)).update(`caller:${address.slice(0, 100)}`, "utf8").digest();
}

/**
 * Start a sign-in: store hashes of a new browser secret and code. One caller
 * can have only WHATSAPP_CALLER_LIMIT codes waiting at once, so a single
 * client can't use up the site-wide cap and lock every parent out.
 *
 * `caller` comes from `requesterAddress`, which trusts the IP headers only on
 * Vercel. Elsewhere (local development, tests) it is null and every request
 * shares one caller.
 */
export async function startWhatsAppSignIn(
  db: pg.Pool,
  caller: string | null,
  now: Date = new Date(),
): Promise<StartedWhatsAppSignIn> {
  const expiresAt = new Date(now.getTime() + WHATSAPP_CODE_TTL_MS);
  const callerHash = hashCaller(caller ?? "unknown");
  const since = new Date(now.getTime() - WHATSAPP_CODE_TTL_MS);
  // Housekeeping: drop sign-ins that ended more than a day ago.
  await db.query("DELETE FROM whatsapp_sign_ins WHERE expires_at < $1", [new Date(now.getTime() - 24 * 60 * 60 * 1000)]);
  for (let attempt = 0; ; attempt++) {
    const secret = newSecret();
    const code = newCode();
    try {
      await withTransaction(db, async (client) => {
        await client.query("SELECT pg_advisory_xact_lock(727004)");
        const { rows } = await client.query<{ mine: number; all: number }>(
          `SELECT count(*) FILTER (WHERE caller_hash = $2 AND matched_at IS NULL AND expires_at > $3)::int AS mine,
                  count(*)::int AS all
             FROM whatsapp_sign_ins WHERE created_at > $1`,
          [since, callerHash, now],
        );
        if ((rows[0]?.mine ?? 0) >= WHATSAPP_CALLER_LIMIT) {
          throw new AppError("rate_limited", "Too many sign-in codes requested. Try again in 10 minutes.");
        }
        if ((rows[0]?.all ?? 0) >= WHATSAPP_START_LIMIT) {
          throw new AppError("rate_limited", "Too many people are signing in right now. Try again in a few minutes.");
        }
        await client.query(
          `INSERT INTO whatsapp_sign_ins (browser_hash, code_hash, caller_hash, created_at, expires_at)
           VALUES ($1, $2, $3, $4, $5)`,
          [hashSecret(secret), hashSecret(code), callerHash, now, expiresAt],
        );
      });
      return { code, cookie: `${secret}.${code}`, expiresAt };
    } catch (error) {
      // Two live codes collided: try another.
      if (pgCode(error) === "23505" && attempt < 3) continue;
      throw error;
    }
  }
}

function splitPendingCookie(cookie: unknown): { secret: string; code: string } | null {
  if (typeof cookie !== "string") return null;
  const match = /^([A-Za-z0-9_-]{43})\.([A-Z0-9]{3}-[A-Z0-9]{3})$/.exec(cookie);
  return match ? { secret: match[1]!, code: match[2]! } : null;
}

export interface PendingWhatsAppSignIn {
  code: string;
  expiresAt: Date;
  /** The message has arrived; the browser can collect its session (or refusal). */
  matched: boolean;
  /** The message arrived from an unrecognised number and was refused. */
  refused: boolean;
}

/** The sign-in this browser is waiting on, if it is still live. */
export async function pendingWhatsAppSignIn(
  db: Queryable,
  cookie: unknown,
  now: Date = new Date(),
): Promise<PendingWhatsAppSignIn | null> {
  const parts = splitPendingCookie(cookie);
  if (!parts) return null;
  const { rows } = await db.query<{ code_hash: Buffer; expires_at: Date; matched: boolean; refused: boolean }>(
    `SELECT code_hash, expires_at,
            matched_at IS NOT NULL AS matched,
            matched_at IS NOT NULL AND phone_hash IS NULL AS refused
       FROM whatsapp_sign_ins
      WHERE browser_hash = $1 AND expires_at > $2`,
    [hashSecret(parts.secret), now],
  );
  const row = rows[0];
  if (!row) return null;
  const shown = hashSecret(parts.code);
  if (!timingSafeEqual(shown, row.code_hash)) return null;
  return { code: parts.code, expiresAt: row.expires_at, matched: row.matched, refused: row.refused };
}

export type MessageOutcome = "matched" | "unrecognised" | "no_code" | "unknown_code" | "bad_sender";

/**
 * A WhatsApp message arrived from `from` (Meta's wa_id: the sender's number
 * in international form without "+"). If it carries a live code, record the
 * arrival against that sign-in. A code can be claimed only once.
 *
 * When the sender is on the parent allowlist or admin list, store their phone
 * hash and return "matched". Otherwise leave `phone_hash` NULL (with
 * `matched_at` set) and return "unrecognised": that consumes the code, stores
 * nothing about an unlisted number, ensures WhatsApp and the browser agree
 * even if a list changes afterwards, and lets any racing collector report
 * "unrecognised" instead of a false expiry.
 *
 * `sentAt` is when the sender sent it (Meta's message timestamp). A message
 * sent before the code was issued can't be proof for it: that would be a
 * delayed or redelivered message whose old code happens to match a new one.
 */
export async function recordWhatsAppMessage(
  db: Queryable,
  message: { from: unknown; text: unknown; sentAt?: Date | null },
  now: Date = new Date(),
): Promise<MessageOutcome> {
  const code = codeFromMessage(message.text);
  if (!code) return "no_code";
  const phone = typeof message.from === "string" ? normalizePhone(`+${message.from.replace(/^\+/, "")}`) : null;
  if (!phone) return "bad_sender";
  const sentAt = message.sentAt ?? null;
  const { rows } = await db.query<{ recognised: boolean }>(
    `UPDATE whatsapp_sign_ins
        SET matched_at = $3,
            phone_hash = CASE
              WHEN EXISTS (SELECT 1 FROM allowlist_phones WHERE phone_hash = $1)
                OR EXISTS (SELECT 1 FROM admins WHERE phone_hash = $1)
              THEN $1
              ELSE NULL
            END
      WHERE code_hash = $2 AND matched_at IS NULL AND expires_at > $3
        AND ($4::timestamptz IS NULL OR $4::timestamptz >= created_at - $5::interval)
     RETURNING phone_hash IS NOT NULL AS recognised`,
    [hashPhone(phone), hashSecret(code), now, sentAt, `${WHATSAPP_CLOCK_SKEW_S} seconds`],
  );
  if (!rows[0]) return "unknown_code";
  return rows[0].recognised ? "matched" : "unrecognised";
}

export type CollectResult =
  | { status: "signed-in"; sessionSecret: string; expiresAt: Date }
  | { status: "unrecognised" }
  | { status: "pending"; code: string }
  | { status: "expired" };

/**
 * If this browser's code has arrived, end the sign-in and open a session when
 * the sender is on the parent allowlist or admin list. Deleting the row in a
 * single conditional DELETE makes session creation single-use under races,
 * serialises behind any concurrent admin-list table lock before re-checking
 * eligibility, and commits with the session insert so a failed insert leaves
 * the code ready to collect again. An unrecognised sign-in keeps its refused
 * row (with `phone_hash` NULL) until expiry without creating a session, so
 * every waiting tab or collector sees "unrecognised" rather than "expired".
 */
export async function collectWhatsAppSignIn(
  db: pg.Pool,
  cookie: unknown,
  now: Date = new Date(),
): Promise<CollectResult> {
  const parts = splitPendingCookie(cookie);
  if (!parts) return { status: "expired" };
  const browserHash = hashSecret(parts.secret);
  const { rows: found } = await db.query<{ code_hash: Buffer; matched_at: Date | null; phone_hash: Buffer | null }>(
    `SELECT code_hash, matched_at, phone_hash
       FROM whatsapp_sign_ins
      WHERE browser_hash = $1 AND expires_at > $2`,
    [browserHash, now],
  );
  const current = found[0];
  if (!current || !timingSafeEqual(hashSecret(parts.code), current.code_hash)) return { status: "expired" };
  if (!current.matched_at) return { status: "pending", code: parts.code };
  if (!current.phone_hash) return { status: "unrecognised" };

  return withTransaction(db, async (client): Promise<CollectResult> => {
    // DELETE takes ROW EXCLUSIVE on whatsapp_sign_ins before its statement
    // snapshot, so it waits for any in-flight admin-list write (SHARE ROW
    // EXCLUSIVE) and reads the committed allowlist/admins state.
    const { rows } = await client.query<{ phone_hash: Buffer; proof_seq: number }>(
      `DELETE FROM whatsapp_sign_ins
        WHERE browser_hash = $1 AND matched_at IS NOT NULL AND phone_hash IS NOT NULL AND expires_at > $2
          AND (EXISTS (SELECT 1 FROM allowlist_phones a WHERE a.phone_hash = whatsapp_sign_ins.phone_hash)
               OR EXISTS (SELECT 1 FROM admins ad WHERE ad.phone_hash = whatsapp_sign_ins.phone_hash))
        RETURNING phone_hash, proof_seq`,
      [browserHash, now],
    );
    if (rows[0]) {
      // The session keeps its code's place in the proof sequence, not when it
      // was collected: admin rights need a code issued after the number was set.
      const session = await createPhoneSession(client, rows[0].phone_hash, now, rows[0].proof_seq);
      return { status: "signed-in", sessionSecret: session.secret, expiresAt: session.expiresAt };
    }
    const refused = await client.query(
      `UPDATE whatsapp_sign_ins
          SET phone_hash = NULL
        WHERE browser_hash = $1 AND matched_at IS NOT NULL AND expires_at > $2`,
      [browserHash, now],
    );
    return refused.rowCount ? { status: "unrecognised" } : { status: "expired" };
  });
}

/**
 * The waiting page polls and also has an "I've sent it" button, so two
 * requests can try to collect the same sign-in. Only one gets the session;
 * the other finds the row gone. If that browser already holds a parent
 * session, the sign-in worked and the loser should say so, not "expired".
 */
export async function hasPhoneSession(db: Queryable, sessionBearer: string | undefined, now: Date): Promise<boolean> {
  return (await sessionIdentity(db, sessionBearer, now))?.kind === "phone";
}

/* ------------------------------------------------------------------ */
/* Meta's webhook                                                      */
/* ------------------------------------------------------------------ */

/** Check X-Hub-Signature-256: "sha256=" + HMAC-SHA256(app secret, raw body) in hex. */
export function validWebhookSignature(rawBody: string, header: string | null, appSecret: string): boolean {
  if (!header?.startsWith("sha256=")) return false;
  const given = Buffer.from(header.slice(7), "hex");
  const expected = createHmac("sha256", appSecret).update(rawBody, "utf8").digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export interface InboundTextMessage {
  from: string;
  text: string;
  phoneNumberId: string | null;
  /** Meta's send time (Unix seconds), or null when missing or unreadable. */
  sentAt: Date | null;
}

function messageTime(raw: unknown): Date | null {
  if (typeof raw !== "string" || !/^\d{1,12}$/.test(raw)) return null;
  return new Date(Number(raw) * 1000);
}

/** The text messages in a WhatsApp Cloud API webhook payload. Everything else is ignored. */
export function inboundTextMessages(payload: unknown): InboundTextMessage[] {
  const out: InboundTextMessage[] = [];
  const entries = (payload as { entry?: unknown })?.entry;
  if (!Array.isArray(entries)) return out;
  for (const entry of entries) {
    const changes = (entry as { changes?: unknown })?.changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      const { field, value } = (change ?? {}) as { field?: unknown; value?: Record<string, unknown> };
      if (field !== "messages" || !value) continue;
      const metadata = value.metadata as { phone_number_id?: unknown } | undefined;
      const phoneNumberId = typeof metadata?.phone_number_id === "string" ? metadata.phone_number_id : null;
      const messages = value.messages;
      if (!Array.isArray(messages)) continue;
      for (const message of messages) {
        const m = message as { from?: unknown; type?: unknown; timestamp?: unknown; text?: { body?: unknown } };
        if (m.type === "text" && typeof m.from === "string" && typeof m.text?.body === "string") {
          out.push({ from: m.from, text: m.text.body, phoneNumberId, sentAt: messageTime(m.timestamp) });
        }
      }
    }
  }
  return out;
}

export const WHATSAPP_GRAPH_VERSION = "v23.0";
export const WHATSAPP_TIMEOUT_MS = 10_000;

export function confirmationText(orgName: string): string {
  return (
    `You're signed in to the ${orgName} Student Services Directory on the device that showed your code. ` +
    "If that wasn't you, tell the P&C."
  );
}

export function unrecognisedText(orgName: string): string {
  return (
    `We didn't recognise this WhatsApp number as a current parent on the ${orgName} list, ` +
    "so we couldn't sign you in. Try again from the number you gave the P&C, or ask the P&C to add or update it."
  );
}

/**
 * Replies allowed in any WHATSAPP_REPLY_WINDOW_DAYS consecutive UTC days.
 * Meta doesn't charge for the first 1,000 service messages a month per
 * business number (pricing from 1 October 2026). Its month follows the
 * WhatsApp account's time zone; a calendar month in any time zone fits in 32
 * consecutive UTC days, so no Meta month can see more replies than this, and
 * the reply never costs anything.
 */
export const WHATSAPP_REPLY_MONTHLY_CAP = 900;
export const WHATSAPP_REPLY_WINDOW_DAYS = 32;

/**
 * Take one reply from the allowance. False once the last 32 UTC days hold
 * the cap. A reservation counts even if the send then fails: the safe side.
 */
export async function reserveReply(db: pg.Pool, now: Date = new Date()): Promise<boolean> {
  const day = now.toISOString().slice(0, 10);
  return withTransaction(db, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(727005)");
    await client.query("DELETE FROM whatsapp_reply_quota WHERE utc_day < $1::date - 60", [day]);
    const { rows } = await client.query<{ n: number }>(
      "SELECT coalesce(sum(replies_sent), 0)::int AS n FROM whatsapp_reply_quota WHERE utc_day > $1::date - $2::int",
      [day, WHATSAPP_REPLY_WINDOW_DAYS],
    );
    if ((rows[0]?.n ?? 0) >= WHATSAPP_REPLY_MONTHLY_CAP) return false;
    await client.query(
      `INSERT INTO whatsapp_reply_quota (utc_day, replies_sent) VALUES ($1, 1)
       ON CONFLICT (utc_day) DO UPDATE SET replies_sent = whatsapp_reply_quota.replies_sent + 1`,
      [day],
    );
    return true;
  });
}

async function sendWhatsAppReply(
  db: pg.Pool,
  to: string,
  messageFor: (orgName: string) => string,
  env: Env = process.env,
  fetchFn: typeof fetch = fetch,
  now: Date = new Date(),
): Promise<boolean> {
  const token = env.WHATSAPP_ACCESS_TOKEN?.trim();
  const phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  if (!token || !phoneNumberId || !/^\d+$/.test(phoneNumberId)) return false;
  if (!(await reserveReply(db, now))) return false;
  const orgName = env.SITE_ORGANISATION?.trim() || "Greenwich Public School P&C";
  const response = await fetchFn(`https://graph.facebook.com/${WHATSAPP_GRAPH_VERSION}/${phoneNumberId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to,
      type: "text",
      text: { body: messageFor(orgName) },
    }),
    signal: AbortSignal.timeout(WHATSAPP_TIMEOUT_MS),
  });
  if (!response.ok) {
    // Meta's error body can echo the recipient's number, so only its numeric
    // codes reach the logs.
    const body = (await response.json().catch(() => null)) as { error?: { code?: unknown; error_subcode?: unknown } } | null;
    const codes = [body?.error?.code, body?.error?.error_subcode].filter((c) => typeof c === "number").join("/");
    throw new Error(`WhatsApp reply failed (HTTP ${response.status}${codes ? `, Meta error ${codes}` : ""})`);
  }
  return true;
}

/**
 * Reply to a parent whose code matched and whose number is recognised. A reply
 * inside the 24-hour window the parent's own message opened is a free-form
 * service message: no template. Sent only when WHATSAPP_ACCESS_TOKEN and
 * WHATSAPP_PHONE_NUMBER_ID are set, and only while this month's free allowance
 * lasts (reserveReply).
 */
export function sendSignInConfirmation(
  db: pg.Pool,
  to: string,
  env: Env = process.env,
  fetchFn: typeof fetch = fetch,
  now: Date = new Date(),
): Promise<boolean> {
  return sendWhatsAppReply(db, to, confirmationText, env, fetchFn, now);
}

/** Reply when a code matched a waiting browser but the sender isn't on the parent or admin list. */
export function sendUnrecognisedReply(
  db: pg.Pool,
  to: string,
  env: Env = process.env,
  fetchFn: typeof fetch = fetch,
  now: Date = new Date(),
): Promise<boolean> {
  return sendWhatsAppReply(db, to, unrecognisedText, env, fetchFn, now);
}
