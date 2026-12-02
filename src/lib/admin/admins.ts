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

/** Who is asking for an admin-list change, as re-checked under its locks. */
export interface AdminCaller {
  email: string;
  /** Set for a WhatsApp sign-in: the number and its code's proof sequence value. */
  phone?: { hash: Buffer; proofSeq: number } | null;
}

/**
 * Run a change to the admin list. Every change takes the same two locks in
 * the same order, so changes run one at a time and can't deadlock:
 *
 * - `whatsapp_sign_ins` first, so a number set here takes its place in the
 *   proof sequence while no sign-in code can be issued: a code issued before
 *   it gets a smaller value, and one issued after it a larger one, even
 *   across servers and concurrent requests (see migration 0014);
 * - then `admins`, where the caller is checked again: a change that waited
 *   behind another, such as one removing the caller or their number, runs
 *   only if the caller is still an admin by the same sign-in.
 */
async function withAdminChange<T>(
  db: pg.Pool,
  by: AdminCaller,
  change: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  try {
    return await withTransaction(db, async (client) => {
      await client.query("LOCK TABLE whatsapp_sign_ins IN SHARE ROW EXCLUSIVE MODE");
      await client.query("LOCK TABLE admins IN SHARE ROW EXCLUSIVE MODE");
      const { rows } = await client.query(
        `SELECT 1 FROM admins
          WHERE email = $1
            AND ($2::bytea IS NULL OR (phone_hash = $2::bytea AND phone_set_seq < $3::bigint))`,
        [by.email, by.phone?.hash ?? null, by.phone?.proofSeq ?? null],
      );
      if (rows.length === 0) throw new AppError("forbidden", "Admins only.");
      return change(client);
    });
  } catch (error) {
    if (isTakenNumber(error)) throw new AppError("conflict", TAKEN_NUMBER);
    throw error;
  }
}

/**
 * Add an admin by email, optionally with the WhatsApp number they sign in
 * with. Adding someone who is already an admin changes nothing, except that a
 * number fills in a missing one. A different number from the one they have is
 * refused: Change WhatsApp replaces a number.
 */
export async function addAdmin(db: pg.Pool, by: AdminCaller, rawEmail: unknown, rawPhone?: unknown): Promise<string> {
  const email = normalizeEmail(rawEmail);
  if (!email) throw new AppError("bad_request", "Enter a valid email address.");
  const phoneHash = optionalPhoneHash(rawPhone);
  const kept = await withAdminChange(db, by, async (client) => {
    const { rows } = await client.query<{ phone_hash: Buffer | null }>(
      `INSERT INTO admins (email, added_by, phone_hash, phone_set_seq)
       VALUES ($1, $2, $3::bytea, CASE WHEN $3::bytea IS NULL THEN NULL ELSE nextval('whatsapp_proof_seq') END)
       ON CONFLICT (email) DO UPDATE
         SET phone_hash = COALESCE(admins.phone_hash, EXCLUDED.phone_hash),
             phone_set_seq = COALESCE(admins.phone_set_seq, EXCLUDED.phone_set_seq)
       RETURNING phone_hash`,
      [email, by.email, phoneHash],
    );
    return rows[0]?.phone_hash ?? null;
  });
  if (phoneHash && !(kept && kept.equals(phoneHash))) {
    throw new AppError(
      "conflict",
      "That person is already an admin with a different WhatsApp number. Use Change WhatsApp on their entry instead.",
    );
  }
  return email;
}

/**
 * Set or replace the WhatsApp number an admin signs in with. Only sessions
 * whose code was issued after a new number is set get admin rights, so
 * sessions on the old number, and earlier sessions on the new one, don't.
 * Saving the same number again changes nothing.
 */
export async function setAdminPhone(db: pg.Pool, by: AdminCaller, rawEmail: unknown, rawPhone: unknown): Promise<void> {
  const email = normalizeEmail(rawEmail);
  if (!email) throw new AppError("bad_request", "Enter a valid email address.");
  const phoneHash = optionalPhoneHash(rawPhone);
  if (!phoneHash) throw new AppError("bad_request", INVALID_PHONE);
  const rowCount = await withAdminChange(db, by, async (client) => {
    const result = await client.query(
      `UPDATE admins
          SET phone_set_seq = CASE WHEN phone_hash IS DISTINCT FROM $1::bytea
                                   THEN nextval('whatsapp_proof_seq') ELSE phone_set_seq END,
              phone_hash = $1::bytea
        WHERE email = $2`,
      [phoneHash, email],
    );
    return result.rowCount;
  });
  if (!rowCount) throw new AppError("not_found", "That email isn't an admin.");
}

/** Stop an admin signing in with WhatsApp. Their email link still works. */
export async function clearAdminPhone(db: pg.Pool, by: AdminCaller, rawEmail: unknown): Promise<void> {
  const email = normalizeEmail(rawEmail);
  if (!email) throw new AppError("bad_request", "Enter a valid email address.");
  const rowCount = await withAdminChange(db, by, async (client) => {
    const result = await client.query("UPDATE admins SET phone_hash = NULL, phone_set_seq = NULL WHERE email = $1", [
      email,
    ]);
    return result.rowCount;
  });
  if (!rowCount) throw new AppError("not_found", "That email isn't an admin.");
}

/**
 * Remove an admin. Admins can't remove themselves, and admin-list changes
 * run one at a time with the caller re-checked under the locks, so two
 * admins removing each other can't leave the list empty. A remover signed in
 * with WhatsApp must still hold that number's admin rights at that moment.
 */
export async function removeAdmin(db: pg.Pool, by: AdminCaller, rawEmail: unknown): Promise<void> {
  const email = normalizeEmail(rawEmail);
  if (!email) throw new AppError("bad_request", "Enter a valid email address.");
  if (email === by.email) throw new AppError("conflict", "You can't remove yourself as an admin.");
  const rowCount = await withAdminChange(db, by, async (client) => {
    const result = await client.query("DELETE FROM admins WHERE email = $1", [email]);
    return result.rowCount;
  });
  if (!rowCount) throw new AppError("not_found", "That email isn't an admin.");
}

/** The caller of an admin-list change, from the signed-in admin. */
export function adminCaller(viewer: {
  adminEmail: string;
  phoneHash: Buffer | null;
  phoneProofSeq: number | null;
}): AdminCaller {
  return {
    email: viewer.adminEmail,
    phone:
      viewer.phoneHash && viewer.phoneProofSeq
        ? { hash: viewer.phoneHash, proofSeq: viewer.phoneProofSeq }
        : null,
  };
}
