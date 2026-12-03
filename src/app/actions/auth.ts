"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { authCookieOptions, pendingWhatsAppCookieName, sessionCookieName } from "@/lib/auth/cookies";
import {
  completeSignIn,
  readCookie,
  requestSignIn,
  requesterAddress,
  safeNextPath,
} from "@/lib/auth/sign-in";
import { deleteAllSessions, deleteSession } from "@/lib/auth/tokens";
import {
  collectWhatsAppSignIn,
  hasPhoneSession,
  pendingWhatsAppSignIn,
  recordWhatsAppMessage,
  signInMessageText,
  startWhatsAppSignIn,
  WHATSAPP_CODE_TTL_MS,
  whatsAppSimulationEnabled,
} from "@/lib/auth/whatsapp";
import { requestNow } from "@/lib/clock";
import { getDb } from "@/lib/db/pool";
import { isAppError } from "@/lib/errors";
import { clearSessionCookie, formString, setSessionCookie } from "@/lib/page";
import { normalizePhone } from "@/lib/phone";

export interface SignInFormState {
  error?: string;
  email?: string;
}

/** Ask for a magic link. Same answer for every valid email. */
export async function requestLinkAction(_prev: SignInFormState, form: FormData): Promise<SignInFormState> {
  const email = formString(form, "email");
  const next = safeNextPath(formString(form, "next"));
  const h = await headers();
  try {
    await requestSignIn(getDb(), { email, next, now: requestNow(h), requester: requesterAddress(h) });
  } catch (error) {
    if (isAppError(error)) return { error: error.message, email };
    throw error;
  }
  redirect("/sign-in/check");
}

/** Second step of the magic link: a button press, so link scanners can't use it up. */
export async function finishSignInAction(form: FormData): Promise<void> {
  const token = formString(form, "token");
  const next = safeNextPath(formString(form, "next"));
  const h = await headers();
  const signedIn = await completeSignIn(getDb(), token, requestNow(h));
  // Keep the destination, so a fresh link still goes where the old one would have.
  if (!signedIn) {
    redirect(next === "/" ? "/sign-in/email?expired=1" : `/sign-in/email?next=${encodeURIComponent(next)}&expired=1`);
  }
  await setSessionCookie(signedIn.sessionSecret);
  redirect(next);
}

function whatsAppPage(next: string, flag?: "waiting" | "expired" | "busy" | "unrecognised"): string {
  const params = new URLSearchParams();
  if (next !== "/") params.set("next", next);
  if (flag) params.set(flag, "1");
  const query = params.toString();
  return `/sign-in/whatsapp${query ? `?${query}` : ""}`;
}

/** Parents: get a code to send from WhatsApp. A browser with a live code keeps it. */
export async function startWhatsAppAction(form: FormData): Promise<void> {
  const next = safeNextPath(formString(form, "next"));
  const h = await headers();
  const now = requestNow(h);
  const db = getDb();
  const jar = await cookies();
  const existing = await pendingWhatsAppSignIn(db, jar.get(pendingWhatsAppCookieName())?.value, now);
  if (existing && !existing.refused) redirect(whatsAppPage(next));
  let cookie: string;
  try {
    cookie = (await startWhatsAppSignIn(db, requesterAddress(h), now)).cookie;
  } catch (error) {
    if (isAppError(error) && error.code === "rate_limited") redirect(whatsAppPage(next, "busy"));
    throw error;
  }
  jar.set(pendingWhatsAppCookieName(), cookie, authCookieOptions(WHATSAPP_CODE_TTL_MS / 1000));
  redirect(whatsAppPage(next));
}

/** "I've sent it": the no-JavaScript way to finish; the waiting page also polls. */
export async function finishWhatsAppAction(form: FormData): Promise<void> {
  const next = safeNextPath(formString(form, "next"));
  const h = await headers();
  const jar = await cookies();
  const db = getDb();
  const now = requestNow(h);
  const result = await collectWhatsAppSignIn(db, jar.get(pendingWhatsAppCookieName())?.value, now);
  if (result.status === "pending") redirect(whatsAppPage(next, "waiting"));
  // Leave the pending cookie alone on refusal so another waiting tab in the
  // same browser also receives "unrecognised" instead of "expired";
  // `pendingWhatsAppSignIn` ignores refused rows, so asking for a new code
  // replaces it cleanly.
  if (result.status === "unrecognised") redirect(whatsAppPage(next, "unrecognised"));
  if (result.status === "expired") {
    // The pending cookie stays: another tab may have just replaced it with
    // a new code. The waiting page's poll may have collected this one first.
    if (await hasPhoneSession(db, jar.get(sessionCookieName())?.value, now)) redirect(next);
    redirect(whatsAppPage(next, "expired"));
  }
  jar.set(pendingWhatsAppCookieName(), "", authCookieOptions(0));
  await setSessionCookie(result.sessionSecret);
  redirect(next);
}

/** Development and E2E only: act as if `phone` sent this browser's code from WhatsApp. */
export async function simulateWhatsAppAction(form: FormData): Promise<void> {
  const next = safeNextPath(formString(form, "next"));
  if (!whatsAppSimulationEnabled()) redirect(whatsAppPage(next));
  const h = await headers();
  const now = requestNow(h);
  const db = getDb();
  const pending = await pendingWhatsAppSignIn(db, (await cookies()).get(pendingWhatsAppCookieName())?.value, now);
  const phone = normalizePhone(formString(form, "phone"));
  if (pending && phone) {
    await recordWhatsAppMessage(db, { from: phone.slice(1), text: signInMessageText(pending.code) }, now);
  }
  redirect(whatsAppPage(next));
}

export async function signOut(): Promise<void> {
  const h = await headers();
  await deleteSession(getDb(), readCookie(h, sessionCookieName()));
  await clearSessionCookie();
  redirect("/");
}

/** Sign this account out on every device, e.g. after losing a phone. */
export async function signOutEverywhere(): Promise<void> {
  const h = await headers();
  await deleteAllSessions(getDb(), readCookie(h, sessionCookieName()), requestNow(h));
  await clearSessionCookie();
  redirect("/");
}
