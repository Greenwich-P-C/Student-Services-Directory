import { readdir } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DELETE as removeOneRoute,
  GET as countRoute,
  POST as allowlistRoute,
  PUT as addOneRoute,
} from "@/app/api/admin/allowlist/route";
import { POST as approveRoute } from "@/app/api/admin/revisions/[id]/approve/route";
import { GET as pendingRoute } from "@/app/api/admin/revisions/route";
import { POST as entitlementRoute } from "@/app/api/admin/entitlements/route";
import { GET as adminListingsRoute } from "@/app/api/admin/listings/route";
import { addAdmin, listAdmins, removeAdmin } from "@/lib/admin/admins";
import {
  addAllowlistPhone,
  allowlistCount,
  allowlistFingerprint,
  parseAllowlistCsv,
  parsePastedPhones,
  removeAllowlistPhone,
  replaceAllowlist,
  requirePreviewFingerprint,
  replaceAllowlistHashes,
} from "@/lib/admin/allowlist";
import { createCategory, deleteCategory, listCategories, renameCategory } from "@/lib/admin/categories";
import { recordEntitlement } from "@/lib/admin/entitlements";
import { hashPhone } from "@/lib/phone";
import { FICTIONAL_MOBILES } from "@/lib/seed";
import { createListing, submitRevision } from "@/lib/listings/editor";
import { approveRevision } from "@/lib/admin/approvals";
import { getPublicListing } from "@/lib/listings/public";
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

function sortHex(hashes: Buffer[]): string[] {
  return hashes.map((h) => h.toString("hex")).sort();
}

/** Every admin API route module, found on disk so a new one can't skip the check. */
async function adminRouteFiles(): Promise<string[]> {
  const root = path.resolve(import.meta.dirname, "../src/app/api/admin");
  const entries = await readdir(root, { recursive: true });
  return entries.filter((e) => e.endsWith("route.ts")).map((e) => path.join(root, e));
}

describe("admin access", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it("refuses every admin API to anonymous users (401) and non-admins (403)", async () => {
    await makeAdmin(db.pool);
    await addAllowlistPhone(db.pool, FICTIONAL_MOBILES[0]);
    const parent = await phoneCookieFor(db.pool, FICTIONAL_MOBILES[0]);
    const business = await cookieFor(db.pool, "owner@example.test");
    const files = await adminRouteFiles();
    expect(files.length).toBeGreaterThanOrEqual(7);
    let checked = 0;
    for (const file of files) {
      const mod = (await import(file)) as Record<string, (req: Request, ctx: unknown) => Promise<Response>>;
      for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
        const handler = mod[method];
        if (!handler) continue;
        const ctx = params("00000000-0000-4000-8000-000000000000");
        const anon = await handler(request(method, "/api/admin/x", { body: {} }), ctx);
        expect(anon.status, `${method} ${file} anonymous`).toBe(401);
        const nonAdmin = await handler(request(method, "/api/admin/x", { body: {}, cookie: parent }), ctx);
        expect(nonAdmin.status, `${method} ${file} WhatsApp parent`).toBe(403);
        const owner = await handler(request(method, "/api/admin/x", { body: {}, cookie: business }), ctx);
        expect(owner.status, `${method} ${file} business`).toBe(403);
        checked++;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(12);
  });

  it("lets an admin list and approve pending listings", async () => {
    await makeAdmin(db.pool);
    const sport = await makeCategory(db.pool);
    const { listingId, revisionId } = await createListing(db.pool, "owner@example.test", listingInput(sport), NOW);
    const cookie = await cookieFor(db.pool, ADMIN);
    const pending = await (await pendingRoute(request("GET", "/api/admin/revisions", { cookie }))).json();
    expect(pending.pending).toHaveLength(1);
    expect(pending.pending[0]).toMatchObject({ listingId, kind: "new", businessEmail: "owner@example.test" });
    expect((await approveRoute(request("POST", "/x", { cookie, body: { expectedPendingVersion: 1 } }), params(revisionId))).status).toBe(200);
    expect((await approveRoute(request("POST", "/x", { cookie, body: { expectedPendingVersion: 1 } }), params(revisionId))).status).toBe(409);
    const listings = await (await adminListingsRoute(request("GET", "/api/admin/listings", { cookie }))).json();
    expect(listings.listings[0]).toMatchObject({ id: listingId, approved: true, isPublic: true });
  });
});

describe("entitlements (paid mode)", () => {
  let sport: number;
  beforeEach(async () => {
    vi.stubEnv("FREE_LISTINGS_MODE", "false");
    sport = await makeCategory(db.pool);
    await makeAdmin(db.pool);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("makes an approved listing public for the current year only, and records who confirmed it and when", async () => {
    const id = await makeVisibleListing(db.pool, sport, {}, { entitlement: null });
    await recordEntitlement(db.pool, ADMIN, { basis: "paid", listingId: id, tier: "standard", year: 2025, paymentRef: "cs_test_old" }, NOW);
    expect(await getPublicListing(db.pool, id, NOW)).toBeNull();
    const ent = await recordEntitlement(
      db.pool,
      ADMIN,
      { basis: "paid", listingId: id, tier: "standard", year: 2026, paymentRef: "cs_test_new" },
      NOW,
    );
    expect(ent).toMatchObject({ confirmedBy: ADMIN, confirmedAt: NOW, paymentRef: "cs_test_new", tier: "standard", year: 2026 });
    expect(await getPublicListing(db.pool, id, NOW)).not.toBeNull();
  });

  it("needs a payment reference for a paid entitlement", async () => {
    const id = await makeVisibleListing(db.pool, sport, {}, { entitlement: null });
    await expect(
      recordEntitlement(db.pool, ADMIN, { basis: "paid", listingId: id, tier: "standard", year: 2026 }, NOW),
    ).rejects.toMatchObject({ code: "bad_request" });
  });

  it("makes a listing public with an Oct-Dec waiver or a not-for-profit entitlement, with no payment reference", async () => {
    const waived = await makeVisibleListing(db.pool, sport, { name: "Waived" }, { entitlement: null });
    const nfp = await makeVisibleListing(db.pool, sport, { name: "Charity", notForProfit: true, abn: null }, { entitlement: null });
    const w = await recordEntitlement(db.pool, ADMIN, { basis: "waiver", listingId: waived, tier: "standard", year: 2026 }, NOW);
    const n = await recordEntitlement(db.pool, ADMIN, { basis: "nfp", listingId: nfp, year: 2026, eligibilityRef: "ACNC 00 000 000 000" }, NOW);
    expect(w.paymentRef).toBeNull();
    expect(n).toMatchObject({ paymentRef: null, tier: "nfp", eligibilityRef: "ACNC 00 000 000 000" });
    expect(await getPublicListing(db.pool, waived, NOW)).not.toBeNull();
    expect(await getPublicListing(db.pool, nfp, NOW)).not.toBeNull();
  });

  it("only allows a waiver in October to December for the current year", async () => {
    const id = await makeVisibleListing(db.pool, sport, {}, { entitlement: null });
    const june = new Date("2026-06-15T02:00:00Z");
    await expect(
      recordEntitlement(db.pool, ADMIN, { basis: "waiver", listingId: id, tier: "standard", year: 2026 }, june),
    ).rejects.toMatchObject({ code: "bad_request" });
    await expect(
      recordEntitlement(db.pool, ADMIN, { basis: "waiver", listingId: id, tier: "standard", year: 2027 }, NOW),
    ).rejects.toMatchObject({ code: "bad_request" });
  });

  it("refuses a waiver for a listing that joined before October, even when recorded in November", async () => {
    const june = new Date("2026-06-15T02:00:00Z");
    const { listingId } = await createListing(db.pool, "early@example.test", listingInput(sport), june);
    await expect(
      recordEntitlement(db.pool, ADMIN, { basis: "waiver", listingId, tier: "standard", year: 2026 }, NOW),
    ).rejects.toMatchObject({ code: "bad_request", message: expect.stringMatching(/joined in October/) });
    // Joined 1 October Sydney time (00:00 AEST = 14:00Z on 30 September): eligible.
    const october = await createListing(db.pool, "late@example.test", listingInput(sport), new Date("2026-09-30T14:00:00Z"));
    await expect(
      recordEntitlement(db.pool, ADMIN, { basis: "waiver", listingId: october.listingId, tier: "standard", year: 2026 }, NOW),
    ).resolves.toMatchObject({ basis: "waiver" });
  });

  it("turns a fee waiver into a paid entitlement when the provider pays, which makes Premium Featured", async () => {
    const id = await makeVisibleListing(db.pool, sport, { name: "Waived Then Paid", tier: "premium" }, { entitlement: null });
    await recordEntitlement(db.pool, ADMIN, { basis: "waiver", listingId: id, tier: "premium", year: 2026 }, NOW);
    expect((await getPublicListing(db.pool, id, NOW))!.featured).toBe(false);
    const paid = await recordEntitlement(
      db.pool,
      "second-admin@example.test",
      { basis: "paid", listingId: id, tier: "premium", year: 2026, paymentRef: "cs_test_after_waiver" },
      NOW,
    );
    expect(paid).toMatchObject({ basis: "paid", paymentRef: "cs_test_after_waiver", confirmedBy: "second-admin@example.test" });
    expect((await getPublicListing(db.pool, id, NOW))!.labels.featured).toBe("Featured");
    const { rows } = await db.pool.query("SELECT count(*)::int AS n FROM entitlements WHERE listing_id = $1", [id]);
    expect(rows[0].n).toBe(1);
    // Paying again, or waiving a paid tier, is still a duplicate.
    await expect(
      recordEntitlement(db.pool, ADMIN, { basis: "paid", listingId: id, tier: "premium", year: 2026, paymentRef: "cs_test_again" }, NOW),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      recordEntitlement(db.pool, ADMIN, { basis: "waiver", listingId: id, tier: "premium", year: 2026 }, NOW),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("refuses a duplicate entitlement for the same tier and year", async () => {
    const id = await makeVisibleListing(db.pool, sport, {}, { entitlement: null });
    const input = { basis: "paid", listingId: id, tier: "standard", year: 2026, paymentRef: "cs_test_1" };
    await recordEntitlement(db.pool, ADMIN, input, NOW);
    await expect(recordEntitlement(db.pool, ADMIN, input, NOW)).rejects.toMatchObject({ code: "conflict" });
  });

  it("refuses to record one Stripe payment twice, even for another listing, tier or year", async () => {
    const a = await makeVisibleListing(db.pool, sport, { name: "A" }, { entitlement: null });
    const b = await makeVisibleListing(db.pool, sport, { name: "B" }, { entitlement: null });
    await recordEntitlement(db.pool, ADMIN, { basis: "paid", listingId: a, tier: "standard", year: 2026, paymentRef: "cs_test_once" }, NOW);
    for (const input of [
      { listingId: b, tier: "standard", year: 2026 },
      { listingId: a, tier: "premium", year: 2026 },
      { listingId: a, tier: "standard", year: 2027 },
    ]) {
      await expect(
        recordEntitlement(db.pool, ADMIN, { basis: "paid", paymentRef: "cs_test_once", ...input }, NOW),
      ).rejects.toMatchObject({ code: "conflict", message: expect.stringMatching(/already recorded/) });
    }
  });

  it("records the signed-in admin through the route", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    try {
      const id = await makeVisibleListing(db.pool, sport, {}, { entitlement: null });
      const cookie = await cookieFor(db.pool, ADMIN);
      const res = await entitlementRoute(
        request("POST", "/api/admin/entitlements", {
          cookie,
          body: { basis: "paid", listingId: id, tier: "premium", year: 2026, paymentRef: "cs_test_route" },
        }),
      );
      expect(res.status).toBe(201);
      expect((await res.json()).entitlement).toMatchObject({ confirmedBy: ADMIN, confirmedAt: NOW.toISOString() });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("categories and admins", () => {
  it("creates, renames and deletes categories, refusing duplicates and in-use deletes", async () => {
    await makeAdmin(db.pool);
    const sport = await createCategory(db.pool, " Sport ");
    await expect(createCategory(db.pool, "sport")).rejects.toMatchObject({ code: "conflict" });
    await renameCategory(db.pool, sport.id, "Sports");
    expect((await listCategories(db.pool)).map((c) => c.name)).toEqual(["Sports"]);
    await createListing(db.pool, "owner@example.test", listingInput(sport.id), NOW);
    await expect(deleteCategory(db.pool, sport.id)).rejects.toMatchObject({ code: "conflict" });
    const spare = await createCategory(db.pool, "Spare");
    await deleteCategory(db.pool, spare.id);
    expect((await listCategories(db.pool)).map((c) => c.name)).toEqual(["Sports"]);
  });

  it("archives a category that only old revisions use, once listings have moved off it", async () => {
    await makeAdmin(db.pool);
    const old = await createCategory(db.pool, "Old");
    const fresh = await createCategory(db.pool, "Fresh");
    const owner = "mover@example.test";
    const id = await makeVisibleListing(db.pool, old.id, { name: "Mover" }, { owner });
    const { revisionId } = await submitRevision(db.pool, owner, id, listingInput(fresh.id, { name: "Mover" }), NOW);
    // Pending edit still uses "Fresh"; live still uses "Old": refused.
    await expect(deleteCategory(db.pool, old.id)).rejects.toMatchObject({ code: "conflict" });
    await approveRevision(db.pool, ADMIN, revisionId, NOW);
    expect(await deleteCategory(db.pool, old.id)).toEqual({ archived: true });
    expect((await listCategories(db.pool)).map((c) => c.name)).toEqual(["Fresh"]);
    // New revisions can't pick it, and its name is free again.
    await expect(submitRevision(db.pool, owner, id, listingInput(old.id), NOW)).rejects.toMatchObject({ code: "bad_request" });
    await expect(createCategory(db.pool, "Old")).resolves.toMatchObject({ name: "Old" });
  });

  it("never ends up with no admins when the last two remove each other at once", async () => {
    await makeAdmin(db.pool, "first@example.test");
    await makeAdmin(db.pool, "second@example.test");
    const results = await Promise.allSettled([
      removeAdmin(db.pool, { email: "first@example.test" }, "second@example.test"),
      removeAdmin(db.pool, { email: "second@example.test" }, "first@example.test"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await listAdmins(db.pool)).toHaveLength(1);
  });

  it("adds and removes admins, lowercased, and an admin can't remove themselves", async () => {
    await makeAdmin(db.pool);
    await addAdmin(db.pool, { email: ADMIN }, "Second.Admin@Example.TEST");
    expect((await listAdmins(db.pool)).map((a) => a.email)).toEqual(["admin@example.test", "second.admin@example.test"]);
    await expect(removeAdmin(db.pool, { email: ADMIN }, ADMIN)).rejects.toMatchObject({ code: "conflict" });
    await removeAdmin(db.pool, { email: ADMIN }, "second.admin@example.test");
    expect((await listAdmins(db.pool)).map((a) => a.email)).toEqual(["admin@example.test"]);
  });
});

/**
 * Synthetic family-form export: invented children and classes, example.test
 * emails and ACMA's fictional mobile numbers.
 */
const FAMILY_FORM_CSV = [
  "Timestamp,Email address,Child's name,Class,Parent mobile,Consent",
  "2026/02/01 9:00:00 AM AEDT,parent.one@example.test,Kid Alpha,3B,0491 570 006,Yes",
  "2026/02/01 9:05:00 AM AEDT,parent.one@example.test,Kid Beta,1A,+61 491 570 006,Yes",
  '2026/02/01 9:10:00 AM AEDT,parent.two@example.test,"Kid Gamma, Jr",KB,491570156,Yes',
  "2026/02/01 9:15:00 AM AEDT,parent.three@example.test,Kid Delta,2C,not a number,Yes",
  "2026/02/01 9:20:00 AM AEDT,parent.four@example.test,Kid Epsilon,4D,,Yes",
].join("\n");

const [P1, P2, P3, P4, P5, P6] = FICTIONAL_MOBILES;

describe("parent list import", () => {
  it("stores one hash per number and nothing from the other columns", async () => {
    const parsed = parseAllowlistCsv(FAMILY_FORM_CSV);
    expect(parsed).toEqual({
      column: "Parent mobile",
      phones: ["+61491570006", "+61491570156"],
      rowsRead: 5,
      duplicatesCollapsed: 1,
      invalidSkipped: 1,
    });
    const result = await replaceAllowlist(db.pool, parsed.phones);
    expect(result).toEqual({ added: 2, removed: 0, total: 2 });

    // Only the keyed hash of each number is stored.
    const { rows } = await db.pool.query("SELECT * FROM allowlist_phones");
    expect(sortHex(rows.map((r) => r.phone_hash))).toEqual(sortHex(["+61491570006", "+61491570156"].map((p) => hashPhone(p))));
    expect(rows.every((r) => Object.keys(r).length === 1)).toBe(true);
    // Nothing from the other columns, nor the numbers themselves, reached the database.
    const dump = await db.pool.query(
      `SELECT string_agg(t::text, ' ') AS all FROM (
         SELECT row_to_json(a)::text AS t FROM allowlist_phones a
         UNION ALL SELECT row_to_json(x)::text FROM (SELECT * FROM likes) x) s`,
    );
    for (const secret of ["Kid", "3B", "1A", "KB", "0491", "491570", "parent.one", "@example"]) {
      expect(String(dump.rows[0].all)).not.toContain(secret);
    }
  });

  it("reads a pasted WhatsApp member list, ignoring names", () => {
    const pasted = ["‪+61 491 570 006‬", "Alex Example: 0491 570 156", "~ Sam +61491570006", "Group admin", "12345"].join("\n");
    expect(parsePastedPhones(pasted)).toEqual({
      column: "Pasted list",
      phones: ["+61491570006", "+61491570156"],
      rowsRead: 5,
      duplicatesCollapsed: 1,
      invalidSkipped: 0,
    });
    expect(() => parsePastedPhones("no numbers here")).toThrow(/No phone numbers/);
  });

  it("replaces the list from preview-time hashes, dropping anything that isn't a hash", async () => {
    await replaceAllowlist(db.pool, [P1]);
    const hex = [P2, P3].map((p) => hashPhone(p).toString("hex"));
    expect(await replaceAllowlistHashes(db.pool, [...hex, hex[0]!, "+61491570006", "zz"])).toEqual({ added: 2, removed: 1, total: 2 });
    const { rows } = await db.pool.query("SELECT phone_hash FROM allowlist_phones");
    expect(sortHex(rows.map((r) => r.phone_hash))).toEqual([...hex].sort());
    await expect(replaceAllowlistHashes(db.pool, ["not-a-hash"])).rejects.toMatchObject({ code: "bad_request" });
    expect(await allowlistCount(db.pool)).toBe(2);
  });

  it("asks which column to use when more than one looks like a phone", () => {
    const csv = "Mobile,Second parent mobile,Child\n0491 570 006,0491 570 156,Kid";
    expect(() => parseAllowlistCsv(csv)).toThrow(/More than one phone column/);
    expect(parseAllowlistCsv(csv, "Second parent mobile").phones).toEqual(["+61491570156"]);
    expect(() => parseAllowlistCsv("Name,Class\nKid,3B")).toThrow(/No phone column/);
  });

  it("refuses a file with no valid numbers instead of clearing the list", async () => {
    await replaceAllowlist(db.pool, [P1]);
    expect(() => parseAllowlistCsv("Mobile,Child\nnot-a-number,Kid\n,Kid")).toThrow(/No valid phone/);
    await expect(replaceAllowlist(db.pool, [])).rejects.toMatchObject({ code: "bad_request" });
    expect((await db.pool.query("SELECT phone_hash FROM allowlist_phones")).rows).toEqual([{ phone_hash: hashPhone(P1) }]);
  });

  it("leaves exactly one list when two uploads run at once", async () => {
    const a = [P1, P2];
    const b = [P3, P4];
    await Promise.all([replaceAllowlist(db.pool, a), replaceAllowlist(db.pool, b)]);
    const { rows } = await db.pool.query("SELECT phone_hash FROM allowlist_phones");
    const stored = JSON.stringify(sortHex(rows.map((r) => r.phone_hash)));
    expect([a, b].map((list) => JSON.stringify(sortHex(list.map((p) => hashPhone(p)))))).toContain(stored);
  });

  it("a single add racing an upload never leaves the upload's result short of or beyond the file", async () => {
    const file = [P1, P2];
    const lates = FICTIONAL_MOBILES.slice(8, 13);
    for (const late of lates) {
      await replaceAllowlist(db.pool, [P6]);
      const [upload] = await Promise.all([replaceAllowlist(db.pool, file), addAllowlistPhone(db.pool, late)]);
      const { rows } = await db.pool.query<{ phone_hash: Buffer }>("SELECT phone_hash FROM allowlist_phones");
      const stored = sortHex(rows.map((r) => r.phone_hash));
      // Either the add ran first (and the upload removed it) or after (and it stays).
      const uploadOnly = sortHex(file.map((p) => hashPhone(p)));
      const uploadThenAdd = sortHex([...file, late].map((p) => hashPhone(p)));
      expect([JSON.stringify(uploadOnly), JSON.stringify(uploadThenAdd)]).toContain(JSON.stringify(stored));
      expect(upload.total).toBe(2);
    }
  });

  it("an upload removes everyone missing from the file; single adds and removes work in between", async () => {
    await replaceAllowlist(db.pool, [P1, P2]);
    await addAllowlistPhone(db.pool, " 0491 570 157 ");
    await expect(addAllowlistPhone(db.pool, "+61491570157")).rejects.toMatchObject({ code: "conflict" });
    await removeAllowlistPhone(db.pool, P1);
    await expect(removeAllowlistPhone(db.pool, P1)).rejects.toMatchObject({ code: "not_found" });
    await expect(addAllowlistPhone(db.pool, "not-a-number")).rejects.toMatchObject({ code: "bad_request" });
    expect(await allowlistCount(db.pool)).toBe(2);
    expect(await replaceAllowlist(db.pool, [P3, P5])).toEqual({ added: 1, removed: 1, total: 2 });
  });

  it("imports through the admin route, with a dry run that stores nothing", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    try {
      await makeAdmin(db.pool);
      const cookie = await cookieFor(db.pool, ADMIN);
      const dry = await allowlistRoute(
        request("POST", "/api/admin/allowlist", { cookie, body: { csv: FAMILY_FORM_CSV, dryRun: true } }),
      );
      expect(await dry.json()).toMatchObject({ dryRun: true, uniquePhones: 2, duplicatesCollapsed: 1 });
      expect((await db.pool.query("SELECT 1 FROM allowlist_phones")).rows).toHaveLength(0);

      // Old-style yearly, additive or email requests are refused instead of reinterpreted.
      for (const legacy of [{ mode: "add" }, { year: 2026 }, { year: 2026, mode: "replace" }, { emailColumn: "Email address" }]) {
        const refused = await allowlistRoute(
          request("POST", "/api/admin/allowlist", { cookie, body: { csv: FAMILY_FORM_CSV, ...legacy } }),
        );
        expect(refused.status).toBe(400);
      }
      expect((await db.pool.query("SELECT 1 FROM allowlist_phones")).rows).toHaveLength(0);

      const real = await allowlistRoute(request("POST", "/api/admin/allowlist", { cookie, body: { csv: FAMILY_FORM_CSV } }));
      expect(await real.json()).toMatchObject({ ok: true, added: 2, total: 2 });

      const pasted = await allowlistRoute(
        request("POST", "/api/admin/allowlist", { cookie, body: { pasted: `${P1}\n${P3}`, dryRun: true } }),
      );
      expect(await pasted.json()).toMatchObject({ dryRun: true, column: "Pasted list", uniquePhones: 2 });

      expect(
        (await removeOneRoute(request("DELETE", "/api/admin/allowlist", { cookie, body: { year: 2025, phone: P1 } }))).status,
      ).toBe(400);
      expect(
        (await addOneRoute(request("PUT", "/api/admin/allowlist", { cookie, body: { email: "x@example.test" } }))).status,
      ).toBe(400);
      expect(await allowlistCount(db.pool)).toBe(2);

      const added = await addOneRoute(request("PUT", "/api/admin/allowlist", { cookie, body: { phone: P4 } }));
      expect(added.status).toBe(201);
      const removed = await removeOneRoute(request("DELETE", "/api/admin/allowlist", { cookie, body: { phone: "0491 570 006" } }));
      expect(removed.status).toBe(200);
      expect(await (await countRoute(request("GET", "/api/admin/allowlist", { cookie }))).json()).toEqual({ total: 2 });
    } finally {
      vi.useRealTimers();
    }
  });


  it("refuses a stale allowlist replacement when the list changed after preview", async () => {
    await replaceAllowlist(db.pool, [P1]);
    const previewFingerprint = await allowlistFingerprint(db.pool);
    const previewHashes = [P1].map((p) => hashPhone(p).toString("hex"));

    // Another admin adds a parent before the first admin confirms their preview.
    await addAllowlistPhone(db.pool, P2);

    await expect(replaceAllowlist(db.pool, [P1], previewFingerprint)).rejects.toMatchObject({ code: "conflict" });
    await expect(replaceAllowlistHashes(db.pool, previewHashes, previewFingerprint)).rejects.toMatchObject({
      code: "conflict",
    });
    // The newly added parent is still on the list.
    expect(await allowlistCount(db.pool)).toBe(2);

    // Re-previewing picks up the current fingerprint and succeeds.
    const freshFingerprint = await allowlistFingerprint(db.pool);
    expect(await replaceAllowlistHashes(db.pool, previewHashes, freshFingerprint)).toEqual({
      added: 0,
      removed: 1,
      total: 1,
    });
  });

  it("makes the confirm step carry its preview fingerprint", async () => {
    await replaceAllowlist(db.pool, [P1]);
    const fingerprint = await allowlistFingerprint(db.pool);
    expect(requirePreviewFingerprint(`  ${fingerprint}\n`)).toBe(fingerprint);
    for (const missing of ["", "   ", "not-a-fingerprint", fingerprint.toUpperCase(), fingerprint.slice(1)]) {
      expect(() => requirePreviewFingerprint(missing)).toThrowError(
        expect.objectContaining({ code: "conflict" }) as unknown as Error,
      );
    }
  });
});
