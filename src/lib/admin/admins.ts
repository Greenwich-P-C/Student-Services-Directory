import type pg from "pg";
import { withTransaction, type Queryable } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { normalizeEmail } from "@/lib/email";
import { hashPhone, normalizePhone } from "@/lib/phone";

export interface AdminEntry {
  email: string;
  addedBy: string | null;
  /** A WhatsApp number is set, so this admin can sign in with WhatsApp. Only its hash is stored. */
  hasWhatsApp: boolean;
}

export async function listAdmins(db: Queryable): Promise<AdminEntry[]> {
  const { rows } = await db.query<{ email: string; added_by: string | null; has_whatsapp: boolean }>(
    "SELECT email, added_by, phone_hash IS NOT NULL AS has_whatsapp FROM admins ORDER BY email",
  );
  return rows.map((r) => ({ email: r.email, addedBy: r.added_by, hasWhatsApp: r.has_whatsapp }));
}

const INVALID_PHONE = "Enter a valid mobile number, such as 0491 570 156 or +61 491 570 156.";

/** The hash of an optional WhatsApp number from a form: null when left blank. */
function optionalPhoneHash(rawPhone: unknown): Buffer | null {
  if (rawPhone === undefined || rawPhone === null || (typeof rawPhone === "string" && rawPhone.trim() === "")) {
    return null;
  }
  const phone = normalizePhone(rawPhone);
  if (!phone) throw new AppError("bad_request", INVALID_PHONE);
  return hashPhone(phone);
}

function isTakenNumber(error: unknown): boolean {
  return (error as { code?: string; constraint?: string }).code === "23505" &&
    (error as { constraint?: string }).constraint === "admins_phone_hash_key";
}

const TAKEN_NUMBER = "That WhatsApp number already belongs to another admin.";

/** Add an admin by email, optionally with the WhatsApp number they sign in with. */
export async function addAdmin(db: Queryable, byEmail: string, rawEmail: unknown, rawPhone?: unknown): Promise<string> {
  const email = normalizeEmail(rawEmail);
  if (!email) throw new AppError("bad_request", "Enter a valid email address.");
  const phoneHash = optionalPhoneHash(rawPhone);
  try {
    // An existing admin keeps their row; a number given here fills in a missing one only.
    await db.query(
      `INSERT INTO admins (email, added_by, phone_hash) VALUES ($1, $2, $3)
       ON CONFLICT (email) DO UPDATE SET phone_hash = COALESCE(admins.phone_hash, EXCLUDED.phone_hash)`,
      [email, byEmail, phoneHash],
    );
  } catch (error) {
    if (isTakenNumber(error)) throw new AppError("conflict", TAKEN_NUMBER);
    throw error;
  }
  return email;
}

/**
 * Set or replace the WhatsApp number an admin signs in with. Sessions already
 * open on the old number lose admin rights at once, because every request
 * looks the number up again.
 */
export async function setAdminPhone(db: Queryable, rawEmail: unknown, rawPhone: unknown): Promise<void> {
  const email = normalizeEmail(rawEmail);
  if (!email) throw new AppError("bad_request", "Enter a valid email address.");
  const phoneHash = optionalPhoneHash(rawPhone);
  if (!phoneHash) throw new AppError("bad_request", INVALID_PHONE);
  let rowCount: number | null;
  try {
    ({ rowCount } = await db.query("UPDATE admins SET phone_hash = $1 WHERE email = $2", [phoneHash, email]));
  } catch (error) {
    if (isTakenNumber(error)) throw new AppError("conflict", TAKEN_NUMBER);
    throw error;
  }
  if (!rowCount) throw new AppError("not_found", "That email isn't an admin.");
}

/** Stop an admin signing in with WhatsApp. Their email link still works. */
export async function clearAdminPhone(db: Queryable, rawEmail: unknown): Promise<void> {
  const email = normalizeEmail(rawEmail);
  if (!email) throw new AppError("bad_request", "Enter a valid email address.");
  const { rowCount } = await db.query("UPDATE admins SET phone_hash = NULL WHERE email = $1", [email]);
  if (!rowCount) throw new AppError("not_found", "That email isn't an admin.");
}

/**
 * Remove an admin. Admins can't remove themselves, and removals run one at a
 * time with the remover re-checked inside the lock, so two admins removing
 * each other can't leave the list empty.
 */
export async function removeAdmin(db: pg.Pool, byEmail: string, rawEmail: unknown): Promise<void> {
  const email = normalizeEmail(rawEmail);
  if (!email) throw new AppError("bad_request", "Enter a valid email address.");
  if (email === byEmail) throw new AppError("conflict", "You can't remove yourself as an admin.");
  await withTransaction(db, async (client) => {
    await client.query("LOCK TABLE admins IN SHARE ROW EXCLUSIVE MODE");
    const { rows } = await client.query("SELECT 1 FROM admins WHERE email = $1", [byEmail]);
    if (rows.length === 0) throw new AppError("forbidden", "Admins only.");
    const { rowCount } = await client.query("DELETE FROM admins WHERE email = $1", [email]);
    if (!rowCount) throw new AppError("not_found", "That email isn't an admin.");
  });
}
