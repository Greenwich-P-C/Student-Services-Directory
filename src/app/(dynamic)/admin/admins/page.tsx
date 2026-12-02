import { addAdminAction, removeAdminAction } from "@/app/actions/admin";
import { AdminShell, flashFrom } from "@/components/admin-shell";
import { listAdmins } from "@/lib/admin/admins";
import { adminPageMetadata, requireAdminPage } from "@/lib/page";

export async function generateMetadata() {
  return adminPageMetadata("Admins");
}

function initials(email: string): string {
  const local = email.split("@")[0] ?? email;
  const parts = local.split(/[._-]+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0]![0]}${parts[1]![0]}`.toUpperCase();
  return local.slice(0, 2).toUpperCase();
}

export default async function AdminsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { db, viewer, pendingCount } = await requireAdminPage("/admin/admins");
  const params = await searchParams;
  if (!viewer.isAdmin) {
    return (
      <AdminShell current="/admin/admins" isAdmin={false} title="Admins">
        {null}
      </AdminShell>
    );
  }
  const admins = await listAdmins(db);
  return (
    <AdminShell
      current="/admin/admins"
      isAdmin
      title="Admins"
      lede="People on this list can open the P&C admin console after signing in with a magic link. You can’t remove yourself."
      pendingCount={pendingCount}
      headerActions={
        <div className="admin-stat-pills">
          <span className="admin-stat-pill">
            <strong>{admins.length}</strong> {admins.length === 1 ? "admin" : "admins"}
          </span>
        </div>
      }
      flash={flashFrom(params)}
    >
      <div className="stack admin-sections">
        <section className="box" aria-labelledby="add-admin-h">
          <h2 id="add-admin-h">Add an admin</h2>
          <form action={addAdminAction} className="admin-inline-add-form">
            <div className="field">
              <label htmlFor="new-admin">Email address</label>
              <input id="new-admin" name="email" type="email" required placeholder="committee.member@example.org" />
            </div>
            <button className="btn" type="submit">
              Add
            </button>
          </form>
        </section>

        <section aria-labelledby="admin-list-h">
          <h2 id="admin-list-h" className="admin-section-h">
            Current admins
          </h2>
          <div className="admin-entity-list">
            {admins.map((a) => {
              const isSelf = a.email === viewer.email;
              return (
                <div key={a.email} className="admin-entity-row">
                  <div className="admin-entity-identity">
                    <span className="admin-avatar" aria-hidden="true">
                      {initials(a.email)}
                    </span>
                    <div className="admin-entity-text">
                      <strong className="admin-entity-name">{a.email}</strong>
                      <span className="small muted">Added by {a.addedBy ?? "seed"}</span>
                    </div>
                  </div>
                  <div className="admin-entity-controls">
                    {isSelf ? (
                      <span className="badge badge-pending">You</span>
                    ) : (
                      <details className="admin-inline-disclosure admin-confirm-disclosure">
                        <summary className="btn btn-danger-outline btn-small" aria-label={`Remove ${a.email}`}>
                          Remove…
                        </summary>
                        <form action={removeAdminAction} className="admin-confirm-panel">
                          <p className="small muted">
                            Remove <strong>{a.email}</strong> from the P&amp;C admin console?
                          </p>
                          <input type="hidden" name="email" value={a.email} />
                          <button className="btn btn-danger btn-small" type="submit">
                            Confirm remove
                          </button>
                        </form>
                      </details>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </AdminShell>
  );
}
