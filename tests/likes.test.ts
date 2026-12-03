import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE as unlikeRoute, POST as likeRoute } from "@/app/api/listings/[id]/like/route";
import { addAdmin, clearAdminPhone, setAdminPhone } from "@/lib/admin/admins";
import { addAllowlistPhone, removeAllowlistPhone, replaceAllowlist } from "@/lib/admin/allowlist";
import { viewerForEmail, viewerForPhoneHash } from "@/lib/auth/viewer";
import { likedByLabel } from "@/lib/copy";
import { likedListingIds, likeListing, unlikeListing } from "@/lib/likes";
import { getPublicListing, searchPublicListings } from "@/lib/listings/public";
import { hashPhone } from "@/lib/phone";
import { FICTIONAL_MOBILES } from "@/lib/seed";
import { setupTestDb } from "./helpers/db";
import {
  ADMIN,
  addEntitlement,
  cookieFor,
  makeAdmin,
  makeCategory,
  makeVisibleListing,
  NOW,
  params,
  phoneCookieFor,
  request,
} from "./helpers/fixtures";

const db = setupTestDb();
const [PARENT, PARENT2, PARENT3] = FICTIONAL_MOBILES;

async function allow(...phones: string[]) {
  for (const phone of phones) await addAllowlistPhone(db.pool, phone);
}

function viewerFor(phone: string) {
  return viewerForPhoneHash(db.pool, hashPhone(phone));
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

  it("counts one like per parent's number; a repeat like changes nothing", async () => {
    await allow(PARENT);
    const viewer = await viewerFor(PARENT);
    await likeListing(db.pool, viewer, listing, NOW);
    await likeListing(db.pool, viewer, listing, NOW);
    expect(await count(listing)).toBe(1);
    expect((await getPublicListing(db.pool, listing, NOW))!.labels.likes).toBe("Liked by 1 parent");
    expect(await likedListingIds(db.pool, viewer.phoneHash, [listing])).toEqual(new Set([listing]));
  });

  it("treats every written form of a number as the same parent", async () => {
    await allow("0491 570 006");
    await likeListing(db.pool, await viewerFor("+61 491 570 006"), listing, NOW);
    await likeListing(db.pool, await viewerFor("61491570006"), listing, NOW);
    expect(await count(listing)).toBe(1);
  });

  it("unlike removes the like from the count", async () => {
    await allow(PARENT, PARENT2);
    for (const phone of [PARENT, PARENT2]) await likeListing(db.pool, await viewerFor(phone), listing, NOW);
    expect(await count(listing)).toBe(2);
    await unlikeListing(db.pool, await viewerFor(PARENT), listing);
    expect(await count(listing)).toBe(1);
  });

  it("refuses a like from a number that isn't on the list", async () => {
    const viewer = await viewerFor(PARENT);
    expect(viewer.isApprovedParent).toBe(false);
    await expect(likeListing(db.pool, viewer, listing, NOW)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("refuses a like from an email sign-in: parents like with WhatsApp", async () => {
    const viewer = await viewerForEmail(db.pool, "someone@example.test");
    expect(viewer.isApprovedParent).toBe(false);
    await expect(likeListing(db.pool, viewer, listing, NOW)).rejects.toMatchObject({
      code: "forbidden",
      message: expect.stringMatching(/WhatsApp/),
    });
    expect(await likedListingIds(db.pool, viewer.phoneHash, [listing])).toEqual(new Set());
  });

  it("stops counting a like when its number is removed from the list, and keeps the row", async () => {
    await allow(PARENT);
    await likeListing(db.pool, await viewerFor(PARENT), listing, NOW);
    expect(await count(listing)).toBe(1);
    await removeAllowlistPhone(db.pool, PARENT);
    expect(await count(listing)).toBe(0);
    const { rows } = await db.pool.query("SELECT count(*)::int AS n FROM likes");
    expect(rows[0].n).toBe(1);
    // It counts again if the number comes back.
    await allow(PARENT);
    expect(await count(listing)).toBe(1);
  });

  it("keeps counting likes across the Term 1 school-year change", async () => {
    await addEntitlement(db.pool, listing, "standard", 2027);
    await allow(PARENT, PARENT2);
    for (const phone of [PARENT, PARENT2]) await likeListing(db.pool, await viewerFor(phone), listing, NOW);
    expect(await count(listing, new Date("2027-02-02T12:59:59Z"))).toBe(2);
    expect(await count(listing, new Date("2027-02-02T13:00:00Z"))).toBe(2);
  });

  it("drops likes from the count for parents missing from a new upload", async () => {
    await allow(PARENT, PARENT2);
    for (const phone of [PARENT, PARENT2]) await likeListing(db.pool, await viewerFor(phone), listing, NOW);
    await replaceAllowlist(db.pool, [PARENT2, PARENT3]);
    expect(await count(listing)).toBe(1);
  });

  it("re-checks the list when writing, so a stale signed-in view can't like", async () => {
    await allow(PARENT);
    const viewer = await viewerFor(PARENT);
    expect(viewer.isApprovedParent).toBe(true);
    await removeAllowlistPhone(db.pool, PARENT);
    await expect(likeListing(db.pool, viewer, listing, NOW)).rejects.toMatchObject({ code: "forbidden" });
    expect(await count(listing)).toBe(0);
  });

  it("can't like a listing that isn't public", async () => {
    await allow(PARENT);
    const sport = await makeCategory(db.pool, "Music");
    const hidden = await makeVisibleListing(db.pool, sport, { name: "Hidden" }, { entitlement: null });
    await expect(likeListing(db.pool, await viewerFor(PARENT), hidden, NOW)).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("counts an admin's WhatsApp like by default and drops it if the admin number is cleared", async () => {
    await makeAdmin(db.pool);
    await addAdmin(db.pool, { email: ADMIN }, "second@example.test", PARENT);
    const viewer = await viewerFor(PARENT);
    expect(viewer.isApprovedParent).toBe(true);
    await likeListing(db.pool, viewer, listing, NOW);
    expect(await count(listing)).toBe(1);
    // Adding the same number to the parent list doesn't double-count.
    await allow(PARENT);
    expect(await count(listing)).toBe(1);
    // Removing from the parent list still counts while on admins.
    await removeAllowlistPhone(db.pool, PARENT);
    expect(await count(listing)).toBe(1);
    // Clearing the admin phone stops counting it once off both lists.
    await clearAdminPhone(db.pool, { email: ADMIN }, "second@example.test");
    expect(await count(listing)).toBe(0);
    // Setting it again restores the count.
    await setAdminPhone(db.pool, { email: ADMIN }, "second@example.test", PARENT);
    expect(await count(listing)).toBe(1);
  });

  it("never changes the order", async () => {
    const sport = await makeCategory(db.pool);
    const zed = await makeVisibleListing(db.pool, sport, { name: "Zed Club" });
    const phones = [PARENT, PARENT2, PARENT3];
    await allow(...phones);
    for (const phone of phones) await likeListing(db.pool, await viewerFor(phone), zed, NOW);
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

  it("needs a WhatsApp sign-in from a listed number, and supports like then unlike", async () => {
    const sport = await makeCategory(db.pool);
    const id = await makeVisibleListing(db.pool, sport, { name: "Route Like" });
    expect((await likeRoute(request("POST", `/api/listings/${id}/like`), params(id))).status).toBe(401);

    const byEmail = await cookieFor(db.pool, "outsider@example.test");
    const emailRefused = await likeRoute(request("POST", `/api/listings/${id}/like`, { cookie: byEmail }), params(id));
    expect(emailRefused.status).toBe(403);
    expect((await emailRefused.json()).message).toMatch(/WhatsApp/);

    const unlisted = await phoneCookieFor(db.pool, PARENT2);
    const refused = await likeRoute(request("POST", `/api/listings/${id}/like`, { cookie: unlisted }), params(id));
    expect(refused.status).toBe(403);
    expect((await refused.json()).message).toMatch(/parent list/);

    await allow(PARENT);
    const cookie = await phoneCookieFor(db.pool, PARENT);
    expect((await likeRoute(request("POST", `/api/listings/${id}/like`, { cookie }), params(id))).status).toBe(200);
    expect(await count(id)).toBe(1);
    expect((await unlikeRoute(request("DELETE", `/api/listings/${id}/like`, { cookie }), params(id))).status).toBe(200);
    expect(await count(id)).toBe(0);
  });
});
