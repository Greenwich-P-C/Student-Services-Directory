import Link from "next/link";
import { notFound } from "next/navigation";
import { adminSaveListingAction, changeCampScheduleAction } from "@/app/actions/admin";
import { CampScheduleForm } from "@/components/admin-camp-schedule-editor";
import { AdminShell, flashFrom } from "@/components/admin-shell";
import { ListingEditor } from "@/components/listing-editor";
import { listCategories } from "@/lib/admin/categories";
import { getAdminListingForEdit } from "@/lib/admin/editor";
import { getListingCampSchedule } from "@/lib/calendar/camp-store";
import { isFreeListingsMode } from "@/lib/config";
import { WWCC_CONDITION_TEXT } from "@/lib/copy";
import { adminPageMetadata, requireAdminPage } from "@/lib/page";
import { TIER_PRICES_AUD } from "@/lib/payments/pay-url";

export async function generateMetadata() {
  return adminPageMetadata("Edit listing (admin)");
}

function safeAdminReturnTo(raw: string | string[] | undefined): string | null {
  if (typeof raw !== "string") return null;
  if (!raw.startsWith("/admin") || raw.startsWith("//")) return null;
  return raw;
}

export default async function AdminEditListingPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const { db, now, viewer, pendingCount } = await requireAdminPage(`/admin/listings/${id}`);
  if (!viewer.isAdmin) {
    return (
      <AdminShell current="/admin/listings" returnTo={`/admin/listings/${id}`} isAdmin={false} title="Edit listing">
        {null}
      </AdminShell>
    );
  }
  const [listing, categories] = await Promise.all([getAdminListingForEdit(db, id, now), listCategories(db)]);
  if (!listing) notFound();
  const target = listing.pending ?? listing.live;
  if (!target) notFound();
  const camp = await getListingCampSchedule(db, listing.listingId);
  const hasPending = Boolean(listing.pending);
  const returnTo = safeAdminReturnTo(query.returnTo);
  const backHref = returnTo ?? (hasPending ? "/admin" : "/admin/listings");
  const returnsToListings = backHref.startsWith("/admin/listings");
  const backLabel = returnsToListings ? "← Back to listings" : "← Back to approvals";
  const flash = flashFrom(query);
  const showCampDates = Boolean(camp.schedule || flash.ok || flash.error)
    || categories.some(category => category.id === target.categoryId && category.name === "Holiday programs")
    || target.sessions.some(session => session.period === "holidays" || session.period === "both");

  return (
    <AdminShell
      current={returnsToListings ? "/admin/listings" : "/admin"}
      isAdmin
      title={`Edit: ${target.name}`}
      pendingCount={pendingCount}
      flash={flash}
      headerActions={
        <Link className="btn btn-secondary btn-small" href={backHref}>
          {backLabel}
        </Link>
      }
    >
      <div className={`admin-context-banner ${hasPending ? "is-pending" : "is-live"}`}>
        <div className="badges">
          <span className={`badge ${hasPending ? "badge-paid" : "badge-live"}`}>
            {hasPending ? "Waiting submission" : "Live listing"}
          </span>
          <span className="small muted">Owner: {listing.businessEmail}</span>
        </div>
        <p className="hint" style={{ marginTop: 6 }}>
          {hasPending
            ? "Save changes keeps this submission waiting in Approvals; Save & approve publishes it immediately."
            : "Editing the live listing directly. Saving publishes your changes immediately."}
        </p>
      </div>

      <details className="box admin-camp-dates" open={showCampDates}>
        <summary>Holiday camp dates</summary>
        <div className="stack">
          <p className="hint">
            {listing.live
              ? "Saving these dates updates the approved listing, holiday timetable and monthly calendar."
              : "Saved dates appear in the holiday timetable and monthly calendar when this listing is published."}
          </p>
          <CampScheduleForm
            listing={{ id: listing.listingId, name: listing.live?.name ?? target.name, ...camp }}
            action={changeCampScheduleAction.bind(null, {
              listingId: listing.listingId,
              returnTo,
              pendingRevisionId: listing.live ? undefined : listing.pending?.id,
            })}
          />
        </div>
      </details>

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
