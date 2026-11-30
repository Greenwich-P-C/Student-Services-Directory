import { deleteCategory, renameCategory } from "@/lib/admin/categories";
import { requireAdmin } from "@/lib/auth/viewer";
import { revalidatePublicDirectory } from "@/lib/cache";
import { getDb } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { json, readJson, idRoute } from "@/lib/http";

function categoryId(raw: string): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0 || id > 2_147_483_647) throw new AppError("not_found", "Category not found.");
  return id;
}

export const PATCH = idRoute(async (request: Request, id: string) => {
  const db = getDb();
  await requireAdmin(db, request.headers);
  const body = (await readJson(request)) as { name?: unknown };
  const category = await renameCategory(db, categoryId(id), body.name);
  revalidatePublicDirectory();
  return json({ ok: true, category });
});

export const DELETE = idRoute(async (request: Request, id: string) => {
  const db = getDb();
  await requireAdmin(db, request.headers);
  const result = await deleteCategory(db, categoryId(id));
  revalidatePublicDirectory();
  return json({ ok: true, ...result });
});
