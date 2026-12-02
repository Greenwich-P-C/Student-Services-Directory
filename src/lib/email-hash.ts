import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import type { Env } from "@/lib/config";
import { normalizeEmail } from "@/lib/email";

/**
 * Sign-in tokens and email sessions never store an email as text (owner
 * decision, 2026-11-30). They store HMAC-SHA256(EMAIL_HASH_KEY, lowercased
 * email) instead. Parents sign in with WhatsApp since 2026-12-01, and their
 * phone numbers are hashed with the same key (src/lib/phone.ts). The key
 * keeps a database dump from confirming guessed addresses or numbers.
 * Changing or losing it orphans every stored hash: likes stop matching and
 * the parent list must be uploaded again.
 */

/** Used only outside production, so local and test databases agree. */
export const DEV_EMAIL_HASH_KEY = "ssd-development-only-email-hash-key";

export function emailHashKey(env: Env = process.env): string {
  const key = env.EMAIL_HASH_KEY?.trim();
  if (key) {
    if (key.length < 32) throw new Error("EMAIL_HASH_KEY must be at least 32 characters.");
    return key;
  }
  if (env.NODE_ENV === "production") throw new Error("EMAIL_HASH_KEY is not set");
  return DEV_EMAIL_HASH_KEY;
}

/** 32-byte hash of an email, lowercased first. Throws on an invalid address. */
export function hashEmail(rawEmail: string, env: Env = process.env): Buffer {
  const email = normalizeEmail(rawEmail);
  if (!email) throw new Error("hashEmail needs a valid email address");
  return createHmac("sha256", emailHashKey(env)).update(email, "utf8").digest();
}

/**
 * Signing in still needs the address itself (to show who is signed in and to
 * open a business account). It rides inside the person's own sign-in link and
 * session cookie, sealed with AES-256-GCM. The key is derived from both that
 * link's or cookie's secret and the server's EMAIL_HASH_KEY, so neither a
 * database dump nor a retained link or cookie alone reveals the address.
 * See src/lib/auth/tokens.ts.
 */
function sealKey(secret: string, env: Env): Buffer {
  const salt = Buffer.from(emailHashKey(env), "utf8");
  return Buffer.from(hkdfSync("sha256", Buffer.from(secret, "utf8"), salt, "ssd email seal v2", 32));
}

export function sealEmail(secret: string, email: string, env: Env = process.env): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", sealKey(secret, env), iv);
  const body = Buffer.concat([cipher.update(email, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

/** The sealed email, or null if the secret doesn't open it. */
export function openEmail(secret: string, sealed: Buffer, env: Env = process.env): string | null {
  if (sealed.length < 29) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", sealKey(secret, env), sealed.subarray(0, 12));
    decipher.setAuthTag(sealed.subarray(12, 28));
    return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
