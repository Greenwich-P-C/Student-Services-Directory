import type { HeaderGetter } from "@/lib/config";
import type { Queryable } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { hashEmail } from "@/lib/email-hash";
import { readCookie, SESSION_COOKIE } from "./sign-in";
import { sessionEmail } from "./tokens";

/** Who is making the request, with every role resolved in one query. */
export interface Viewer {
  email: string;
  /** What allowlist and like rows store in place of the email. */
  emailHash: Buffer;
  isAdmin: boolean;
  /** On the list of current parents, so may like. */
  isApprovedParent: boolean;
  businessId: string | null;
}

export async function viewerForEmail(db: Queryable, email: string): Promise<Viewer> {
  const emailHash = hashEmail(email);
  const { rows } = await db.query<{ is_admin: boolean; is_parent: boolean; business_id: string | null }>(
    `SELECT EXISTS (SELECT 1 FROM admins WHERE email = $1) AS is_admin,
            EXISTS (SELECT 1 FROM allowlist_emails WHERE email_hash = $2) AS is_parent,
            (SELECT id FROM businesses WHERE email = $1) AS business_id`,
    [email, emailHash],
  );
  const row = rows[0]!;
  return {
    email,
    emailHash,
    isAdmin: row.is_admin,
    isApprovedParent: row.is_parent,
    businessId: row.business_id,
  };
}

export async function getViewer(
  db: Queryable,
  headers: HeaderGetter,
  now: Date = new Date(),
): Promise<Viewer | null> {
  const email = await sessionEmail(db, readCookie(headers, SESSION_COOKIE), now);
  return email ? viewerForEmail(db, email) : null;
}

export async function requireViewer(db: Queryable, headers: HeaderGetter, now?: Date): Promise<Viewer> {
  const viewer = await getViewer(db, headers, now);
  if (!viewer) throw new AppError("unauthenticated", "Sign in first.");
  return viewer;
}

export async function requireAdmin(db: Queryable, headers: HeaderGetter, now?: Date): Promise<Viewer> {
  const viewer = await requireViewer(db, headers, now);
  if (!viewer.isAdmin) throw new AppError("forbidden", "Admins only.");
  return viewer;
}
