import type { HeaderGetter } from "@/lib/config";
import type { Queryable } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { readCookie, SESSION_COOKIE } from "./sign-in";
import { sessionIdentity } from "./tokens";

/**
 * Who is making the request, with every role resolved in one query.
 * Businesses and admins sign in by email; parents sign in with WhatsApp
 * (owner decision, 2026-12-01), so a viewer has an email or a phone hash,
 * never both.
 */
export interface Viewer {
  /** Business and admin sign-ins. Null for a parent signed in with WhatsApp. */
  email: string | null;
  /** Keyed hash of a WhatsApp parent's phone number, as allowlist and like rows store it. */
  phoneHash: Buffer | null;
  isAdmin: boolean;
  /** On the list of current parents, so may like. */
  isApprovedParent: boolean;
  businessId: string | null;
}

/** A business or admin: someone signed in by email. */
export type EmailViewer = Viewer & { email: string };

export async function viewerForEmail(db: Queryable, email: string): Promise<EmailViewer> {
  const { rows } = await db.query<{ is_admin: boolean; business_id: string | null }>(
    `SELECT EXISTS (SELECT 1 FROM admins WHERE email = $1) AS is_admin,
            (SELECT id FROM businesses WHERE email = $1) AS business_id`,
    [email],
  );
  const row = rows[0]!;
  return {
    email,
    phoneHash: null,
    isAdmin: row.is_admin,
    isApprovedParent: false,
    businessId: row.business_id,
  };
}

export async function viewerForPhoneHash(db: Queryable, phoneHash: Buffer): Promise<Viewer> {
  const { rows } = await db.query<{ is_parent: boolean }>(
    "SELECT EXISTS (SELECT 1 FROM allowlist_phones WHERE phone_hash = $1) AS is_parent",
    [phoneHash],
  );
  return { email: null, phoneHash, isAdmin: false, isApprovedParent: rows[0]!.is_parent, businessId: null };
}

export async function getViewer(
  db: Queryable,
  headers: HeaderGetter,
  now: Date = new Date(),
): Promise<Viewer | null> {
  const identity = await sessionIdentity(db, readCookie(headers, SESSION_COOKIE), now);
  if (!identity) return null;
  return identity.kind === "email" ? viewerForEmail(db, identity.email) : viewerForPhoneHash(db, identity.phoneHash);
}

export async function requireViewer(db: Queryable, headers: HeaderGetter, now?: Date): Promise<Viewer> {
  const viewer = await getViewer(db, headers, now);
  if (!viewer) throw new AppError("unauthenticated", "Sign in first.");
  return viewer;
}

export function isEmailViewer(viewer: Viewer | null): viewer is EmailViewer {
  return typeof viewer?.email === "string";
}

/** Business features need an email sign-in; a WhatsApp parent sign-in can't use them. */
export async function requireEmailViewer(db: Queryable, headers: HeaderGetter, now?: Date): Promise<EmailViewer> {
  const viewer = await requireViewer(db, headers, now);
  if (!isEmailViewer(viewer)) {
    throw new AppError("forbidden", "Providers and admins sign in with email. Sign out and sign in with your email.");
  }
  return viewer;
}

export async function requireAdmin(db: Queryable, headers: HeaderGetter, now?: Date): Promise<EmailViewer> {
  const viewer = await requireViewer(db, headers, now);
  if (!isEmailViewer(viewer) || !viewer.isAdmin) throw new AppError("forbidden", "Admins only.");
  return viewer;
}
