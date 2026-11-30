import type { Env } from "@/lib/config";
import { AppError } from "@/lib/errors";
import type { ListingTier } from "@/lib/listings/input";

/** Prices in whole Australian dollars, shown beside the Pay button. */
export const TIER_PRICES_AUD: Record<ListingTier, number> = { standard: 20, premium: 100 };

export function paymentLinkBase(tier: ListingTier, env: Env = process.env): string {
  const base = tier === "premium" ? env.STRIPE_LINK_PREMIUM : env.STRIPE_LINK_STANDARD;
  if (!base) throw new AppError("not_configured", `No Stripe Payment Link is set for ${tier}.`);
  return base;
}

/**
 * The Stripe Payment Link for a tier, with the listing id as
 * client_reference_id and the account email as prefilled_email. An admin
 * matches the payment in Stripe by that reference; there are no webhooks.
 */
export function buildPayUrl(base: string, listingId: string, email: string): string {
  const url = new URL(base);
  if (url.protocol !== "https:") throw new Error("Payment Links must use https");
  url.searchParams.set("client_reference_id", listingId);
  url.searchParams.set("prefilled_email", email);
  return url.toString();
}
