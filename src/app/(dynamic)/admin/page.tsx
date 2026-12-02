import Link from "next/link";
import { approveAction, rejectAction } from "@/app/actions/admin";
import { AdminShell, flashFrom } from "@/components/admin-shell";
import { listCategories } from "@/lib/admin/categories";
import { listPendingRevisions } from "@/lib/admin/approvals";
import { isFreeListingsMode } from "@/lib/config";
import { yearsLabel } from "@/lib/copy";
import { periodLabel, sessionWhen } from "@/lib/listings/browse-params";
import type { RevisionView } from "@/lib/listings/editor";
import { formatRegistrationDate } from "@/lib/listings/registration";
import { adminPageMetadata, requireAdminPage } from "@/lib/page";

export async function generateMetadata() {
  return adminPageMetadata("Approvals");
}

type Row = { label: string; live: string | null; pending: string; changed: boolean };

function sessionsText(r: RevisionView): string {
  if (r.sessions.length === 0) return "No sessions";
  return r.sessions
    .map((s) => {
      const transport =
        s.transport === "walking_bus" ? " · walking bus" : s.transport === "pickup" ? " · pickup" : "";
      const notes = s.transportNotes?.trim() ? ` (${s.transportNotes.trim()})` : "";
      return `${sessionWhen(r, { ...s, id: "" })} · ${s.location} · ${periodLabel(s.period)}${transport}${notes}`;
    })
    .join("\n");
}

function mediaCompareValue(id: string | null | undefined, legacyId?: string | null): string | null {
  return id ?? (legacyId ? `legacy:${legacyId}` : null);
}

function rows(pending: RevisionView, live: RevisionView | null, categoryName: (id: number) => string): Row[] {
  const describe = (r: RevisionView): Record<string, { display: string; compare?: string | null }> => ({
    Name: { display: r.name },
    Category: { display: categoryName(r.categoryId) },
    Description: { display: r.description || "—" },
    "Suburb or area": { display: r.area },
    Website: { display: r.website ?? "—" },
    "Contact email": { display: r.contactEmail ?? "—" },
    "Contact phone": { display: r.contactPhone ?? "—" },
    ABN: { display: r.abn ?? "Not supplied" },
    "Not-for-profit": { display: r.notForProfit ? "Yes" : "No" },
    "Listing type": { display: r.registration ? "Seasonal sport" : "Regular activity" },
    "Listing tier": { display: r.tier === "premium" ? "Premium" : "Standard" },
    ...(pending.registration || live?.registration
      ? {
          "Registrations open": {
            display: r.registration?.opensOn ? formatRegistrationDate(r.registration.opensOn) : "—",
          },
          "Registrations close": {
            display: r.registration?.closesOn ? formatRegistrationDate(r.registration.closesOn) : "—",
          },
          "Club registration link": { display: r.registration?.url ?? "—" },
        }
      : {}),
    "Year levels": { display: yearsLabel(r.yearMin, r.yearMax) },
    "By appointment": { display: r.byAppointment ? "Yes" : "No" },
    "WWCC condition accepted": { display: r.wwccConditionAccepted ? "Yes" : "No" },
    Logo: {
      display: r.logoMediaId || r.logoId ? "Uploaded" : "None",
      compare: mediaCompareValue(r.logoMediaId, r.logoId),
    },
    Banner: {
      display: r.bannerMediaId ? "Uploaded" : "None",
      compare: mediaCompareValue(r.bannerMediaId),
    },
    Tile: {
      display: r.tileMediaId ? "Uploaded" : "None",
      compare: mediaCompareValue(r.tileMediaId),
    },
    Sessions: { display: sessionsText(r) },
  });
  const p = describe(pending);
  const l = live ? describe(live) : null;
  return Object.keys(p).map((label) => {
    const pv = p[label]!;
    const lv = l ? l[label]! : null;
    const compareP = pv.compare !== undefined ? (pv.compare ?? "") : pv.display;
    const compareL = lv ? (lv.compare !== undefined ? (lv.compare ?? "") : lv.display) : null;
    const changed = compareL !== null && compareL !== compareP;
    const replacedImage = changed && pv.compare !== undefined && Boolean(pv.compare) && Boolean(lv?.compare);
    return {
      label,
      pending: replacedImage ? "Replaced (new image uploaded)" : pv.display,
      live: replacedImage ? "Previous image" : (lv?.display ?? null),
      changed,
    };
  });
}

function isBlankRow(r: Row): boolean {
  return r.pending === "—" || r.pending === "None" || r.pending === "No" || r.pending === "Not supplied";
}

export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { db, now, viewer, pendingCount } = await requireAdminPage("/admin");
  const params = await searchParams;
  if (!viewer.isAdmin) {
    return (
      <AdminShell current="/admin" isAdmin={false} title="Approvals">
        {null}
      </AdminShell>
    );
  }
  const freeMode = isFreeListingsMode();
  const [pending, categories] = await Promise.all([listPendingRevisions(db, now), listCategories(db)]);
  const categoryName = (id: number) => categories.find((c) => c.id === id)?.name ?? `Category ${id} (archived)`;
  const newCount = pending.filter((i) => i.kind === "new").length;
  const editCount = pending.length - newCount;

  return (
    <AdminShell
      current="/admin"
      isAdmin
      title="Approvals"
      lede="Review new providers and edits before they appear on the Greenwich noticeboard. While an edit waits, the live listing stays published."
      pendingCount={pendingCount}
      headerActions={
        pending.length > 0 ? (
          <div className="admin-stat-pills" aria-label="Queue summary">
            <span className="admin-stat-pill is-highlight">
              <strong>{pending.length}</strong> waiting
            </span>
            {newCount > 0 && (
              <span className="admin-stat-pill">
                <strong>{newCount}</strong> new
              </span>
            )}
            {editCount > 0 && (
              <span className="admin-stat-pill">
                <strong>{editCount}</strong> {editCount === 1 ? "edit" : "edits"}
              </span>
            )}
          </div>
        ) : undefined
      }
      flash={flashFrom(params)}
    >
      {pending.length === 0 ? (
        <div className="empty admin-empty">
          <div className="admin-empty-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
            </svg>
          </div>
          <h2>All caught up</h2>
          <p>Every submission has been reviewed. New listings and provider edits will appear here as soon as they arrive.</p>
          <div className="actions-row" style={{ marginTop: 12 }}>
            <Link className="btn btn-secondary btn-small" href="/admin/listings">
              Browse all listings
            </Link>
            <Link className="btn btn-secondary btn-small" href="/">
              View public directory
            </Link>
          </div>
        </div>
      ) : (
        <div className="stack admin-queue">
          {pending.map((item) => {
            const allRows = rows(item.pending, item.live, categoryName);
            const isEdit = Boolean(item.live);
            const changedRows = isEdit ? allRows.filter((r) => r.changed) : [];
            const unchangedRows = isEdit ? allRows.filter((r) => !r.changed) : [];
            const populatedRows = !isEdit ? allRows.filter((r) => !isBlankRow(r)) : [];
            const omittedNewRows = !isEdit ? allRows.filter((r) => isBlankRow(r)) : [];
            const hasMedia = Boolean(
              item.pending.logoMediaId || item.pending.logoId || item.pending.bannerMediaId || item.pending.tileMediaId,
            );

            return (
              <section
                className={`box admin-approval-card ${isEdit ? "is-edit" : "is-new"}`}
                key={item.pending.id}
                data-testid="pending-item"
                aria-labelledby={`p-${item.pending.id}`}
              >
                <div className="admin-approval-head">
                  <div className="admin-approval-title-group">
                    <div className="badges">
                      <span className={`badge ${item.kind === "new" ? "badge-pending" : "badge-paid"}`}>
                        {item.kind === "new" ? "New listing" : "Change to a live listing"}
                      </span>
                      <span className="badge category-tag">{categoryName(item.pending.categoryId)}</span>
                      {item.pending.notForProfit && <span className="badge badge-nfp">Not-for-profit</span>}
                    </div>
                    <h2 id={`p-${item.pending.id}`} className="admin-approval-name">
                      {item.pending.name}
                    </h2>
                    <p className="meta">
                      From <strong>{item.businessEmail}</strong>{" "}
                      <span className="admin-meta-sep" aria-hidden="true">
                        ·
                      </span>{" "}
                      ref <code className="admin-ref-chip" title={item.listingId}>{item.listingId.slice(0, 8)}</code>
                    </p>
                  </div>
                </div>

                {isEdit ? (
                  <div className="admin-diff-section stack">
                    <div className="admin-diff-summary-head">
                      <h3>
                        {changedRows.length === 0
                          ? "No field differences detected"
                          : `What changed (${changedRows.length} ${changedRows.length === 1 ? "field" : "fields"})`}
                      </h3>
                    </div>
                    {changedRows.length > 0 && (
                      <div className="table-wrap admin-diff-wrap">
                        <table className="diff admin-diff-table">
                          <caption className="sr-only">Changed fields: live version compared with waiting changes</caption>
                          <thead>
                            <tr>
                              <th scope="col">Field</th>
                              <th scope="col">Live now</th>
                              <th scope="col">Waiting for approval</th>
                            </tr>
                          </thead>
                          <tbody>
                            {changedRows.map((r) => (
                              <tr key={r.label}>
                                <th scope="row">{r.label}</th>
                                <td data-label="Live now" style={{ whiteSpace: "pre-line" }}>
                                  {r.live}
                                </td>
                                <td data-label="Waiting for approval" className="changed" style={{ whiteSpace: "pre-line" }}>
                                  {r.pending}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {unchangedRows.length > 0 && (
                      <details className="admin-details">
                        <summary>Show all {unchangedRows.length} unchanged fields</summary>
                        <div className="table-wrap admin-diff-wrap" style={{ marginTop: 10 }}>
                          <table className="diff admin-diff-table">
                            <caption className="sr-only">Unchanged fields</caption>
                            <thead>
                              <tr>
                                <th scope="col">Field</th>
                                <th scope="col">Value</th>
                              </tr>
                            </thead>
                            <tbody>
                              {unchangedRows.map((r) => (
                                <tr key={r.label}>
                                  <th scope="row">{r.label}</th>
                                  <td data-label="Value" style={{ whiteSpace: "pre-line" }}>
                                    {r.pending}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </details>
                    )}
                  </div>
                ) : (
                  <div className="admin-diff-section stack">
                    <dl className="admin-submitted-grid">
                      {populatedRows.map((r) => (
                        <div key={r.label} className={`admin-submitted-item ${r.label === "Description" || r.label === "Sessions" ? "is-wide" : ""}`}>
                          <dt>{r.label}</dt>
                          <dd style={{ whiteSpace: "pre-line" }}>{r.pending}</dd>
                        </div>
                      ))}
                    </dl>
                    {omittedNewRows.length > 0 && (
                      <details className="admin-details">
                        <summary>
                          {omittedNewRows.length} optional {omittedNewRows.length === 1 ? "field" : "fields"} left blank or default
                        </summary>
                        <dl className="admin-submitted-grid is-compact" style={{ marginTop: 10 }}>
                          {omittedNewRows.map((r) => (
                            <div key={r.label} className="admin-submitted-item">
                              <dt>{r.label}</dt>
                              <dd className="muted">{r.pending}</dd>
                            </div>
                          ))}
                        </dl>
                      </details>
                    )}
                  </div>
                )}

                {hasMedia && (
                  <div className="admin-media-strip">
                    {(item.pending.logoMediaId || item.pending.logoId) && (
                      <div className="admin-media-item">
                        <div className="hint">Logo</div>
                        {/* eslint-disable-next-line @next/next/no-img-element -- admin preview of private media */}
                        <img
                          src={
                            item.pending.logoMediaId
                              ? `/api/media/${item.pending.logoMediaId}`
                              : `/api/logos/${item.pending.logoId}`
                          }
                          alt="Submitted logo"
                          width={64}
                          height={64}
                          className="admin-media-thumb"
                        />
                      </div>
                    )}
                    {item.pending.bannerMediaId && (
                      <div className="admin-media-item">
                        <div className="hint">Banner</div>
                        {/* eslint-disable-next-line @next/next/no-img-element -- admin preview of private media */}
                        <img
                          src={`/api/media/${item.pending.bannerMediaId}`}
                          alt="Submitted banner"
                          width={224}
                          height={70}
                          className="admin-media-thumb"
                        />
                      </div>
                    )}
                    {item.pending.tileMediaId && (
                      <div className="admin-media-item">
                        <div className="hint">Tile</div>
                        {/* eslint-disable-next-line @next/next/no-img-element -- admin preview of private media */}
                        <img
                          src={`/api/media/${item.pending.tileMediaId}`}
                          alt="Submitted tile"
                          width={100}
                          height={75}
                          className="admin-media-thumb"
                        />
                      </div>
                    )}
                  </div>
                )}

                <div className="admin-approval-footer">
                  <div className="admin-approval-primary-actions">
                    <Link className="btn btn-secondary" href={`/admin/listings/${item.listingId}`}>
                      Edit before approving
                    </Link>

                    <div className="admin-approve-group">
                      <form action={approveAction} className="admin-approve-form">
                        <input type="hidden" name="revisionId" value={item.pending.id} />
                        <input type="hidden" name="expectedLiveRevisionId" value={item.live?.id ?? ""} />
                        <input type="hidden" name="expectedPendingVersion" value={item.pending.editVersion} />
                        <input
                          type="hidden"
                          name="initialFeatured"
                          value={item.pending.grantFeatured ?? item.isFeatured ? "true" : "false"}
                        />
                        <input
                          type="hidden"
                          name="pendingGrantFeatured"
                          value={item.pending.grantFeatured === null ? "unset" : String(item.pending.grantFeatured)}
                        />
                        <input type="hidden" name="grantFeaturedPresent" value="1" />
                        <label className="admin-featured-toggle">
                          <input
                            type="checkbox"
                            name="grantFeatured"
                            value="true"
                            defaultChecked={item.pending.grantFeatured ?? item.isFeatured}
                          />
                          <span>Featured</span>
                        </label>
                        <button className="btn" type="submit">
                          Approve
                        </button>
                      </form>
                      {item.pending.tier === "premium" && !(item.pending.grantFeatured ?? item.isFeatured) && (
                        <p className="hint admin-premium-hint">
                          {freeMode ? (
                            <>
                              Requested Premium — tick <strong>Featured</strong>.
                            </>
                          ) : (
                            <>
                              Requested Premium — <strong>Featured</strong> activates once paid.
                            </>
                          )}
                        </p>
                      )}
                    </div>
                  </div>

                  <details className="admin-reject-disclosure">
                    <summary className="btn btn-danger-outline">Reject submission…</summary>
                    <form action={rejectAction} className="form admin-reject-panel">
                      <p className="hint">
                        Rejecting closes this pending review for <strong>{item.pending.name}</strong> and emails{" "}
                        <strong>{item.businessEmail}</strong>.{" "}
                        {isEdit ? "The current live listing stays published unchanged." : "This listing will remain hidden."}
                      </p>
                      <input type="hidden" name="revisionId" value={item.pending.id} />
                      <input type="hidden" name="expectedPendingVersion" value={item.pending.editVersion} />
                      <div className="field">
                        <label htmlFor={`note-${item.pending.id}`}>Reason for the provider (optional)</label>
                        <input
                          id={`note-${item.pending.id}`}
                          name="note"
                          type="text"
                          maxLength={1000}
                          placeholder="e.g. Please add a suburb and session time"
                        />
                      </div>
                      <div className="actions-row">
                        <button className="btn btn-danger" type="submit">
                          Confirm reject
                        </button>
                      </div>
                    </form>
                  </details>
                </div>
              </section>
            );
          })}
        </div>
      )}
    </AdminShell>
  );
}
