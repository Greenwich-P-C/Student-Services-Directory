import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { getViewer, type Viewer } from "@/lib/auth/viewer";
import { SESSION_COOKIE } from "@/lib/auth/sign-in";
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
 * For admin pages: sign-in first, then the admin list. Non-admins get
 * `viewer.isAdmin === false` and the page shows "Admins only".
 */
export async function requireAdminPage(next: string) {
  return requireSignedIn(next);
}

/** For admin server actions: refuse anyone not on the admin list. */
export async function requireAdminAction() {
  const ctx = await requestContext();
  if (!ctx.viewer) redirect("/sign-in?next=/admin");
  if (!ctx.viewer.isAdmin) redirect("/admin");
  return { ...ctx, viewer: ctx.viewer as Viewer };
}

export async function setSessionCookie(secret: string) {
  (await cookies()).set(SESSION_COOKIE, secret, {
    httpOnly: true,
    sameSite: "lax",
    secure: isProduction(),
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

export async function clearSessionCookie() {
  (await cookies()).set(SESSION_COOKIE, "", { httpOnly: true, sameSite: "lax", secure: isProduction(), path: "/", maxAge: 0 });
}

/** Read a single string from FormData; anything else is "". */
export function formString(form: FormData, key: string): string {
  const value = form.get(key);
  return typeof value === "string" ? value : "";
}
