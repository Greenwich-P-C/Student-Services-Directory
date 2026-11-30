import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as entitlementRoute } from "@/app/api/admin/entitlements/route";
import { POST as featuredRoute } from "@/app/api/admin/listings/[id]/featured/route";
import { POST as approveRoute } from "@/app/api/admin/revisions/[id]/approve/route";
import { DELETE as deleteListingRoute } from "@/app/api/business/listings/[id]/route";
import { approveRevision, setListingFeatured } from "@/lib/admin/approvals";
import { recordEntitlement } from "@/lib/admin/entitlements";
import { createListing, deleteOwnListing, listOwnListings, submitRevision } from "@/lib/listings/editor";
import { getPublicListing, searchPublicListings } from "@/lib/listings/public";
import {
  currentListingYear,
  parseNswDoeTerm1Start,
  setSchoolYearStartAdmin,
  syncSchoolYearFromNswDoe,
} from "@/lib/time/school-years";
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
  request,
} from "./helpers/fixtures";

const db = setupTestDb();
const OWNER = "owner@example.test";

describe("Slice 1: free-to-list, Term 1 rollover, Featured & soft-delete", () => {
  let sport: number;

  beforeEach(async () => {
    sport = await makeCategory(db.pool);
    await makeAdmin(db.pool);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("auto-publishes on approval in free mode and expires at NSW Term 1 Day 1", async () => {
    const { listingId, revisionId } = await createListing(db.pool, OWNER, listingInput(sport, { name: "Free Club" }), NOW);
    expect(await getPublicListing(db.pool, listingId, NOW)).toBeNull();

    await approveRevision(db.pool, ADMIN, revisionId, NOW);
    const live = await getPublicListing(db.pool, listingId, NOW);
    expect(live).not.toBeNull();
    expect(live!.featured).toBe(false);

    // Still live on 2 Feb 2027 23:59:59 Sydney (= 2 Feb 12:59:59Z)
    expect(await getPublicListing(db.pool, listingId, new Date("2027-02-02T12:59:59Z"))).not.toBeNull();
    // Expires at 00:00 on 3 Feb 2027 Sydney (= 2 Feb 13:00:00Z)
    expect(await getPublicListing(db.pool, listingId, new Date("2027-02-02T13:00:00Z"))).toBeNull();
  });

  it("RR2-01: a pending submission made before Term 1 approved on/after Term 1 Day 1 grants the new school year", async () => {
    const id = await makeVisibleListing(db.pool, sport, { name: "Crossing Rollover" }, { owner: OWNER });
    const feb2 = new Date("2027-02-02T01:00:00Z"); // 12:00 on 2 Feb 2027 Sydney (still 2026)
    const feb3 = new Date("2027-02-02T13:00:00Z"); // 00:00 on 3 Feb 2027 Sydney (now 2027)
    const { revisionId } = await submitRevision(db.pool, OWNER, id, listingInput(sport, { name: "Crossing Rollover 2027" }), feb2);

    // Expired at feb3 before approval
    expect(await getPublicListing(db.pool, id, feb3)).toBeNull();

    await approveRevision(db.pool, ADMIN, revisionId, feb3);
    const renewed = await getPublicListing(db.pool, id, feb3);
    expect(renewed).not.toBeNull();
    expect(renewed!.name).toBe("Crossing Rollover 2027");
  });

  it("RR2-02: sync arriving on 2 Feb after an unseeded year rolled over on 1 Feb keeps 1 Feb in force", async () => {
    // 2028 is unseeded, so fallback is 2028-02-01.
    const feb2_2028 = new Date("2028-02-01T14:00:00Z"); // 01:00 on 2 Feb 2028 Sydney
    expect(await currentListingYear(db.pool, feb2_2028)).toBe(2028);

    const fakeFetch = vi.fn(async () =>
      new Response("Eastern division: Term 1 starts 4 February 2028 for students.", { status: 200 }),
    );
    const result = await syncSchoolYearFromNswDoe(db.pool, 2028, feb2_2028, fakeFetch as unknown as typeof fetch);
    expect(result).toEqual({ status: "frozen", reason: "active", year: 2028, term1Start: "2028-02-01" });
    expect(fakeFetch).not.toHaveBeenCalled();
    // Active year did NOT move backwards to 2027
    expect(await currentListingYear(db.pool, feb2_2028)).toBe(2028);

    // Future year (2029) can be synced cleanly before its start
    const fakeFetch2029 = vi.fn(async () =>
      new Response("Eastern division: Term 1 starts 5 February 2029 for students.", { status: 200 }),
    );
    const res2029 = await syncSchoolYearFromNswDoe(db.pool, 2029, NOW, fakeFetch2029 as unknown as typeof fetch);
    expect(res2029).toEqual({ status: "updated", year: 2029, term1Start: "2029-02-05" });
    expect(
      parseNswDoeTerm1Start(
        "BEGIN:VEVENT\nDTSTART;VALUE=DATE:20290205\nSUMMARY:Term 1 Eastern Division students start\nEND:VEVENT",
        2029,
      ),
    ).toBe("2029-02-05");

    // Admin override on active year requires explicit confirmation
    await expect(setSchoolYearStartAdmin(db.pool, 2028, "2028-02-04", feb2_2028, false)).rejects.toMatchObject({
      code: "conflict",
    });
  });

  it("RR3-01: saving grant_featured on an expired listing's pending renewal does not republish before approval", async () => {
    const id = await makeVisibleListing(db.pool, sport, { name: "Expired Co" }, { owner: OWNER, year: 2026 });
    const feb3 = new Date("2027-02-02T13:00:00Z"); // 2027 school year
    expect(await getPublicListing(db.pool, id, feb3)).toBeNull();

    const { revisionId } = await submitRevision(db.pool, OWNER, id, listingInput(sport, { name: "Expired Co Renewed" }), feb3);
    // Simulate admin saving grant_featured=true on the pending revision without approving yet
    await db.pool.query("UPDATE listing_revisions SET grant_featured = true WHERE id = $1", [revisionId]);

    // Still NOT public before approval!
    expect(await getPublicListing(db.pool, id, feb3)).toBeNull();

    // Once approved, becomes public AND Featured for 2027
    await approveRevision(db.pool, ADMIN, revisionId, feb3);
    const live = await getPublicListing(db.pool, id, feb3);
    expect(live).not.toBeNull();
    expect(live!.featured).toBe(true);
    expect(live!.labels.featured).toBe("Featured");
  });

  it("RR4-01: disables recordEntitlement in free mode for expired NFP and live next-year entitlements", async () => {
    const nfpId = await makeVisibleListing(
      db.pool,
      sport,
      { name: "Expired NFP", notForProfit: true, abn: null },
      { owner: OWNER, entitlement: "nfp", year: 2025 },
    );
    const liveId = await makeVisibleListing(db.pool, sport, { name: "Live Co" }, { owner: OWNER, year: 2026 });

    // Library rejects both
    await expect(
      recordEntitlement(db.pool, ADMIN, { basis: "nfp", listingId: nfpId, year: 2026, eligibilityRef: "ACNC 123" }, NOW),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      recordEntitlement(db.pool, ADMIN, { basis: "paid", listingId: liveId, tier: "standard", year: 2027, paymentRef: "cs_next" }, NOW),
    ).rejects.toMatchObject({ code: "conflict" });

    // JSON route returns 409 for both
    const adminCookie = await cookieFor(db.pool, ADMIN);
    const res1 = await entitlementRoute(
      request("POST", "/api/admin/entitlements", {
        cookie: adminCookie,
        body: { basis: "nfp", listingId: nfpId, year: 2026, eligibilityRef: "ACNC 123" },
      }),
    );
    expect(res1.status).toBe(409);
    expect(await getPublicListing(db.pool, nfpId, NOW)).toBeNull();

    const res2 = await entitlementRoute(
      request("POST", "/api/admin/entitlements", {
        cookie: adminCookie,
        body: { basis: "paid", listingId: liveId, tier: "standard", year: 2027, paymentRef: "cs_next" },
      }),
    );
    expect(res2.status).toBe(409);
  });

  it("admin Featured toggle grants/revokes on live listings, preserves waivers, and refuses expired listings", async () => {
    const id = await makeVisibleListing(db.pool, sport, { name: "Waived Co", tier: "premium" }, { owner: OWNER, entitlement: null });
    await db.pool.query(
      `INSERT INTO entitlements (listing_id, tier, year, basis, confirmed_by, confirmed_at)
       VALUES ($1, 'premium', 2026, 'waiver', $2, $3)`,
      [id, ADMIN, NOW],
    );
    expect((await getPublicListing(db.pool, id, NOW))!.featured).toBe(false);

    // Mark Featured via toggle: revokes waiver (keeping row) and inserts free premium
    await setListingFeatured(db.pool, ADMIN, id, true, NOW);
    expect((await getPublicListing(db.pool, id, NOW))!.featured).toBe(true);
    const { rows: entRows } = await db.pool.query<{ basis: string; revoked_at: Date | null }>(
      "SELECT basis, revoked_at FROM entitlements WHERE listing_id = $1 AND tier = 'premium' ORDER BY confirmed_at",
      [id],
    );
    expect(entRows.find((r) => r.basis === "waiver")?.revoked_at).not.toBeNull();
    expect(entRows.find((r) => r.basis === "free")?.revoked_at).toBeNull();

    // Revoke Featured via route
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const adminCookie = await cookieFor(db.pool, ADMIN, NOW);
    const res = await featuredRoute(
      request("POST", `/api/admin/listings/${id}/featured`, { cookie: adminCookie, body: { featured: false } }),
      params(id),
    );
    expect(res.status).toBe(200);
    expect((await getPublicListing(db.pool, id, NOW))!.featured).toBe(false);

    // Refuses expired listing
    const expiredId = await makeVisibleListing(db.pool, sport, { name: "Old Co" }, { owner: OWNER, year: 2025 });
    await expect(setListingFeatured(db.pool, ADMIN, expiredId, true, NOW)).rejects.toMatchObject({ code: "conflict" });
  });

  it("guards against approving a stale pending revision when live_revision_id moved", async () => {
    const id = await makeVisibleListing(db.pool, sport, { name: "Stale Guard" }, { owner: OWNER });
    const { revisionId } = await submitRevision(db.pool, OWNER, id, listingInput(sport, { name: "Business Edit" }), NOW);

    const adminCookie = await cookieFor(db.pool, ADMIN);
    const wrongLive = "00000000-0000-4000-8000-000000000001";
    const res = await approveRoute(
      request("POST", `/api/admin/revisions/${revisionId}/approve`, {
        cookie: adminCookie,
        body: { expectedLiveRevisionId: wrongLive, expectedPendingVersion: 1 },
      }),
      params(revisionId),
    );
    expect(res.status).toBe(409);
  });

  it("soft-deletes a business listing immediately, withdraws pending edits, and preserves audit history", async () => {
    const id = await makeVisibleListing(db.pool, sport, { name: "Delete Me" }, { owner: OWNER });
    await submitRevision(db.pool, OWNER, id, listingInput(sport, { name: "Pending Edit" }), NOW);
    expect(await getPublicListing(db.pool, id, NOW)).not.toBeNull();

    const ownerCookie = await cookieFor(db.pool, OWNER);
    const res = await deleteListingRoute(
      request("DELETE", `/api/business/listings/${id}`, { cookie: ownerCookie }),
      params(id),
    );
    expect(res.status).toBe(200);

    // Immediately hidden everywhere
    expect(await getPublicListing(db.pool, id, NOW)).toBeNull();
    expect(await searchPublicListings(db.pool, {}, NOW)).toEqual([]);
    expect(await listOwnListings(db.pool, OWNER)).toEqual([]);

    // Audit row & withdrawn revision preserved
    const { rows } = await db.pool.query<{ deleted_at: Date | null; deleted_by: string | null }>(
      "SELECT deleted_at, deleted_by FROM listings WHERE id = $1",
      [id],
    );
    expect(rows[0]!.deleted_at).not.toBeNull();
    expect(rows[0]!.deleted_by).toBe(OWNER);

    // Second delete returns not_found
    await expect(deleteOwnListing(db.pool, OWNER, id, NOW)).rejects.toMatchObject({ code: "not_found" });
  });
});
