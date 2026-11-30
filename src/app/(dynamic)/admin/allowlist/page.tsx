import type { Metadata } from "next";
import { addAllowlistEmailAction, removeAllowlistEmailAction } from "@/app/actions/admin";
import { AdminShell, flashFrom } from "@/components/admin-shell";
import { AllowlistUpload } from "@/components/allowlist-upload";
import { allowlistCount } from "@/lib/admin/allowlist";
import { requireAdminPage } from "@/lib/page";

export const metadata: Metadata = { title: "Parent allowlist" };

export default async function AllowlistPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { db, viewer } = await requireAdminPage("/admin/allowlist");
  const params = await searchParams;
  if (!viewer.isAdmin) return <AdminShell current="/admin/allowlist" isAdmin={false} title="Parent allowlist">{null}</AdminShell>;
  const total = await allowlistCount(db);
  return (
    <AdminShell current="/admin/allowlist" isAdmin title="Parent allowlist" flash={flashFrom(params)}>
      <p className="lede">
        Parents on this list can like listings. Likes carry over between school years and stop counting only while a
        parent is off the list.
      </p>
      <p data-testid="allowlist-total">
        <strong>{total}</strong> {total === 1 ? "parent" : "parents"} on the list.
      </p>

      <div style={{ marginTop: 16 }}>
        <AllowlistUpload />
      </div>

      <section className="box" style={{ marginTop: 14 }}>
        <h2>Add one email</h2>
        <form action={addAllowlistEmailAction} className="form">
          <div className="field">
            <label htmlFor="add-email">Email</label>
            <input id="add-email" name="email" type="email" required style={{ maxWidth: 320 }} />
          </div>
          <div>
            <button className="btn btn-secondary" type="submit">
              Add to the list
            </button>
          </div>
        </form>
      </section>

      <section className="box" style={{ marginTop: 14 }}>
        <h2>Remove one email</h2>
        <form action={removeAllowlistEmailAction} className="form">
          <div className="field">
            <label htmlFor="remove-email">Email</label>
            <input id="remove-email" name="email" type="email" required style={{ maxWidth: 320 }} />
          </div>
          <div>
            <button className="btn btn-danger" type="submit">
              Remove from the list
            </button>
          </div>
        </form>
      </section>
    </AdminShell>
  );
}
