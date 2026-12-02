import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ListingEditor } from "@/components/listing-editor";
import { listCategories } from "@/lib/admin/categories";
import { isFreeListingsMode } from "@/lib/config";
import { WWCC_CONDITION_TEXT } from "@/lib/copy";
import { isAppError } from "@/lib/errors";
import { getOwnListing } from "@/lib/listings/editor";
import { TIER_PRICES_AUD } from "@/lib/payments/pay-url";
import { requireEmailSignedIn } from "@/lib/page";

export const metadata: Metadata = { title: "Edit listing" };

export default async function EditListingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { db, viewer } = await requireEmailSignedIn(`/business/listings/${id}`);
  let listing;
  try {
    listing = await getOwnListing(db, viewer.email, id);
  } catch (error) {
    // Someone else's listing looks exactly like a missing one.
    if (isAppError(error) && error.code === "not_found") notFound();
    throw error;
  }
  const categories = await listCategories(db);
  const current = listing.pending ?? listing.live ?? listing.lastRejected;
  if (!current) notFound();
  return (
    <div className="page page-narrow">
      <p>
        <Link href="/business">← Your listings</Link>
      </p>
      <h1>Edit {current.name}</h1>
      {listing.pending && listing.live && (
        <p className="flash flash-info" role="status">
          You have changes waiting for approval. The approved version stays live until a P&amp;C admin approves them.
          Saving again replaces the waiting changes.
        </p>
      )}
      {listing.pending && !listing.live && (
        <p className="flash flash-info" role="status">
          This listing is waiting for its first approval.
        </p>
      )}
      <ListingEditor
        listingId={listing.id}
        categories={categories}
        wwccText={WWCC_CONDITION_TEXT}
        prices={TIER_PRICES_AUD}
        freeMode={isFreeListingsMode()}
        initial={{
          ...current,
          sessions: current.sessions.map((s) => ({ ...s, period: s.period })),
        }}
      />
    </div>
  );
}
