import {
  addAllowlistPhone,
  ALLOWLIST_CSV_MAX_BYTES,
  allowlistCount,
  parseAllowlistCsv,
  parsePastedPhones,
  removeAllowlistPhone,
  replaceAllowlist,
} from "@/lib/admin/allowlist";
import { requireAdmin } from "@/lib/auth/viewer";
import { revalidatePublicDirectory } from "@/lib/cache";
import { getDb } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { json, readJson, route } from "@/lib/http";

/**
 * The parent list holds phone numbers since parents sign in with WhatsApp
 * (owner decision, 2026-12-01). Refuse requests written for the old yearly
 * or email lists rather than reinterpret them.
 */
function refuseLegacy(body: { year?: unknown; email?: unknown; emailColumn?: unknown; mode?: unknown }): void {
  if (body.year !== undefined || body.mode !== undefined) {
    throw new AppError(
      "bad_request",
      "The parent list no longer has years or an add mode. An upload replaces the whole list; use PUT to add one number.",
    );
  }
  if (body.email !== undefined || body.emailColumn !== undefined) {
    throw new AppError("bad_request", "The parent list holds WhatsApp numbers now, not emails. Send { phone }.");
  }
}

export const GET = route(async (request: Request) => {
  const db = getDb();
  await requireAdmin(db, request.headers);
  return json({ total: await allowlistCount(db) });
});

/**
 * Replace the list of current parents. Body: { csv, phoneColumn?, dryRun? }
 * for the family form's CSV export, or { pasted, dryRun? } for a pasted
 * member list. Only phone numbers are read, and only their hashes stored.
 */
export const POST = route(async (request: Request) => {
  const db = getDb();
  await requireAdmin(db, request.headers);
  const body = (await readJson(request, ALLOWLIST_CSV_MAX_BYTES + 10_000)) as {
    csv?: unknown;
    pasted?: unknown;
    phoneColumn?: unknown;
    dryRun?: unknown;
    year?: unknown;
    mode?: unknown;
    email?: unknown;
    emailColumn?: unknown;
  };
  refuseLegacy(body);
  let parsed;
  if (typeof body.csv === "string") {
    parsed = parseAllowlistCsv(body.csv, typeof body.phoneColumn === "string" ? body.phoneColumn : undefined);
  } else if (typeof body.pasted === "string") {
    parsed = parsePastedPhones(body.pasted);
  } else {
    throw new AppError("bad_request", "Attach the CSV export or the pasted numbers.");
  }
  const summary = {
    column: parsed.column,
    rowsRead: parsed.rowsRead,
    uniquePhones: parsed.phones.length,
    duplicatesCollapsed: parsed.duplicatesCollapsed,
    invalidSkipped: parsed.invalidSkipped,
  };
  if (body.dryRun === true) return json({ ok: true, dryRun: true, ...summary });
  const result = await replaceAllowlist(db, parsed.phones);
  revalidatePublicDirectory();
  return json({ ok: true, ...summary, ...result });
});

/** Body: { phone } adds one parent to the list. */
export const PUT = route(async (request: Request) => {
  const db = getDb();
  await requireAdmin(db, request.headers);
  const body = (await readJson(request)) as { phone?: unknown; email?: unknown; year?: unknown };
  refuseLegacy(body);
  await addAllowlistPhone(db, body.phone);
  revalidatePublicDirectory();
  return json({ ok: true }, { status: 201 });
});

/** Body: { phone } removes one parent from the list. */
export const DELETE = route(async (request: Request) => {
  const db = getDb();
  await requireAdmin(db, request.headers);
  const body = (await readJson(request)) as { phone?: unknown; email?: unknown; year?: unknown };
  refuseLegacy(body);
  await removeAllowlistPhone(db, body.phone);
  revalidatePublicDirectory();
  return json({ ok: true });
});
