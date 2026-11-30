import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as listRoute } from "@/app/api/listings/route";
import { GET as detailRoute } from "@/app/api/listings/[id]/route";
import { approveRevision } from "@/lib/admin/approvals";
import { FEATURED_LABEL, OCG_PARENT_GUIDANCE_URL } from "@/lib/copy";
import { createListing, submitRevision } from "@/lib/listings/editor";
import { getPublicListing, searchPublicListings, type BrowseFilters } from "@/lib/listings/public";
import { abnSchema } from "@/lib/listings/input";
import { setupTestDb } from "./helpers/db";
import {
  ADMIN,
  addEntitlement,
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

async function names(filters: BrowseFilters = {}, now = NOW): Promise<string[]> {
  return (await searchPublicListings(db.pool, filters, now)).map((l) => l.name);
}

describe("session-matched filters", () => {
  let sport: number;
  beforeEach(async () => {
    sport = await makeCategory(db.pool, "Sport");
    // Thursday AND walking bus in the same session: matches.
    await makeVisibleListing(db.pool, sport, {
      name: "Match Thursday Bus",
      sessions: [sessionInput({ weekday: 4, transport: "walking_bus" })],
    });
    // Thursday session without the bus, bus only on Monday: must NOT match.
    await makeVisibleListing(db.pool, sport, {
      name: "Split Thursday Monday",
      sessions: [sessionInput({ weekday: 4, transport: "none" }), sessionInput({ weekday: 1, transport: "walking_bus" })],
    });
    // By appointment with a walking-bus session: matches any weekday.
    await makeVisibleListing(db.pool, sport, {
      name: "Appointment With Bus",
      byAppointment: true,
      sessions: [sessionInput({ weekday: null, startTime: null, endTime: null, transport: "walking_bus" })],
    });
    // By appointment without a walking bus: still needs the transport match.
    await makeVisibleListing(db.pool, sport, {
      name: "Appointment No Bus",
      byAppointment: true,
      sessions: [sessionInput({ weekday: null, startTime: null, endTime: null, transport: "none" })],
    });
    // Pickup on Thursday: wrong transport.
    await makeVisibleListing(db.pool, sport, {
      name: "Thursday Pickup",
      sessions: [sessionInput({ weekday: 4, transport: "pickup" })],
    });
  });

  it('"Thursday + walking bus" matches only a listing with one session that has both, plus by-appointment ones with the bus', async () => {
    expect(await names({ weekday: 4, transport: "walking_bus" })).toEqual(["Appointment With Bus", "Match Thursday Bus"]);
  });

  it("matches a by-appointment listing on any weekday and time, but still applies transport", async () => {
    expect(await names({ weekday: 7, from: "06:00", to: "07:00" })).toEqual(["Appointment No Bus", "Appointment With Bus"]);
    expect(await names({ weekday: 7, transport: "walking_bus" })).toEqual(["Appointment With Bus"]);
  });

  it("returns every visible listing with no filters", async () => {
    expect(await names()).toHaveLength(5);
  });

  it("marks by-appointment listings with the badge", async () => {
    const all = await searchPublicListings(db.pool, {}, NOW);
    expect(all.find((l) => l.name === "Appointment With Bus")?.labels.byAppointment).toBe("By appointment");
    expect(all.find((l) => l.name === "Match Thursday Bus")?.labels.byAppointment).toBeNull();
  });
});

describe("other filters", () => {
  let sport: number;
  let music: number;
  beforeEach(async () => {
    sport = await makeCategory(db.pool, "Sport");
    music = await makeCategory(db.pool, "Music");
    await makeVisibleListing(db.pool, sport, {
      name: "Holiday Morning Bus",
      yearMin: 3,
      yearMax: 6,
      sessions: [
        sessionInput({ weekday: 2, startTime: "09:00", endTime: "12:00", period: "holidays", transport: "none" }),
        sessionInput({ weekday: 2, startTime: "15:30", endTime: "16:30", period: "term", transport: "walking_bus" }),
      ],
    });
    await makeVisibleListing(db.pool, music, {
      name: "Both Periods Afternoon",
      yearMin: 0,
      yearMax: 2,
      sessions: [sessionInput({ weekday: 2, startTime: "15:30", endTime: "16:30", period: "both", transport: "pickup" })],
    });
  });

  it("filters by category", async () => {
    expect(await names({ category: music })).toEqual(["Both Periods Afternoon"]);
  });

  it("filters by year level against the listing's range", async () => {
    expect(await names({ yearLevel: 0 })).toEqual(["Both Periods Afternoon"]);
    expect(await names({ yearLevel: 4 })).toEqual(["Holiday Morning Bus"]);
  });

  it("never matches year-level or term/holiday filters on values the provider didn't state", async () => {
    await makeVisibleListing(db.pool, sport, {
      name: "Unstated",
      yearMin: null,
      yearMax: null,
      sessions: [sessionInput({ weekday: 2, period: null })],
    });
    const all = await searchPublicListings(db.pool, {}, NOW);
    expect(all.find((l) => l.name === "Unstated")).toMatchObject({
      yearMin: null,
      labels: { years: "Year levels not stated" },
      sessions: [expect.objectContaining({ period: null })],
    });
    expect(await names({ yearLevel: 3 })).not.toContain("Unstated");
    expect(await names({ period: "term" })).not.toContain("Unstated");
    expect(await names({ weekday: 2 })).toContain("Unstated");
  });

  it("treats a 'both' session as running in term and in holidays", async () => {
    expect(await names({ period: "holidays" })).toEqual(["Both Periods Afternoon", "Holiday Morning Bus"]);
  });

  it("requires the time window and term/holiday filter to match the same session", async () => {
    // Holiday session is in the morning; the afternoon session is term-only.
    expect(await names({ period: "holidays", from: "15:00", to: "17:00" })).toEqual(["Both Periods Afternoon"]);
    expect(await names({ period: "holidays", from: "08:00", to: "12:00" })).toEqual(["Holiday Morning Bus"]);
    // Walking bus runs only in term.
    expect(await names({ period: "holidays", transport: "walking_bus" })).toEqual([]);
  });

  it("matches a time window only when the session sits inside it", async () => {
    expect(await names({ from: "15:00", to: "16:00" })).toEqual([]);
    expect(await names({ from: "15:30", to: "16:30" })).toEqual(["Both Periods Afternoon", "Holiday Morning Bus"]);
  });
});

describe("visibility", () => {
  let sport: number;
  beforeEach(async () => {
    sport = await makeCategory(db.pool, "Sport");
    await makeAdmin(db.pool);
  });

  it("hides a listing that was never approved, even with a paid entitlement", async () => {
    const { listingId } = await createListing(db.pool, "new@example.test", listingInput(sport, { name: "Unapproved" }), NOW);
    await addEntitlement(db.pool, listingId, "standard", 2026);
    expect(await names()).toEqual([]);
    expect(await getPublicListing(db.pool, listingId, NOW)).toBeNull();
  });

  it("hides an approved listing with no entitlement, or only last year's", async () => {
    await makeVisibleListing(db.pool, sport, { name: "No Entitlement" }, { entitlement: null });
    await makeVisibleListing(db.pool, sport, { name: "Last Year" }, { year: 2025 });
    await makeVisibleListing(db.pool, sport, { name: "Not For Profit", notForProfit: true, abn: null }, { entitlement: "nfp" });
    expect(await names()).toEqual(["Not For Profit"]);
  });

  it.each(["standard", "premium", "nfp"] as const)(
    "a %s entitlement expires at 00:00 on 1 January, Sydney time (13:00 UTC on 31 December)",
    async (tier) => {
      const id = await makeVisibleListing(
        db.pool,
        sport,
        { name: "Year End", tier: tier === "premium" ? "premium" : "standard", notForProfit: tier === "nfp" },
        { entitlement: tier, year: 2026 },
      );
      const before = new Date("2027-02-02T12:59:59Z");
      const after = new Date("2027-02-02T13:00:00Z");
      expect(await names({}, before)).toEqual(["Year End"]);
      expect(await getPublicListing(db.pool, id, before)).not.toBeNull();
      expect(await names({}, after)).toEqual([]);
      expect(await getPublicListing(db.pool, id, after)).toBeNull();

      // An entitlement for the new year keeps it up.
      await addEntitlement(db.pool, id, tier, 2027);
      expect(await names({}, after)).toEqual(["Year End"]);
    },
  );

  it("only counts a free not-for-profit entitlement while the live version is a not-for-profit", async () => {
    const owner = "charity@example.test";
    const id = await makeVisibleListing(db.pool, sport, { name: "Charity", notForProfit: true, abn: null }, { owner, entitlement: "nfp" });
    expect(await names()).toEqual(["Charity"]);
    const { revisionId } = await submitRevision(db.pool, owner, id, listingInput(sport, { name: "Charity", notForProfit: false }), NOW);
    expect(await names()).toEqual(["Charity"]); // pending edit: the NFP version stays live
    await approveRevision(db.pool, ADMIN, revisionId, NOW, { freeMode: false });
    expect(await names()).toEqual([]); // now commercial: needs a paid or waived entitlement
    expect(await getPublicListing(db.pool, id, NOW)).toBeNull();
    await addEntitlement(db.pool, id, "standard", 2026);
    expect(await names()).toEqual(["Charity"]);
  });

  it("never shows a pending revision", async () => {
    const owner = "owner@example.test";
    const id = await makeVisibleListing(db.pool, sport, { name: "Live Name" }, { owner });
    await submitRevision(db.pool, owner, id, listingInput(sport, { name: "Pending Name" }), NOW);
    expect(await names()).toEqual(["Live Name"]);
    expect((await getPublicListing(db.pool, id, NOW))?.name).toBe("Live Name");
  });
});

describe("ordering and labels", () => {
  it("orders Featured alphabetically, then the rest alphabetically, within each category", async () => {
    const art = await makeCategory(db.pool, "Art");
    const sport = await makeCategory(db.pool, "Sport");
    await makeVisibleListing(db.pool, sport, { name: "zebra Swim", tier: "premium" });
    await makeVisibleListing(db.pool, sport, { name: "Apple Tennis" });
    await makeVisibleListing(db.pool, sport, { name: "Mango Hockey", tier: "premium" });
    await makeVisibleListing(db.pool, sport, { name: "banana Netball" });
    await makeVisibleListing(db.pool, art, { name: "Yellow Paint" });
    await makeVisibleListing(db.pool, art, { name: "Clay Club", tier: "premium" });
    const all = await searchPublicListings(db.pool, {}, NOW);
    expect(all.map((l) => [l.category.name, l.name, l.labels.featured])).toEqual([
      ["Art", "Clay Club", FEATURED_LABEL],
      ["Art", "Yellow Paint", null],
      ["Sport", "Mango Hockey", FEATURED_LABEL],
      ["Sport", "zebra Swim", FEATURED_LABEL],
      ["Sport", "Apple Tennis", null],
      ["Sport", "banana Netball", null],
    ]);
    expect(FEATURED_LABEL).toBe("Featured");
  });

  it("only labels a listing Featured when its live version is Premium and Premium is paid for this year", async () => {
    const sport = await makeCategory(db.pool, "Sport");
    await makeVisibleListing(db.pool, sport, { name: "Premium Unpaid", tier: "premium" }, { entitlement: "standard" });
    await makeVisibleListing(db.pool, sport, { name: "Standard Live Premium Paid", tier: "standard" }, { entitlement: "premium" });
    const all = await searchPublicListings(db.pool, {}, NOW);
    // Both stay listed (any current-year entitlement lists them); neither is Featured.
    expect(all.map((l) => [l.name, l.featured, l.labels.featured])).toEqual([
      ["Premium Unpaid", false, null],
      ["Standard Live Premium Paid", false, null],
    ]);
  });

  it("lists a fee-waived Premium but only Features a Premium that was paid", async () => {
    const sport = await makeCategory(db.pool, "Sport");
    await makeAdmin(db.pool);
    const waived = await makeVisibleListing(db.pool, sport, { name: "Waived Premium", tier: "premium" }, { entitlement: null });
    await db.pool.query(
      `INSERT INTO entitlements (listing_id, tier, year, basis, confirmed_by, confirmed_at)
       VALUES ($1, 'premium', 2026, 'waiver', $2, $3)`,
      [waived, ADMIN, NOW],
    );
    await makeVisibleListing(db.pool, sport, { name: "Paid Premium", tier: "premium" }, { entitlement: "premium" });
    const all = await searchPublicListings(db.pool, {}, NOW);
    expect(all.map((l) => [l.name, l.featured, l.labels.featured])).toEqual([
      ["Paid Premium", true, "Featured"],
      ["Waived Premium", false, null],
    ]);
  });

  it("leaves the ABN label empty when a listing has no ABN", async () => {
    const sport = await makeCategory(db.pool, "Sport");
    // Storage allows a business without an ABN (real businesses in the seed).
    const id = await makeVisibleListing(db.pool, sport, { name: "No ABN", abn: null });
    expect((await getPublicListing(db.pool, id, NOW))!.labels.abn).toBeNull();
    const withAbn = await makeVisibleListing(db.pool, sport, { name: "With ABN", abn: "01234567890" });
    expect((await getPublicListing(db.pool, withAbn, NOW))!.labels.abn).toBe("ABN 01 234 567 890");
  });

  it("keeps the OCG guidance and ABN in the public listing data without a WWCC number", async () => {
    const sport = await makeCategory(db.pool, "Sport");
    const id = await makeVisibleListing(db.pool, sport, { name: "Guided", abn: abnSchema.parse("01 234 567 890") });
    const listing = (await getPublicListing(db.pool, id, NOW))!;
    expect(listing.ocgGuidanceUrl).toBe(OCG_PARENT_GUIDANCE_URL);
    expect(listing.abn).toBe("01234567890");
    expect(JSON.stringify(listing).toLowerCase()).not.toMatch(/wwcc_?number|wwccnumber/);
  });
});

describe("public routes", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it("serves filtered results and detail without sign-in, and 404s hidden listings", async () => {
    const sport = await makeCategory(db.pool, "Sport");
    const visible = await makeVisibleListing(db.pool, sport, {
      name: "Route Visible",
      sessions: [sessionInput({ weekday: 4, transport: "walking_bus" })],
    });
    const hidden = await makeVisibleListing(db.pool, sport, { name: "Route Hidden" }, { entitlement: null });

    const res = await listRoute(request("GET", "/api/listings?weekday=4&transport=walking_bus"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.listings.map((l: { name: string }) => l.name)).toEqual(["Route Visible"]);
    expect(body.listings[0].labels.likes).toBe("Liked by 0 parents");

    expect((await detailRoute(request("GET", `/api/listings/${visible}`), params(visible))).status).toBe(200);
    expect((await detailRoute(request("GET", `/api/listings/${hidden}`), params(hidden))).status).toBe(404);
    expect((await detailRoute(request("GET", "/api/listings/not-a-uuid"), params("not-a-uuid"))).status).toBe(404);
  });

  it("rejects bad filters with 400", async () => {
    expect((await listRoute(request("GET", "/api/listings?weekday=9"))).status).toBe(400);
    expect((await listRoute(request("GET", "/api/listings?transport=teleport"))).status).toBe(400);
    expect((await listRoute(request("GET", "/api/listings?from=17:00&to=15:00"))).status).toBe(400);
    // One weekday at a time: a second day is refused, not silently dropped.
    expect((await listRoute(request("GET", "/api/listings?weekday=4&weekday=5"))).status).toBe(400);
    expect((await listRoute(request("GET", "/api/listings?weekday=4,5"))).status).toBe(400);
    // Beyond Postgres integer range: a 400, not a database error.
    expect((await listRoute(request("GET", "/api/listings?category=2147483648"))).status).toBe(400);
  });

  it("pages results with a hard ceiling, in a stable order", async () => {
    const sport = await makeCategory(db.pool, "Sport");
    for (const name of ["Alpha", "Bravo", "Charlie"]) await makeVisibleListing(db.pool, sport, { name });

    const all = await (await listRoute(request("GET", "/api/listings"))).json();
    expect(all).toMatchObject({ limit: 100, offset: 0, hasMore: false });
    expect(all.listings.map((l: { name: string }) => l.name)).toEqual(["Alpha", "Bravo", "Charlie"]);

    const first = await (await listRoute(request("GET", "/api/listings?limit=2"))).json();
    expect(first.listings.map((l: { name: string }) => l.name)).toEqual(["Alpha", "Bravo"]);
    expect(first.hasMore).toBe(true);
    const second = await (await listRoute(request("GET", "/api/listings?limit=2&offset=2"))).json();
    expect(second.listings.map((l: { name: string }) => l.name)).toEqual(["Charlie"]);
    expect(second.hasMore).toBe(false);

    for (const query of ["limit=0", "limit=101", "limit=abc", "offset=-1", "offset=10001"]) {
      expect((await listRoute(request("GET", `/api/listings?${query}`))).status).toBe(400);
    }
  });
});
