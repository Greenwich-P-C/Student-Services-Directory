import { listEntitlements, recordEntitlement } from "@/lib/admin/entitlements";
import { requireAdmin } from "@/lib/auth/viewer";
import { revalidatePublicDirectory } from "@/lib/cache";
import { getDb } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { json, readJson, route } from "@/lib/http";
import { z } from "zod";

export const GET = route(async (request: Request) => {
  const db = getDb();
  await requireAdmin(db, request.headers);
  const listingId = new URL(request.url).searchParams.get("listingId") ?? undefined;
  if (listingId && !z.uuid().safeParse(listingId).success) throw new AppError("bad_request", "Invalid listing id.");
  return json({ entitlements: await listEntitlements(db, listingId) });
});

/**
 * Record an entitlement. Body is one of:
 *   { basis: "paid", listingId, tier, year, paymentRef }
 *   { basis: "waiver", listingId, tier, year }
 *   { basis: "nfp", listingId, year, eligibilityRef }
 */
export const POST = route(async (request: Request) => {
  const db = getDb();
  const admin = await requireAdmin(db, request.headers);
  const entitlement = await recordEntitlement(db, admin.adminEmail, await readJson(request));
  revalidatePublicDirectory(entitlement.listingId);
  return json({ ok: true, entitlement }, { status: 201 });
});
