"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { addAdmin, adminCaller, clearAdminPhone, removeAdmin, setAdminPhone } from "@/lib/admin/admins";
import { revalidatePublicDirectory } from "@/lib/cache";
import {
  addAllowlistPhone,
  ALLOWLIST_CSV_MAX_BYTES,
  computeAllowlistFingerprint,
  parseAllowlistCsv,
  parsePastedPhones,
  removeAllowlistPhone,
  replaceAllowlistHashes,
  requirePreviewFingerprint,
  type ParsedAllowlist,
} from "@/lib/admin/allowlist";
import { hashPhone } from "@/lib/phone";
import { approveRevision, rejectRevision, setListingFeatured } from "@/lib/admin/approvals";
import { createCategory, deleteCategory, renameCategory } from "@/lib/admin/categories";
import {
  adminEditLiveListing,
  adminSaveAndApprovePending,
  adminUpdatePendingRevision,
  parseAdminListingInput,
} from "@/lib/admin/editor";
import { recordEntitlement } from "@/lib/admin/entitlements";
import { parseCampScheduleForm, saveCampSchedule } from "@/lib/calendar/camp-store";
import { CALENDAR_YEARS } from "@/lib/calendar/school-dates";
import { removePcEvent, saveCalendarTerm, savePcEvent, setCalendarPupilFree, setImportedEventHidden } from "@/lib/calendar/store";
import { requestNow, testHooksEnabled } from "@/lib/clock";
import { isFreeListingsMode } from "@/lib/config";
import { notifyBusinessOfDecision } from "@/lib/email/notifications";
import { AppError, isAppError } from "@/lib/errors";
import { formValues, listingFormToInput } from "@/lib/listings/form";
import { formString, requireAdminAction } from "@/lib/page";
import { syncSchoolYearFromNswDoe } from "@/lib/time/school-years";
import type { EditorState } from "./business";
import { z } from "zod";

/**
 * Run an admin write, then come back to `path` with a flash message. The
 * write may return its own success message.
 */
async function attempt(path: string, ok: string, fn: () => Promise<unknown>): Promise<never> {
  let message: string;
  let kind: "ok" | "error";
  try {
    const result = await fn();
    revalidatePublicDirectory();
    message = typeof result === "string" ? result : ok;
    kind = "ok";
  } catch (error) {
    if (!isAppError(error)) throw error;
    message = error.message;
    kind = "error";
  }
  redirect(`${path}${path.includes("?") ? "&" : "?"}${kind}=${encodeURIComponent(message)}`);
}

const calendarDate = z.iso.date();
const calendarChangeSchema = z.discriminatedUnion("intent", [
  z.object({ intent: z.literal("save-pc"), id: z.uuid().optional(), day: calendarDate, title: z.string().trim().min(1).max(180),
    startTime: z.union([z.literal(""), z.string().regex(/^(0\d|1\d|2[0-3]):[0-5]\d$/)]) }),
  z.object({ intent: z.literal("remove-pc"), id: z.uuid() }),
  z.object({ intent: z.enum(["hide-imported", "restore-imported"]), day: calendarDate, title: z.string().trim().min(1).max(500) }),
  z.object({ intent: z.enum(["add-pupil-free", "remove-pupil-free", "reset-pupil-free"]), day: calendarDate }),
  z.object({ intent: z.literal("save-term"), term: z.coerce.number().int().min(1).max(4),
    staffStart: calendarDate, studentStart: calendarDate, studentEnd: calendarDate }),
]);

export async function changeCalendarAction(form: FormData) {
  const { db, viewer, headers } = await requireAdminAction();
  const parsed = calendarChangeSchema.safeParse(Object.fromEntries(form));
  const change = parsed.data;
  const requestedYear = change && "day" in change ? change.day.slice(0, 4) : formString(form, "year");
  const year = CALENDAR_YEARS.find(item => String(item) === requestedYear);
  await attempt(year ? `/admin/calendar?year=${year}` : "/admin/calendar", "Calendar updated.", async () => {
    if (!change || !year) throw new AppError("bad_request", "Check the calendar details and dates.");
    switch (change.intent) {
      case "save-pc":
        await savePcEvent(db, viewer.adminEmail, { ...change, startTime: change.startTime || null });
        break;
      case "remove-pc":
        await removePcEvent(db, change.id);
        break;
      case "hide-imported":
      case "restore-imported":
        await setImportedEventHidden(db, change.day, change.title, change.intent === "hide-imported");
        break;
      case "add-pupil-free":
      case "remove-pupil-free":
      case "reset-pupil-free":
        await setCalendarPupilFree(db, change.day, change.intent === "reset-pupil-free" ? null : change.intent === "add-pupil-free");
        break;
      case "save-term":
        await saveCalendarTerm(db, { ...change, year, confirmActive: form.get("confirmActive") === "on" },
          testHooksEnabled() ? () => requestNow(headers) : undefined);
        break;
    }
    revalidatePath("/calendar");
  });
}

type CampScheduleEditorPage =
  | { year: number }
  | { listingId: string; returnTo: string | null; pendingRevisionId?: string };

export async function changeCampScheduleAction(page: CampScheduleEditorPage, form: FormData) {
  const { db } = await requireAdminAction();
  const params = new URLSearchParams();
  let path = "/admin/calendar";
  let pendingRevisionId: string | undefined;
  if ("year" in page) {
    if (CALENDAR_YEARS.some(year => year === page.year)) params.set("year", String(page.year));
    const listingId = formString(form, "listingId");
    if (z.uuid().safeParse(listingId).success) params.set("camp", listingId);
  } else if (z.uuid().safeParse(page.listingId).success) {
    path = `/admin/listings/${page.listingId}`;
    form.set("listingId", page.listingId);
    if (page.returnTo) params.set("returnTo", page.returnTo);
    pendingRevisionId = page.pendingRevisionId;
  }
  const message = pendingRevisionId ? "Holiday schedule saved for publication with the listing." : "Holiday schedule updated.";
  await attempt(`${path}${params.size ? `?${params}` : ""}`, message, async () => {
    if (!("year" in page) && (!z.uuid().safeParse(page.listingId).success
      || (pendingRevisionId !== undefined && !z.uuid().safeParse(pendingRevisionId).success))) {
      throw new AppError("bad_request", "Check the listing details.");
    }
    await saveCampSchedule(db, parseCampScheduleForm(form), pendingRevisionId);
    revalidatePath("/calendar");
  });
}

function parseOptionalVersion(raw: FormDataEntryValue | null): number | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

export async function approveAction(form: FormData) {
  const { db, now, viewer } = await requireAdminAction();
  const freeMode = isFreeListingsMode();
  const expectedRaw = form.get("expectedLiveRevisionId");
  const expectedLiveRevisionId =
    typeof expectedRaw === "string" ? (expectedRaw.trim() || null) : undefined;
  const expectedPendingVersion = parseOptionalVersion(form.get("expectedPendingVersion"));
  const grantFeaturedRaw = form.get("grantFeatured");
  const grantFeaturedPresent = form.get("grantFeaturedPresent") === "1";
  const initialFeaturedRaw = form.get("initialFeatured");
  const pendingGrantFeaturedRaw = form.get("pendingGrantFeatured");
  const submittedFeatured =
    typeof grantFeaturedRaw === "string"
      ? grantFeaturedRaw === "on" || grantFeaturedRaw === "true"
      : grantFeaturedPresent
        ? false
        : undefined;
  // Preserve an unset pending Featured choice when the reviewer didn't touch the
  // checkbox, so approving an edit never clobbers another admin's Featured toggle.
  const grantFeatured =
    submittedFeatured !== undefined &&
    pendingGrantFeaturedRaw === "unset" &&
    typeof initialFeaturedRaw === "string" &&
    submittedFeatured === (initialFeaturedRaw === "true")
      ? undefined
      : submittedFeatured;
  await attempt(
    "/admin",
    freeMode
      ? "Approved and published for the current school year."
      : "Approved. The new version is live once the listing is paid for this year.",
    async () => {
      const result = await approveRevision(db, viewer.adminEmail, formString(form, "revisionId"), now, {
        expectedLiveRevisionId,
        expectedPendingVersion,
        grantFeatured,
      });
      await notifyBusinessOfDecision(
        db,
        {
          listingId: result.listingId,
          listingName: result.listingName,
          businessEmail: result.businessEmail,
          decision: "approved",
          isPublished: result.isPublished,
        },
        { now },
      );
    },
  );
}

export async function setFeaturedAction(form: FormData) {
  const { db, now, viewer } = await requireAdminAction();
  const featured = formString(form, "featured") === "true";
  await attempt(
    "/admin/listings",
    featured ? "Marked as Featured for the current school year." : "Removed Featured placement.",
    () => setListingFeatured(db, viewer.adminEmail, formString(form, "listingId"), featured, now),
  );
}

/** Save admin edits on a pending submission ("Save changes" or "Save & approve") or live listing ("Save & publish"). */
export async function adminSaveListingAction(prev: EditorState, form: FormData): Promise<EditorState> {
  const { db, now, viewer } = await requireAdminAction();
  const listingId = formString(form, "listingId");
  const intent = formString(form, "intent") || "save_pending";
  const values = formValues(form);
  const submittedFeatured = form.get("grantFeatured") === "on";
  const initialFeaturedRaw = form.get("initialFeatured");
  const pendingGrantFeaturedRaw = form.get("pendingGrantFeatured");
  const touchedFeatured =
    typeof initialFeaturedRaw !== "string" || submittedFeatured !== (initialFeaturedRaw === "true");
  // Leave live Featured (or an unset pending grant_featured) untouched when the
  // admin edited copy/metadata without changing the Featured checkbox.
  const liveFeatured = touchedFeatured ? submittedFeatured : undefined;
  const pendingFeatured =
    !touchedFeatured && pendingGrantFeaturedRaw === "unset" ? undefined : submittedFeatured;
  const expectedRaw = form.get("expectedLiveRevisionId");
  const expectedLiveRevisionId =
    typeof expectedRaw === "string" ? (expectedRaw.trim() || null) : undefined;
  const expectedPendingRaw = form.get("expectedPendingRevisionId");
  const expectedPendingRevisionId =
    typeof expectedPendingRaw === "string" ? (expectedPendingRaw.trim() || null) : undefined;
  const expectedPendingVersion = parseOptionalVersion(form.get("expectedPendingVersion"));

  try {
    const raw = listingFormToInput(form);
    if (form.get("removeLogo") === "on") raw.logoId = null;
    const input = parseAdminListingInput(raw);

    if (intent === "save_live") {
      await adminEditLiveListing(
        db,
        viewer.adminEmail,
        listingId,
        input,
        { featured: liveFeatured, expectedLiveRevisionId },
        now,
      );
    } else if (intent === "save_and_approve") {
      const result = await adminSaveAndApprovePending(
        db,
        viewer.adminEmail,
        listingId,
        input,
        {
          expectedLiveRevisionId,
          expectedPendingRevisionId,
          expectedPendingVersion,
          grantFeatured: pendingFeatured,
        },
        now,
      );
      await notifyBusinessOfDecision(
        db,
        {
          listingId: result.listingId,
          listingName: result.listingName,
          businessEmail: result.businessEmail,
          decision: "approved",
          isPublished: result.isPublished,
        },
        { now },
      );
    } else {
      await adminUpdatePendingRevision(db, listingId, input, {
        grantFeatured: pendingFeatured,
        expectedPendingRevisionId,
        expectedPendingVersion,
      });
    }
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

  if (intent === "save_live") {
    revalidatePublicDirectory(listingId);
    redirect(`/admin/listings?ok=${encodeURIComponent("Listing updated and published.")}`);
  }
  if (intent === "save_and_approve") {
    revalidatePublicDirectory(listingId);
    redirect(`/admin?ok=${encodeURIComponent("Changes saved and approved.")}`);
  }
  redirect(`/admin?ok=${encodeURIComponent("Waiting submission updated (not yet approved).")}`);
}

export async function syncSchoolYearAction(form: FormData) {
  const { db, headers } = await requireAdminAction();
  const year = Number(formString(form, "year"));
  await attempt("/admin/listings", `Checked NSW Term 1 dates for ${year}.`, async () => {
    const clock = testHooksEnabled() ? () => requestNow(headers) : undefined;
    const res = await syncSchoolYearFromNswDoe(db, year, clock);
    if (res.status === "updated") return `Updated ${res.year} Term 1 start to ${res.term1Start}.`;
    if (res.status === "frozen") {
      return res.reason === "admin_override"
        ? `${res.year} has a manual admin override (${res.term1Start}); automatic sync kept it unchanged.`
        : `${res.year} has already started (${res.term1Start}); active boundary kept unchanged.`;
    }
    return `Could not read NSW Education dates for ${res.year}; keeping ${res.term1Start}.`;
  });
}

export async function rejectAction(form: FormData) {
  const { db, now, viewer } = await requireAdminAction();
  const expectedPendingVersion = parseOptionalVersion(form.get("expectedPendingVersion"));
  await attempt("/admin", "Rejected. Any live version stays as it was.", async () => {
    const result = await rejectRevision(
      db,
      viewer.adminEmail,
      formString(form, "revisionId"),
      formString(form, "note") || null,
      now,
      { expectedPendingVersion },
    );
    await notifyBusinessOfDecision(
      db,
      {
        listingId: result.listingId,
        listingName: result.listingName,
        businessEmail: result.businessEmail,
        decision: "rejected",
        note: result.reviewNote,
      },
      { now },
    );
  });
}

export async function recordEntitlementAction(form: FormData) {
  const { db, now, viewer } = await requireAdminAction();
  const basis = formString(form, "basis");
  const input = {
    basis,
    listingId: formString(form, "listingId"),
    tier: basis === "nfp" ? undefined : formString(form, "tier"),
    year: Number(formString(form, "year")),
    paymentRef: basis === "paid" ? formString(form, "paymentRef") : undefined,
    eligibilityRef: basis === "nfp" ? formString(form, "eligibilityRef") : undefined,
  };
  await attempt("/admin/listings", "Entitlement recorded.", () => recordEntitlement(db, viewer.adminEmail, input, now));
}

export async function createCategoryAction(form: FormData) {
  const { db } = await requireAdminAction();
  await attempt("/admin/categories", "Category added.", () => createCategory(db, formString(form, "name")));
}

export async function renameCategoryAction(form: FormData) {
  const { db } = await requireAdminAction();
  await attempt("/admin/categories", "Category renamed.", () =>
    renameCategory(db, Number(formString(form, "id")), formString(form, "name")),
  );
}

export async function deleteCategoryAction(form: FormData) {
  const { db } = await requireAdminAction();
  await attempt("/admin/categories", "Category deleted.", async () => {
    const result = await deleteCategory(db, Number(formString(form, "id")));
    return result.archived ? "Archived: older listing versions still refer to it, so it is hidden instead." : undefined;
  });
}

export async function addAdminAction(form: FormData) {
  const { db, viewer } = await requireAdminAction();
  await attempt("/admin/admins", "Admin added.", () =>
    addAdmin(db, adminCaller(viewer), formString(form, "email"), formString(form, "phone")),
  );
}

export async function removeAdminAction(form: FormData) {
  const { db, viewer } = await requireAdminAction();
  await attempt("/admin/admins", "Admin removed.", () =>
    removeAdmin(db, adminCaller(viewer), formString(form, "email")),
  );
}

export async function setAdminPhoneAction(form: FormData) {
  const { db, viewer } = await requireAdminAction();
  await attempt("/admin/admins", "WhatsApp number saved. It works for WhatsApp sign-ins from now on.", () =>
    setAdminPhone(db, adminCaller(viewer), formString(form, "email"), formString(form, "phone")),
  );
}

export async function clearAdminPhoneAction(form: FormData) {
  const { db, viewer } = await requireAdminAction();
  await attempt("/admin/admins", "WhatsApp number removed. That admin can still sign in by email.", () =>
    clearAdminPhone(db, adminCaller(viewer), formString(form, "email")),
  );
}

export interface AllowlistPreview {
  error?: string;
  previewId?: number;
  inputVersion?: number;
  preview?: {
    column: string;
    rowsRead: number;
    uniquePhones: number;
    duplicatesCollapsed: number;
    invalidSkipped: number;
    currentTotal: number;
    willAdd: number;
    willRemove: number;
    unchanged: number;
    baselineFingerprint: string;
    /**
     * Keyed hashes (hex) of the numbers, carried to the confirm step. The
     * numbers themselves never go back to the browser.
     */
    phoneHashes: string[];
  };
}

/**
 * Step 1: read the uploaded CSV, or a pasted WhatsApp group member list, and
 * show counts only. Nothing is stored yet.
 */
export async function previewAllowlistAction(prev: AllowlistPreview, form: FormData): Promise<AllowlistPreview> {
  const { db } = await requireAdminAction();
  const previewId = (prev.previewId ?? 0) + 1;
  const rawVersion = Number(formString(form, "inputVersion"));
  const inputVersion = Number.isFinite(rawVersion) ? rawVersion : 0;
  const file = form.get("csv");
  const pasted = formString(form, "pasted");
  const hasFile = file instanceof File && file.size > 0;
  if (!hasFile && !pasted.trim()) {
    return {
      previewId,
      inputVersion,
      error: "Choose the family form's CSV export, or paste the WhatsApp group's member numbers.",
    };
  }
  if (hasFile && file.size > ALLOWLIST_CSV_MAX_BYTES) return { previewId, inputVersion, error: "That CSV is too large." };
  try {
    const parsed: ParsedAllowlist = hasFile
      ? parseAllowlistCsv(await file.text(), formString(form, "phoneColumn") || undefined)
      : parsePastedPhones(pasted);
    const { rows: existingRows } = await db.query<{ phone_hash: Buffer }>("SELECT phone_hash FROM allowlist_phones");
    const existingHexes = existingRows.map((r) => r.phone_hash.toString("hex"));
    const existingSet = new Set(existingHexes);
    const baselineFingerprint = computeAllowlistFingerprint(existingHexes);
    const phoneHashes = parsed.phones.map((p) => hashPhone(p).toString("hex"));
    let unchanged = 0;
    let willAdd = 0;
    for (const h of new Set(phoneHashes)) {
      if (existingSet.has(h)) unchanged++;
      else willAdd++;
    }
    const willRemove = existingSet.size - unchanged;
    return {
      previewId,
      inputVersion,
      preview: {
        column: parsed.column,
        rowsRead: parsed.rowsRead,
        uniquePhones: parsed.phones.length,
        duplicatesCollapsed: parsed.duplicatesCollapsed,
        invalidSkipped: parsed.invalidSkipped,
        currentTotal: existingSet.size,
        willAdd,
        willRemove,
        unchanged,
        baselineFingerprint,
        phoneHashes,
      },
    };
  } catch (error) {
    if (isAppError(error)) {
      const headers = (error.details as { headers?: string[] } | undefined)?.headers;
      return {
        previewId,
        inputVersion,
        error: headers?.length ? `${error.message} Columns found: ${headers.join(", ")}.` : error.message,
      };
    }
    throw error;
  }
}

/** Step 2: replace the list with the previewed numbers. */
export async function importAllowlistAction(form: FormData) {
  const { db } = await requireAdminAction();
  let hashes: unknown;
  try {
    hashes = JSON.parse(formString(form, "phoneHashes"));
  } catch {
    hashes = [];
  }
  const list = Array.isArray(hashes) ? hashes.filter((h): h is string => typeof h === "string") : [];
  await attempt("/admin/allowlist", "Replaced the parent list.", async () => {
    const baselineFingerprint = requirePreviewFingerprint(formString(form, "baselineFingerprint"));
    const r = await replaceAllowlistHashes(db, list, baselineFingerprint);
    return `Replaced the parent list: ${r.total} parents (${r.added} added, ${r.removed} removed).`;
  });
}

export async function addAllowlistPhoneAction(form: FormData) {
  const { db } = await requireAdminAction();
  await attempt("/admin/allowlist", "Number added to the list.", () => addAllowlistPhone(db, formString(form, "phone")));
}

export async function removeAllowlistPhoneAction(form: FormData) {
  const { db } = await requireAdminAction();
  await attempt("/admin/allowlist", "Number removed from the list.", () =>
    removeAllowlistPhone(db, formString(form, "phone")),
  );
}
