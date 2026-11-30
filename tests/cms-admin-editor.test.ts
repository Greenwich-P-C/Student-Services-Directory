import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { GET as adminGetListingRoute, PATCH as adminPatchListingRoute } from "@/app/api/admin/listings/[id]/route";
import {
  adminEditLiveListing,
  adminSaveAndApprovePending,
  adminUpdatePendingRevision,
  getAdminListingForEdit,
  parseAdminListingInput,
} from "@/lib/admin/editor";
import { createListing, parseListingInput, submitRevision } from "@/lib/listings/editor";
import { uploadMedia } from "@/lib/listings/media";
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
  request,
} from "./helpers/fixtures";

const db = setupTestDb();
const OWNER = "owner@example.test";

describe("Slice 3: admin inline editor & #11/#12 unstated fields", () => {
  let sport: number;

  beforeEach(async () => {
    await makeAdmin(db.pool, ADMIN);
    sport = await makeCategory(db.pool);
  });

  it("preserves null yearMin/yearMax, null session period, and null ABN on admin edits while keeping business validation strict (#11/#12)", async () => {
    const legacyInput = {
      ...listingInput(sport, { name: "Newsletter Swim" }),
      abn: null,
      yearMin: null,
      yearMax: null,
      sessions: [
        {
          weekday: 3,
          startTime: "15:30",
          endTime: "16:30",
          location: "Greenwich Baths",
          period: null,
          transport: "none" as const,
          transportNotes: null,
        },
      ],
    };

    // Business schema still rejects unstated year levels and period
    expect(() => parseListingInput(legacyInput)).toThrow();

    // Admin schema allows preserving unstated fields
    const parsedAdmin = parseAdminListingInput(legacyInput);
    expect(parsedAdmin.yearMin).toBeNull();
    expect(parsedAdmin.yearMax).toBeNull();
    expect(parsedAdmin.abn).toBeNull();
    expect(parsedAdmin.sessions[0]!.period).toBeNull();

    // Round-trip through admin live edit
    const id = await makeVisibleListing(db.pool, sport, { name: "Newsletter Swim" }, { owner: OWNER });
    await adminEditLiveListing(db.pool, ADMIN, id, parsedAdmin, {}, NOW);
    const pub = await getPublicListing(db.pool, id, NOW);
    expect(pub?.yearMin).toBeNull();
    expect(pub?.yearMax).toBeNull();
    expect(pub?.sessions[0]?.period).toBeNull();
  });

  it("saves admin edits & pending grantFeatured without publishing or granting entitlements on an expired listing", async () => {
    // Expired 2025 listing with a pending 2026 renewal
    const id = await makeVisibleListing(db.pool, sport, { name: "Old Renewal" }, { owner: OWNER, year: 2025 });
    expect(await getPublicListing(db.pool, id, NOW)).toBeNull();

    await submitRevision(db.pool, OWNER, id, listingInput(sport, { name: "Old Renewal 2026" }), NOW);

    const png = await sharp({ create: { width: 400, height: 400, channels: 3, background: { r: 20, g: 90, b: 60 } } })
      .png()
      .toBuffer();
    const adminInfo = await getAdminListingForEdit(db.pool, id, NOW);
    expect(adminInfo?.pending?.name).toBe("Old Renewal 2026");

    // Admin uploads logo for the listing's business and saves changes + grantFeatured on pending
    const logo = await uploadMedia(db.pool, ADMIN, "logo", png, { ownerBusinessId: adminInfo!.businessId });
    await adminUpdatePendingRevision(
      db.pool,
      id,
      parseAdminListingInput({
        ...listingInput(sport, { name: "Old Renewal Polished" }),
        logoMediaId: logo.id,
      }),
      { grantFeatured: true },
    );

    // Still NOT public, and NO 2026 entitlement granted yet (RR3-01)
    expect(await getPublicListing(db.pool, id, NOW)).toBeNull();
    const { rows: ent2026 } = await db.pool.query(
      "SELECT 1 FROM entitlements WHERE listing_id = $1 AND year = 2026 AND revoked_at IS NULL",
      [id],
    );
    expect(ent2026).toHaveLength(0);

    const reloaded = await getAdminListingForEdit(db.pool, id, NOW);
    expect(reloaded?.pending?.name).toBe("Old Renewal Polished");
    expect(reloaded?.pending?.grantFeatured).toBe(true);
    expect(reloaded?.pending?.logoMediaId).toBe(logo.id);

    // Now Save & approve publishes with Featured!
    await adminSaveAndApprovePending(
      db.pool,
      ADMIN,
      id,
      parseAdminListingInput({
        ...listingInput(sport, { name: "Old Renewal Final" }),
        logoMediaId: logo.id,
      }),
      { expectedLiveRevisionId: reloaded!.live!.id, grantFeatured: true },
      NOW,
    );
    const pub = await getPublicListing(db.pool, id, NOW);
    expect(pub?.name).toBe("Old Renewal Final");
    expect(pub?.featured).toBe(true);
    expect(pub?.logoMediaId).toBe(logo.id);
  });

  it("rejects stale expectedLiveRevisionId on save & approve, and supports admin GET/PATCH routes", async () => {
    const id = await makeVisibleListing(db.pool, sport, { name: "Live One" }, { owner: OWNER });
    const { revisionId: pendingRevId } = await submitRevision(db.pool, OWNER, id, listingInput(sport, { name: "Pending One" }), NOW);

    const adminCookie = await cookieFor(db.pool, ADMIN);
    const getRes = await adminGetListingRoute(
      request("GET", `/api/admin/listings/${id}`, { cookie: adminCookie }),
      params(id),
    );
    expect(getRes.status).toBe(200);

    // Stale live revision ID -> 409
    const staleRes = await adminPatchListingRoute(
      request("PATCH", `/api/admin/listings/${id}`, {
        cookie: adminCookie,
        body: {
          ...listingInput(sport, { name: "Edited Pending" }),
          target: "pending",
          approve: true,
          expectedLiveRevisionId: "00000000-0000-4000-8000-000000000001",
          expectedPendingRevisionId: pendingRevId,
          expectedPendingVersion: 1,
        },
      }),
      params(id),
    );
    expect(staleRes.status).toBe(409);

    // Direct live edit via PATCH publishes immediately and toggles Featured
    const liveRes = await adminPatchListingRoute(
      request("PATCH", `/api/admin/listings/${id}`, {
        cookie: adminCookie,
        body: {
          ...listingInput(sport, { name: "Live Edited Directly" }),
          target: "live",
          featured: true,
        },
      }),
      params(id),
    );
    expect(liveRes.status).toBe(200);
    const pub = await getPublicListing(db.pool, id, NOW);
    expect(pub?.name).toBe("Live Edited Directly");
    expect(pub?.featured).toBe(true);
  });

  it("does not allow admin live edit to republish an expired listing", async () => {
    const id = await makeVisibleListing(db.pool, sport, { name: "Expired Live" }, { owner: OWNER, year: 2025 });
    await adminEditLiveListing(
      db.pool,
      ADMIN,
      id,
      parseAdminListingInput(listingInput(sport, { name: "Expired Edited" })),
      { featured: true },
      NOW,
    );
    expect(await getPublicListing(db.pool, id, NOW)).toBeNull();
  });

  it("blocks direct live edit on a never-approved listing", async () => {
    const { listingId } = await createListing(db.pool, OWNER, listingInput(sport, { name: "Brand New" }), NOW);
    await expect(
      adminEditLiveListing(db.pool, ADMIN, listingId, parseAdminListingInput(listingInput(sport)), {}, NOW),
    ).rejects.toMatchObject({ code: "conflict" });
  });
});
