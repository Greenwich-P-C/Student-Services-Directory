import { describe, expect, it } from "vitest";
import { DELETE as removeAdminRoute, GET as listAdminsRoute, POST as addAdminRoute } from "@/app/api/admin/admins/route";
import { POST as approveRoute } from "@/app/api/admin/revisions/[id]/approve/route";
import { GET as ownListingsRoute } from "@/app/api/business/listings/route";
import { POST as mediaUploadRoute } from "@/app/api/media/upload/route";
import { addAdmin, adminCaller, clearAdminPhone, listAdmins, removeAdmin, setAdminPhone } from "@/lib/admin/admins";
import { addAllowlistPhone } from "@/lib/admin/allowlist";
import { SESSION_COOKIE } from "@/lib/auth/sign-in";
import { createPhoneSession } from "@/lib/auth/tokens";
import { getViewer, isAdminViewer } from "@/lib/auth/viewer";
import { collectWhatsAppSignIn, recordWhatsAppMessage, startWhatsAppSignIn } from "@/lib/auth/whatsapp";
import { createListing } from "@/lib/listings/editor";
import { hashPhone } from "@/lib/phone";
import { FICTIONAL_MOBILES } from "@/lib/seed";
import { setupTestDb } from "./helpers/db";
import {
  ADMIN,
  cookieFor,
  listingInput,
  makeAdmin,
  makeCategory,
  NOW,
  params,
  phoneCookieFor,
  request,
} from "./helpers/fixtures";

const db = setupTestDb();
const [ADMIN_PHONE, OTHER_PHONE, PARENT_PHONE] = FICTIONAL_MOBILES;
const SECOND = "second@example.test";

/** `minutes` after NOW. Sessions stay valid for a year, so these never expire in a test. */
function at(minutes: number): Date {
  return new Date(NOW.getTime() + minutes * 60_000);
}

async function viewerFor(cookie: string, now = at(60)) {
  return getViewer(db.pool, new Headers({ cookie }), now);
}

describe("admin WhatsApp numbers", () => {
  it("stores only the keyed hash of an admin's number", async () => {
    await makeAdmin(db.pool);
    await setAdminPhone(db.pool, ADMIN, "0491 570 006", NOW);
    const { rows } = await db.pool.query<{ phone_hash: Buffer }>("SELECT phone_hash FROM admins WHERE email = $1", [ADMIN]);
    expect(rows[0]!.phone_hash.equals(hashPhone(ADMIN_PHONE!))).toBe(true);
    const { rows: text } = await db.pool.query("SELECT * FROM admins WHERE admins::text LIKE '%491570006%'");
    expect(text).toHaveLength(0);
    expect(await listAdmins(db.pool)).toEqual([{ email: ADMIN, addedBy: null, hasWhatsApp: true }]);
  });

  it("refuses a bad number, an unknown admin and a number another admin has", async () => {
    await makeAdmin(db.pool);
    await makeAdmin(db.pool, SECOND);
    await setAdminPhone(db.pool, ADMIN, ADMIN_PHONE);
    await expect(setAdminPhone(db.pool, ADMIN, "12345")).rejects.toMatchObject({ code: "bad_request" });
    await expect(setAdminPhone(db.pool, ADMIN, "")).rejects.toMatchObject({ code: "bad_request" });
    await expect(setAdminPhone(db.pool, "nobody@example.test", OTHER_PHONE)).rejects.toMatchObject({ code: "not_found" });
    await expect(setAdminPhone(db.pool, SECOND, ADMIN_PHONE)).rejects.toMatchObject({
      code: "conflict",
      message: "That WhatsApp number already belongs to another admin.",
    });
    await expect(addAdmin(db.pool, ADMIN, "third@example.test", ADMIN_PHONE)).rejects.toMatchObject({ code: "conflict" });
    await expect(clearAdminPhone(db.pool, "nobody@example.test")).rejects.toMatchObject({ code: "not_found" });
    // The number and its timestamp are set and cleared together.
    await expect(
      db.pool.query("UPDATE admins SET phone_set_at = NULL WHERE email = $1", [ADMIN]),
    ).rejects.toThrow(/admins_phone_set_together/);
  });

  it("adds an admin with or without a number, fills in a missing number, and refuses a different one", async () => {
    await makeAdmin(db.pool);
    await addAdmin(db.pool, ADMIN, SECOND, OTHER_PHONE, NOW);
    await addAdmin(db.pool, ADMIN, "third@example.test", "  ", NOW);
    // Adding an existing admin again: the same number is fine, a different one is refused and changes nothing.
    await addAdmin(db.pool, ADMIN, SECOND, OTHER_PHONE, at(5));
    await expect(addAdmin(db.pool, ADMIN, SECOND, PARENT_PHONE, at(5))).rejects.toMatchObject({
      code: "conflict",
      message: expect.stringContaining("Use Change WhatsApp"),
    });
    // A missing number is filled in.
    await addAdmin(db.pool, ADMIN, "third@example.test", PARENT_PHONE, at(5));
    expect(await listAdmins(db.pool)).toEqual([
      { email: ADMIN, addedBy: null, hasWhatsApp: false },
      { email: SECOND, addedBy: ADMIN, hasWhatsApp: true },
      { email: "third@example.test", addedBy: ADMIN, hasWhatsApp: true },
    ]);
    expect((await viewerFor(await phoneCookieFor(db.pool, OTHER_PHONE!, at(10))))?.adminEmail).toBe(SECOND);
    // The refused re-add didn't reset the number's start time, so a session from before it still counts.
    expect((await viewerFor(await phoneCookieFor(db.pool, OTHER_PHONE!, at(1))))?.adminEmail).toBe(SECOND);
  });
});

describe("an admin signed in with WhatsApp", () => {
  it("is an admin acting as their admin email, with no email or business of their own", async () => {
    await makeAdmin(db.pool);
    await setAdminPhone(db.pool, ADMIN, ADMIN_PHONE, NOW);
    const cookie = await phoneCookieFor(db.pool, ADMIN_PHONE!);
    expect(await getViewer(db.pool, new Headers({ cookie }))).toMatchObject({
      email: null,
      isAdmin: true,
      adminEmail: ADMIN,
      isApprovedParent: false,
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

  it("can also like when the same number is on the parent list", async () => {
    await makeAdmin(db.pool);
    await setAdminPhone(db.pool, ADMIN, ADMIN_PHONE, NOW);
    await addAllowlistPhone(db.pool, ADMIN_PHONE);
    const viewer = await viewerFor(await phoneCookieFor(db.pool, ADMIN_PHONE!, at(1)));
    expect(viewer).toMatchObject({ isAdmin: true, isApprovedParent: true });
  });

  it("gives no admin rights to a session that started before the number was set", async () => {
    await makeAdmin(db.pool);
    await addAllowlistPhone(db.pool, ADMIN_PHONE);
    // A parent session for the number, e.g. on a shared family tablet.
    const earlier = await phoneCookieFor(db.pool, ADMIN_PHONE!, NOW);
    await setAdminPhone(db.pool, ADMIN, ADMIN_PHONE, at(10));
    expect(await viewerFor(earlier)).toMatchObject({ isAdmin: false, adminEmail: null, isApprovedParent: true });
    expect((await listAdminsRoute(request("GET", "/api/admin/admins", { cookie: earlier }))).status).toBe(403);
    // Saving the same number again doesn't reset it.
    const later = await phoneCookieFor(db.pool, ADMIN_PHONE!, at(20));
    await setAdminPhone(db.pool, ADMIN, ADMIN_PHONE, at(30));
    expect((await viewerFor(later))?.isAdmin).toBe(true);
  });

  it("loses admin rights when the number is changed, cleared and set again, moved, or the admin is removed", async () => {
    await makeAdmin(db.pool);
    await makeAdmin(db.pool, SECOND);
    await setAdminPhone(db.pool, SECOND, OTHER_PHONE, NOW);
    const first = await phoneCookieFor(db.pool, OTHER_PHONE!, at(1));
    expect((await viewerFor(first))?.adminEmail).toBe(SECOND);

    // Changed: the old number's session is no longer an admin.
    await setAdminPhone(db.pool, SECOND, PARENT_PHONE, at(2));
    expect(await viewerFor(first)).toMatchObject({ isAdmin: false, adminEmail: null });

    // Cleared and set again: sessions from before stay ordinary.
    const second = await phoneCookieFor(db.pool, PARENT_PHONE!, at(3));
    expect((await viewerFor(second))?.isAdmin).toBe(true);
    await clearAdminPhone(db.pool, SECOND);
    expect((await viewerFor(second))?.isAdmin).toBe(false);
    await setAdminPhone(db.pool, SECOND, PARENT_PHONE, at(4));
    expect((await viewerFor(second))?.isAdmin).toBe(false);

    // Moved to another admin: a session from the old holder's time doesn't act as the new one.
    const holder = await phoneCookieFor(db.pool, PARENT_PHONE!, at(5));
    expect((await viewerFor(holder))?.adminEmail).toBe(SECOND);
    await clearAdminPhone(db.pool, SECOND);
    await setAdminPhone(db.pool, ADMIN, PARENT_PHONE, at(6));
    expect(await viewerFor(holder)).toMatchObject({ isAdmin: false, adminEmail: null });
    expect((await viewerFor(await phoneCookieFor(db.pool, PARENT_PHONE!, at(7))))?.adminEmail).toBe(ADMIN);

    // The email link still works as a backup.
    expect((await viewerFor(await cookieFor(db.pool, SECOND, at(8))))?.isAdmin).toBe(true);

    // Removed from the list.
    await setAdminPhone(db.pool, SECOND, OTHER_PHONE, at(9));
    const last = await phoneCookieFor(db.pool, OTHER_PHONE!, at(10));
    await db.pool.query("DELETE FROM admins WHERE email = $1", [SECOND]);
    expect((await viewerFor(last))?.isAdmin).toBe(false);
  });

  it("can't remove an admin once its own number was moved, even after passing the first check", async () => {
    await makeAdmin(db.pool);
    await makeAdmin(db.pool, SECOND);
    await setAdminPhone(db.pool, SECOND, OTHER_PHONE, NOW);
    const viewer = await viewerFor(await phoneCookieFor(db.pool, OTHER_PHONE!, at(1)));
    if (!isAdminViewer(viewer)) throw new Error("expected an admin");
    // The number changes between the request's check and the removal.
    await setAdminPhone(db.pool, SECOND, PARENT_PHONE, at(2));
    await expect(removeAdmin(db.pool, adminCaller(viewer), ADMIN)).rejects.toMatchObject({ code: "forbidden" });
    expect(await listAdmins(db.pool)).toHaveLength(2);
    // With its number unchanged, the same caller can remove.
    await setAdminPhone(db.pool, SECOND, OTHER_PHONE, at(0));
    await removeAdmin(db.pool, adminCaller(viewer), ADMIN);
    expect((await listAdmins(db.pool)).map((a) => a.email)).toEqual([SECOND]);
  });

  it("removes an admin through the API, re-checking a WhatsApp caller", async () => {
    await makeAdmin(db.pool);
    await makeAdmin(db.pool, SECOND);
    await setAdminPhone(db.pool, ADMIN, ADMIN_PHONE, NOW);
    const cookie = await phoneCookieFor(db.pool, ADMIN_PHONE!);
    const res = await removeAdminRoute(request("DELETE", "/api/admin/admins", { cookie, body: { email: SECOND } }));
    expect(res.status).toBe(200);
    expect((await listAdmins(db.pool)).map((a) => a.email)).toEqual([ADMIN]);
  });

  it("counts when the code was issued, not when the browser collected it", async () => {
    await makeAdmin(db.pool);
    // The code is issued and sent before the number becomes an admin's...
    const before = await startWhatsAppSignIn(db.pool, "203.0.113.9", NOW);
    const phoneDigits = ADMIN_PHONE!.slice(1);
    expect(await recordWhatsAppMessage(db.pool, { from: phoneDigits, text: before.code, sentAt: NOW }, NOW)).toBe("matched");
    await setAdminPhone(db.pool, ADMIN, ADMIN_PHONE, at(1));
    // ...and collected afterwards, e.g. by a tablet that was offline.
    const late = await collectWhatsAppSignIn(db.pool, before.cookie, at(2));
    if (late.status !== "signed-in") throw new Error("expected a session");
    const lateCookie = `${SESSION_COOKIE}=${late.sessionSecret}`;
    expect(await viewerFor(lateCookie)).toMatchObject({ isAdmin: false, adminEmail: null });

    // A code issued after the number was set gives admin rights.
    const after = await startWhatsAppSignIn(db.pool, "203.0.113.9", at(3));
    await recordWhatsAppMessage(db.pool, { from: phoneDigits, text: after.code, sentAt: at(3) }, at(3));
    const fresh = await collectWhatsAppSignIn(db.pool, after.cookie, at(4));
    if (fresh.status !== "signed-in") throw new Error("expected a session");
    expect((await viewerFor(`${SESSION_COOKIE}=${fresh.sessionSecret}`))?.adminEmail).toBe(ADMIN);
  });

  it("never treats a phone session without a proof time as an admin's", async () => {
    await makeAdmin(db.pool);
    await setAdminPhone(db.pool, ADMIN, ADMIN_PHONE, NOW);
    // As the previous build creates them: no phone_proved_at.
    const { secret } = await createPhoneSession(db.pool, hashPhone(ADMIN_PHONE!), at(1));
    expect(await viewerFor(`${SESSION_COOKIE}=${secret}`)).toMatchObject({ isAdmin: false, phoneProvedAt: null });
  });

  it("gives a parent's WhatsApp sign-in no admin rights", async () => {
    await makeAdmin(db.pool);
    await addAllowlistPhone(db.pool, PARENT_PHONE);
    const cookie = await phoneCookieFor(db.pool, PARENT_PHONE!, NOW);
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
