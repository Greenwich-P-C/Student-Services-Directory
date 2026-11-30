import type pg from "pg";
import { withTransaction, type Queryable } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { normalizeEmail } from "@/lib/email";

export async function listAdmins(db: Queryable): Promise<{ email: string; addedBy: string | null }[]> {
  const { rows } = await db.query<{ email: string; added_by: string | null }>(
    "SELECT email, added_by FROM admins ORDER BY email",
  );
  return rows.map((r) => ({ email: r.email, addedBy: r.added_by }));
}

export async function addAdmin(db: Queryable, byEmail: string, rawEmail: unknown): Promise<string> {
  const email = normalizeEmail(rawEmail);
  if (!email) throw new AppError("bad_request", "Enter a valid email address.");
  await db.query("INSERT INTO admins (email, added_by) VALUES ($1, $2) ON CONFLICT (email) DO NOTHING", [
    email,
    byEmail,
  ]);
  return email;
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
