import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DELETE as removeAdminRoute, GET as listAdminsRoute, POST as addAdminRoute } from "@/app/api/admin/admins/route";
import { POST as approveRoute } from "@/app/api/admin/revisions/[id]/approve/route";
import { GET as ownListingsRoute } from "@/app/api/business/listings/route";
import { POST as mediaUploadRoute } from "@/app/api/media/upload/route";
import { addAdmin, adminCaller, clearAdminPhone, listAdmins, removeAdmin, setAdminPhone } from "@/lib/admin/admins";
import { addAllowlistPhone } from "@/lib/admin/allowlist";
import { sessionCookieName } from "@/lib/auth/cookies";
import { createPhoneSession } from "@/lib/auth/tokens";
import { getViewer, isAdminViewer } from "@/lib/auth/viewer";
import { collectWhatsAppSignIn, recordWhatsAppMessage, startWhatsAppSignIn } from "@/lib/auth/whatsapp";
import { likeListing } from "@/lib/likes";
import { createListing } from "@/lib/listings/editor";
import { getPublicListing } from "@/lib/listings/public";
import { hashPhone } from "@/lib/phone";
import { FICTIONAL_MOBILES } from "@/lib/seed";
import { setupTestDb } from "./helpers/db";
import {
  ADMIN,
  cookieFor,
  listingInput,
  makeAdmin,
  makeCategory,
  makeVisibleListing,
  NOW,
  params,
  phoneCookieFor,
  request,
} from "./helpers/fixtures";

const db = setupTestDb();
const [ADMIN_PHONE, OTHER_PHONE, PARENT_PHONE] = FICTIONAL_MOBILES;
const SECOND = "second@example.test";
const CALLER = "203.0.113.9";
/** Admin-list changes in these tests are made by the email admin. */
const BY = { email: ADMIN };

// Order matters here, not clock time: a session made by `phoneCookieFor` (or
// a code issued by `startWhatsAppSignIn`) counts as after every admin number
// set before the call, and before every number set after it.

async function viewerFor(cookie: string) {
  return getViewer(db.pool, new Headers({ cookie }), NOW);
}

/** Sign in with WhatsApp the way the site does: issue a code, receive it from `phone`, collect it. */
async function whatsAppSignIn(phone: string): Promise<string> {
  const started = await startWhatsAppSignIn(db.pool, CALLER, NOW);
  expect(await recordWhatsAppMessage(db.pool, { from: phone.slice(1), text: started.code, sentAt: NOW }, NOW)).toBe(
    "matched",
  );
  const result = await collectWhatsAppSignIn(db.pool, started.cookie, NOW);
  if (result.status !== "signed-in") throw new Error("expected a session");
  return `${sessionCookieName()}=${result.sessionSecret}`;
}

describe("admin WhatsApp numbers", () => {
  it("stores only the keyed hash of an admin's number", async () => {
    await makeAdmin(db.pool);
    await setAdminPhone(db.pool, BY, ADMIN, "0491 570 006");
    const { rows } = await db.pool.query<{ phone_hash: Buffer }>("SELECT phone_hash FROM admins WHERE email = $1", [ADMIN]);
    expect(rows[0]!.phone_hash.equals(hashPhone(ADMIN_PHONE!))).toBe(true);
    const { rows: text } = await db.pool.query("SELECT * FROM admins WHERE admins::text LIKE '%491570006%'");
    expect(text).toHaveLength(0);
    expect(await listAdmins(db.pool)).toEqual([{ email: ADMIN, addedBy: null, hasWhatsApp: true }]);
  });

  it("refuses a bad number, an unknown admin and a number another admin has", async () => {
    await makeAdmin(db.pool);
    await makeAdmin(db.pool, SECOND);
    await setAdminPhone(db.pool, BY, ADMIN, ADMIN_PHONE);
    await expect(setAdminPhone(db.pool, BY, ADMIN, "12345")).rejects.toMatchObject({ code: "bad_request" });
    await expect(setAdminPhone(db.pool, BY, ADMIN, "")).rejects.toMatchObject({ code: "bad_request" });
    await expect(setAdminPhone(db.pool, BY, "nobody@example.test", OTHER_PHONE)).rejects.toMatchObject({ code: "not_found" });
    await expect(setAdminPhone(db.pool, BY, SECOND, ADMIN_PHONE)).rejects.toMatchObject({
      code: "conflict",
      message: "That WhatsApp number already belongs to another admin.",
    });
    await expect(addAdmin(db.pool, BY, "third@example.test", ADMIN_PHONE)).rejects.toMatchObject({ code: "conflict" });
    await expect(clearAdminPhone(db.pool, BY, "nobody@example.test")).rejects.toMatchObject({ code: "not_found" });
    // The number and its sequence value are set and cleared together.
    await expect(db.pool.query("UPDATE admins SET phone_set_seq = NULL WHERE email = $1", [ADMIN])).rejects.toThrow(
      /admins_phone_set_together/,
    );
  });

  it("adds an admin with or without a number, fills in a missing number, and refuses a different one", async () => {
    await makeAdmin(db.pool);
    await addAdmin(db.pool, BY, SECOND, OTHER_PHONE);
    await addAdmin(db.pool, BY, "third@example.test", "  ");
    const early = await phoneCookieFor(db.pool, OTHER_PHONE!);
    // Adding an existing admin again: the same number is fine, a different one is refused and changes nothing.
    await addAdmin(db.pool, BY, SECOND, OTHER_PHONE);
    await expect(addAdmin(db.pool, BY, SECOND, PARENT_PHONE)).rejects.toMatchObject({
      code: "conflict",
      message: expect.stringContaining("Use Change WhatsApp"),
    });
    // A missing number is filled in.
    await addAdmin(db.pool, BY, "third@example.test", PARENT_PHONE);
    expect(await listAdmins(db.pool)).toEqual([
      { email: ADMIN, addedBy: null, hasWhatsApp: false },
      { email: SECOND, addedBy: ADMIN, hasWhatsApp: true },
      { email: "third@example.test", addedBy: ADMIN, hasWhatsApp: true },
    ]);
    // Neither re-add reset the number, so a session from between them still counts.
    expect((await viewerFor(early))?.adminEmail).toBe(SECOND);
    expect((await viewerFor(await phoneCookieFor(db.pool, PARENT_PHONE!)))?.adminEmail).toBe("third@example.test");
  });
});

describe("an admin signed in with WhatsApp", () => {
  it("is an admin acting as their admin email, with no email or business of their own", async () => {
    await makeAdmin(db.pool);
    await setAdminPhone(db.pool, BY, ADMIN, ADMIN_PHONE);
    const cookie = await whatsAppSignIn(ADMIN_PHONE!);
    expect(await getViewer(db.pool, new Headers({ cookie }))).toMatchObject({
      email: null,
      isAdmin: true,
      adminEmail: ADMIN,
      isApprovedParent: true,
      businessId: null,
    });
    expect((await listAdminsRoute(request("GET", "/api/admin/admins", { cookie }))).status).toBe(200);

    // Admin writes record the admin's email, as an email sign-in would.
    const added = await addAdminRoute(request("POST", "/api/admin/admins", { cookie, body: { email: "new@example.test" } }));
    expect(added.status).toBe(201);
    const { rows } = await db.pool.query<{ added_by: string }>("SELECT added_by FROM admins WHERE email = 'new@example.test'");
    expect(rows[0]!.added_by).toBe(ADMIN);

    const categoryId = await makeCategory(db.pool);
    const { revisionId } = await createListing(db.pool, "owner@example.test", listingInput(categoryId), NOW);
    const approved = await approveRoute(
      request("POST", "/x", { cookie, body: { expectedPendingVersion: 1 } }),
      params(revisionId),
    );
    expect(approved.status).toBe(200);
    const { rows: reviewed } = await db.pool.query<{ reviewed_by: string }>(
      "SELECT reviewed_by FROM listing_revisions WHERE id = $1",
      [revisionId],
    );
    expect(reviewed[0]!.reviewed_by).toBe(ADMIN);

    // Provider features still need an email sign-in.
    expect((await ownListingsRoute(request("GET", "/api/business/listings", { cookie }))).status).toBe(403);
    const upload = await mediaUploadRoute(
      request("POST", "/api/media/upload?slot=logo", { cookie, body: new Uint8Array([1, 2, 3]) }),
    );
    expect(upload.status).toBe(403);
  });

  it("counts as a parent by default for liking, without double-counting if also on the parent list", async () => {
    await makeAdmin(db.pool);
    await setAdminPhone(db.pool, BY, ADMIN, ADMIN_PHONE);
    const sport = await makeCategory(db.pool);
    const listingId = await makeVisibleListing(db.pool, sport, { name: "Admin Liked Club" });

    const viewer = await viewerFor(await phoneCookieFor(db.pool, ADMIN_PHONE!));
    expect(viewer).toMatchObject({ isAdmin: true, isApprovedParent: true });
    await likeListing(db.pool, viewer!, listingId, NOW);
    expect((await getPublicListing(db.pool, listingId, NOW))?.likeCount).toBe(1);

    // Also adding the admin's number to the parent list keeps the count at 1.
    await addAllowlistPhone(db.pool, ADMIN_PHONE);
    expect((await getPublicListing(db.pool, listingId, NOW))?.likeCount).toBe(1);

    // Clearing the admin phone stops counting the like once it's off both lists.
    await db.pool.query("DELETE FROM allowlist_phones WHERE phone_hash = $1", [hashPhone(ADMIN_PHONE!)]);
    expect((await getPublicListing(db.pool, listingId, NOW))?.likeCount).toBe(1);
    await clearAdminPhone(db.pool, BY, ADMIN);
    expect((await getPublicListing(db.pool, listingId, NOW))?.likeCount).toBe(0);
    expect(await viewerFor(await phoneCookieFor(db.pool, ADMIN_PHONE!))).toMatchObject({
      isAdmin: false,
      isApprovedParent: false,
    });
  });

  it("gives no admin rights to a session from before the number was set", async () => {
    await makeAdmin(db.pool);
    await addAllowlistPhone(db.pool, ADMIN_PHONE);
    // A parent session for the number, e.g. on a shared family tablet.
    const earlier = await phoneCookieFor(db.pool, ADMIN_PHONE!);
    await setAdminPhone(db.pool, BY, ADMIN, ADMIN_PHONE);
    expect(await viewerFor(earlier)).toMatchObject({ isAdmin: false, adminEmail: null, isApprovedParent: true });
    expect((await listAdminsRoute(request("GET", "/api/admin/admins", { cookie: earlier }))).status).toBe(403);
    // Saving the same number again doesn't reset it.
    const later = await phoneCookieFor(db.pool, ADMIN_PHONE!);
    await setAdminPhone(db.pool, BY, ADMIN, ADMIN_PHONE);
    expect((await viewerFor(later))?.isAdmin).toBe(true);
  });

  it("counts when the code was issued, not when the browser collected it", async () => {
    await makeAdmin(db.pool);
    // An unlisted number that sent a code before enrollment stays refused so
    // WhatsApp and the browser agree; a fresh code afterwards grants admin rights.
    const unlistedBefore = await startWhatsAppSignIn(db.pool, CALLER, NOW);
    expect(
      await recordWhatsAppMessage(db.pool, { from: ADMIN_PHONE!.slice(1), text: unlistedBefore.code, sentAt: NOW }, NOW),
    ).toBe("unrecognised");

    // A listed parent whose code was issued and sent before becoming an admin...
    await addAllowlistPhone(db.pool, ADMIN_PHONE);
    const before = await startWhatsAppSignIn(db.pool, CALLER, NOW);
    expect(await recordWhatsAppMessage(db.pool, { from: ADMIN_PHONE!.slice(1), text: before.code, sentAt: NOW }, NOW)).toBe(
      "matched",
    );
    await setAdminPhone(db.pool, BY, ADMIN, ADMIN_PHONE);
    // ...stays refused for the earlier unrecognised message...
    expect(await collectWhatsAppSignIn(db.pool, unlistedBefore.cookie, NOW)).toEqual({ status: "unrecognised" });
    // ...and for the matched parent code collected afterwards (e.g. an offline tablet),
    // keeps parent rights without gaining admin rights.
    const late = await collectWhatsAppSignIn(db.pool, before.cookie, NOW);
    if (late.status !== "signed-in") throw new Error("expected a session");
    expect(await viewerFor(`${sessionCookieName()}=${late.sessionSecret}`)).toMatchObject({
      isAdmin: false,
      adminEmail: null,
      isApprovedParent: true,
    });

    // A code issued after the number was set gives admin rights.
    expect((await viewerFor(await whatsAppSignIn(ADMIN_PHONE!)))?.adminEmail).toBe(ADMIN);
  });

  it("orders a code issued while the number is being set, whichever commits first", async () => {
    await makeAdmin(db.pool);
    // A code whose insert is still open when the number is set comes first:
    // setting the number waits for it.
    const issuing = await db.pool.connect();
    let issuedSeq: number;
    try {
      await issuing.query("BEGIN");
      const { rows } = await issuing.query<{ proof_seq: number }>(
        `INSERT INTO whatsapp_sign_ins (browser_hash, code_hash, caller_hash, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $4::timestamptz + interval '10 minutes') RETURNING proof_seq`,
        [randomBytes(32), randomBytes(32), randomBytes(32), NOW],
      );
      issuedSeq = rows[0]!.proof_seq;
      const setting = setAdminPhone(db.pool, BY, ADMIN, ADMIN_PHONE);
      await new Promise((resolve) => setTimeout(resolve, 100));
      await issuing.query("COMMIT");
      await setting;
    } finally {
      issuing.release();
    }
    const { rows } = await db.pool.query<{ phone_set_seq: number }>("SELECT phone_set_seq FROM admins WHERE email = $1", [
      ADMIN,
    ]);
    expect(issuedSeq).toBeLessThan(rows[0]!.phone_set_seq);
  });

  it("refuses collection when a concurrent admin-phone removal commits first", async () => {
    await makeAdmin(db.pool);
    await setAdminPhone(db.pool, BY, ADMIN, ADMIN_PHONE);
    const started = await startWhatsAppSignIn(db.pool, CALLER, NOW);
    expect(await recordWhatsAppMessage(db.pool, { from: ADMIN_PHONE!.slice(1), text: started.code, sentAt: NOW }, NOW)).toBe(
      "matched",
    );

    // Hold the same locks as `withAdminChange` while clearing the admin phone,
    // start collecting in parallel, then commit the removal: collection must
    // wait for the lock and see the committed removal rather than opening a session.
    const removing = await db.pool.connect();
    try {
      await removing.query("BEGIN");
      await removing.query("LOCK TABLE whatsapp_sign_ins IN SHARE ROW EXCLUSIVE MODE");
      await removing.query("LOCK TABLE admins IN SHARE ROW EXCLUSIVE MODE");
      await removing.query("UPDATE admins SET phone_hash = NULL, phone_set_seq = NULL WHERE email = $1", [ADMIN]);

      const collecting = collectWhatsAppSignIn(db.pool, started.cookie, NOW);
      await new Promise((resolve) => setTimeout(resolve, 100));
      await removing.query("COMMIT");

      expect(await collecting).toEqual({ status: "unrecognised" });
      expect(await collectWhatsAppSignIn(db.pool, started.cookie, NOW)).toEqual({ status: "unrecognised" });
    } finally {
      removing.release();
    }
    const { rows } = await db.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM auth_sessions");
    expect(rows[0]!.n).toBe(0);
  });

  it("never treats a phone session without a proof value as an admin's", async () => {
    await makeAdmin(db.pool);
    await setAdminPhone(db.pool, BY, ADMIN, ADMIN_PHONE);
    // As the previous build creates them: no phone_proof_seq.
    const { secret } = await createPhoneSession(db.pool, hashPhone(ADMIN_PHONE!), NOW);
    expect(await viewerFor(`${sessionCookieName()}=${secret}`)).toMatchObject({ isAdmin: false, phoneProofSeq: null });
  });

  it("loses admin rights when the number is changed, cleared and set again, moved, or the admin is removed", async () => {
    await makeAdmin(db.pool);
    await makeAdmin(db.pool, SECOND);
    await setAdminPhone(db.pool, BY, SECOND, OTHER_PHONE);
    const first = await phoneCookieFor(db.pool, OTHER_PHONE!);
    expect((await viewerFor(first))?.adminEmail).toBe(SECOND);

    // Changed: the old number's session is no longer an admin.
    await setAdminPhone(db.pool, BY, SECOND, PARENT_PHONE);
    expect(await viewerFor(first)).toMatchObject({ isAdmin: false, adminEmail: null });

    // Cleared and set again: sessions from before stay ordinary.
    const second = await phoneCookieFor(db.pool, PARENT_PHONE!);
    expect((await viewerFor(second))?.isAdmin).toBe(true);
    await clearAdminPhone(db.pool, BY, SECOND);
    expect((await viewerFor(second))?.isAdmin).toBe(false);
    await setAdminPhone(db.pool, BY, SECOND, PARENT_PHONE);
    expect((await viewerFor(second))?.isAdmin).toBe(false);

    // Moved to another admin: a session from the old holder's time doesn't act as the new one.
    const holder = await phoneCookieFor(db.pool, PARENT_PHONE!);
    expect((await viewerFor(holder))?.adminEmail).toBe(SECOND);
    await clearAdminPhone(db.pool, BY, SECOND);
    await setAdminPhone(db.pool, BY, ADMIN, PARENT_PHONE);
    expect(await viewerFor(holder)).toMatchObject({ isAdmin: false, adminEmail: null });
    expect((await viewerFor(await phoneCookieFor(db.pool, PARENT_PHONE!)))?.adminEmail).toBe(ADMIN);

    // The email link still works as a backup.
    expect((await viewerFor(await cookieFor(db.pool, SECOND, NOW)))?.isAdmin).toBe(true);

    // Removed from the list.
    await setAdminPhone(db.pool, BY, SECOND, OTHER_PHONE);
    const last = await phoneCookieFor(db.pool, OTHER_PHONE!);
    await db.pool.query("DELETE FROM admins WHERE email = $1", [SECOND]);
    expect((await viewerFor(last))?.isAdmin).toBe(false);
  });

  it("can't remove an admin once its own number was changed, even after passing the first check", async () => {
    await makeAdmin(db.pool);
    await makeAdmin(db.pool, SECOND);
    await setAdminPhone(db.pool, BY, SECOND, OTHER_PHONE);
    const viewer = await viewerFor(await phoneCookieFor(db.pool, OTHER_PHONE!));
    if (!isAdminViewer(viewer)) throw new Error("expected an admin");
    // The number changes between the request's check and the removal.
    await setAdminPhone(db.pool, BY, SECOND, PARENT_PHONE);
    await expect(removeAdmin(db.pool, adminCaller(viewer), ADMIN)).rejects.toMatchObject({ code: "forbidden" });
    expect(await listAdmins(db.pool)).toHaveLength(2);
    // A caller whose number still holds can remove.
    const current = await viewerFor(await phoneCookieFor(db.pool, PARENT_PHONE!));
    if (!isAdminViewer(current)) throw new Error("expected an admin");
    await removeAdmin(db.pool, adminCaller(current), ADMIN);
    expect((await listAdmins(db.pool)).map((a) => a.email)).toEqual([SECOND]);
  });

  it("re-checks the caller of every admin-list change, not only removals", async () => {
    await makeAdmin(db.pool);
    await makeAdmin(db.pool, SECOND);
    await setAdminPhone(db.pool, BY, SECOND, OTHER_PHONE);
    const viewer = await viewerFor(await phoneCookieFor(db.pool, OTHER_PHONE!));
    if (!isAdminViewer(viewer)) throw new Error("expected an admin");
    const stale = adminCaller(viewer);
    // Another admin clears this caller's number while its request is queued.
    await clearAdminPhone(db.pool, BY, SECOND);
    await expect(setAdminPhone(db.pool, stale, SECOND, OTHER_PHONE)).rejects.toMatchObject({ code: "forbidden" });
    await expect(addAdmin(db.pool, stale, "third@example.test", PARENT_PHONE)).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(clearAdminPhone(db.pool, stale, ADMIN)).rejects.toMatchObject({ code: "forbidden" });
    expect(await listAdmins(db.pool)).toEqual([
      { email: ADMIN, addedBy: null, hasWhatsApp: false },
      { email: SECOND, addedBy: null, hasWhatsApp: false },
    ]);
    // A caller who isn't an admin at all is refused too.
    await expect(addAdmin(db.pool, { email: "nobody@example.test" }, "x@example.test")).rejects.toMatchObject({
      code: "forbidden",
    });
  });

  it("removes an admin through the API, re-checking a WhatsApp caller", async () => {
    await makeAdmin(db.pool);
    await makeAdmin(db.pool, SECOND);
    await setAdminPhone(db.pool, BY, ADMIN, ADMIN_PHONE);
    const cookie = await phoneCookieFor(db.pool, ADMIN_PHONE!);
    const res = await removeAdminRoute(request("DELETE", "/api/admin/admins", { cookie, body: { email: SECOND } }));
    expect(res.status).toBe(200);
    expect((await listAdmins(db.pool)).map((a) => a.email)).toEqual([ADMIN]);
  });

  it("gives a parent's WhatsApp sign-in no admin rights", async () => {
    await makeAdmin(db.pool);
    await addAllowlistPhone(db.pool, PARENT_PHONE);
    const cookie = await whatsAppSignIn(PARENT_PHONE!);
    expect(await viewerFor(cookie)).toMatchObject({ isAdmin: false, adminEmail: null, isApprovedParent: true });
    expect((await listAdminsRoute(request("GET", "/api/admin/admins", { cookie }))).status).toBe(403);
  });
});

describe("an admin signed in by email", () => {
  it("keeps the admin email as both email and admin email", async () => {
    await makeAdmin(db.pool);
    expect(await viewerFor(await cookieFor(db.pool, ADMIN, NOW))).toMatchObject({ email: ADMIN, adminEmail: ADMIN, isAdmin: true });
    expect(await viewerFor(await cookieFor(db.pool, "owner@example.test", NOW))).toMatchObject({ isAdmin: false, adminEmail: null });
  });
});
