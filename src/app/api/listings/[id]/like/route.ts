import { requireViewer } from "@/lib/auth/viewer";
import { revalidatePublicDirectory } from "@/lib/cache";
import { getDb } from "@/lib/db/pool";
import { json, idRoute } from "@/lib/http";
import { likeListing, unlikeListing } from "@/lib/likes";

export const POST = idRoute(async (request: Request, id: string) => {
  const db = getDb();
  const viewer = await requireViewer(db, request.headers);
  await likeListing(db, viewer, id);
  revalidatePublicDirectory(id);
  return json({ ok: true, liked: true });
});

export const DELETE = idRoute(async (request: Request, id: string) => {
  const db = getDb();
  const viewer = await requireViewer(db, request.headers);
  await unlikeListing(db, viewer, id);
  revalidatePublicDirectory(id);
  return json({ ok: true, liked: false });
});
