import { createCategoryAction, deleteCategoryAction, renameCategoryAction } from "@/app/actions/admin";
import { AdminShell, flashFrom } from "@/components/admin-shell";
import { listCategoriesWithUsage } from "@/lib/admin/categories";
import { adminPageMetadata, requireAdminPage } from "@/lib/page";

export async function generateMetadata() {
  return adminPageMetadata("Categories");
}

export default async function CategoriesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { db, viewer, pendingCount } = await requireAdminPage("/admin/categories");
  const params = await searchParams;
  if (!viewer.isAdmin) {
    return (
      <AdminShell current="/admin/categories" isAdmin={false} title="Categories">
        {null}
      </AdminShell>
    );
  }
  const categories = await listCategoriesWithUsage(db);
  return (
    <AdminShell
      current="/admin/categories"
      isAdmin
      title="Categories"
      lede="Providers choose from these when creating a listing. A category in use can’t be removed; one only used by older listing versions is archived instead."
      pendingCount={pendingCount}
      headerActions={
        <div className="admin-stat-pills">
          <span className="admin-stat-pill">
            <strong>{categories.length}</strong> {categories.length === 1 ? "category" : "categories"}
          </span>
        </div>
      }
      flash={flashFrom(params)}
    >
      <div className="stack admin-sections">
        <section className="box" aria-labelledby="add-category-h">
          <h2 id="add-category-h">Add a category</h2>
          <form action={createCategoryAction} className="admin-inline-add-form">
            <div className="field">
              <label htmlFor="new-category">New category name</label>
              <input id="new-category" name="name" type="text" required maxLength={80} placeholder="e.g. Coding & STEM" />
            </div>
            <button className="btn" type="submit">
              Add
            </button>
          </form>
        </section>

        <section aria-labelledby="existing-categories-h">
          <h2 id="existing-categories-h" className="admin-section-h">
            Active categories
          </h2>
          <div className="admin-entity-list">
            {categories.map((c) => (
              <div key={c.id} className="admin-entity-row" data-category={c.name}>
                <div className="admin-entity-identity">
                  <span className="admin-category-dot" aria-hidden="true" />
                  <div className="admin-entity-text">
                    <strong className="admin-entity-name">{c.name}</strong>
                    <span className="small muted">
                      {c.listingCount === 0
                        ? "Unused"
                        : `${c.listingCount} ${c.listingCount === 1 ? "listing" : "listings"} · in use (can’t remove)`}
                    </span>
                  </div>
                </div>
                <div className="admin-entity-controls">
                  <details className="admin-inline-disclosure">
                    <summary className="btn btn-secondary btn-small">Rename</summary>
                    <form action={renameCategoryAction} className="admin-rename-form">
                      <input type="hidden" name="id" value={c.id} />
                      <label className="sr-only" htmlFor={`rename-${c.id}`}>
                        New name for {c.name}
                      </label>
                      <input id={`rename-${c.id}`} name="name" type="text" defaultValue={c.name} maxLength={80} required />
                      <button className="btn btn-small" type="submit">
                        Save
                      </button>
                    </form>
                  </details>
                  <form action={deleteCategoryAction} className="inline-form">
                    <input type="hidden" name="id" value={c.id} />
                    <button
                      className="btn btn-danger-outline btn-small"
                      type="submit"
                      disabled={c.listingCount > 0}
                      aria-label={`Remove ${c.name}`}
                      title={c.listingCount > 0 ? "In use by active listings" : `Remove ${c.name}`}
                    >
                      Remove
                    </button>
                  </form>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </AdminShell>
  );
}
