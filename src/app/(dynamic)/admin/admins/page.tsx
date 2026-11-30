import type { Metadata } from "next";
import { addAdminAction, removeAdminAction } from "@/app/actions/admin";
import { AdminShell, flashFrom } from "@/components/admin-shell";
import { listAdmins } from "@/lib/admin/admins";
import { requireAdminPage } from "@/lib/page";

export const metadata: Metadata = { title: "Admins" };

export default async function AdminsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { db, viewer } = await requireAdminPage("/admin/admins");
  const params = await searchParams;
  if (!viewer.isAdmin) return <AdminShell current="/admin/admins" isAdmin={false} title="Admins">{null}</AdminShell>;
  const admins = await listAdmins(db);
  return (
    <AdminShell current="/admin/admins" isAdmin title="Admins" flash={flashFrom(params)}>
      <p className="lede">People on this list can open the admin console after signing in. You can&rsquo;t remove yourself.</p>
      <section className="box">
        <h2>Add an admin</h2>
        <form action={addAdminAction} className="actions-row">
          <label className="label" htmlFor="new-admin">
            Email address
          </label>
          <input id="new-admin" name="email" type="email" required style={{ maxWidth: 320 }} />
          <button className="btn" type="submit">
            Add
          </button>
        </form>
      </section>
      <div className="table-wrap" style={{ marginTop: 16 }}>
        <table>
          <caption className="sr-only">Admins</caption>
          <thead>
            <tr>
              <th scope="col">Email</th>
              <th scope="col">Added by</th>
              <th scope="col">Remove</th>
            </tr>
          </thead>
          <tbody>
            {admins.map((a) => (
              <tr key={a.email}>
                <th scope="row">{a.email}</th>
                <td>{a.addedBy ?? "—"}</td>
                <td>
                  {a.email === viewer.email ? (
                    <span className="muted">You</span>
                  ) : (
                    <form action={removeAdminAction} className="inline-form">
                      <input type="hidden" name="email" value={a.email} />
                      <button className="btn btn-danger btn-small" type="submit" aria-label={`Remove ${a.email}`}>
                        Remove
                      </button>
                    </form>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </AdminShell>
  );
}
