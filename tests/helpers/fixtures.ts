/** Synthetic fixtures only: example.test emails, invented names, ABNs starting with 0. */
import type pg from "pg";
import { approveRevision } from "@/lib/admin/approvals";
import { createPhoneSession, createSession } from "@/lib/auth/tokens";
import { hashPhone } from "@/lib/phone";
import { sessionCookieName } from "@/lib/auth/cookies";
import { createListing } from "@/lib/listings/editor";
import type { ListingRecord, SessionRecord } from "@/lib/listings/editor";
import { listingYear } from "@/lib/time/sydney";

export const ADMIN = "admin@example.test";

/** 10:00 on 20 November 2026, Sydney time (AEDT). */
export const NOW = new Date("2026-11-19T23:00:00Z");

export async function makeAdmin(db: pg.Pool, email = ADMIN): Promise<string> {
  await db.query("INSERT INTO admins (email) VALUES ($1) ON CONFLICT DO NOTHING", [email]);
  return email;
}

export async function makeCategory(db: pg.Pool, name = "Sport"): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    "INSERT INTO categories (name) VALUES ($1) ON CONFLICT (lower(name)) WHERE archived_at IS NULL DO UPDATE SET name = EXCLUDED.name RETURNING id",
    [name],
  );
  return rows[0]!.id;
}

export function sessionInput(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    weekday: 4,
    startTime: "15:30",
    endTime: "16:30",
    location: "School hall",
    period: "term",
    transport: "none",
    transportNotes: null,
    ...overrides,
  };
}

export function listingInput(categoryId: number, overrides: Partial<ListingRecord> = {}): ListingRecord {
  return {
    name: "Synthetic Service",
    categoryId,
    description: "An invented provider for tests.",
    area: "Testville",
    contactEmail: null,
    contactPhone: null,
    website: null,
    logoId: null,
    abn: "01234567890",
    notForProfit: false,
    tier: "standard",
    yearMin: 0,
    yearMax: 6,
    wwccConditionAccepted: true,
    byAppointment: false,
    sessions: [sessionInput()],
    ...overrides,
  };
}

export async function addEntitlement(
  db: pg.Pool,
  listingId: string,
  tier: "standard" | "premium" | "nfp",
  year: number,
): Promise<void> {
  await db.query(
    `INSERT INTO entitlements (listing_id, tier, year, basis, payment_ref, eligibility_ref, confirmed_by, confirmed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      listingId,
      tier,
      year,
      tier === "nfp" ? "nfp" : "paid",
      tier === "nfp" ? null : `cs_test_${listingId}_${tier}_${year}`,
      tier === "nfp" ? "INC0000000" : null,
      ADMIN,
      NOW,
    ],
  );
}

/**
 * Create, approve and (by default) pay for a listing for NOW's year, so it is
 * publicly visible. Returns the listing id.
 */
export async function makeVisibleListing(
  db: pg.Pool,
  categoryId: number,
  overrides: Partial<ListingRecord> = {},
  options: { owner?: string; entitlement?: "standard" | "premium" | "nfp" | null; year?: number } = {},
): Promise<string> {
  const owner = options.owner ?? `owner-${Math.random().toString(36).slice(2, 10)}@example.test`;
  const input = listingInput(categoryId, overrides);
  const { listingId, revisionId } = await createListing(db, owner, input, NOW);
  await makeAdmin(db);
  await approveRevision(db, ADMIN, revisionId, NOW, { freeMode: false });
  const entitlement = options.entitlement === undefined ? input.tier : options.entitlement;
  if (entitlement) await addEntitlement(db, listingId, entitlement, options.year ?? listingYear(NOW));
  return listingId;
}

/** A Cookie header for a fresh session for `email`. */
export async function cookieFor(db: pg.Pool, email: string, now: Date = new Date()): Promise<string> {
  const { secret } = await createSession(db, email, now);
  return `${sessionCookieName()}=${secret}`;
}

/**
 * A Cookie header for a fresh WhatsApp session for `phone`, as if its code was
 * issued just now: it takes the next proof sequence value, so it counts as
 * after any admin number set before this call.
 */
export async function phoneCookieFor(db: pg.Pool, phone: string, now: Date = new Date()): Promise<string> {
  const { rows } = await db.query<{ seq: number }>("SELECT nextval('whatsapp_proof_seq') AS seq");
  const { secret } = await createPhoneSession(db, hashPhone(phone), now, rows[0]!.seq);
  return `${sessionCookieName()}=${secret}`;
}

export const BASE = "http://localhost:3000";

export function request(
  method: string,
  path: string,
  options: { body?: unknown; cookie?: string; origin?: string | null; headers?: Record<string, string> } = {},
): Request {
  const headers = new Headers(options.headers);
  if (options.cookie) headers.set("cookie", options.cookie);
  if (options.origin !== null && method !== "GET") headers.set("origin", options.origin ?? BASE);
  let body: BodyInit | undefined;
  if (options.body !== undefined && method !== "GET" && method !== "HEAD") {
    if (options.body instanceof Uint8Array) {
      body = new Blob([new Uint8Array(options.body)]);
    } else {
      body = JSON.stringify(options.body);
      headers.set("content-type", "application/json");
    }
  }
  return new Request(new URL(path, BASE), { method, headers, body });
}

export function params(id: string) {
  return { params: Promise.resolve({ id }) };
}
