import { describe, expect, it } from "vitest";
import robots from "@/app/robots";
import { requestNow } from "@/lib/clock";
import { allowSearchIndexing, analyticsMeasurementId, safeAppBaseUrl } from "@/lib/config";
import { sampleArtwork } from "@/lib/listings/sample-artwork";
import { upcomingCampDates, type CampSchedule } from "@/lib/listings/sample-camp-dates";
import type { PublicListing } from "@/lib/listings/public";
import { STATIC_ARTWORK_VERSION } from "@/lib/public-paths";
import {
  buildDirectoryJsonLd,
  buildListingDescription,
  buildListingJsonLd,
  robotsMetadata,
  safeReturnPath,
  serializeJsonLd,
} from "@/lib/seo";

it("drops completed camp dates at Sydney midnight and keeps the closure note through the week", () => {
  const schedule: CampSchedule = { kind: "camp", ranges: [
    { start: "2027-01-25", end: "2027-01-25", kind: "dates" },
    { start: "2027-01-26", end: "2027-01-26", kind: "closed", detail: "Australia Day" },
    { start: "2027-01-27", end: "2027-01-29", kind: "dates" },
    { start: "2027-02-01", end: "2027-02-02", kind: "window" },
  ] };
  const dates = (now: string, weekdays = false) => upcomingCampDates(schedule, new Date(now), { weekdays });
  expect(dates("2027-01-25T12:59:59Z")?.labels).toEqual(["25 Jan", "27–29 Jan", "Published window: 1–2 Feb"]);
  expect(dates("2027-01-25T13:00:00Z", true)?.labels).toEqual(["Wed 27 – Fri 29 Jan", "Published window: Mon 1 – Tue 2 Feb"]);
  expect(dates("2027-01-27T00:00:00Z")?.notes).toEqual(["Closed 26 Jan · Australia Day"]);
  expect(dates("2027-01-29T13:00:00Z")?.notes).toEqual([]);
  expect(dates("2027-02-02T13:00:00Z")).toBeUndefined();
});

it("names a shared camp venue once and keeps each program with its dates", () => {
  const now = new Date("2026-12-10T00:00:00Z");
  const venue = "North Sydney Indoor Sports Centre, Level 5, 36 Hume Street, Crows Nest";
  const programs = upcomingCampDates({ kind: "camp", hours: "Care from 7:45 am", ranges: [
    { start: "2027-01-11", end: "2027-01-13", kind: "dates", venue, detail: "Hoops Camp (8:30 am–3:30 pm)" },
    { start: "2027-01-14", end: "2027-01-15", kind: "dates", venue, detail: "Level Up (9 am–3:30 pm)" },
    { start: "2027-01-18", end: "2027-01-29", kind: "window", venue, detail: "More dates soon" },
  ] }, now);
  expect(programs).toMatchObject({
    venue,
    rows: [
      { date: "11–13 Jan", extras: ["Hoops Camp (8:30 am–3:30 pm)"] },
      { date: "14–15 Jan", extras: ["Level Up (9 am–3:30 pm)"] },
      { date: "Published window: 18–29 Jan", extras: [] },
    ],
    notes: ["More dates soon", "Care from 7:45 am"],
  });

  const repeated = upcomingCampDates({ kind: "camp", ranges: [
    { start: "2027-01-05", end: "2027-01-07", kind: "dates", venue: "Gore Hill Oval, St Leonards", detail: "Full day" },
    { start: "2027-01-12", end: "2027-01-14", kind: "dates", venue: "Pottery Green Oval, Lane Cove", detail: "Full day" },
  ] }, now);
  expect(repeated?.venue).toBeUndefined();
  expect(repeated?.labels).toEqual(["5–7 Jan · Gore Hill Oval, St Leonards", "12–14 Jan · Pottery Green Oval, Lane Cove"]);
  expect(repeated?.notes).toEqual(["Full day"]);

  // Rows that only read the same once joined stay separate.
  const lookalikes = upcomingCampDates({ kind: "camp", ranges: [
    { start: "2027-01-05", end: "2027-01-05", kind: "dates", venue: "Main Hall · Court 2", detail: "Skills" },
    { start: "2027-01-05", end: "2027-01-05", kind: "dates", venue: "Main Hall", detail: "Court 2 · Skills" },
  ] }, now);
  expect(lookalikes?.rows).toHaveLength(2);
});

const sampleListing = (overrides: Partial<PublicListing> = {}): PublicListing => ({
  id: "11111111-1111-4111-8111-111111111111",
  name: "Kids! Multi-Sport Academy",
  category: { id: 1, name: "Sport" },
  description: "After-school multi-sport program for ages 6–12.",
  area: "Lane Cove",
  contactEmail: null,
  contactPhone: null,
  website: "https://multisportgames.com.au",
  logoId: null,
  logoMediaId: null,
  bannerMediaId: null,
  tileMediaId: null,
  abn: null,
  notForProfit: false,
  yearMin: 0,
  yearMax: 6,
  byAppointment: false,
  registration: null,
  featured: true,
  likeCount: 3,
  labels: {
    featured: "Featured",
    byAppointment: null,
    likes: "Liked by 3 parents",
    abn: null,
    years: "Years K–6",
  },
  ocgGuidanceUrl: "https://ocg.nsw.gov.au/parents-and-carers/what-parents-need-know-about-working-children-check",
  sessions: [],
  ...overrides,
});

describe("indexing opt-in and robots", () => {
  it("allows indexing by default for the P&C production site, with an explicit override", () => {
    const production = { VERCEL_ENV: "production", APP_BASE_URL: "https://greenwichpnc.org.au/" };
    expect(allowSearchIndexing(production)).toBe(true);
    expect(allowSearchIndexing({ ...production, VERCEL_ENV: "preview", ROBOTS_ALLOW_INDEX: "true" })).toBe(false);
    expect(allowSearchIndexing({ ...production, ROBOTS_ALLOW_INDEX: "false" })).toBe(false);
    expect(allowSearchIndexing({ ...production, APP_BASE_URL: "https://other.example.org.au", ROBOTS_ALLOW_INDEX: "true" })).toBe(false);
    expect(allowSearchIndexing({ VERCEL_ENV: "production", ROBOTS_ALLOW_INDEX: "true" })).toBe(false);
    expect(allowSearchIndexing({})).toBe(false);
    expect(allowSearchIndexing({ PROTOTYPE_BANNER: "off" })).toBe(false);
    expect(allowSearchIndexing({ ROBOTS_ALLOW_INDEX: "false", PROTOTYPE_BANNER: "off" })).toBe(false);
    expect(allowSearchIndexing({ ROBOTS_ALLOW_INDEX: "TRUE" })).toBe(false);
    expect(allowSearchIndexing({ ROBOTS_ALLOW_INDEX: " true " })).toBe(false);
    expect(allowSearchIndexing({ ROBOTS_ALLOW_INDEX: "true" })).toBe(true);
  });

  it("allows full-size image previews when public indexing is enabled", () => {
    expect(robotsMetadata({ PROTOTYPE_BANNER: "off" })).toMatchObject({ index: false, follow: false });
    expect(robotsMetadata({ ROBOTS_ALLOW_INDEX: "true" })).toEqual({ index: true, follow: true, "max-image-preview": "large" });
  });

  it("allows crawling public pages in robots.txt and only advertises sitemap when opt-in is enabled", () => {
    const prevAllow = process.env.ROBOTS_ALLOW_INDEX;
    const prevBanner = process.env.PROTOTYPE_BANNER;
    const prevBase = process.env.APP_BASE_URL;
    try {
      delete process.env.ROBOTS_ALLOW_INDEX;
      process.env.PROTOTYPE_BANNER = "off";
      process.env.APP_BASE_URL = "https://directory.example.org.au";
      const nonIndexed = robots();
      expect(nonIndexed.rules).toMatchObject({ userAgent: "*", allow: "/" });
      expect(nonIndexed.sitemap).toBeUndefined();

      process.env.ROBOTS_ALLOW_INDEX = "true";
      const indexed = robots();
      expect(indexed.rules).toMatchObject({ userAgent: "*", allow: "/" });
      expect(indexed.sitemap).toBe("https://directory.example.org.au/sitemap.xml");
    } finally {
      if (prevAllow === undefined) delete process.env.ROBOTS_ALLOW_INDEX;
      else process.env.ROBOTS_ALLOW_INDEX = prevAllow;
      if (prevBanner === undefined) delete process.env.PROTOTYPE_BANNER;
      else process.env.PROTOTYPE_BANNER = prevBanner;
      if (prevBase === undefined) delete process.env.APP_BASE_URL;
      else process.env.APP_BASE_URL = prevBase;
    }
  });

  it("falls back safely for metadata base URL and rejects invalid or non-http origins", () => {
    expect(safeAppBaseUrl({ APP_BASE_URL: "https://dir.example.org.au/" })).toBe("https://dir.example.org.au");
    expect(safeAppBaseUrl({ APP_BASE_URL: "dir.example.org.au", VERCEL_URL: "preview.vercel.app" })).toBe(
      "https://preview.vercel.app",
    );
    expect(safeAppBaseUrl({ APP_BASE_URL: "javascript:alert(1)" })).toBe("http://localhost:3000");
    expect(safeAppBaseUrl({ APP_BASE_URL: "not a url" })).toBe("http://localhost:3000");
    expect(safeAppBaseUrl({ VERCEL_URL: "preview.vercel.app" })).toBe("https://preview.vercel.app");
    expect(safeAppBaseUrl({})).toBe("http://localhost:3000");
  });
});

it("only accepts a valid analytics measurement ID on a production deployment", () => {
  expect(analyticsMeasurementId({ VERCEL_ENV: "production", GOOGLE_ANALYTICS_ID: " G-EXAMPLE01 " })).toBe("G-EXAMPLE01");
  expect(analyticsMeasurementId({ VERCEL_ENV: "preview", GOOGLE_ANALYTICS_ID: "G-EXAMPLE01" })).toBeUndefined();
  expect(analyticsMeasurementId({ VERCEL_ENV: "production", GOOGLE_ANALYTICS_ID: "G-bad" })).toBeUndefined();
});

describe("local clock fallback and return path safety", () => {
  it("supports E2E_TEST_NOW only when E2E_TEST_HOOKS=1 and never on Vercel, with header precedence", () => {
    const emptyHeaders = new Headers();
    const headerOverride = new Headers({ "x-test-now": "2026-12-31T13:00:00.000Z" });
    expect(
      requestNow(emptyHeaders, { E2E_TEST_HOOKS: "1", E2E_TEST_NOW: "2026-11-25T00:00:00.000Z" }).toISOString(),
    ).toBe("2026-11-25T00:00:00.000Z");
    expect(
      requestNow(headerOverride, { E2E_TEST_HOOKS: "1", E2E_TEST_NOW: "2026-11-25T00:00:00.000Z" }).toISOString(),
    ).toBe("2026-12-31T13:00:00.000Z");
    expect(
      requestNow(emptyHeaders, { E2E_TEST_HOOKS: "1", VERCEL: "1", E2E_TEST_NOW: "2026-11-25T00:00:00.000Z" }).toISOString(),
    ).not.toBe("2026-11-25T00:00:00.000Z");
  });

  it("preserves browse filter query strings while rejecting external or non-browse paths", () => {
    expect(safeReturnPath("/?day=thu&transport=walking_bus")).toBe("/?day=thu&transport=walking_bus");
    expect(safeReturnPath("/")).toBe("/");
    expect(safeReturnPath("https://evil.example/?day=thu")).toBe("/");
    expect(safeReturnPath("//evil.example")).toBe("/");
    expect(safeReturnPath("/admin")).toBe("/");
  });
});

describe("sample artwork scoping and structured data", () => {
  it("scopes sample branding strictly to @owners.example.test seed accounts", () => {
    expect(sampleArtwork("kids-multisport@owners.example.test", "Kids! Multi-Sport Academy")?.logo).toBe(
      "kids-multisport.webp",
    );
    expect(sampleArtwork("real-business@multisportgames.com.au", "Kids! Multi-Sport Academy")).toBeUndefined();
  });

  it("builds valid directory and listing JSON-LD and concise descriptions", () => {
    const listing = sampleListing();
    expect(buildListingDescription(listing)).toContain("Sport · Lane Cove · Years K–6");
    const dir = buildDirectoryJsonLd("https://dir.example.org.au", "Greenwich Public School P&C", [listing]);
    expect(dir["@graph"]).toMatchObject([
      { "@type": "WebSite", url: "https://dir.example.org.au/", publisher: { "@id": "https://dir.example.org.au/#pc" } },
      {
        "@type": "Organization",
        "@id": "https://dir.example.org.au/#pc",
        logo: `https://dir.example.org.au/pc-logo.webp?v=${STATIC_ARTWORK_VERSION}`,
      },
      { "@type": "ItemList", numberOfItems: 1 },
    ]);
    const detail = buildListingJsonLd("https://dir.example.org.au", listing);
    expect(detail["@type"]).toBe("Service");
    expect(detail.url).toBe(`https://dir.example.org.au/listings/${listing.id}`);
  });

  it("escapes script-breaking HTML characters when serializing JSON-LD", () => {
    const hostile = sampleListing({
      name: `Evil </script><script>alert("xss")</script> & Co`,
      description: "Line\u2028break\u2029test",
    });
    const serialized = serializeJsonLd(buildListingJsonLd("https://dir.example.org.au", hostile));
    expect(serialized).not.toContain("</script>");
    expect(serialized).not.toContain("<");
    expect(serialized).not.toContain(">");
    expect(serialized).not.toContain("&");
    expect(serialized).not.toContain("\u2028");
    expect(serialized).not.toContain("\u2029");
    expect(JSON.parse(serialized).name).toBe(hostile.name);
  });

  it("truncates long listing share descriptions at clean sentence or word boundaries, never mid-price", () => {
    const jba = sampleListing({
      name: "Junior Basketball Academy (The Y)",
      category: { id: 2, name: "Holiday programs" },
      area: "North Sydney",
      yearMin: null,
      yearMax: null,
      description:
        "North Sydney basketball school holiday camp powered by The Y at North Sydney Boys High School, 4–29 January, 9am–3pm. $87.75 per day (book 3 days and get 1 free; 10% refer-a-friend discount).",
    });
    const desc = buildListingDescription(jba);
    expect(desc.length).toBeLessThanOrEqual(160);
    expect(desc).not.toContain("$87.7…");
    expect(desc.endsWith("9am–3pm.")).toBe(true);
  });
});
