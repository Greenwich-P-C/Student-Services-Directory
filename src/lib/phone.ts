import { createHmac } from "node:crypto";
import type { Env } from "@/lib/config";
import { emailHashKey } from "@/lib/email-hash";

/**
 * Parents sign in with WhatsApp, so the list of current parents is a list of
 * phone numbers (owner decision, 2026-12-01). A number is never stored as
 * text: tables keep HMAC-SHA256(EMAIL_HASH_KEY, "phone:" + E.164 number).
 * The prefix keeps a phone hash from ever equalling an email hash.
 *
 * Australian mobile numbers are few enough to try every one, so anyone who
 * holds EMAIL_HASH_KEY and a database copy can recover the numbers. Keep the
 * key in Vercel's environment settings only.
 */

/** Direction marks and other invisible characters WhatsApp adds when copying a number. */
const INVISIBLE = /[‎‏‪-‮⁦-⁩﻿]/g;
const SEPARATORS = /[\s ().\-/]/g;

/**
 * A phone number in E.164 form ("+61491570156"), or null. National numbers
 * without a country code are read as Australian, including a mobile whose
 * leading 0 a spreadsheet dropped ("491570156").
 */
export function normalizePhone(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 40) return null;
  const compact = raw.replace(INVISIBLE, "").replace(SEPARATORS, "");
  if (!/^\+?\d+$/.test(compact)) return null;

  let digits: string;
  if (compact.startsWith("+")) digits = compact.slice(1);
  else if (compact.startsWith("00")) digits = compact.slice(2);
  else if (compact.startsWith("0") && compact.length === 10) digits = `61${compact.slice(1)}`;
  else if (compact.startsWith("4") && compact.length === 9) digits = `61${compact}`;
  else if (compact.startsWith("61") && compact.length === 11) digits = compact;
  else return null;

  // "+61 (0)412 ..." keeps the national trunk 0; drop it.
  if (digits.startsWith("610") && digits.length === 12) digits = `61${digits.slice(3)}`;
  if (digits.startsWith("61") && digits.length !== 11) return null;
  if (!/^[1-9]\d{7,14}$/.test(digits)) return null;
  return `+${digits}`;
}

/**
 * A stored E.164 number as people write it: "+61 491 570 006" for an Australian
 * mobile, "+61 2 5550 0100" for an Australian landline (area codes 2, 3, 7 and
 * 8). Anything else is returned as stored.
 */
export function displayPhone(phone: string): string {
  const mobile = /^\+61(4\d{2})(\d{3})(\d{3})$/.exec(phone);
  if (mobile) return `+61 ${mobile[1]} ${mobile[2]} ${mobile[3]}`;
  const landline = /^\+61([2378])(\d{4})(\d{4})$/.exec(phone);
  if (landline) return `+61 ${landline[1]} ${landline[2]} ${landline[3]}`;
  return phone;
}

/** 32-byte keyed hash of a phone number. Throws on an invalid number. */
export function hashPhone(rawPhone: string, env: Env = process.env): Buffer {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw new Error("hashPhone needs a valid phone number");
  return createHmac("sha256", emailHashKey(env)).update(`phone:${phone}`, "utf8").digest();
}

export interface ExtractedPhones {
  /** Unique numbers in E.164 form. */
  phones: string[];
  duplicatesCollapsed: number;
  invalidSkipped: number;
}

/** Room for a WhatsApp group's member list with plenty to spare. */
export const PASTED_PHONES_MAX_CHARS = 200_000;

/**
 * Pull phone numbers out of pasted text, such as a WhatsApp group's member
 * list. Each line (or comma- or semicolon-separated piece) may hold one
 * number among other text; names and anything else are dropped.
 */
export function extractPhones(text: string): ExtractedPhones {
  const unique = new Set<string>();
  let found = 0;
  let invalidSkipped = 0;
  for (const piece of text.slice(0, PASTED_PHONES_MAX_CHARS).split(/[\n\r,;]+/)) {
    const candidates = piece.replace(INVISIBLE, "").match(/\+?\d[\d\s ().\-/]{6,}\d/g) ?? [];
    for (const candidate of candidates) {
      const phone = normalizePhone(candidate);
      if (phone) {
        found++;
        unique.add(phone);
      } else {
        invalidSkipped++;
      }
    }
  }
  return { phones: [...unique].sort(), duplicatesCollapsed: found - unique.size, invalidSkipped };
}
