import { listAllListings } from "@/lib/admin/listings";
import { requireAdmin } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db/pool";
import { json, route } from "@/lib/http";

export const GET = route(async (request: Request) => {
  const db = getDb();
  await requireAdmin(db, request.headers);
  return json({ listings: await listAllListings(db) });
});
