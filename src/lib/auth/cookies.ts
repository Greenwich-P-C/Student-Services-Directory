import { isProduction, type Env } from "@/lib/config";

export const LEGACY_AUTH_COOKIE_NAMES = ["ssd_session", "ssd_wa_pending"] as const;

export function sessionCookieName(env: Env = process.env): string {
  return isProduction(env) ? "__Host-ssd_session" : LEGACY_AUTH_COOKIE_NAMES[0];
}

export function pendingWhatsAppCookieName(env: Env = process.env): string {
  return isProduction(env) ? "__Host-ssd_wa_pending" : LEGACY_AUTH_COOKIE_NAMES[1];
}

export function authCookieOptions(maxAge: number, env: Env = process.env) {
  return { httpOnly: true, sameSite: "lax", secure: isProduction(env), path: "/", maxAge } as const;
}
