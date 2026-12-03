import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { getViewer, isAdminViewer, isEmailViewer, type AdminViewer, type EmailViewer, type Viewer } from "@/lib/auth/viewer";
import { authCookieOptions, LEGACY_AUTH_COOKIE_NAMES, sessionCookieName } from "@/lib/auth/cookies";
import { SESSION_TTL_MS } from "@/lib/auth/tokens";
import { requestNow } from "@/lib/clock";
import { isProduction } from "@/lib/config";
import { getDb } from "@/lib/db/pool";

/** Everything a page or server action needs about the current request. */
export async function requestContext() {
  const h = await headers();
  const db = getDb();
  const now = requestNow(h);
  const viewer = await getViewer(db, h, now);
  return { db, headers: h, now, viewer };
}

/** For pages behind sign-in: send anyone else to sign in, then back here. */
export async function requireSignedIn(next: string) {
  const ctx = await requestContext();
  if (!ctx.viewer) redirect(`/sign-in?next=${encodeURIComponent(next)}`);
  return { ...ctx, viewer: ctx.viewer as Viewer };
}

/**
 * For business pages: an email sign-in. Someone signed in with WhatsApp is
 * sent to the email sign-in page instead.
 */
export async function requireEmailSignedIn(next: string) {
  const ctx = await requestContext();
  if (!isEmailViewer(ctx.viewer)) {
    redirect(`/sign-in/email?next=${encodeURIComponent(next)}${ctx.viewer ? "&use=email" : ""}`);
  }
  return { ...ctx, viewer: ctx.viewer as EmailViewer };
}

/**
 * For admin pages: a sign-in first (WhatsApp, or email as a backup), then
 * the admin list. Non-admins get `viewer.isAdmin === false` and the page
 * shows "Admins only".
 */
export async function requireAdminPage(next: string) {
  const ctx = await requireSignedIn(next);
  let pendingCount = 0;
  if (ctx.viewer.isAdmin) {
    const { rows } = await ctx.db.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM listing_revisions WHERE status = 'pending'",
    );
    pendingCount = rows[0]?.count ?? 0;
  }
  return { ...ctx, pendingCount };
}

/** Server-side metadata for admin routes: non-admins always get "Admins only". */
export async function adminPageMetadata(title: string): Promise<Metadata> {
  const { viewer } = await requestContext();
  return { title: viewer?.isAdmin ? title : "Admins only" };
}

/** For admin server actions: refuse anyone not on the admin list. */
export async function requireAdminAction() {
  const ctx = await requestContext();
  if (!ctx.viewer) redirect("/sign-in?next=/admin");
  if (!isAdminViewer(ctx.viewer)) redirect("/admin");
  return { ...ctx, viewer: ctx.viewer as AdminViewer };
}

export async function setSessionCookie(secret: string | null) {
  const jar = await cookies();
  const maxAge = secret === null ? 0 : SESSION_TTL_MS / 1000;
  jar.set(sessionCookieName(), secret ?? "", authCookieOptions(maxAge));
  if (isProduction()) {
    for (const name of LEGACY_AUTH_COOKIE_NAMES) jar.set(name, "", authCookieOptions(0));
  }
}

export async function clearSessionCookie() {
  await setSessionCookie(null);
}

/** Read a single string from FormData; anything else is "". */
export function formString(form: FormData, key: string): string {
  const value = form.get(key);
  return typeof value === "string" ? value : "";
}
