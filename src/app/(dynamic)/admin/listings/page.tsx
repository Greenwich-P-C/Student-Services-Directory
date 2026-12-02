import { recordEntitlementAction, syncSchoolYearAction } from "@/app/actions/admin";
import { AdminListingsBrowser } from "@/components/admin-listings-browser";
import { AdminShell, flashFrom } from "@/components/admin-shell";
import { listEntitlements } from "@/lib/admin/entitlements";
import { listAllListings } from "@/lib/admin/listings";
import { isFreeListingsMode } from "@/lib/config";
import { adminPageMetadata, requireAdminPage } from "@/lib/page";
import { currentListingYear, listSchoolYears } from "@/lib/time/school-years";
import { isLateYearJoinWindow } from "@/lib/time/sydney";

export async function generateMetadata() {
  return adminPageMetadata("Listings & payments");
}

const BASIS_LABEL: Record<string, string> = { paid: "Paid", waiver: "Fee waived", nfp: "Not-for-profit", free: "Free" };
const TIER_LABEL: Record<string, string> = { standard: "Standard", premium: "Premium", nfp: "Not-for-profit" };

export default async function AdminListingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { db, now, viewer, pendingCount } = await requireAdminPage("/admin/listings");
  const params = await searchParams;
  if (!viewer.isAdmin) {
    return (
      <AdminShell current="/admin/listings" isAdmin={false} title="Listings & payments">
        {null}
      </AdminShell>
    );
  }
  const freeMode = isFreeListingsMode();
  const year = await currentListingYear(db, now);
  const [listings, entitlements, schoolYears] = await Promise.all([
    listAllListings(db, now),
    listEntitlements(db),
    listSchoolYears(db),
  ]);
  const names = new Map(listings.map((l) => [l.id, l.name]));
  const waiverOpen = isLateYearJoinWindow(now);
  const publicCount = listings.filter((l) => l.isPublic).length;
  const featuredCount = listings.filter((l) => l.isFeatured).length;

  return (
    <AdminShell
      current="/admin/listings"
      isAdmin
      title="Listings & payments"
      lede={
        freeMode
          ? `Listings are free for the ${year} school year and publish as soon as approved. Search, edit live listings, or toggle Featured placement below.`
          : `Find each payment in Stripe and match it by client_reference_id. A listing is public once approved with an entitlement for ${year}.`
      }
      pendingCount={pendingCount}
      headerActions={
        <div className="admin-stat-pills" aria-label="Directory summary">
          <span className="admin-stat-pill">
            <strong>{publicCount}</strong> public
          </span>
          <span className="admin-stat-pill is-gold">
            <strong>{featuredCount}</strong> featured
          </span>
          <span className="admin-stat-pill">
            <strong>{listings.length}</strong> total
          </span>
        </div>
      }
      flash={flashFrom(params)}
    >
      <div className="stack admin-sections">
        <section className="box admin-rollover-card" aria-labelledby="school-years-h">
          <div className="admin-rollover-info">
            <h2 id="school-years-h">School-year rollover · {year}</h2>
            <p className="hint">
              Listings expire at 00:00 Sydney time on NSW Eastern Division Term 1 Day 1 (students start), falling back to 1
              February if a future year isn&rsquo;t synced.
            </p>
          </div>
          <div className="admin-rollover-controls">
            <div className="badges">
              {schoolYears.slice(0, 3).map((sy) => (
                <span key={sy.year} className={`badge ${sy.year === year ? "badge-live" : "badge-pending"}`}>
                  {sy.year}: {sy.term1Start} ({sy.source})
                </span>
              ))}
            </div>
            <form action={syncSchoolYearAction} className="inline-form">
              <input type="hidden" name="year" value={year + 1} />
              <button className="btn btn-secondary btn-small" type="submit">
                Sync {year + 1} Term 1 date
              </button>
            </form>
          </div>
        </section>

        {!freeMode && (
          <section className="box" aria-labelledby="record-h">
            <h2 id="record-h">Record an entitlement</h2>
            <form action={recordEntitlementAction} className="form">
              <div className="field">
                <label htmlFor="listingId">Listing</label>
                <select id="listingId" name="listingId" required>
                  <option value="">Choose a listing</option>
                  {listings.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({l.id.slice(0, 8)}…)
                    </option>
                  ))}
                </select>
              </div>
              <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
                <legend className="label">What is it?</legend>
                <label className="check">
                  <input type="radio" name="basis" value="paid" defaultChecked />
                  <span>Paid in Stripe (needs the payment reference)</span>
                </label>
                <label className="check">
                  <input type="radio" name="basis" value="waiver" disabled={!waiverOpen} />
                  <span>
                    Fee waived for a listing that joined in October to December
                    {waiverOpen ? "" : " (only from 1 October, Sydney time)"}
                  </span>
                </label>
                <label className="check">
                  <input type="radio" name="basis" value="nfp" />
                  <span>Not-for-profit, free (after checking the ACNC or incorporated-association number)</span>
                </label>
              </fieldset>
              <div className="row-2">
                <div className="field">
                  <label htmlFor="tier">Tier (paid or waived)</label>
                  <select id="tier" name="tier" defaultValue="standard">
                    <option value="standard">Standard</option>
                    <option value="premium">Premium (Featured)</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="year">Year</label>
                  <input id="year" name="year" type="number" min={2000} max={2200} defaultValue={year} required />
                </div>
                <div className="field">
                  <label htmlFor="paymentRef">Stripe payment reference</label>
                  <input id="paymentRef" name="paymentRef" type="text" placeholder="e.g. cs_live_…" />
                </div>
                <div className="field">
                  <label htmlFor="eligibilityRef">ACNC or association number (not-for-profit)</label>
                  <input id="eligibilityRef" name="eligibilityRef" type="text" />
                </div>
              </div>
              <p className="hint">Your email and the time are recorded with the entitlement.</p>
              <div>
                <button className="btn" type="submit">
                  Record entitlement
                </button>
              </div>
            </form>
          </section>
        )}

        <section aria-labelledby="all-listings-h">
          <h2 id="all-listings-h" className="admin-section-h">
            All listings
          </h2>
          <AdminListingsBrowser
            listings={listings}
            year={year}
            freeMode={freeMode}
            initialQuery={typeof params.q === "string" ? params.q : ""}
            initialFilter={typeof params.status === "string" ? params.status : "all"}
          />
        </section>

        <section aria-labelledby="entitlements-h">
          <details className="admin-details admin-entitlements-details" open={entitlements.length <= 12}>
            <summary id="entitlements-h">
              Recorded entitlements ({entitlements.length})
            </summary>
            {entitlements.length === 0 ? (
              <p className="hint" style={{ marginTop: 10 }}>
                No entitlements recorded yet.
              </p>
            ) : (
              <div className="admin-entitlements-list" style={{ marginTop: 10 }}>
                <div className="admin-entitlements-head" aria-hidden="true">
                  <span>Listing</span>
                  <span>Year &amp; tier</span>
                  <span>Reference</span>
                  <span>Confirmed by</span>
                </div>
                {entitlements.map((e) => (
                  <div key={e.id} className="admin-entitlement-row">
                    <div className="admin-entitlement-name">{names.get(e.listingId) ?? e.listingId}</div>
                    <div className="admin-entitlement-tier">
                      <span className="badge badge-pending">{e.year}</span>{" "}
                      <span>
                        {TIER_LABEL[e.tier] ?? e.tier} · {BASIS_LABEL[e.basis] ?? e.basis}
                      </span>
                    </div>
                    <div className="admin-entitlement-ref">
                      <span className="admin-mobile-label">Ref:</span>{" "}
                      <code>{e.paymentRef ?? e.eligibilityRef ?? "—"}</code>
                    </div>
                    <div className="admin-entitlement-by">
                      <span>{e.confirmedBy}</span>
                      <span className="small muted">
                        {e.confirmedAt.toLocaleString("en-AU", {
                          timeZone: "Australia/Sydney",
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </details>
        </section>
      </div>
    </AdminShell>
  );
}
