import { listPendingRevisions } from "@/lib/admin/approvals";
import { requireAdmin } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db/pool";
import { json, route } from "@/lib/http";

/** New listings and edits waiting for review. */
export const GET = route(async (request: Request) => {
  const db = getDb();
  await requireAdmin(db, request.headers);
  return json({ pending: await listPendingRevisions(db) });
});
