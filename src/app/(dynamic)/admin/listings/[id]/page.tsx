import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { adminSaveListingAction } from "@/app/actions/admin";
import { AdminShell } from "@/components/admin-shell";
import { ListingEditor } from "@/components/listing-editor";
import { listCategories } from "@/lib/admin/categories";
import { getAdminListingForEdit } from "@/lib/admin/editor";
import { isFreeListingsMode } from "@/lib/config";
import { WWCC_CONDITION_TEXT } from "@/lib/copy";
import { requireAdminPage } from "@/lib/page";
import { TIER_PRICES_AUD } from "@/lib/payments/pay-url";

export const metadata: Metadata = { title: "Edit listing (admin)" };

export default async function AdminEditListingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { db, now, viewer } = await requireAdminPage(`/admin/listings/${id}`);
  if (!viewer.isAdmin) {
    return (
      <AdminShell current="/admin/listings" isAdmin={false} title="Edit listing">
        {null}
      </AdminShell>
    );
  }
  const [listing, categories] = await Promise.all([getAdminListingForEdit(db, id, now), listCategories(db)]);
  if (!listing) notFound();
  const target = listing.pending ?? listing.live;
  if (!target) notFound();
  const hasPending = Boolean(listing.pending);

  return (
    <AdminShell
      current={hasPending ? "/admin" : "/admin/listings"}
      isAdmin
      title={`Edit: ${target.name}`}
    >
      <p>
        <Link href={hasPending ? "/admin" : "/admin/listings"}>
          ← Back to {hasPending ? "approvals" : "listings"}
        </Link>
      </p>
      <p className="lede">
        Owner: <strong>{listing.businessEmail}</strong> ·{" "}
        {hasPending
          ? "Editing the waiting submission. Save changes keeps it pending; Save & approve publishes it."
          : "Editing the live listing directly. Saving publishes immediately."}
      </p>
      <ListingEditor
        listingId={listing.listingId}
        categories={categories}
        wwccText={WWCC_CONDITION_TEXT}
        prices={TIER_PRICES_AUD}
        freeMode={isFreeListingsMode()}
        mode="admin"
        serverAction={adminSaveListingAction}
        hasPending={hasPending}
        expectedLiveRevisionId={listing.live?.id ?? null}
        expectedPendingRevisionId={listing.pending?.id ?? null}
        expectedPendingVersion={listing.pending?.editVersion ?? null}
        initialFeatured={hasPending ? (listing.pending?.grantFeatured ?? listing.isFeatured) : listing.isFeatured}
        pendingGrantFeatured={listing.pending?.grantFeatured ?? null}
        isPublic={listing.isPublic}
        initial={{
          ...target,
          sessions: target.sessions.map((s) => ({ ...s, period: s.period })),
        }}
      />
    </AdminShell>
  );
}
