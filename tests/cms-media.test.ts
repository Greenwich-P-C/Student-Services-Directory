import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as mediaGetRoute } from "@/app/api/media/[id]/route";
import { POST as mediaUploadRoute } from "@/app/api/media/upload/route";
import { approveRevision } from "@/lib/admin/approvals";
import { createListing, deleteOwnListing } from "@/lib/listings/editor";
import { cleanupOrphanedMedia, MEDIA_UPLOAD_MAX_BYTES, uploadMedia } from "@/lib/listings/media";
import { getPublicListing } from "@/lib/listings/public";
import { setupTestDb } from "./helpers/db";
import { ADMIN, cookieFor, listingInput, makeAdmin, makeCategory, NOW, params, request } from "./helpers/fixtures";

const db = setupTestDb();
const OWNER = "owner@example.test";
const OTHER = "other@example.test";

async function makePng(width: number, height: number, colour = { r: 30, g: 75, b: 143 }): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: colour },
  })
    .png()
    .toBuffer();
}

describe("Slice 2: listing media optimisation, access control & ETag revocation", () => {
  let sport: number;

  beforeEach(async () => {
    await makeAdmin(db.pool, ADMIN);
    sport = await makeCategory(db.pool);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("optimises logo, banner and tile uploads to exact WebP dimensions", async () => {
    const png = await makePng(1200, 800);
    const logo = await uploadMedia(db.pool, OWNER, "logo", png);
    const banner = await uploadMedia(db.pool, OWNER, "banner", png);
    const tile = await uploadMedia(db.pool, OWNER, "tile", png);

    expect(logo).toMatchObject({ slot: "logo", width: 256, height: 256 });
    expect(banner).toMatchObject({ slot: "banner", width: 960, height: 300 });
    expect(tile).toMatchObject({ slot: "tile", width: 800, height: 600 });

    const { rows } = await db.pool.query<{ slot: string; content_type: string; bytes: Buffer }>(
      "SELECT slot, content_type, bytes FROM listing_media WHERE id = ANY($1::uuid[])",
      [[logo.id, banner.id, tile.id]],
    );
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.content_type).toBe("image/webp");
      const meta = await sharp(row.bytes).metadata();
      expect(meta.format).toBe("webp");
      if (row.slot === "logo") expect([meta.width, meta.height]).toEqual([256, 256]);
      if (row.slot === "banner") expect([meta.width, meta.height]).toEqual([960, 300]);
      if (row.slot === "tile") expect([meta.width, meta.height]).toEqual([800, 600]);
    }
  });

  it("rejects empty, invalid magic bytes, oversized uploads, and wrong slot", async () => {
    await expect(uploadMedia(db.pool, OWNER, "logo", new Uint8Array())).rejects.toMatchObject({ code: "bad_request" });
    await expect(uploadMedia(db.pool, OWNER, "logo", Buffer.from("not an image"))).rejects.toMatchObject({
      code: "bad_request",
    });
    const tooBig = new Uint8Array(MEDIA_UPLOAD_MAX_BYTES + 1);
    tooBig.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await expect(uploadMedia(db.pool, OWNER, "logo", tooBig)).rejects.toMatchObject({ code: "bad_request" });

    // Cross-owner & wrong-slot attachment rejected
    const png = await makePng(400, 400);
    const otherLogo = await uploadMedia(db.pool, OTHER, "logo", png);
    await expect(
      createListing(db.pool, OWNER, { ...listingInput(sport), logoMediaId: otherLogo.id }, NOW),
    ).rejects.toMatchObject({ code: "bad_request" });

    const ownBanner = await uploadMedia(db.pool, OWNER, "banner", png);
    await expect(
      createListing(db.pool, OWNER, { ...listingInput(sport), logoMediaId: ownBanner.id }, NOW),
    ).rejects.toMatchObject({ code: "bad_request" });
  });

  it("enforces private no-store before approval, public ETag when live, and 404 on warmed ETag after delete or Term 1 rollover", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);

    const ownerCookie = await cookieFor(db.pool, OWNER, NOW);
    const adminCookie = await cookieFor(db.pool, ADMIN, NOW);
    const otherCookie = await cookieFor(db.pool, OTHER, NOW);

    const png = await makePng(960, 300);
    const uploadRes = await mediaUploadRoute(
      new Request("http://example.test/api/media/upload?slot=banner", {
        method: "POST",
        headers: {
          cookie: ownerCookie,
          "content-type": "image/png",
          origin: "http://example.test",
          host: "example.test",
        },
        body: new Uint8Array(png),
      }),
    );
    expect(uploadRes.status).toBe(201);
    const { id: bannerId } = (await uploadRes.json()) as { id: string };

    const { listingId, revisionId } = await createListing(
      db.pool,
      OWNER,
      { ...listingInput(sport, { name: "Media Club" }), bannerMediaId: bannerId },
      NOW,
    );

    // Before approval: anonymous and other user get 404; owner and admin get private, no-store
    const anonPending = await mediaGetRoute(request("GET", `/api/media/${bannerId}`), params(bannerId));
    expect(anonPending.status).toBe(404);
    const otherPending = await mediaGetRoute(
      request("GET", `/api/media/${bannerId}`, { cookie: otherCookie }),
      params(bannerId),
    );
    expect(otherPending.status).toBe(404);

    const ownerPending = await mediaGetRoute(
      request("GET", `/api/media/${bannerId}`, { cookie: ownerCookie }),
      params(bannerId),
    );
    expect(ownerPending.status).toBe(200);
    expect(ownerPending.headers.get("cache-control")).toBe("private, no-store");
    expect(ownerPending.headers.get("etag")).toBeNull();

    const adminPending = await mediaGetRoute(
      request("GET", `/api/media/${bannerId}`, { cookie: adminCookie }),
      params(bannerId),
    );
    expect(adminPending.status).toBe(200);
    expect(adminPending.headers.get("cache-control")).toBe("private, no-store");

    // Approve -> live in free mode -> public with ETag + must-revalidate
    await approveRevision(db.pool, ADMIN, revisionId, NOW);
    const pub = await getPublicListing(db.pool, listingId, NOW);
    expect(pub?.bannerMediaId).toBe(bannerId);

    const anonLive = await mediaGetRoute(request("GET", `/api/media/${bannerId}`), params(bannerId));
    expect(anonLive.status).toBe(200);
    expect(anonLive.headers.get("content-type")).toBe("image/webp");
    expect(anonLive.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
    const etag = anonLive.headers.get("etag");
    expect(etag).toBeTruthy();

    // Matching If-None-Match returns 304 while live
    const cachedLive = await mediaGetRoute(
      new Request(`http://example.test/api/media/${bannerId}`, {
        headers: { "if-none-match": etag! },
      }),
      params(bannerId),
    );
    expect(cachedLive.status).toBe(304);

    // After Term 1 2027 rollover (2027-02-03 00:00 AEDT = 2027-02-02T13:00:00Z), warmed ETag MUST return 404!
    vi.setSystemTime(new Date("2027-02-02T13:00:00Z"));
    const afterRollover = await mediaGetRoute(
      new Request(`http://example.test/api/media/${bannerId}`, {
        headers: { "if-none-match": etag! },
      }),
      params(bannerId),
    );
    expect(afterRollover.status).toBe(404);

    // Back in 2026: business soft-deletes listing -> warmed ETag MUST return 404!
    vi.setSystemTime(NOW);
    await deleteOwnListing(db.pool, OWNER, listingId, NOW);
    const afterDelete = await mediaGetRoute(
      new Request(`http://example.test/api/media/${bannerId}`, {
        headers: { "if-none-match": etag! },
      }),
      params(bannerId),
    );
    expect(afterDelete.status).toBe(404);
  });

  it("cleans up only old orphaned media rows", async () => {
    const png = await makePng(300, 300);
    const kept = await uploadMedia(db.pool, OWNER, "logo", png);
    const orphan = await uploadMedia(db.pool, OWNER, "tile", png);
    await createListing(db.pool, OWNER, { ...listingInput(sport), logoMediaId: kept.id }, NOW);

    const future = new Date(Date.now() + 60_000);
    const deleted = await cleanupOrphanedMedia(db.pool, future);
    expect(deleted).toBe(1);

    const { rows } = await db.pool.query<{ id: string }>("SELECT id FROM listing_media");
    expect(rows.map((r) => r.id)).toEqual([kept.id]);
    expect(orphan.id).not.toBe(kept.id);
  });
});
