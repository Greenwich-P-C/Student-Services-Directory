import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as ownListRoute, POST as createRoute } from "@/app/api/business/listings/route";
import { GET as ownGetRoute, PUT as editRoute } from "@/app/api/business/listings/[id]/route";
import { GET as payRoute } from "@/app/api/business/listings/[id]/pay/route";
import { POST as logoRoute } from "@/app/api/business/logos/route";
import { GET as logoGetRoute } from "@/app/api/logos/[id]/route";
import { approveRevision, rejectRevision } from "@/lib/admin/approvals";
import { adminEditLiveListing, parseAdminListingInput } from "@/lib/admin/editor";
import { createListing, listOwnListings, parseListingInput, submitRevision } from "@/lib/listings/editor";
import { getPublicListing, searchPublicListings } from "@/lib/listings/public";
import { registrationStatus } from "@/lib/listings/registration";
import { buildPayUrl } from "@/lib/payments/pay-url";
import { setupTestDb } from "./helpers/db";
import {
  ADMIN,
  addEntitlement,
  cookieFor,
  listingInput,
  makeAdmin,
  makeCategory,
  makeVisibleListing,
  NOW,
  params,
  request,
  sessionInput,
} from "./helpers/fixtures";

const db = setupTestDb();
const OWNER = "owner@example.test";
const OTHER = "rival@example.test";

describe("pending revisions", () => {
  it("leaves the approved Standard version live while an upgrade to Premium waits, and swaps on approval", async () => {
    const sport = await makeCategory(db.pool);
    const id = await makeVisibleListing(db.pool, sport, { name: "Upgrade Co", tier: "standard" }, { owner: OWNER });
    await submitRevision(db.pool, OWNER, id, listingInput(sport, { name: "Upgrade Co", tier: "premium", description: "New text" }), NOW);

    // Admin records the Premium payment before approving the edit; still not Featured.
    await db.pool.query(
      `INSERT INTO entitlements (listing_id, tier, year, basis, payment_ref, confirmed_by, confirmed_at)
       VALUES ($1, 'premium', 2026, 'paid', 'cs_test_upgrade', $2, $3)`,
      [id, ADMIN, NOW],
    );
    let live = (await getPublicListing(db.pool, id, NOW))!;
    expect(live.description).toBe("An invented provider for tests.");
    expect(live.featured).toBe(false);

    const own = (await listOwnListings(db.pool, OWNER))[0]!;
    expect(own.live?.tier).toBe("standard");
    expect(own.pending?.tier).toBe("premium");

    await approveRevision(db.pool, ADMIN, own.pending!.id, NOW);
    live = (await getPublicListing(db.pool, id, NOW))!;
    expect(live.description).toBe("New text");
    expect(live.featured).toBe(true);
    expect(live.labels.featured).toBe("Featured");
  });

  it("keeps the live version when an edit is rejected", async () => {
    const sport = await makeCategory(db.pool);
    const id = await makeVisibleListing(db.pool, sport, { name: "Keep Me" }, { owner: OWNER });
    const { revisionId } = await submitRevision(db.pool, OWNER, id, listingInput(sport, { name: "Rename Me" }), NOW);
    await rejectRevision(db.pool, ADMIN, revisionId, "Please add a description.", NOW);
    expect((await getPublicListing(db.pool, id, NOW))?.name).toBe("Keep Me");
    const own = (await listOwnListings(db.pool, OWNER))[0]!;
    expect(own.pending).toBeNull();
    expect(own.lastRejected?.reviewNote).toBe("Please add a description.");
  });

  it("replaces an earlier pending edit with the newest one", async () => {
    const sport = await makeCategory(db.pool);
    const id = await makeVisibleListing(db.pool, sport, { name: "Live" }, { owner: OWNER });
    const first = await submitRevision(db.pool, OWNER, id, listingInput(sport, { name: "First edit" }), NOW);
    await submitRevision(db.pool, OWNER, id, listingInput(sport, { name: "Second edit" }), NOW);
    expect((await listOwnListings(db.pool, OWNER))[0]!.pending?.name).toBe("Second edit");
    await expect(approveRevision(db.pool, ADMIN, first.revisionId, NOW)).rejects.toMatchObject({ code: "conflict" });
  });

  it("swaps sessions with the revision, so filters use the live sessions only", async () => {
    const sport = await makeCategory(db.pool);
    const id = await makeVisibleListing(
      db.pool,
      sport,
      { name: "Bus Later", sessions: [sessionInput({ weekday: 4, transport: "none" })] },
      { owner: OWNER },
    );
    const { revisionId } = await submitRevision(
      db.pool,
      OWNER,
      id,
      listingInput(sport, { name: "Bus Later", sessions: [sessionInput({ weekday: 4, transport: "walking_bus" })] }),
      NOW,
    );
    expect(await searchPublicListings(db.pool, { weekday: 4, transport: "walking_bus" }, NOW)).toEqual([]);
    await approveRevision(db.pool, ADMIN, revisionId, NOW);
    expect((await searchPublicListings(db.pool, { weekday: 4, transport: "walking_bus" }, NOW)).map((l) => l.name)).toEqual([
      "Bus Later",
    ]);
  });
});

describe("seasonal sports listings", () => {
  const registration = {
    opensOn: "2026-11-21",
    closesOn: "2026-11-30",
    url: "https://club.example.org/register",
  };

  it("requires approval and coverage, stays public after registrations close, and can be updated for a new season", async () => {
    const sport = await makeCategory(db.pool);
    const input = parseListingInput(listingInput(sport, { registration, sessions: [] }));
    const { listingId, revisionId } = await createListing(db.pool, OWNER, input, NOW);
    expect(await getPublicListing(db.pool, listingId, NOW)).toBeNull();

    await makeAdmin(db.pool);
    await approveRevision(db.pool, ADMIN, revisionId, NOW, { freeMode: false });
    expect(await getPublicListing(db.pool, listingId, NOW)).toBeNull();

    await addEntitlement(db.pool, listingId, "standard", 2026);
    expect(await getPublicListing(db.pool, listingId, NOW)).toMatchObject({ registration, sessions: [] });
    expect(await searchPublicListings(db.pool, { category: sport, weekday: 4 }, NOW)).toEqual([]);

    const nextDay = new Date("2026-11-30T13:00:00Z");
    expect(await searchPublicListings(db.pool, { category: sport }, nextDay)).toMatchObject([{ id: listingId, registration }]);
    expect(await getPublicListing(db.pool, listingId, nextDay)).toMatchObject({ registration });

    const updated = { ...registration, opensOn: "2026-12-15", closesOn: "2027-01-15" };
    const revision = parseAdminListingInput({ ...input, registration: updated });
    await adminEditLiveListing(db.pool, ADMIN, listingId, revision, {}, nextDay);
    expect(await getPublicListing(db.pool, listingId, nextDay)).toMatchObject({ registration: updated });
  });

  it.each([
    ["2026-11-20T12:59:59Z", "upcoming"],
    ["2026-11-20T13:00:00Z", "open"],
    ["2026-11-30T12:59:59Z", "open"],
    ["2026-11-30T13:00:00Z", "closed"],
  ])("shows the Sydney registration status at %s as %s", (time, status) => {
    expect(registrationStatus(registration, new Date(time))).toBe(status);
  });

  it("publishes the club link when registration dates are unavailable", async () => {
    const sport = await makeCategory(db.pool);
    const input = parseListingInput(listingInput(sport, { registration: { opensOn: null, closesOn: null, url: registration.url }, sessions: [] }));
    const { listingId, revisionId } = await createListing(db.pool, OWNER, input, NOW);
    await makeAdmin(db.pool);
    await approveRevision(db.pool, ADMIN, revisionId, NOW, { freeMode: true });

    const listing = await getPublicListing(db.pool, listingId, NOW);
    expect(listing?.registration).toEqual({ opensOn: null, closesOn: null, url: registration.url });
    expect(registrationStatus(listing!.registration!, NOW)).toBe("unknown");
  });

  it("uses a partial window only when it establishes the status", () => {
    expect(registrationStatus({ ...registration, closesOn: null }, NOW)).toBe("upcoming");
    expect(registrationStatus({ ...registration, opensOn: null }, NOW)).toBe("unknown");
    expect(registrationStatus({ ...registration, opensOn: null }, new Date("2026-11-30T13:00:00Z"))).toBe("closed");
  });

  it.each([
    { closesOn: "2026-11-20" },
    { opensOn: "2026-11-31" },
    { url: "javascript:alert(1)" },
  ])("rejects an invalid registration window in both editors (%o)", (patch) => {
    const body = listingInput(1, { registration: { ...registration, ...patch }, sessions: [] });
    expect(() => parseListingInput(body)).toThrow(/listing details/);
    expect(() => parseAdminListingInput(body)).toThrow(/listing details/);
  });
});

describe("website scheme", () => {
  it("saves a website whose scheme is upper case", async () => {
    const sport = await makeCategory(db.pool);
    const input = parseListingInput({ ...listingInput(sport), website: "HTTPS://Synthetic.example.org/page" });
    await expect(createListing(db.pool, OWNER, input, NOW)).resolves.toMatchObject({ listingId: expect.any(String) });
  });
});

describe("listing input", () => {
  const valid = (categoryId: number) => ({ ...listingInput(categoryId), abn: "01 234 567 890" });

  it("can't be submitted without the WWCC condition", () => {
    for (const value of [false, undefined, "true"]) {
      expect(() => parseListingInput({ ...valid(1), wwccConditionAccepted: value })).toThrow(/listing details/);
    }
    expect(parseListingInput(valid(1)).wwccConditionAccepted).toBe(true);
  });

  it("has no WWCC number field, and drops one if sent", () => {
    const parsed = parseListingInput({ ...valid(1), wwccNumber: "WWC0000000E" }) as Record<string, unknown>;
    expect(parsed).not.toHaveProperty("wwccNumber");
  });

  it("requires an ABN for businesses but not for not-for-profits", () => {
    expect(() => parseListingInput({ ...valid(1), abn: null })).toThrow();
    expect(parseListingInput({ ...valid(1), abn: null, notForProfit: true }).abn).toBeNull();
    expect(() => parseListingInput({ ...valid(1), abn: "1234" })).toThrow();
  });

  it("requires day and times on sessions unless the listing is by appointment", () => {
    const untimed = [{ ...sessionInput(), weekday: null, startTime: null, endTime: null }];
    expect(() => parseListingInput({ ...valid(1), sessions: untimed })).toThrow();
    expect(parseListingInput({ ...valid(1), sessions: untimed, byAppointment: true }).sessions[0]!.weekday).toBeNull();
    expect(() => parseListingInput({ ...valid(1), sessions: [] })).toThrow();
  });
});

describe("Pay button URL", () => {
  it("adds the listing id and URL-encoded account email to the Payment Link", () => {
    const url = buildPayUrl(
      "https://buy.stripe.com/test_abc?locale=en-AU",
      "6b3a8f2e-0000-4000-8000-000000000001",
      "o'brien+swim@example.test",
    );
    expect(url).toBe(
      "https://buy.stripe.com/test_abc?locale=en-AU&client_reference_id=6b3a8f2e-0000-4000-8000-000000000001&prefilled_email=o%27brien%2Bswim%40example.test",
    );
    const parsed = new URL(url);
    expect(parsed.searchParams.get("prefilled_email")).toBe("o'brien+swim@example.test");
  });
});

describe("business routes", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    vi.stubEnv("STRIPE_LINK_STANDARD", "https://buy.stripe.com/test_standard");
    vi.stubEnv("STRIPE_LINK_PREMIUM", "https://buy.stripe.com/test_premium");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("lets one business own and edit several listings, hidden until approved", async () => {
    const sport = await makeCategory(db.pool);
    const cookie = await cookieFor(db.pool, OWNER);
    const ids: string[] = [];
    for (const name of ["First Service", "Second Service"]) {
      const res = await createRoute(
        request("POST", "/api/business/listings", { cookie, body: { ...listingInput(sport, { name }), abn: "01 234 567 890" } }),
      );
      expect(res.status).toBe(201);
      ids.push((await res.json()).listingId);
    }
    const own = await (await ownListRoute(request("GET", "/api/business/listings", { cookie }))).json();
    expect(own.listings.map((l: { pending: { name: string } }) => l.pending.name)).toEqual(["First Service", "Second Service"]);
    expect(await searchPublicListings(db.pool, {}, NOW)).toEqual([]);

    const edit = await editRoute(
      request("PUT", `/api/business/listings/${ids[1]}`, { cookie, body: listingInput(sport, { name: "Second, renamed" }) }),
      params(ids[1]!),
    );
    expect(edit.status).toBe(200);
  });

  it("refuses a listing without the WWCC condition", async () => {
    const sport = await makeCategory(db.pool);
    const cookie = await cookieFor(db.pool, OWNER);
    const res = await createRoute(
      request("POST", "/api/business/listings", { cookie, body: { ...listingInput(sport), wwccConditionAccepted: false } }),
    );
    expect(res.status).toBe(400);
  });

  it("answers 400 to a category id beyond Postgres integer range", async () => {
    const sport = await makeCategory(db.pool);
    const cookie = await cookieFor(db.pool, OWNER);
    const res = await createRoute(
      request("POST", "/api/business/listings", { cookie, body: { ...listingInput(sport), categoryId: 2_147_483_648 } }),
    );
    expect(res.status).toBe(400);
  });

  it("hides another business's listings: read, edit and pay all 404", async () => {
    const sport = await makeCategory(db.pool);
    const { listingId } = await createListing(db.pool, OWNER, listingInput(sport), NOW);
    const rival = await cookieFor(db.pool, OTHER);
    expect((await ownGetRoute(request("GET", `/api/business/listings/${listingId}`, { cookie: rival }), params(listingId))).status).toBe(404);
    expect(
      (
        await editRoute(
          request("PUT", `/api/business/listings/${listingId}`, { cookie: rival, body: listingInput(sport, { name: "Hijack" }) }),
          params(listingId),
        )
      ).status,
    ).toBe(404);
    expect(
      (await payRoute(request("GET", `/api/business/listings/${listingId}/pay?tier=standard`, { cookie: rival }), params(listingId))).status,
    ).toBe(404);
    const own = await (await ownListRoute(request("GET", "/api/business/listings", { cookie: rival }))).json();
    expect(own.listings).toEqual([]);
  });

  it("requires sign-in", async () => {
    expect((await ownListRoute(request("GET", "/api/business/listings"))).status).toBe(401);
  });

  it("returns the Pay URL only for the tier the listing asks for", async () => {
    const sport = await makeCategory(db.pool);
    const cookie = await cookieFor(db.pool, OWNER);
    const pay = (id: string, tier: string) =>
      payRoute(request("GET", `/api/business/listings/${id}/pay?tier=${tier}`, { cookie }), params(id));

    const { listingId } = await createListing(db.pool, OWNER, listingInput(sport, { tier: "premium" }), NOW);
    const { url } = await (await pay(listingId, "premium")).json();
    expect(url).toBe(
      `https://buy.stripe.com/test_premium?client_reference_id=${listingId}&prefilled_email=owner%40example.test`,
    );
    expect((await pay(listingId, "standard")).status).toBe(400);

    // A live Standard listing with a pending upgrade pays for Premium.
    await makeAdmin(db.pool);
    const live = await makeVisibleListing(db.pool, sport, { tier: "standard" }, { owner: OWNER });
    expect((await pay(live, "premium")).status).toBe(400);
    const upgrade = await submitRevision(db.pool, OWNER, live, listingInput(sport, { tier: "premium" }), NOW);
    expect((await pay(live, "premium")).status).toBe(200);

    // Once the upgrade is rejected, the live Standard version decides again.
    await rejectRevision(db.pool, ADMIN, upgrade.revisionId, "Premium spots are full.", NOW);
    expect((await pay(live, "premium")).status).toBe(400);
    expect((await pay(live, "standard")).status).toBe(200);
  });

  it("still offers Premium payment for a listing whose Premium fee was waived", async () => {
    const sport = await makeCategory(db.pool);
    await makeAdmin(db.pool);
    const cookie = await cookieFor(db.pool, OWNER);
    const id = await makeVisibleListing(db.pool, sport, { tier: "premium" }, { owner: OWNER, entitlement: null });
    await db.pool.query(
      `INSERT INTO entitlements (listing_id, tier, year, basis, confirmed_by, confirmed_at)
       VALUES ($1, 'premium', 2026, 'waiver', $2, $3)`,
      [id, ADMIN, NOW],
    );
    const res = await payRoute(request("GET", `/api/business/listings/${id}/pay?tier=premium`, { cookie }), params(id));
    expect(res.status).toBe(200);
    expect((await res.json()).url).toContain("client_reference_id=");
  });

  it("gives no Pay URL to a not-for-profit, including one whose first submission was rejected", async () => {
    const sport = await makeCategory(db.pool);
    const cookie = await cookieFor(db.pool, OWNER);
    const nfp = await createListing(db.pool, OWNER, listingInput(sport, { notForProfit: true, abn: null }), NOW);
    const pay = () =>
      payRoute(request("GET", `/api/business/listings/${nfp.listingId}/pay?tier=standard`, { cookie }), params(nfp.listingId));
    expect((await pay()).status).toBe(400);
    await rejectRevision(db.pool, ADMIN, nfp.revisionId, "Add your ACNC number.", NOW);
    expect((await pay()).status).toBe(400);
  });

  it("stores logos with a size cap and only serves them publicly once live", async () => {
    const sport = await makeCategory(db.pool);
    const cookie = await cookieFor(db.pool, OWNER);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const up = await logoRoute(request("POST", "/api/business/logos", { cookie, body: png }));
    expect(up.status).toBe(201);
    const { logoId } = await up.json();

    expect((await logoRoute(request("POST", "/api/business/logos", { cookie, body: new Uint8Array(204_801).fill(0xff) }))).status).toBe(400);
    expect((await logoRoute(request("POST", "/api/business/logos", { cookie, body: new Uint8Array([1, 2, 3, 4]) }))).status).toBe(400);

    // Not public until the listing that uses it is approved and paid.
    expect((await logoGetRoute(request("GET", `/api/logos/${logoId}`), params(logoId))).status).toBe(404);
    const ownerView = await logoGetRoute(request("GET", `/api/logos/${logoId}`, { cookie }), params(logoId));
    expect(ownerView.status).toBe(200);
    // Owner-only previews are never cached, so they vanish on sign-out.
    expect(ownerView.headers.get("cache-control")).toBe("private, no-store");

    await makeAdmin(db.pool);
    await makeVisibleListing(db.pool, sport, { logoId }, { owner: OWNER });
    const pub = await logoGetRoute(request("GET", `/api/logos/${logoId}`), params(logoId));
    expect(pub.status).toBe(200);
    expect(pub.headers.get("content-type")).toBe("image/png");
    expect(pub.headers.get("cache-control")).toBe("no-cache");

    // Another business can't attach someone else's logo.
    await expect(createListing(db.pool, OTHER, listingInput(sport, { logoId }), NOW)).rejects.toMatchObject({ code: "bad_request" });
  });
});
