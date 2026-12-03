import { addAdmin, adminCaller, listAdmins, removeAdmin } from "@/lib/admin/admins";
import { requireAdmin } from "@/lib/auth/viewer";
import { revalidatePublicDirectory } from "@/lib/cache";
import { getDb } from "@/lib/db/pool";
import { json, readJson, route } from "@/lib/http";

export const GET = route(async (request: Request) => {
  const db = getDb();
  await requireAdmin(db, request.headers);
  return json({ admins: await listAdmins(db) });
});

/** Body: { email, phone? } where phone is the WhatsApp number the new admin signs in with. */
export const POST = route(async (request: Request) => {
  const db = getDb();
  const admin = await requireAdmin(db, request.headers);
  const body = (await readJson(request)) as { email?: unknown; phone?: unknown };
  const email = await addAdmin(db, adminCaller(admin), body.email, body.phone);
  revalidatePublicDirectory();
  return json({ ok: true, email }, { status: 201 });
});

/** Body: { email } */
export const DELETE = route(async (request: Request) => {
  const db = getDb();
  const admin = await requireAdmin(db, request.headers);
  const body = (await readJson(request)) as { email?: unknown };
  await removeAdmin(db, adminCaller(admin), body.email);
  revalidatePublicDirectory();
  return json({ ok: true });
});
