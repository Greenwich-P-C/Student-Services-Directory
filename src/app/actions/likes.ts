"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { safeNextPath } from "@/lib/auth/sign-in";
import { revalidatePublicDirectory } from "@/lib/cache";
import { isAppError } from "@/lib/errors";
import { likeListing, unlikeListing } from "@/lib/likes";
import { formString, requestContext } from "@/lib/page";

function withNotice(path: string, notice: string, anchor: string): string {
  const url = new URL(path, "http://local");
  url.searchParams.set("notice", notice);
  return `${url.pathname}${url.search}#${anchor}`;
}

/** Like or unlike from a plain form, so it works without JavaScript. */
export async function likeAction(form: FormData): Promise<void> {
  const listingId = formString(form, "listingId");
  const back = safeNextPath(formString(form, "back"));
  const anchor = `listing-${listingId}`;
  const { db, now, viewer } = await requestContext();
  if (!viewer) redirect(`/sign-in/whatsapp?next=${encodeURIComponent(back)}`);
  try {
    if (formString(form, "intent") === "unlike") await unlikeListing(db, viewer, listingId);
    else await likeListing(db, viewer, listingId, now);
  } catch (error) {
    if (isAppError(error) && error.code === "forbidden") redirect(withNotice(back, "not-on-list", anchor));
    if (isAppError(error) && error.code === "not_found") redirect(withNotice(back, "gone", anchor));
    throw error;
  }
  // Revalidate both the browse directory (including the ISR route) and the listing detail page.
  const backPath = new URL(back, "http://local").pathname;
  revalidatePublicDirectory(listingId);
  if (backPath !== "/" && backPath !== `/listings/${listingId}`) revalidatePath(backPath);
  redirect(`${back}#${anchor}`);
}
