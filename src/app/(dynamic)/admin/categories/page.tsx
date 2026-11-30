import type { Metadata } from "next";
import { createCategoryAction, deleteCategoryAction, renameCategoryAction } from "@/app/actions/admin";
import { AdminShell, flashFrom } from "@/components/admin-shell";
import { listCategories } from "@/lib/admin/categories";
import { requireAdminPage } from "@/lib/page";

export const metadata: Metadata = { title: "Categories" };

export default async function CategoriesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { db, viewer } = await requireAdminPage("/admin/categories");
  const params = await searchParams;
  if (!viewer.isAdmin) return <AdminShell current="/admin/categories" isAdmin={false} title="Categories">{null}</AdminShell>;
  const categories = await listCategories(db);
  return (
    <AdminShell current="/admin/categories" isAdmin title="Categories" flash={flashFrom(params)}>
      <p className="lede">
        Providers choose from these. A category in use can&rsquo;t be removed; one only older listing versions used is
        archived instead.
      </p>
      <section className="box">
        <h2>Add a category</h2>
        <form action={createCategoryAction} className="actions-row">
          <label className="label" htmlFor="new-category">
            New category name
          </label>
          <input id="new-category" name="name" type="text" required maxLength={80} style={{ maxWidth: 320 }} />
          <button className="btn" type="submit">
            Add
          </button>
        </form>
      </section>
      <div className="table-wrap" style={{ marginTop: 16 }}>
        <table>
          <caption className="sr-only">Categories</caption>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Rename</th>
              <th scope="col">Remove</th>
            </tr>
          </thead>
          <tbody>
            {categories.map((c) => (
              <tr key={c.id}>
                <th scope="row">{c.name}</th>
                <td>
                  <form action={renameCategoryAction} className="actions-row">
                    <input type="hidden" name="id" value={c.id} />
                    <label className="sr-only" htmlFor={`rename-${c.id}`}>
                      New name for {c.name}
                    </label>
                    <input id={`rename-${c.id}`} name="name" type="text" defaultValue={c.name} maxLength={80} style={{ maxWidth: 240 }} />
                    <button className="btn btn-secondary btn-small" type="submit">
                      Rename
                    </button>
                  </form>
                </td>
                <td>
                  <form action={deleteCategoryAction} className="inline-form">
                    <input type="hidden" name="id" value={c.id} />
                    <button className="btn btn-danger btn-small" type="submit" aria-label={`Remove ${c.name}`}>
                      Remove
                    </button>
                  </form>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </AdminShell>
  );
}
