import { createCategory, listCategories } from "@/lib/admin/categories";
import { requireAdmin } from "@/lib/auth/viewer";
import { revalidatePublicDirectory } from "@/lib/cache";
import { getDb } from "@/lib/db/pool";
import { json, readJson, route } from "@/lib/http";

export const GET = route(async (request: Request) => {
  const db = getDb();
  await requireAdmin(db, request.headers);
  return json({ categories: await listCategories(db) });
});

export const POST = route(async (request: Request) => {
  const db = getDb();
  await requireAdmin(db, request.headers);
  const body = (await readJson(request)) as { name?: unknown };
  const category = await createCategory(db, body.name);
  revalidatePublicDirectory();
  return json({ ok: true, category }, { status: 201 });
});
