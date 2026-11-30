import { timingSafeEqual } from "node:crypto";
import { revalidatePublicDirectory } from "@/lib/cache";
import { getDb } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { json, route } from "@/lib/http";
import { currentListingYear, syncSchoolYearFromNswDoe } from "@/lib/time/school-years";

function hasValidCronSecret(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const auth = request.headers.get("authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return false;
  const supplied = auth.slice("Bearer ".length);
  const a = Buffer.from(supplied, "utf8");
  const b = Buffer.from(secret, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Daily sync (02:00 UTC, Vercel Cron in `vercel.json`) of the upcoming school
 * year's NSW Eastern Division Term 1 start date. It is idempotent, so running
 * daily only means a published date change is picked up within a day.
 * Uses live Postgres `clock_timestamp()` at write time so an active boundary
 * can never be modified automatically.
 */
export const GET = route(async (request: Request) => {
  if (!hasValidCronSecret(request)) {
    throw new AppError("unauthenticated", "Unauthorized.");
  }
  const db = getDb();
  const currentYear = await currentListingYear(db);
  const nextYear = currentYear + 1;
  const result = await syncSchoolYearFromNswDoe(db, nextYear);
  revalidatePublicDirectory();
  return json({ ok: true, result });
});
