import type { Metadata } from "next";
import Link from "next/link";
import { signOutEverywhere } from "@/app/actions/auth";
import { deleteListingAction } from "@/app/actions/business";
import { isFreeListingsMode } from "@/lib/config";
import { isAppError } from "@/lib/errors";
import { listOwnListings, type OwnListing } from "@/lib/listings/editor";
import { payUrlForOwnListing } from "@/lib/listings/pay";
import { isPubliclyVisible } from "@/lib/listings/public";
import { TIER_PRICES_AUD } from "@/lib/payments/pay-url";
import { requireEmailSignedIn } from "@/lib/page";
import { currentListingYear } from "@/lib/time/school-years";

export const metadata: Metadata = { title: "Your listings" };

type Payment = { tier: "standard" | "premium"; url: string | null; paid: boolean; basis?: string } | null;

async function paymentFor(
  db: Parameters<typeof payUrlForOwnListing>[0],
  email: string,
  listing: OwnListing,
  year: number,
): Promise<Payment> {
  const current = listing.pending ?? listing.live ?? listing.lastRejected;
  if (!current || current.notForProfit) return null;
  const tier = current.tier;
  const covered = listing.entitlements.find(
    (e) =>
      e.year === year &&
      (e.tier === tier || (tier === "standard" && e.tier === "premium")) &&
      (e.basis === "paid" || e.basis === "free" || (tier === "standard" && e.basis === "waiver")),
  );
  if (covered) return { tier, url: null, paid: true, basis: covered.basis };
  try {
    return { tier, url: await payUrlForOwnListing(db, email, listing.id, tier), paid: false };
  } catch (error) {
    if (isAppError(error)) return { tier, url: null, paid: false };
    throw error;
  }
}

export default async function BusinessPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { db, now, viewer } = await requireEmailSignedIn("/business");
  const params = await searchParams;
  const freeMode = isFreeListingsMode();
  const year = await currentListingYear(db, now);
  const listings = await listOwnListings(db, viewer.email);
  const rows = await Promise.all(
    listings.map(async (l) => ({
      listing: l,
      isPublic: l.live ? await isPubliclyVisible(db, l.id, now) : false,
      payment: freeMode ? null : await paymentFor(db, viewer.email, l, year),
    })),
  );

  return (
    <div className="page">
      <h1>Your listings</h1>
      {params.saved === "new" && (
        <p className="flash flash-ok" role="status">
          Thanks. Your listing is waiting for a P&amp;C admin to approve it.
        </p>
      )}
      {params.saved === "edit" && (
        <p className="flash flash-ok" role="status">
          Your changes are waiting for approval. The approved version stays live until then.
        </p>
      )}
      {params.saved === "deleted" && (
        <p className="flash flash-ok" role="status">
          Listing deleted and removed from the directory.
        </p>
      )}
      <p className="lede">
        Signed in as {viewer.email}. A P&amp;C admin approves every new listing and every change.{" "}
        {freeMode
          ? `Listings are currently free and publish as soon as a P&C admin approves them for the ${year} school year.`
          : `Listings appear once approved and paid for ${year} (not-for-profits are free).`}
      </p>
      <p>
        <Link className="btn" href="/business/listings/new">
          Add a listing
        </Link>
      </p>

      {rows.length === 0 ? (
        <div className="empty">
          <h2>No listings yet</h2>
          <p>Add your first listing. It stays hidden until a P&amp;C admin approves it.</p>
        </div>
      ) : (
        <div className="cards">
          {rows.map(({ listing, isPublic, payment }) => {
            const shown = listing.pending ?? listing.live ?? listing.lastRejected;
            return (
              <article className="card card-plain" key={listing.id} data-testid="own-listing">
                <div>
                  <div className="badges">
                    {isPublic ? (
                      <span className="badge badge-live">Live</span>
                    ) : (
                      <span className="badge badge-hidden">Not public</span>
                    )}
                    {listing.pending && <span className="badge badge-pending">Changes waiting for approval</span>}
                    {shown?.notForProfit && <span className="badge badge-nfp">Not-for-profit</span>}
                  </div>
                  <h2 className="listing-name">{shown?.name}</h2>
                  <p className="meta">
                    Listing reference <code>{listing.id}</code>
                  </p>
                </div>
                {listing.pending && listing.live && (
                  <p className="desc">
                    The approved version ({listing.live.tier === "premium" ? "Premium" : "Standard"}) stays live while
                    your changes ({listing.pending.tier === "premium" ? "Premium" : "Standard"}) wait for approval.
                  </p>
                )}
                {!listing.live && listing.pending && <p className="desc">Hidden until a P&amp;C admin approves it.</p>}
                {listing.lastRejected && !listing.pending && (
                  <p className="flash flash-error">
                    Your last changes were not approved
                    {listing.lastRejected.reviewNote ? `: ${listing.lastRejected.reviewNote}` : "."}
                  </p>
                )}
                {listing.live && !isPublic && !listing.pending && (
                  <p className="desc">
                    {freeMode
                      ? `Your listing expired for the ${year} school year. Edit and resubmit it for a P&C admin to approve.`
                      : `Approved, but not shown until it is paid for ${year}.`}
                  </p>
                )}
                <div className="actions-row">
                  <Link className="btn btn-secondary btn-small" href={`/business/listings/${listing.id}`}>
                    {listing.live && !isPublic && freeMode ? "Resubmit for approval" : "Edit"}
                  </Link>
                  {isPublic && (
                    <Link className="btn btn-secondary btn-small" href={`/listings/${listing.id}`}>
                      View public page
                    </Link>
                  )}
                  <form action={deleteListingAction} className="inline-form">
                    <input type="hidden" name="listingId" value={listing.id} />
                    <button className="btn btn-danger btn-small" type="submit">
                      Delete
                    </button>
                  </form>
                  {!freeMode && payment?.paid && (
                    <span className="badge badge-live">
                      {payment.basis === "paid" ? `Paid for ${year}` : `Covered for ${year}`}
                    </span>
                  )}
                  {!freeMode && payment && !payment.paid && payment.url && (
                    <a className="btn btn-ochre btn-small" href={payment.url} rel="noopener">
                      Pay A${TIER_PRICES_AUD[payment.tier]} for {payment.tier === "premium" ? "Premium" : "Standard"}
                    </a>
                  )}
                  {!freeMode && payment && !payment.paid && !payment.url && (
                    <span className="hint">Online payment isn&rsquo;t set up yet. Contact the P&amp;C.</span>
                  )}
                  {!freeMode && shown?.notForProfit && <span className="hint">Free: a P&amp;C admin confirms not-for-profit status.</span>}
                </div>
              </article>
            );
          })}
        </div>
      )}
      <section className="box stack account-security" aria-labelledby="account-security">
        <h2 id="account-security">Signed in elsewhere?</h2>
        <p className="hint">
          If you lost a device or signed in on a shared computer, sign out of this account everywhere. You&rsquo;ll need
          a new sign-in link on each device.
        </p>
        <form action={signOutEverywhere}>
          <button className="btn btn-secondary btn-small" type="submit">
            Sign out on all devices
          </button>
        </form>
      </section>
    </div>
  );
}
