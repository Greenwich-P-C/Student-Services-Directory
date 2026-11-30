import { z } from "zod";
import { isFreeListingsMode } from "@/lib/config";
import type { Queryable } from "@/lib/db/pool";
import { AppError, pgCode } from "@/lib/errors";
import { currentListingYear } from "@/lib/time/school-years";
import { isLateYearJoinWindow, listingYear } from "@/lib/time/sydney";

/**
 * How an admin records that a listing may appear for a year (paid mode):
 * - paid:   matched a Stripe payment by client_reference_id; needs the payment reference.
 * - waiver: fee waived for a listing joining in October to December of the current year.
 * - nfp:    a not-for-profit, free, after checking its ACNC or incorporated-association number.
 */
export const entitlementInputSchema = z.discriminatedUnion("basis", [
  z.object({
    basis: z.literal("paid"),
    listingId: z.uuid(),
    tier: z.enum(["standard", "premium"]),
    year: z.number().int().min(2000).max(2200),
    paymentRef: z.string().trim().min(1).max(200),
  }),
  z.object({
    basis: z.literal("waiver"),
    listingId: z.uuid(),
    tier: z.enum(["standard", "premium"]),
    year: z.number().int().min(2000).max(2200),
  }),
  z.object({
    basis: z.literal("nfp"),
    listingId: z.uuid(),
    year: z.number().int().min(2000).max(2200),
    eligibilityRef: z.string().trim().min(1).max(100),
  }),
]);

export type EntitlementInput = z.output<typeof entitlementInputSchema>;

export interface Entitlement {
  id: string;
  listingId: string;
  tier: "standard" | "premium" | "nfp";
  year: number;
  basis: "paid" | "waiver" | "nfp" | "free";
  paymentRef: string | null;
  eligibilityRef: string | null;
  confirmedBy: string;
  confirmedAt: Date;
  revokedAt: Date | null;
  revokedBy: string | null;
}

export interface RecordEntitlementOptions {
  freeMode?: boolean;
}

/**
 * Record an entitlement. Disabled while free-to-list mode is active so manual
 * entitlement writes cannot bypass annual renewal approval (RR4-01).
 */
export async function recordEntitlement(
  db: Queryable,
  adminEmail: string,
  rawInput: unknown,
  now: Date = new Date(),
  options: RecordEntitlementOptions = {},
): Promise<Entitlement> {
  const freeMode = options.freeMode ?? isFreeListingsMode();
  if (freeMode) {
    throw new AppError(
      "conflict",
      "Manual entitlement recording is disabled while listings are free. Approve submissions in Approvals or use the Featured toggle on live listings.",
    );
  }

  const parsed = entitlementInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError("bad_request", "Check the entitlement details.", z.flattenError(parsed.error));
  }
  const input = parsed.data;

  const { rows: listingRows } = await db.query<{ created_at: Date; deleted_at: Date | null }>(
    "SELECT created_at, deleted_at FROM listings WHERE id = $1",
    [input.listingId],
  );
  if (!listingRows[0] || listingRows[0].deleted_at !== null) {
    throw new AppError("not_found", "Listing not found.");
  }

  if (input.basis === "waiver") {
    const currentYear = await currentListingYear(db, now);
    const joined = listingRows[0].created_at;
    const eligible =
      input.year === currentYear &&
      isLateYearJoinWindow(now) &&
      listingYear(joined) === input.year &&
      isLateYearJoinWindow(joined);
    if (!eligible) {
      throw new AppError(
        "bad_request",
        "Fees can only be waived for the current year, for listings that joined in October to December.",
      );
    }
  }

  const tier = input.basis === "nfp" ? "nfp" : input.tier;
  const paymentRef = input.basis === "paid" ? input.paymentRef : null;
  const eligibilityRef = input.basis === "nfp" ? input.eligibilityRef : null;
  try {
    const { rows } = await db.query(
      `INSERT INTO entitlements (listing_id, tier, year, basis, payment_ref, eligibility_ref, confirmed_by, confirmed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (listing_id, tier, year) WHERE revoked_at IS NULL DO UPDATE
          SET basis = 'paid', payment_ref = EXCLUDED.payment_ref,
              confirmed_by = EXCLUDED.confirmed_by, confirmed_at = EXCLUDED.confirmed_at
        WHERE entitlements.basis IN ('waiver', 'free') AND EXCLUDED.basis = 'paid'
       RETURNING id, listing_id, tier, year, basis, payment_ref, eligibility_ref,
                 confirmed_by, confirmed_at, revoked_at, revoked_by`,
      [input.listingId, tier, input.year, input.basis, paymentRef, eligibilityRef, adminEmail, now],
    );
    if (!rows[0]) {
      throw new AppError("conflict", `This listing already has a ${tier} entitlement for ${input.year}.`);
    }
    return toEntitlement(rows[0]);
  } catch (error) {
    if (pgCode(error) === "23505") {
      const constraint = (error as { constraint?: string }).constraint;
      if (constraint === "entitlements_payment_ref_key") {
        throw new AppError("conflict", "That Stripe payment is already recorded against an entitlement.");
      }
      throw new AppError("conflict", `This listing already has a ${tier} entitlement for ${input.year}.`);
    }
    if (pgCode(error) === "23503") throw new AppError("not_found", "Listing not found.");
    throw error;
  }
}

export async function listEntitlements(db: Queryable, listingId?: string): Promise<Entitlement[]> {
  const { rows } = await db.query(
    `SELECT id, listing_id, tier, year, basis, payment_ref, eligibility_ref,
            confirmed_by, confirmed_at, revoked_at, revoked_by
       FROM entitlements WHERE $1::uuid IS NULL OR listing_id = $1
      ORDER BY year DESC, confirmed_at DESC`,
    [listingId ?? null],
  );
  return rows.map(toEntitlement);
}

function toEntitlement(row: Record<string, unknown>): Entitlement {
  return {
    id: row.id as string,
    listingId: row.listing_id as string,
    tier: row.tier as Entitlement["tier"],
    year: row.year as number,
    basis: row.basis as Entitlement["basis"],
    paymentRef: row.payment_ref as string | null,
    eligibilityRef: row.eligibility_ref as string | null,
    confirmedBy: row.confirmed_by as string,
    confirmedAt: row.confirmed_at as Date,
    revokedAt: (row.revoked_at as Date | null) ?? null,
    revokedBy: (row.revoked_by as string | null) ?? null,
  };
}
