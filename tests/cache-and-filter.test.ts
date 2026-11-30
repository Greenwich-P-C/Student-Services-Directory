import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import { approveRevision } from "@/lib/admin/approvals";
import { createListing } from "@/lib/listings/editor";
import { filterListings, type BrowseFilters } from "@/lib/listings/browse-params";
import { searchPublicListings } from "@/lib/listings/public";
import { sydneyDateKey } from "@/lib/public-paths";
import { proxy } from "@/proxy";
import { setupTestDb } from "./helpers/db";
import { ADMIN, listingInput, makeAdmin, makeCategory, NOW } from "./helpers/fixtures";

const db = setupTestDb();

describe("in-memory browse filtering parity with SQL searchPublicListings", () => {
  let sport: number;
  let music: number;

  beforeEach(async () => {
    await makeAdmin(db.pool, ADMIN);
    sport = await makeCategory(db.pool, "Sport");
    music = await makeCategory(db.pool, "Music");

    const addLive = async (owner: string, input: ReturnType<typeof listingInput>) => {
      const { revisionId } = await createListing(db.pool, owner, input, NOW);
      await approveRevision(db.pool, ADMIN, revisionId, NOW);
    };

    await addLive("a@example.test", listingInput(sport, {
      name: "Thursday Bus Club",
      yearMin: 0,
      yearMax: 4,
      sessions: [{ weekday: 4, startTime: "15:30", endTime: "16:30", location: "Oval", period: "term", transport: "walking_bus", transportNotes: null }],
    }));
    await addLive("b@example.test", listingInput(sport, {
      name: "Split Days Club",
      yearMin: 2,
      yearMax: 6,
      sessions: [
        { weekday: 4, startTime: "15:30", endTime: "16:30", location: "Oval", period: "term", transport: "none", transportNotes: null },
        { weekday: 1, startTime: "15:30", endTime: "16:30", location: "Oval", period: "holidays", transport: "walking_bus", transportNotes: null },
      ],
    }));
    await addLive("c@example.test", listingInput(music, {
      name: "Appointment Bus Tutor",
      yearMin: 0,
      yearMax: 6,
      byAppointment: true,
      sessions: [{ weekday: null, startTime: null, endTime: null, location: "Studio", period: "both", transport: "walking_bus", transportNotes: null }],
    }));
    await addLive("d@example.test", listingInput(music, {
      name: "Unstated Years Choir",
      yearMin: null,
      yearMax: null,
      sessions: [{ weekday: 2, startTime: "08:00", endTime: "09:00", location: "Hall", period: "term", transport: "pickup", transportNotes: null }],
    }));
  });

  it("matches SQL results across every filter combination", async () => {
    const all = await searchPublicListings(db.pool, {}, NOW);
    const cases: BrowseFilters[] = [
      {},
      { category: sport },
      { category: music },
      { weekday: 4 },
      { transport: "walking_bus" },
      { weekday: 4, transport: "walking_bus" },
      { period: "term" },
      { period: "holidays" },
      { period: "holidays", transport: "walking_bus" },
      { yearLevel: 0 },
      { yearLevel: 5 },
      { from: "07:00", to: "12:00" },
      { from: "15:00", to: "17:00" },
      { from: "15:00", to: "17:00", weekday: 4, transport: "walking_bus", category: sport },
      { weekday: 6, transport: "pickup", yearLevel: 6 },
    ];

    for (const filters of cases) {
      const sqlIds = (await searchPublicListings(db.pool, filters, NOW)).map((l) => l.id);
      const memIds = filterListings(all, filters).map((l) => l.id);
      expect(memIds, JSON.stringify(filters)).toEqual(sqlIds);
    }
  });
});

describe("proxy routing and CDN cache headers", () => {
  const sampleId = "11111111-1111-4111-8111-1111111111ab";

  it("rewrites anonymous unfiltered and valid filtered browse to Sydney-date-keyed ISR without stale CDN override", () => {
    const today = sydneyDateKey();
    const unfiltered = proxy(new NextRequest("https://greenwichpnc.org.au/"));
    expect(unfiltered.headers.get("x-middleware-rewrite")).toBe(`https://greenwichpnc.org.au/browse/${today}/all`);
    expect(unfiltered.headers.get("cdn-cache-control")).toBeNull();

    const filtered = proxy(new NextRequest("https://greenwichpnc.org.au/?transport=walking_bus&day=thu"));
    expect(filtered.headers.get("x-middleware-rewrite")).toBe(
      `https://greenwichpnc.org.au/browse/${today}/${encodeURIComponent("day=thu&transport=walking_bus")}`,
    );
    expect(filtered.headers.get("cdn-cache-control")).toBeNull();

    const realCategory = proxy(new NextRequest("https://greenwichpnc.org.au/?category=1"));
    expect(realCategory.headers.get("x-middleware-rewrite")).toBe(
      `https://greenwichpnc.org.au/browse/${today}/${encodeURIComponent("category=1")}`,
    );
    expect(realCategory.headers.get("cdn-cache-control")).toBeNull();
  });

  it("keeps signed-in, invalid-filter, empty-param, out-of-range category and notice browse requests dynamic and non-cacheable", () => {
    const signedIn = proxy(
      new NextRequest("https://greenwichpnc.org.au/", { headers: { cookie: "ssd_session=secret-token-value-123456" } }),
    );
    expect(signedIn.headers.get("x-middleware-rewrite")).toBeNull();
    expect(signedIn.headers.get("cdn-cache-control")).toBe("private, no-store");

    const emptyParam = proxy(new NextRequest("https://greenwichpnc.org.au/?category=&day=thu"));
    expect(emptyParam.headers.get("x-middleware-rewrite")).toBeNull();
    expect(emptyParam.headers.get("cdn-cache-control")).toBe("private, no-store");

    const invalid = proxy(new NextRequest("https://greenwichpnc.org.au/?day=thu&day=fri"));
    expect(invalid.headers.get("x-middleware-rewrite")).toBeNull();
    expect(invalid.headers.get("cdn-cache-control")).toBe("private, no-store");

    const unknownCategory = proxy(new NextRequest("https://greenwichpnc.org.au/?category=2147483647"));
    expect(unknownCategory.headers.get("x-middleware-rewrite")).toBeNull();
    expect(unknownCategory.headers.get("cdn-cache-control")).toBe("private, no-store");

    const overBoundCategory = proxy(new NextRequest("https://greenwichpnc.org.au/?category=51"));
    expect(overBoundCategory.headers.get("x-middleware-rewrite")).toBeNull();
    expect(overBoundCategory.headers.get("cdn-cache-control")).toBe("private, no-store");
  });

  it("keeps listing detail pages dynamic so withdrawn listings 404 immediately on every request and same-tab click", () => {
    for (const url of [
      `https://greenwichpnc.org.au/listings/${sampleId}`,
      `https://greenwichpnc.org.au/listings/${sampleId.toUpperCase()}`,
      `https://greenwichpnc.org.au/listings/${sampleId}?from=%2F%3Fday%3Dthu`,
    ]) {
      const res = proxy(new NextRequest(url));
      expect(res.headers.get("x-middleware-rewrite"), url).toBeNull();
      expect(res.headers.get("cdn-cache-control"), url).toBe("private, no-store");
    }

    const signedIn = proxy(
      new NextRequest(`https://greenwichpnc.org.au/listings/${sampleId}`, {
        headers: { cookie: "ssd_session=secret-token-value-123456" },
      }),
    );
    expect(signedIn.headers.get("x-middleware-rewrite")).toBeNull();
    expect(signedIn.headers.get("cdn-cache-control")).toBe("private, no-store");
  });

  it("sets revalidation-only CDN headers on sitemap and short static CDN headers on share image and robots", () => {
    expect(proxy(new NextRequest("https://greenwichpnc.org.au/sitemap.xml")).headers.get("cdn-cache-control")).toBe(
      "public, max-age=0, must-revalidate",
    );
    expect(proxy(new NextRequest("https://greenwichpnc.org.au/robots.txt")).headers.get("cdn-cache-control")).toContain(
      "public",
    );
    expect(
      proxy(new NextRequest("https://greenwichpnc.org.au/directory-share-v3.png")).headers.get("cdn-cache-control"),
    ).toContain("public");
  });

  it("blocks direct external access to internal rewrite routes", () => {
    const today = sydneyDateKey();
    expect(proxy(new NextRequest(`https://greenwichpnc.org.au/browse/${today}/all`)).status).toBe(404);
  });

  it("rolls sydneyDateKey cleanly across Australia/Sydney midnight", () => {
    // 2027-02-02 23:59:59 AEDT (UTC+11) -> 2027-02-02
    expect(sydneyDateKey(new Date("2027-02-02T12:59:59Z"))).toBe("2027-02-02");
    // 2027-02-03 00:00:00 AEDT (UTC+11) -> 2027-02-03
    expect(sydneyDateKey(new Date("2027-02-02T13:00:00Z"))).toBe("2027-02-03");
  });
});
