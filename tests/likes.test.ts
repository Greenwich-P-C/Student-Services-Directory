import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE as unlikeRoute, POST as likeRoute } from "@/app/api/listings/[id]/like/route";
import { addAllowlistEmail, removeAllowlistEmail, replaceAllowlist } from "@/lib/admin/allowlist";
import { viewerForEmail } from "@/lib/auth/viewer";
import { likedByLabel } from "@/lib/copy";
import { likeListing, unlikeListing } from "@/lib/likes";
import { getPublicListing, searchPublicListings } from "@/lib/listings/public";
import { setupTestDb } from "./helpers/db";
import { addEntitlement, cookieFor, makeCategory, makeVisibleListing, NOW, params, request } from "./helpers/fixtures";

const db = setupTestDb();
const PARENT = "parent1@example.test";

async function allow(...emails: string[]) {
  for (const email of emails) await addAllowlistEmail(db.pool, email);
}

async function count(id: string, now = NOW): Promise<number> {
  return (await getPublicListing(db.pool, id, now))!.likeCount;
}

describe("likes label", () => {
  it('says "Liked by 1 parent" for one like and "Liked by N parents" otherwise', () => {
    expect(likedByLabel(0)).toBe("Liked by 0 parents");
    expect(likedByLabel(1)).toBe("Liked by 1 parent");
    expect(likedByLabel(2)).toBe("Liked by 2 parents");
    expect(likedByLabel(11)).toBe("Liked by 11 parents");
  });
});

describe("likes", () => {
  let listing: string;
  beforeEach(async () => {
    const sport = await makeCategory(db.pool);
    listing = await makeVisibleListing(db.pool, sport, { name: "Likeable" });
  });

  it("counts one like per email; a repeat like changes nothing", async () => {
    await allow(PARENT);
    const viewer = await viewerForEmail(db.pool, PARENT);
    await likeListing(db.pool, viewer, listing, NOW);
    await likeListing(db.pool, viewer, listing, NOW);
    expect(await count(listing)).toBe(1);
    expect((await getPublicListing(db.pool, listing, NOW))!.labels.likes).toBe("Liked by 1 parent");
  });

  it("unlike removes the like from the count", async () => {
    await allow(PARENT, "parent2@example.test");
    for (const email of [PARENT, "parent2@example.test"]) {
      await likeListing(db.pool, await viewerForEmail(db.pool, email), listing, NOW);
    }
    expect(await count(listing)).toBe(2);
    await unlikeListing(db.pool, await viewerForEmail(db.pool, PARENT), listing);
    expect(await count(listing)).toBe(1);
  });

  it("refuses a like from an email that isn't on the list", async () => {
    const viewer = await viewerForEmail(db.pool, PARENT);
    expect(viewer.isApprovedParent).toBe(false);
    await expect(likeListing(db.pool, viewer, listing, NOW)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("stops counting a like when its email is removed from the list, and keeps the row", async () => {
    await allow(PARENT);
    await likeListing(db.pool, await viewerForEmail(db.pool, PARENT), listing, NOW);
    expect(await count(listing)).toBe(1);
    await removeAllowlistEmail(db.pool, PARENT);
    expect(await count(listing)).toBe(0);
    const { rows } = await db.pool.query("SELECT count(*)::int AS n FROM likes");
    expect(rows[0].n).toBe(1);
    // It counts again if the email comes back.
    await allow(PARENT);
    expect(await count(listing)).toBe(1);
  });

  it("keeps counting likes across the Term 1 school-year change", async () => {
    await addEntitlement(db.pool, listing, "standard", 2027);
    await allow(PARENT, "parent2@example.test");
    for (const email of [PARENT, "parent2@example.test"]) {
      await likeListing(db.pool, await viewerForEmail(db.pool, email), listing, NOW);
    }
    expect(await count(listing, new Date("2027-02-02T12:59:59Z"))).toBe(2);
    expect(await count(listing, new Date("2027-02-02T13:00:00Z"))).toBe(2);
  });

  it("drops likes from the count for parents missing from a new upload", async () => {
    await allow(PARENT, "parent2@example.test");
    for (const email of [PARENT, "parent2@example.test"]) {
      await likeListing(db.pool, await viewerForEmail(db.pool, email), listing, NOW);
    }
    await replaceAllowlist(db.pool, ["parent2@example.test", "parent3@example.test"]);
    expect(await count(listing)).toBe(1);
  });

  it("re-checks the list when writing, so a stale signed-in view can't like", async () => {
    await allow(PARENT);
    const viewer = await viewerForEmail(db.pool, PARENT);
    expect(viewer.isApprovedParent).toBe(true);
    await removeAllowlistEmail(db.pool, PARENT);
    await expect(likeListing(db.pool, viewer, listing, NOW)).rejects.toMatchObject({ code: "forbidden" });
    expect(await count(listing)).toBe(0);
  });

  it("can't like a listing that isn't public", async () => {
    await allow(PARENT);
    const sport = await makeCategory(db.pool, "Music");
    const hidden = await makeVisibleListing(db.pool, sport, { name: "Hidden" }, { entitlement: null });
    await expect(likeListing(db.pool, await viewerForEmail(db.pool, PARENT), hidden, NOW)).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("never changes the order", async () => {
    const sport = await makeCategory(db.pool);
    const zed = await makeVisibleListing(db.pool, sport, { name: "Zed Club" });
    const emails = ["parent1@example.test", "parent2@example.test", "parent3@example.test"];
    await allow(...emails);
    for (const email of emails) await likeListing(db.pool, await viewerForEmail(db.pool, email), zed, NOW);
    expect((await searchPublicListings(db.pool, {}, NOW)).map((l) => [l.name, l.likeCount])).toEqual([
      ["Likeable", 0],
      ["Zed Club", 3],
    ]);
  });
});

describe("like routes", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it("needs sign-in, an allowlisted email, and supports like then unlike", async () => {
    const sport = await makeCategory(db.pool);
    const id = await makeVisibleListing(db.pool, sport, { name: "Route Like" });
    expect((await likeRoute(request("POST", `/api/listings/${id}/like`), params(id))).status).toBe(401);

    const outsider = await cookieFor(db.pool, "outsider@example.test");
    const refused = await likeRoute(request("POST", `/api/listings/${id}/like`, { cookie: outsider }), params(id));
    expect(refused.status).toBe(403);
    expect((await refused.json()).message).toMatch(/family list/);

    await allow(PARENT);
    const cookie = await cookieFor(db.pool, PARENT);
    expect((await likeRoute(request("POST", `/api/listings/${id}/like`, { cookie }), params(id))).status).toBe(200);
    expect(await count(id)).toBe(1);
    expect((await unlikeRoute(request("DELETE", `/api/listings/${id}/like`, { cookie }), params(id))).status).toBe(200);
    expect(await count(id)).toBe(0);
  });
});
