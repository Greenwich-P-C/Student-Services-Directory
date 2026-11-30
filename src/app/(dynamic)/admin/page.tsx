import type { Metadata } from "next";
import Link from "next/link";
import { approveAction, rejectAction } from "@/app/actions/admin";
import { AdminShell, flashFrom } from "@/components/admin-shell";
import { listCategories } from "@/lib/admin/categories";
import { listPendingRevisions } from "@/lib/admin/approvals";
import { yearsLabel } from "@/lib/copy";
import { periodLabel, sessionWhen } from "@/lib/listings/browse-params";
import type { RevisionView } from "@/lib/listings/editor";
import { formatRegistrationDate } from "@/lib/listings/registration";
import { requireAdminPage } from "@/lib/page";

export const metadata: Metadata = { title: "Approvals" };

type Row = { label: string; live: string | null; pending: string };

function sessionsText(r: RevisionView): string {
  if (r.sessions.length === 0) return "No sessions";
  return r.sessions
    .map(
      (s) =>
        `${sessionWhen(r, { ...s, id: "" })} · ${s.location} · ${periodLabel(s.period)}${
          s.transport === "walking_bus" ? " · walking bus" : s.transport === "pickup" ? " · pickup" : ""
        }`,
    )
    .join("\n");
}

function rows(pending: RevisionView, live: RevisionView | null, categoryName: (id: number) => string): Row[] {
  const describe = (r: RevisionView): Record<string, string> => ({
    Name: r.name,
    Category: categoryName(r.categoryId),
    Description: r.description || "—",
    "Suburb or area": r.area,
    Website: r.website ?? "—",
    "Contact email": r.contactEmail ?? "—",
    "Contact phone": r.contactPhone ?? "—",
    ABN: r.abn ?? "Not supplied",
    "Not-for-profit": r.notForProfit ? "Yes" : "No",
    "Listing type": r.registration ? "Seasonal sport" : "Regular activity",
    "Listing tier": r.tier === "premium" ? "Premium" : "Standard",
    ...(pending.registration || live?.registration ? {
      "Registrations open": r.registration?.opensOn ? formatRegistrationDate(r.registration.opensOn) : "—",
      "Registrations close": r.registration?.closesOn ? formatRegistrationDate(r.registration.closesOn) : "—",
      "Club registration link": r.registration?.url ?? "—",
    } : {}),
    "Year levels": yearsLabel(r.yearMin, r.yearMax),
    "By appointment": r.byAppointment ? "Yes" : "No",
    "WWCC condition accepted": r.wwccConditionAccepted ? "Yes" : "No",
    Logo: r.logoMediaId || r.logoId ? "Uploaded" : "None",
    Banner: r.bannerMediaId ? "Uploaded" : "None",
    Tile: r.tileMediaId ? "Uploaded" : "None",
    Sessions: sessionsText(r),
  });
  const p = describe(pending);
  const l = live ? describe(live) : null;
  return Object.keys(p).map((label) => ({ label, pending: p[label]!, live: l ? l[label]! : null }));
}

export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { db, now, viewer } = await requireAdminPage("/admin");
  const params = await searchParams;
  if (!viewer.isAdmin) return <AdminShell current="/admin" isAdmin={false} title="Approvals">{null}</AdminShell>;
  const [pending, categories] = await Promise.all([listPendingRevisions(db, now), listCategories(db)]);
  const categoryName = (id: number) => categories.find((c) => c.id === id)?.name ?? `Category ${id} (archived)`;

  return (
    <AdminShell current="/admin" isAdmin title="Approvals" flash={flashFrom(params)}>
      <p className="lede">
        Every new listing and every change waits here. While a change waits, the approved version stays live.
      </p>
      {pending.length === 0 ? (
        <div className="empty">
          <h2>Nothing waiting</h2>
          <p>New listings and changes appear here for approval.</p>
        </div>
      ) : (
        <div className="stack">
          {pending.map((item) => (
            <section className="box stack" key={item.pending.id} data-testid="pending-item" aria-labelledby={`p-${item.pending.id}`}>
              <div>
                <div className="badges">
                  <span className={`badge ${item.kind === "new" ? "badge-pending" : "badge-paid"}`}>
                    {item.kind === "new" ? "New listing" : "Change to a live listing"}
                  </span>
                </div>
                <h2 id={`p-${item.pending.id}`} style={{ margin: "4px 0" }}>
                  {item.pending.name}
                </h2>
                <p className="meta">
                  From {item.businessEmail} · listing <code>{item.listingId}</code>
                </p>
              </div>
              <div className="table-wrap">
                <table className="diff">
                  <caption className="sr-only">
                    {item.kind === "new" ? "Submitted details" : "Live version compared with the waiting changes"}
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Field</th>
                      {item.live && <th scope="col">Live now</th>}
                      <th scope="col">{item.live ? "Waiting for approval" : "Submitted"}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows(item.pending, item.live, categoryName).map((r) => {
                      const changed = r.live !== null && r.live !== r.pending;
                      return (
                        <tr key={r.label}>
                          <th scope="row">{r.label}</th>
                          {item.live && <td style={{ whiteSpace: "pre-line" }}>{r.live}</td>}
                          <td className={changed ? "changed" : undefined} style={{ whiteSpace: "pre-line" }}>
                            {r.pending}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {(item.pending.logoMediaId || item.pending.logoId || item.pending.bannerMediaId || item.pending.tileMediaId) && (
                <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                  {(item.pending.logoMediaId || item.pending.logoId) && (
                    <div>
                      <div className="hint" style={{ marginBottom: 4 }}>Logo</div>
                      {/* eslint-disable-next-line @next/next/no-img-element -- admin preview of private media */}
                      <img
                        src={item.pending.logoMediaId ? `/api/media/${item.pending.logoMediaId}` : `/api/logos/${item.pending.logoId}`}
                        alt="Submitted logo"
                        width={64}
                        height={64}
                        style={{ borderRadius: 8, objectFit: "cover", border: "1px solid var(--border, #d4dae3)" }}
                      />
                    </div>
                  )}
                  {item.pending.bannerMediaId && (
                    <div>
                      <div className="hint" style={{ marginBottom: 4 }}>Banner</div>
                      {/* eslint-disable-next-line @next/next/no-img-element -- admin preview of private media */}
                      <img
                        src={`/api/media/${item.pending.bannerMediaId}`}
                        alt="Submitted banner"
                        width={224}
                        height={70}
                        style={{ borderRadius: 8, objectFit: "cover", border: "1px solid var(--border, #d4dae3)" }}
                      />
                    </div>
                  )}
                  {item.pending.tileMediaId && (
                    <div>
                      <div className="hint" style={{ marginBottom: 4 }}>Tile</div>
                      {/* eslint-disable-next-line @next/next/no-img-element -- admin preview of private media */}
                      <img
                        src={`/api/media/${item.pending.tileMediaId}`}
                        alt="Submitted tile"
                        width={100}
                        height={75}
                        style={{ borderRadius: 8, objectFit: "cover", border: "1px solid var(--border, #d4dae3)" }}
                      />
                    </div>
                  )}
                </div>
              )}
              <div className="actions-row">
                <Link className="btn btn-secondary" href={`/admin/listings/${item.listingId}`}>
                  Edit before approving
                </Link>
                <form action={approveAction} className="inline-form">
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
                  <label className="check" style={{ marginRight: 8 }}>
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
                <form action={rejectAction} className="form" style={{ flex: 1, minWidth: 240 }}>
                  <input type="hidden" name="revisionId" value={item.pending.id} />
                  <input type="hidden" name="expectedPendingVersion" value={item.pending.editVersion} />
                  <div className="field">
                    <label htmlFor={`note-${item.pending.id}`}>Reason for the provider (optional)</label>
                    <input id={`note-${item.pending.id}`} name="note" type="text" maxLength={1000} />
                  </div>
                  <div>
                    <button className="btn btn-danger" type="submit">
                      Reject
                    </button>
                  </div>
                </form>
              </div>
            </section>
          ))}
        </div>
      )}
    </AdminShell>
  );
}
