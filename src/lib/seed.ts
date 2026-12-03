/**
 * Prototype seed data.
 *
 * Listings: real local businesses and not-for-profits, using only what they
 * publicly advertise in the school newsletter's Community Notices (owner
 * decision, 2026-11-20). No real business has an ABN here (none was printed,
 * and we never invent one), and no named individual's contact details appear.
 * Tiers, entitlements, payments and likes are made up. Every listing is a real
 * provider, so nothing invented appears on the prototype.
 *
 * Family data is always synthetic: admins use example.test, business sign-in
 * accounts use owners.example.test, and parent phone numbers (the allowlist
 * and likes) come from the mobile numbers ACMA reserves for fiction, so no
 * real person can sign in.
 */
import type pg from "pg";
import { approveRevision } from "@/lib/admin/approvals";
import { seedCampSchedules } from "@/lib/calendar/camp-store";
import { hashPhone } from "@/lib/phone";
import { createListing, submitRevision } from "@/lib/listings/editor";
import type { ListingRecord, SessionRecord } from "@/lib/listings/editor";
import { CHOIR_SAMPLE_VENUES, UNCONFIRMED_GREENWICH_CAMPUS, UNSTATED_SAMPLE_VENUE } from "@/lib/listings/session-location";
import { listingYear } from "@/lib/time/sydney";

export const SEED_ADMIN_EMAIL = "admin@example.test";

export const SEED_CATEGORIES = [
  "Art & drama",
  "Clubs & groups",
  "Coding & STEM",
  "Faith-based programs",
  "Holiday programs",
  "Languages",
  "Music",
  "Sport",
  "Tutoring",
];

type SeedEntitlement =
  | { basis: "paid"; tier: "standard" | "premium"; yearOffset: number }
  | { basis: "waiver"; tier: "standard" | "premium"; yearOffset: number }
  | { basis: "nfp"; yearOffset: number };

interface SeedListing {
  /** Synthetic sign-in account that owns the listing. */
  owner: string;
  category: string;
  input: Omit<ListingRecord, "categoryId" | "sessions" | "wwccConditionAccepted"> & { sessions: Partial<SessionRecord>[] };
  approve: boolean;
  entitlements: SeedEntitlement[];
  /** A further edit left waiting for review. */
  pendingEdit?: Partial<ListingRecord>;
}

const base = {
  contactEmail: null,
  contactPhone: null,
  website: null,
  logoId: null,
  abn: null,
  notForProfit: false,
  tier: "standard" as const,
  // Unstated unless the flyer gives ages or years (filters skip unstated values).
  yearMin: null as number | null,
  yearMax: null as number | null,
  byAppointment: false,
};

const session = (s: Partial<SessionRecord>): SessionRecord => ({
  weekday: null,
  startTime: null,
  endTime: null,
  location: "Greenwich Public School",
  period: null, // unstated unless the flyer says term or holidays
  transport: "none",
  transportNotes: null,
  ...s,
});

const LISTINGS: SeedListing[] = [
  {
    owner: "kids-multisport@owners.example.test",
    category: "Sport",
    input: {
      ...base,
      name: "Kids! Multi-Sport Academy",
      description:
        "After-school multi-sport program for ages 6–12 focused on fitness, confidence and resilience, with a report card each term. Groups are capped at 20. Free trial week.",
      area: "Lane Cove",
      website: "https://www.multisportgames.com.au/after-school",
      tier: "premium",
      yearMin: 0, // ages 6–12
      yearMax: 6,
      sessions: [
        {
          weekday: 2,
          startTime: "15:00",
          endTime: "17:30",
          location: "Galuwa Recreation Centre, Lane Cove",
          period: "term",
          transport: "walking_bus",
          transportNotes: "Meet at the school gate of the Kingslangley Road campus, 32 Kingslangley Road, Greenwich NSW 2065. The walking bus leaves at 3pm.",
        },
      ],
    },
    approve: true,
    entitlements: [{ basis: "paid", tier: "premium", yearOffset: 0 }],
  },
  {
    owner: "keyboard-lessons@owners.example.test",
    category: "Music",
    input: {
      ...base,
      name: "Keyboard Lessons (learnmusicatschool.com.au)",
      description:
        "Small-group keyboard lessons for beginners, after school at Greenwich Public School. 45-minute weekly lessons; students don't need their own keyboard at first. $35 per session, following the school term. Creative Kids vouchers accepted.",
      area: "Greenwich",
      contactPhone: "(02) 9411 3122",
      website: "https://www.learnmusicatschool.com.au",
      sessions: [
        { weekday: 2, startTime: "15:15", endTime: "16:00", location: UNCONFIRMED_GREENWICH_CAMPUS, period: "term" },
        { weekday: 2, startTime: "16:05", endTime: "16:45", location: UNCONFIRMED_GREENWICH_CAMPUS, period: "term" },
      ],
    },
    approve: true,
    entitlements: [{ basis: "paid", tier: "standard", yearOffset: 0 }],
  },
  {
    owner: "sports-camps@owners.example.test",
    category: "Holiday programs",
    input: {
      ...base,
      name: "Australian Sports Camps (ASC)",
      description:
        "The regular price for Ryde netball is $360 for the three-day camp. Check the provider for current offers. Summer sports camps across Sydney are open to ages 5–14 of all skill levels.",
      area: "Sydney",
      contactEmail: "admin@australiansportscamps.com.au",
      contactPhone: "1300 914 368",
      website: "https://australiansportscamps.com.au",
      yearMin: 0, // ages 5–14
      yearMax: 8,
      sessions: [
        {
          startTime: "09:00",
          endTime: "15:00",
          location: "Multiple Sydney venues (see the website)",
          period: "holidays",
        },
      ],
    },
    approve: true,
    entitlements: [{ basis: "paid", tier: "standard", yearOffset: 0 }],
  },
  {
    owner: "galuwa@owners.example.test",
    category: "Holiday programs",
    input: {
      ...base,
      name: "Galuwa Recreation Centre",
      description:
        "$90 for one full day or $70 for a half day. A five-day week costs $330. Multi-sport camp for ages 4–14 in Lane Cove. Ask Galuwa about optional after-care.",
      area: "Lane Cove",
      contactPhone: "(02) 8360 5555",
      yearMin: 0, // Ages 4–14, with Kindergarten the lowest filterable level.
      yearMax: 8,
      sessions: [{ location: "180 River Road, Lane Cove NSW 2066", period: "holidays" }],
    },
    approve: true,
    entitlements: [{ basis: "paid", tier: "standard", yearOffset: 0 }],
    // Acceptance case: a pending Standard -> Premium edit leaves Standard live.
    pendingEdit: { tier: "premium" },
  },
  {
    owner: "bricks4kidz@owners.example.test",
    category: "Coding & STEM",
    input: {
      ...base,
      name: "Bricks 4 Kidz",
      description:
        "STEM enrichment workshops where children build motorised LEGO models and explore engineering ideas. Programs run at several local venues; contact them for days, times and prices.",
      area: "Sydney lower north shore",
      contactPhone: "0405 424 460",
      website: "https://bricks4kidz.au/sydney-lns",
      tier: "premium",
      sessions: [],
    },
    approve: true,
    // Acceptance case: a fee-waived Premium is listed but not Featured.
    entitlements: [{ basis: "waiver", tier: "premium", yearOffset: 0 }],
  },
  {
    owner: "girls-choir@owners.example.test",
    category: "Music",
    input: {
      ...base,
      name: "Australian Girls Choir",
      description:
        "Choir and performing arts program for girls: singing, dance and performance. November open day.",
      area: "Sydney",
      contactPhone: "02 9922 6733",
      website: "https://ausgirlschoir.com.au/joinagc",
      sessions: [{ location: CHOIR_SAMPLE_VENUES }],
    },
    approve: true,
    // Acceptance case: approved but no entitlement, so hidden.
    entitlements: [],
  },
  {
    owner: "lane-cove-theatre@owners.example.test",
    category: "Art & drama",
    input: {
      ...base,
      name: "Lane Cove Theatre Company",
      description: "Production of Xanadu Jr., 13–29 November 2026, at Pottery Lane Performance Space. Tickets via the flyer's QR code.",
      area: "Lane Cove",
      sessions: [{ location: "Pottery Lane Performance Space" }],
    },
    approve: true,
    // Acceptance case: last year's entitlement only, so hidden this year.
    entitlements: [{ basis: "paid", tier: "standard", yearOffset: -1 }],
  },
  {
    owner: "norths-basketball@owners.example.test",
    category: "Holiday programs",
    input: {
      ...base,
      name: "Norths Basketball",
      description:
        "January basketball holiday camps (the Great Norths Challenge): 3x3, Challenge Day and 5x5 formats, plus a level-up camp. 1-, 2- and 3-day camps, 11–29 January. Girls-only options and extended care available. Ages 5–16.",
      area: "Lower north shore",
      yearMin: 0, // ages 5–16
      yearMax: 10,
      sessions: [{ location: UNSTATED_SAMPLE_VENUE, period: "holidays" }],
    },
    // Acceptance case: a new listing waiting for approval stays hidden.
    approve: false,
    entitlements: [{ basis: "paid", tier: "standard", yearOffset: 0 }],
  },
  {
    owner: "state-soccer@owners.example.test",
    category: "Holiday programs",
    input: {
      ...base,
      name: "State Soccer Holiday Camps",
      description:
        "At Gore Hill Oval, a full day (9am–3pm) costs $95 and a half day (9am–12:30pm) costs $70. The three-day block costs $255. Check each camp date for its venue and current booking details.",
      area: "St Leonards",
      contactEmail: "admin@statesoccer.com.au",
      contactPhone: "0483 981 160",
      website: "https://statesoccer.classforkids.io/",
      sessions: [
        {
          startTime: "09:00",
          endTime: "15:00",
          location: "Multiple venues. See camp dates for the venue",
          period: "holidays",
        },
        {
          startTime: "09:00",
          endTime: "12:30",
          location: "Multiple venues. See camp dates for the venue",
          period: "holidays",
        },
      ],
    },
    approve: true,
    entitlements: [{ basis: "paid", tier: "standard", yearOffset: 0 }],
  },
  {
    owner: "jba-north-sydney@owners.example.test",
    category: "Holiday programs",
    input: {
      ...base,
      name: "Junior Basketball Academy (The Y)",
      description:
        "$117 for one day. Pay for three days and get a fourth free, averaging $87.75 a day. Contact The Y to arrange the free day. The camp runs at North Sydney Boys High School.",
      area: "North Sydney",
      website: "https://www.ymcansw.org.au/junior-basketball-academy/location/north-sydney/",
      contactEmail: "info.jba@ymcansw.org.au",
      sessions: [
        {
          startTime: "09:00",
          endTime: "15:00",
          location: "North Sydney Boys High School, 127 Falcon Street, North Sydney NSW 2060",
          period: "holidays",
        },
      ],
    },
    approve: true,
    entitlements: [{ basis: "paid", tier: "standard", yearOffset: 0 }],
  },
  {
    owner: "scouts@owners.example.test",
    category: "Clubs & groups",
    input: {
      ...base,
      name: "Greenwich/Wollstonecraft Scout Group",
      description:
        "Cub Scouts (ages 8–11) on Mondays and Scouts (ages 11–15) on Thursdays: camping, bushcraft, hikes and leadership. New members can try three weeks free.",
      area: "Greenwich",
      website: "https://greenwich-wollstonecraft.group.scoutsnsw.com.au",
      notForProfit: true,
      yearMin: 2, // ages 8–15; term or holidays not stated
      yearMax: 9,
      sessions: [
        { weekday: 1, startTime: "18:15", endTime: "19:45", location: "Greendale Street, Greenwich" },
        { weekday: 4, startTime: "19:00", endTime: "21:00", location: "Greendale Street, Greenwich" },
      ],
    },
    approve: true,
    entitlements: [{ basis: "nfp", yearOffset: 0 }],
  },
  {
    owner: "st-giles@owners.example.test",
    category: "Faith-based programs",
    input: {
      ...base,
      name: "St Giles Friday Kids",
      description: "Church-run afternoon group for Kindergarten to Year 6 with games, food, songs and Bible teaching. Fridays during school term.",
      area: "Greenwich",
      website: "https://stgilesgreenwich.org.au/kids",
      notForProfit: true,
      yearMin: 0,
      yearMax: 6,
      sessions: [{ weekday: 5, startTime: "15:15", endTime: "16:45", location: "St Giles Greenwich Church, Upper Hall", period: "term" }],
    },
    approve: true,
    entitlements: [{ basis: "nfp", yearOffset: 0 }],
  },
  {
    owner: "st-michaels@owners.example.test",
    category: "Faith-based programs",
    input: {
      ...base,
      name: "St Michael's Parish Lane Cove: Catholic Scripture (SRE)",
      description:
        "Catholic Scripture (SRE) classes at Greenwich Public School for Kindergarten to Year 6. Ask the school how to register and which campus and room your child should attend.",
      area: "Greenwich Public School",
      contactPhone: "02 9418 3479",
      notForProfit: true,
      yearMin: 0,
      yearMax: 6,
      sessions: [],
    },
    approve: true,
    entitlements: [{ basis: "nfp", yearOffset: 0 }],
  },
];

/**
 * Mobile numbers the Australian Communications and Media Authority reserves
 * for use in fiction: single numbers from its published list, not a whole
 * range. They never reach a real person, so seeds, fixtures and docs use only
 * these. https://www.acma.gov.au/phone-numbers-use-tv-shows-films-and-creative-works
 */
export const FICTIONAL_MOBILES = [
  "+61491570006", "+61491570156", "+61491570157", "+61491570158", "+61491570159", "+61491570110",
  "+61491570313", "+61491570737", "+61491571266", "+61491571491", "+61491571804", "+61491572549",
  "+61491572665", "+61491572983", "+61491573770", "+61491573087",
] as const;

/** Parents on the list of current parents, and one who has dropped off it. */
export const SEED_PARENTS = {
  current: FICTIONAL_MOBILES.slice(0, 5) as string[],
  /** Liked a listing, then dropped off the list, so the like doesn't count. */
  removed: [FICTIONAL_MOBILES[5]] as string[],
};

export interface SeedSummary {
  year: number;
  listings: Record<string, string>;
}

/** Insert the prototype data set. Expects empty tables. */
export async function seedSynthetic(db: pg.Pool, now: Date = new Date()): Promise<SeedSummary> {
  const year = listingYear(now);
  await db.query("INSERT INTO admins (email, added_by) VALUES ($1, 'seed')", [SEED_ADMIN_EMAIL]);
  const categoryIds = new Map<string, number>();
  for (const name of SEED_CATEGORIES) {
    const { rows } = await db.query<{ id: number }>("INSERT INTO categories (name) VALUES ($1) RETURNING id", [name]);
    categoryIds.set(name, rows[0]!.id);
  }

  const listings: Record<string, string> = {};
  let paymentNumber = 0;
  for (const item of LISTINGS) {
    const input: ListingRecord = {
      ...item.input,
      categoryId: categoryIds.get(item.category)!,
      wwccConditionAccepted: true,
      sessions: item.input.sessions.map(session),
    };
    const { listingId, revisionId } = await createListing(db, item.owner, input, now);
    listings[item.input.name] = listingId;
    if (item.approve) await approveRevision(db, SEED_ADMIN_EMAIL, revisionId, now, { freeMode: false });
    if (item.pendingEdit) await submitRevision(db, item.owner, listingId, { ...input, ...item.pendingEdit }, now);
    for (const e of item.entitlements) {
      await db.query(
        `INSERT INTO entitlements (listing_id, tier, year, basis, payment_ref, eligibility_ref, confirmed_by, confirmed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          listingId,
          e.basis === "nfp" ? "nfp" : e.tier,
          year + e.yearOffset,
          e.basis,
          e.basis === "paid" ? `demo_payment_${++paymentNumber}` : null,
          e.basis === "nfp" ? "Prototype: eligibility not checked" : null,
          SEED_ADMIN_EMAIL,
          now,
        ],
      );
    }
  }

  await seedCampSchedules(db);

  await db.query("INSERT INTO allowlist_phones (phone_hash) SELECT unnest($1::bytea[])", [
    SEED_PARENTS.current.map((p) => hashPhone(p)),
  ]);

  const [parent1, parent2, parent3, parent4] = SEED_PARENTS.current as [string, string, string, string];
  const likes: [string, string][] = [
    ["Kids! Multi-Sport Academy", parent1],
    ["Kids! Multi-Sport Academy", parent2],
    ["Kids! Multi-Sport Academy", parent3],
    ["Kids! Multi-Sport Academy", SEED_PARENTS.removed[0]!], // not counted: no longer on the list
    ["St Giles Friday Kids", parent1],
    ["Keyboard Lessons (learnmusicatschool.com.au)", parent4],
  ];
  for (const [name, phone] of likes) {
    // email_hash carries the phone hash too, for the original key (see 0013).
    await db.query("INSERT INTO likes (listing_id, phone_hash, email_hash, created_at) VALUES ($1, $2, $2, $3)", [
      listings[name],
      hashPhone(phone),
      now,
    ]);
  }
  return { year, listings };
}

export interface AdditiveSeedSummary {
  year: number;
  added: Record<string, string>;
  existing: string[];
}

/**
 * Idempotent additive seed for an already-seeded prototype database (e.g. Neon
 * production prototype where `--reset` is disallowed). Inserts any missing seed
 * categories and sample listings without modifying or deleting existing records.
 */
export async function seedMissingSynthetic(db: pg.Pool, now: Date = new Date()): Promise<AdditiveSeedSummary> {
  const year = listingYear(now);
  await db.query("INSERT INTO admins (email, added_by) VALUES ($1, 'seed') ON CONFLICT (email) DO NOTHING", [SEED_ADMIN_EMAIL]);

  const categoryIds = new Map<string, number>();
  const { rows: existingCats } = await db.query<{ id: number; name: string }>("SELECT id, name FROM categories");
  for (const row of existingCats) categoryIds.set(row.name.toLowerCase(), row.id);
  for (const name of SEED_CATEGORIES) {
    if (!categoryIds.has(name.toLowerCase())) {
      const { rows } = await db.query<{ id: number }>("INSERT INTO categories (name) VALUES ($1) RETURNING id", [name]);
      categoryIds.set(name.toLowerCase(), rows[0]!.id);
    }
  }

  const { rows: existingRows } = await db.query<{ owner: string; name: string }>(
    `SELECT DISTINCT b.email AS owner, r.name
       FROM listings l
       JOIN businesses b ON b.id = l.business_id
       JOIN listing_revisions r ON r.listing_id = l.id`,
  );
  const existingKeys = new Set(existingRows.map((r) => `${r.owner.toLowerCase()}::${r.name}`));

  const added: Record<string, string> = {};
  const existing: string[] = [];

  for (const item of LISTINGS) {
    const key = `${item.owner.toLowerCase()}::${item.input.name}`;
    if (existingKeys.has(key)) {
      existing.push(item.input.name);
      continue;
    }
    const categoryId = categoryIds.get(item.category.toLowerCase());
    if (!categoryId) throw new Error(`Missing category ${item.category}`);
    const input: ListingRecord = {
      ...item.input,
      categoryId,
      wwccConditionAccepted: true,
      sessions: item.input.sessions.map(session),
    };
    const { listingId, revisionId } = await createListing(db, item.owner, input, now);
    added[item.input.name] = listingId;
    if (item.approve) await approveRevision(db, SEED_ADMIN_EMAIL, revisionId, now, { freeMode: false });
    if (item.pendingEdit) await submitRevision(db, item.owner, listingId, { ...input, ...item.pendingEdit }, now);
    for (const e of item.entitlements) {
      const refSlug = item.owner.split("@")[0]?.replace(/[^a-z0-9_-]/gi, "") ?? "sample";
      await db.query(
        `INSERT INTO entitlements (listing_id, tier, year, basis, payment_ref, eligibility_ref, confirmed_by, confirmed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          listingId,
          e.basis === "nfp" ? "nfp" : e.tier,
          year + e.yearOffset,
          e.basis,
          e.basis === "paid" ? `demo_payment_additive_${refSlug}_${year + e.yearOffset}` : null,
          e.basis === "nfp" ? "Prototype: eligibility not checked" : null,
          SEED_ADMIN_EMAIL,
          now,
        ],
      );
    }
  }

  await seedCampSchedules(db);
  return { year, added, existing };
}

export const SEED_TABLES = [
  "likes",
  "allowlist_phones",
  "whatsapp_sign_ins",
  "whatsapp_reply_quota",
  "entitlements",
  "sessions",
  "listing_camp_schedules",
  "listings",
  "listing_revisions",
  "listing_media",
  "logos",
  "businesses",
  "categories",
  "admins",
  "auth_tokens",
  "auth_sessions",
  "notification_quota",
  "magic_link_quota",
  "listing_notification_cooldown",
  "calendar_pc_events",
  "calendar_hidden_pc_events",
  "calendar_pupil_free_overrides",
  "calendar_term_dates",
];

export async function truncateAll(db: pg.Pool): Promise<void> {
  await db.query(`TRUNCATE ${SEED_TABLES.join(", ")} RESTART IDENTITY CASCADE`);
}
