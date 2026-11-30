import { listCategories } from "@/lib/admin/categories";
import { getDb } from "@/lib/db/pool";
import { json, route } from "@/lib/http";

export const GET = route(async () => json({ categories: await listCategories(getDb()) }));
