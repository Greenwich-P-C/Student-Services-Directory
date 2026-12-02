import { describe, expect, it } from "vitest";
import { GET as listAdminsRoute, POST as addAdminRoute } from "@/app/api/admin/admins/route";
import { POST as approveRoute } from "@/app/api/admin/revisions/[id]/approve/route";
import { GET as ownListingsRoute } from "@/app/api/business/listings/route";
import { POST as mediaUploadRoute } from "@/app/api/media/upload/route";
import { addAdmin, clearAdminPhone, listAdmins, setAdminPhone } from "@/lib/admin/admins";
import { addAllowlistPhone } from "@/lib/admin/allowlist";
import { getViewer } from "@/lib/auth/viewer";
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

async function viewerFor(cookie: string) {
  return getViewer(db.pool, new Headers({ cookie }));
}

describe("admin WhatsApp numbers", () => {
  it("stores only the keyed hash of an admin's number", async () => {
    await makeAdmin(db.pool);
    await setAdminPhone(db.pool, ADMIN, "0491 570 006");
    const { rows } = await db.pool.query<{ phone_hash: Buffer }>("SELECT phone_hash FROM admins WHERE email = $1", [ADMIN]);
    expect(rows[0]!.phone_hash.equals(hashPhone(ADMIN_PHONE!))).toBe(true);
    const { rows: text } = await db.pool.query("SELECT * FROM admins WHERE admins::text LIKE '%491570006%'");
    expect(text).toHaveLength(0);
    expect(await listAdmins(db.pool)).toEqual([{ email: ADMIN, addedBy: null, hasWhatsApp: true }]);
  });

  it("refuses a bad number, an unknown admin and a number another admin has", async () => {
    await makeAdmin(db.pool);
    await makeAdmin(db.pool, "second@example.test");
    await setAdminPhone(db.pool, ADMIN, ADMIN_PHONE);
    await expect(setAdminPhone(db.pool, ADMIN, "12345")).rejects.toMatchObject({ code: "bad_request" });
    await expect(setAdminPhone(db.pool, ADMIN, "")).rejects.toMatchObject({ code: "bad_request" });
    await expect(setAdminPhone(db.pool, "nobody@example.test", OTHER_PHONE)).rejects.toMatchObject({ code: "not_found" });
    await expect(setAdminPhone(db.pool, "second@example.test", ADMIN_PHONE)).rejects.toMatchObject({
      code: "conflict",
      message: "That WhatsApp number already belongs to another admin.",
    });
    await expect(addAdmin(db.pool, ADMIN, "third@example.test", ADMIN_PHONE)).rejects.toMatchObject({ code: "conflict" });
    await expect(clearAdminPhone(db.pool, "nobody@example.test")).rejects.toMatchObject({ code: "not_found" });
  });

  it("adds an admin with or without a number, and never overwrites an existing number", async () => {
    await makeAdmin(db.pool);
    await addAdmin(db.pool, ADMIN, "second@example.test", OTHER_PHONE);
    await addAdmin(db.pool, ADMIN, "third@example.test", "  ");
    // Adding an existing admin again with a different number keeps the first one.
    await addAdmin(db.pool, ADMIN, "second@example.test", PARENT_PHONE);
    expect(await listAdmins(db.pool)).toEqual([
      { email: ADMIN, addedBy: null, hasWhatsApp: false },
      { email: "second@example.test", addedBy: ADMIN, hasWhatsApp: true },
      { email: "third@example.test", addedBy: ADMIN, hasWhatsApp: false },
    ]);
    const second = await viewerFor(await phoneCookieFor(db.pool, OTHER_PHONE!));
    expect(second?.adminEmail).toBe("second@example.test");
  });
});

describe("an admin signed in with WhatsApp", () => {
  it("is an admin acting as their admin email, with no email or business of their own", async () => {
    await makeAdmin(db.pool);
    await setAdminPhone(db.pool, ADMIN, ADMIN_PHONE);
    const cookie = await phoneCookieFor(db.pool, ADMIN_PHONE!);
    expect(await viewerFor(cookie)).toMatchObject({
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
    await setAdminPhone(db.pool, ADMIN, ADMIN_PHONE);
    await addAllowlistPhone(db.pool, ADMIN_PHONE);
    const viewer = await viewerFor(await phoneCookieFor(db.pool, ADMIN_PHONE!));
    expect(viewer).toMatchObject({ isAdmin: true, isApprovedParent: true });
  });

  it("loses admin rights at once when the number is changed or removed, or the admin is removed", async () => {
    await makeAdmin(db.pool);
    await makeAdmin(db.pool, "second@example.test");
    await setAdminPhone(db.pool, "second@example.test", OTHER_PHONE);
    const oldNumber = await phoneCookieFor(db.pool, OTHER_PHONE!);
    expect((await viewerFor(oldNumber))?.isAdmin).toBe(true);

    await setAdminPhone(db.pool, "second@example.test", PARENT_PHONE);
    expect(await viewerFor(oldNumber)).toMatchObject({ isAdmin: false, adminEmail: null });
    expect((await listAdminsRoute(request("GET", "/api/admin/admins", { cookie: oldNumber }))).status).toBe(403);

    const newNumber = await phoneCookieFor(db.pool, PARENT_PHONE!);
    expect((await viewerFor(newNumber))?.isAdmin).toBe(true);
    await clearAdminPhone(db.pool, "second@example.test");
    expect((await viewerFor(newNumber))?.isAdmin).toBe(false);
    // The email link still works as a backup.
    expect((await viewerFor(await cookieFor(db.pool, "second@example.test")))?.isAdmin).toBe(true);

    await setAdminPhone(db.pool, "second@example.test", PARENT_PHONE);
    await db.pool.query("DELETE FROM admins WHERE email = 'second@example.test'");
    expect((await viewerFor(newNumber))?.isAdmin).toBe(false);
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
    expect(await viewerFor(await cookieFor(db.pool, ADMIN))).toMatchObject({ email: ADMIN, adminEmail: ADMIN, isAdmin: true });
    expect(await viewerFor(await cookieFor(db.pool, "owner@example.test"))).toMatchObject({ isAdmin: false, adminEmail: null });
  });
});
