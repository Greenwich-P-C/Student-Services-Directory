"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { revalidatePublicDirectory } from "@/lib/cache";
import { AppError, isAppError } from "@/lib/errors";
import { notifyAdminsOfSubmission } from "@/lib/email/notifications";
import { createListing, deleteOwnListing, parseListingInput, submitRevision } from "@/lib/listings/editor";
import { listingFormToInput, formValues } from "@/lib/listings/form";
import { LOGO_MAX_BYTES, uploadLogo } from "@/lib/listings/logos";
import { isEmailViewer } from "@/lib/auth/viewer";
import { requestContext } from "@/lib/page";

export interface EditorState {
  error?: string;
  fieldErrors?: Record<string, string[]>;
  values?: Record<string, string>;
  /** Bumped on every failed attempt, so the form remounts with what was typed. */
  attempt?: number;
}

/** Create a listing or submit an edit. Both wait for an admin's approval. */
export async function saveListingAction(prev: EditorState, form: FormData): Promise<EditorState> {
  const { db, now, viewer } = await requestContext();
  if (!isEmailViewer(viewer)) redirect("/sign-in/email?next=/business&use=email");
  const listingId = typeof form.get("listingId") === "string" ? (form.get("listingId") as string) : "";
  const values = formValues(form);
  try {
    const raw = listingFormToInput(form);
    const logo = form.get("logo");
    if (logo instanceof File && logo.size > 0) {
      if (logo.size > LOGO_MAX_BYTES) throw new AppError("bad_request", "Logos can be at most 200 KB.");
      raw.logoId = await uploadLogo(db, viewer.email, new Uint8Array(await logo.arrayBuffer()));
    }
    if (form.get("removeLogo") === "on") raw.logoId = null;
    const input = parseListingInput(raw);
    let savedListingId = listingId;
    if (listingId) {
      await submitRevision(db, viewer.email, listingId, input, now);
    } else {
      const created = await createListing(db, viewer.email, input, now);
      savedListingId = created.listingId;
    }
    await notifyAdminsOfSubmission(
      db,
      {
        listingId: savedListingId,
        listingName: input.name,
        businessEmail: viewer.email,
        kind: listingId ? "edit" : "new",
      },
      { now },
    );
  } catch (error) {
    if (isAppError(error)) {
      const details = error.details as z.core.$ZodFlattenedError<unknown> | undefined;
      return {
        error: error.message,
        fieldErrors: details && "fieldErrors" in details ? (details.fieldErrors as Record<string, string[]>) : undefined,
        values,
        attempt: (prev.attempt ?? 0) + 1,
      };
    }
    throw error;
  }
  redirect(`/business?saved=${listingId ? "edit" : "new"}`);
}

/** Immediately soft-delete an owned listing and withdraw any pending revision. */
export async function deleteListingAction(form: FormData) {
  const { db, now, viewer } = await requestContext();
  if (!isEmailViewer(viewer)) redirect("/sign-in/email?next=/business&use=email");
  const listingId = typeof form.get("listingId") === "string" ? (form.get("listingId") as string) : "";
  await deleteOwnListing(db, viewer.email, listingId, now);
  revalidatePublicDirectory(listingId);
  redirect("/business?saved=deleted");
}
