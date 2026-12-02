import { z } from "zod";
import { setListingFeatured } from "@/lib/admin/approvals";
import { requireAdmin } from "@/lib/auth/viewer";
import { revalidatePublicDirectory } from "@/lib/cache";
import { getDb } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { idRoute, json, readJson } from "@/lib/http";

const bodySchema = z.object({ featured: z.boolean() });

export const POST = idRoute(async (request: Request, id: string) => {
  const db = getDb();
  const admin = await requireAdmin(db, request.headers);
  const parsed = bodySchema.safeParse(await readJson(request));
  if (!parsed.success) throw new AppError("bad_request", "Pass { featured: true | false }.");
  await setListingFeatured(db, admin.adminEmail, id, parsed.data.featured);
  revalidatePublicDirectory(id);
  return json({ ok: true, featured: parsed.data.featured });
});
