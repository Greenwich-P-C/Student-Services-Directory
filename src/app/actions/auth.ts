"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import {
  completeSignIn,
  readCookie,
  requestSignIn,
  requesterAddress,
  safeNextPath,
  SESSION_COOKIE,
} from "@/lib/auth/sign-in";
import { deleteAllSessions, deleteSession } from "@/lib/auth/tokens";
import { requestNow } from "@/lib/clock";
import { getDb } from "@/lib/db/pool";
import { isAppError } from "@/lib/errors";
import { clearSessionCookie, formString, setSessionCookie } from "@/lib/page";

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
  if (!signedIn) redirect("/sign-in?expired=1");
  await setSessionCookie(signedIn.sessionSecret);
  redirect(next);
}

export async function signOut(): Promise<void> {
  const h = await headers();
  await deleteSession(getDb(), readCookie(h, SESSION_COOKIE));
  await clearSessionCookie();
  redirect("/");
}

/** Sign this account out on every device, e.g. after losing a phone. */
export async function signOutEverywhere(): Promise<void> {
  const h = await headers();
  await deleteAllSessions(getDb(), readCookie(h, SESSION_COOKIE), requestNow(h));
  await clearSessionCookie();
  redirect("/");
}
