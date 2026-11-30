import type { Metadata } from "next";
import Link from "next/link";
import { recordEntitlementAction, setFeaturedAction, syncSchoolYearAction } from "@/app/actions/admin";
import { AdminShell, flashFrom } from "@/components/admin-shell";
import { listEntitlements } from "@/lib/admin/entitlements";
import { listAllListings } from "@/lib/admin/listings";
import { isFreeListingsMode } from "@/lib/config";
import { requireAdminPage } from "@/lib/page";
import { currentListingYear, listSchoolYears } from "@/lib/time/school-years";
import { isLateYearJoinWindow } from "@/lib/time/sydney";

export const metadata: Metadata = { title: "Listings & payments" };

const BASIS_LABEL: Record<string, string> = { paid: "Paid", waiver: "Fee waived", nfp: "Not-for-profit", free: "Free" };
const TIER_LABEL: Record<string, string> = { standard: "Standard", premium: "Featured", nfp: "Not-for-profit" };

export default async function AdminListingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { db, now, viewer } = await requireAdminPage("/admin/listings");
  const params = await searchParams;
  if (!viewer.isAdmin) return <AdminShell current="/admin/listings" isAdmin={false} title="Listings & payments">{null}</AdminShell>;
  const freeMode = isFreeListingsMode();
  const year = await currentListingYear(db, now);
  const [listings, entitlements, schoolYears] = await Promise.all([
    listAllListings(db, now),
    listEntitlements(db),
    listSchoolYears(db),
  ]);
  const names = new Map(listings.map((l) => [l.id, l.name]));
  const waiverOpen = isLateYearJoinWindow(now);

  return (
    <AdminShell current="/admin/listings" isAdmin title="Listings & payments" flash={flashFrom(params)}>
      <p className="lede">
        {freeMode
          ? `Listings are free for the ${year} school year and publish as soon as approved. Use the actions below to edit live listings or toggle Featured placement.`
          : `Find each payment in Stripe and match it by client_reference_id, which is the listing reference below. A listing is public once it is approved and has an entitlement for ${year}.`}
      </p>

      <section className="box" aria-labelledby="school-years-h">
        <h2 id="school-years-h">School-year rollover (NSW Eastern Division Term 1)</h2>
        <p className="hint">
          Current listing year: <strong>{year}</strong>. Listings expire at 00:00 Sydney time on the first day of Term 1
          (students start), with 1 February as the fallback if a future year hasn&rsquo;t been synced.
        </p>
        <div className="actions-row">
          {schoolYears.slice(0, 3).map((sy) => (
            <span key={sy.year} className="badge">
              {sy.year}: {sy.term1Start} ({sy.source})
            </span>
          ))}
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

      <h2>All listings</h2>
      <div className="table-wrap">
        <table>
          <caption className="sr-only">All listings with their status and {year} entitlements</caption>
          <thead>
            <tr>
              <th scope="col">Listing</th>
              <th scope="col">Reference (client_reference_id)</th>
              <th scope="col">Status</th>
              <th scope="col">{year} entitlements</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {listings.map((l) => (
              <tr key={l.id} data-testid="admin-listing-row">
                <th scope="row">
                  {l.name}
                  <div className="small muted">{l.businessEmail}</div>
                </th>
                <td>
                  <code>{l.id}</code>
                </td>
                <td>
                  <div className="badges">
                    {l.isPublic ? <span className="badge badge-live">Public</span> : <span className="badge badge-hidden">Hidden</span>}
                    {l.isFeatured && <span className="badge badge-paid">Featured</span>}
                    {!l.approved && <span className="badge badge-pending">Not yet approved</span>}
                    {l.hasPendingRevision && l.approved && <span className="badge badge-pending">Change waiting</span>}
                    {l.notForProfit && <span className="badge badge-nfp">Not-for-profit</span>}
                  </div>
                  {!freeMode && <div className="small muted">Asks for {TIER_LABEL[l.requestedTier] ?? l.requestedTier}</div>}
                </td>
                <td>
                  {l.currentYearEntitlements.length === 0
                    ? "None"
                    : l.currentYearEntitlements.map((e) => `${TIER_LABEL[e.tier]} · ${BASIS_LABEL[e.basis]}`).join(", ")}
                </td>
                <td>
                  <div className="actions-row">
                    <Link className="btn btn-secondary btn-small" href={`/admin/listings/${l.id}`}>
                      Edit
                    </Link>
                    {l.isPublic && (
                      <form action={setFeaturedAction} className="inline-form">
                        <input type="hidden" name="listingId" value={l.id} />
                        <input type="hidden" name="featured" value={l.isFeatured ? "false" : "true"} />
                        <button className="btn btn-secondary btn-small" type="submit">
                          {l.isFeatured ? "Remove Featured" : "Mark Featured"}
                        </button>
                      </form>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Recorded entitlements</h2>
      <div className="table-wrap">
        <table>
          <caption className="sr-only">Every recorded entitlement, newest year first</caption>
          <thead>
            <tr>
              <th scope="col">Listing</th>
              <th scope="col">Year</th>
              <th scope="col">Tier</th>
              <th scope="col">Basis</th>
              <th scope="col">Reference</th>
              <th scope="col">Confirmed by</th>
            </tr>
          </thead>
          <tbody>
            {entitlements.map((e) => (
              <tr key={e.id}>
                <td>{names.get(e.listingId) ?? e.listingId}</td>
                <td>{e.year}</td>
                <td>{TIER_LABEL[e.tier]}</td>
                <td>{BASIS_LABEL[e.basis]}</td>
                <td>
                  <code>{e.paymentRef ?? e.eligibilityRef ?? "—"}</code>
                </td>
                <td>
                  {e.confirmedBy}
                  <div className="small muted">
                    {e.confirmedAt.toLocaleString("en-AU", { timeZone: "Australia/Sydney", dateStyle: "medium", timeStyle: "short" })}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </AdminShell>
  );
}
