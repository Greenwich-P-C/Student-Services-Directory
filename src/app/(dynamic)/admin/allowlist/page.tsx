import { addAllowlistPhoneAction, removeAllowlistPhoneAction } from "@/app/actions/admin";
import { AdminShell, flashFrom } from "@/components/admin-shell";
import { AllowlistUpload } from "@/components/allowlist-upload";
import { allowlistCount } from "@/lib/admin/allowlist";
import { adminPageMetadata, requireAdminPage } from "@/lib/page";

export async function generateMetadata() {
  return adminPageMetadata("Parent allowlist");
}

export default async function AllowlistPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { db, viewer, pendingCount } = await requireAdminPage("/admin/allowlist");
  const params = await searchParams;
  if (!viewer.isAdmin) {
    return (
      <AdminShell current="/admin/allowlist" isAdmin={false} title="Parent allowlist">
        {null}
      </AdminShell>
    );
  }
  const total = await allowlistCount(db);
  return (
    <AdminShell
      current="/admin/allowlist"
      isAdmin
      title="Parent allowlist"
      lede="Parents sign in with WhatsApp. Those whose number is on this list—or set on the Admins page—can sign in and like listings. Likes carry over between school years and pause only while a number is off both lists."
      pendingCount={pendingCount}
      flash={flashFrom(params)}
    >
      <div className="stack admin-sections">
        <section className="box admin-allowlist-hero" aria-label="Allowlist summary">
          <div className="admin-allowlist-stat" data-testid="allowlist-total">
            <span className="admin-hero-number">{total}</span>{" "}
            <span className="admin-hero-label">{total === 1 ? "parent" : "parents"} on the list</span>
          </div>
          <p className="hint admin-privacy-note">
            <span className="admin-privacy-head">
              <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M10 2.5l6 2.5v4.5c0 3.7-2.5 6.8-6 8-3.5-1.2-6-4.3-6-8V5l6-2.5z" />
              </svg>
              <strong>Privacy protected:</strong>
            </span>{" "}
            Only a one-way keyed hash of each phone number is stored — never the numbers themselves, emails, child names
            or classes.
          </p>
        </section>

        <AllowlistUpload />

        <div className="row-2">
          <section className="box stack" aria-labelledby="add-one-h">
            <div>
              <h2 id="add-one-h">Add one number</h2>
              <p className="hint">Add a parent who joined mid-year without replacing the whole list.</p>
            </div>
            <form action={addAllowlistPhoneAction} className="form">
              <div className="field">
                <label htmlFor="add-phone">WhatsApp number</label>
                <input id="add-phone" name="phone" type="tel" autoComplete="off" required placeholder="0491 570 156" />
              </div>
              <div>
                <button className="btn btn-secondary" type="submit">
                  Add to the list
                </button>
              </div>
            </form>
          </section>

          <section className="box stack" aria-labelledby="remove-one-h">
            <div>
              <h2 id="remove-one-h">Remove one number</h2>
              <p className="hint">Remove a parent who has left the school. Their likes stop counting immediately.</p>
            </div>
            <form action={removeAllowlistPhoneAction} className="form">
              <div className="field">
                <label htmlFor="remove-phone">WhatsApp number</label>
                <input id="remove-phone" name="phone" type="tel" autoComplete="off" required placeholder="0491 570 156" />
              </div>
              <div>
                <button className="btn btn-danger-outline" type="submit">
                  Remove from the list
                </button>
              </div>
            </form>
          </section>
        </div>
      </div>
    </AdminShell>
  );
}
