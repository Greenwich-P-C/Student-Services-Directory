import type { Env } from "@/lib/config";
import type { Queryable } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { buildPayUrl, paymentLinkBase } from "@/lib/payments/pay-url";
import { latestOwnRevision } from "./editor";
import type { ListingTier } from "./input";

/**
 * The Pay button's URL for one of the business's own listings. The tier must
 * be the one the listing's latest revision asks for, so a business can't pay
 * for the wrong tier. Not-for-profit listings list for free and get no Pay
 * button.
 */
export async function payUrlForOwnListing(
  db: Queryable,
  email: string,
  listingId: string,
  tier: ListingTier,
  env: Env = process.env,
): Promise<string> {
  const latest = await latestOwnRevision(db, email, listingId);
  if (latest.notForProfit) {
    throw new AppError("bad_request", "Not-for-profit listings are free. An admin confirms eligibility.");
  }
  if (latest.tier !== tier) {
    throw new AppError(
      "bad_request",
      `This listing is set to ${latest.tier}. Change the tier in the listing first if you want ${tier}.`,
    );
  }
  return buildPayUrl(paymentLinkBase(tier, env), latest.listingId, email);
}
