import type { HeaderGetter } from "@/lib/config";
import type { Queryable } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { sessionCookieName } from "./cookies";
import { readCookie } from "./sign-in";
import { sessionIdentity } from "./tokens";

/**
 * Who is making the request, with every role resolved in one query.
 * Businesses sign in by email; parents sign in with WhatsApp (owner decision,
 * 2026-12-01). Admins sign in with WhatsApp, or by email as a backup (owner
 * decision, 2026-12-02), so a viewer has an email or a phone hash, never both.
 */
export interface Viewer {
  /** Business and admin email sign-ins. Null for a WhatsApp sign-in. */
  email: string | null;
  /** Keyed hash of a WhatsApp sign-in's phone number, as allowlist, admin and like rows store it. */
  phoneHash: Buffer | null;
  isAdmin: boolean;
  /**
   * The admin's email on the admin list, however they signed in. Admin
   * writes record it (approvals, payments, added admins). Null for non-admins.
   */
  adminEmail: string | null;
  /** On the list of current parents (or an admin with a WhatsApp number), so may like. */
  isApprovedParent: boolean;
  businessId: string | null;
  /**
   * The proof sequence value of the WhatsApp code behind this session.
   * Admin rights need a code issued after the admin's
   * number was set, and admin-list writes re-check it (see `removeAdmin`).
   * Null for email and for older sessions.
   */
  phoneProofSeq: number | null;
}

/** A business or admin signed in by email. */
export type EmailViewer = Viewer & { email: string };

/** An admin, signed in by email or WhatsApp. */
export type AdminViewer = Viewer & { isAdmin: true; adminEmail: string };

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
    adminEmail: row.is_admin ? email : null,
    isApprovedParent: false,
    businessId: row.business_id,
    phoneProofSeq: null,
  };
}

/**
 * A WhatsApp sign-in. It is an admin only if the number is on an admin row
 * and the code that proved the number was issued after that number was set.
 * A session that already existed when the number was added, a code sent
 * before then but collected later, and a session from before the number was
 * moved, or cleared and set again, never gain admin rights. Both events take
 * values from one database sequence, so "after" is exact. Without
 * `phoneProofSeq` it is never an admin.
 */
export async function viewerForPhoneHash(
  db: Queryable,
  phoneHash: Buffer,
  phoneProofSeq: number | null = null,
): Promise<Viewer> {
  const { rows } = await db.query<{ is_parent: boolean; admin_email: string | null }>(
    `SELECT (EXISTS (SELECT 1 FROM allowlist_phones WHERE phone_hash = $1)
             OR EXISTS (SELECT 1 FROM admins WHERE phone_hash = $1)) AS is_parent,
            (SELECT email FROM admins WHERE phone_hash = $1 AND phone_set_seq < $2::bigint) AS admin_email`,
    [phoneHash, phoneProofSeq],
  );
  const row = rows[0]!;
  return {
    email: null,
    phoneHash,
    isAdmin: row.admin_email !== null,
    adminEmail: row.admin_email,
    isApprovedParent: row.is_parent,
    businessId: null,
    phoneProofSeq,
  };
}

export async function getViewer(
  db: Queryable,
  headers: HeaderGetter,
  now: Date = new Date(),
): Promise<Viewer | null> {
  const identity = await sessionIdentity(db, readCookie(headers, sessionCookieName()), now);
  if (!identity) return null;
  return identity.kind === "email"
    ? viewerForEmail(db, identity.email)
    : viewerForPhoneHash(db, identity.phoneHash, identity.proofSeq);
}

export async function requireViewer(db: Queryable, headers: HeaderGetter, now?: Date): Promise<Viewer> {
  const viewer = await getViewer(db, headers, now);
  if (!viewer) throw new AppError("unauthenticated", "Sign in first.");
  return viewer;
}

export function isEmailViewer(viewer: Viewer | null): viewer is EmailViewer {
  return typeof viewer?.email === "string";
}

export function isAdminViewer(viewer: Viewer | null): viewer is AdminViewer {
  return viewer?.isAdmin === true && typeof viewer.adminEmail === "string";
}

/** Business features need an email sign-in; a WhatsApp sign-in can't use them. */
export async function requireEmailViewer(db: Queryable, headers: HeaderGetter, now?: Date): Promise<EmailViewer> {
  const viewer = await requireViewer(db, headers, now);
  if (!isEmailViewer(viewer)) {
    throw new AppError("forbidden", "Providers sign in with email. Sign out and sign in with your email.");
  }
  return viewer;
}

export async function requireAdmin(db: Queryable, headers: HeaderGetter, now?: Date): Promise<AdminViewer> {
  const viewer = await requireViewer(db, headers, now);
  if (!isAdminViewer(viewer)) throw new AppError("forbidden", "Admins only.");
  return viewer;
}
