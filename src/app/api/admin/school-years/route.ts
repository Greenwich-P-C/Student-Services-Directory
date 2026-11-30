import { z } from "zod";
import { requireAdmin } from "@/lib/auth/viewer";
import { revalidatePublicDirectory } from "@/lib/cache";
import { getDb } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { json, readJson, route } from "@/lib/http";
import { listSchoolYears, setSchoolYearStartAdmin, syncSchoolYearFromNswDoe } from "@/lib/time/school-years";

const postSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("sync"), year: z.number().int().min(2000).max(2200) }),
  z.object({
    action: z.literal("set"),
    year: z.number().int().min(2000).max(2200),
    term1Start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    confirmActive: z.boolean().optional(),
  }),
]);

export const GET = route(async (request: Request) => {
  const db = getDb();
  await requireAdmin(db, request.headers);
  return json({ schoolYears: await listSchoolYears(db) });
});

export const POST = route(async (request: Request) => {
  const db = getDb();
  await requireAdmin(db, request.headers);
  const parsed = postSchema.safeParse(await readJson(request));
  if (!parsed.success) throw new AppError("bad_request", "Invalid school year request.");
  if (parsed.data.action === "sync") {
    const result = await syncSchoolYearFromNswDoe(db, parsed.data.year);
    revalidatePublicDirectory();
    return json({ ok: true, result });
  }
  const record = await setSchoolYearStartAdmin(
    db,
    parsed.data.year,
    parsed.data.term1Start,
    undefined,
    Boolean(parsed.data.confirmActive),
  );
  revalidatePublicDirectory();
  return json({ ok: true, schoolYear: record });
});
