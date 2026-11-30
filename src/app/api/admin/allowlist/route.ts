import {
  addAllowlistEmail,
  ALLOWLIST_CSV_MAX_BYTES,
  allowlistCount,
  parseAllowlistCsv,
  removeAllowlistEmail,
  replaceAllowlist,
} from "@/lib/admin/allowlist";
import { requireAdmin } from "@/lib/auth/viewer";
import { revalidatePublicDirectory } from "@/lib/cache";
import { getDb } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { json, readJson, route } from "@/lib/http";

/** A request meant for a yearly list must not act on the one current list. */
function refuseLegacyYear(body: { year?: unknown }): void {
  if (body.year !== undefined) {
    throw new AppError("bad_request", "The parent list no longer has years. Send just the email.");
  }
}

export const GET = route(async (request: Request) => {
  const db = getDb();
  await requireAdmin(db, request.headers);
  return json({ total: await allowlistCount(db) });
});

/**
 * Replace the list of current parents with the family form's CSV export.
 * Body: { csv, emailColumn?, dryRun? }. Only the email column is read.
 * Nothing else in the file is stored.
 */
export const POST = route(async (request: Request) => {
  const db = getDb();
  await requireAdmin(db, request.headers);
  const body = (await readJson(request, ALLOWLIST_CSV_MAX_BYTES + 10_000)) as {
    csv?: unknown;
    emailColumn?: unknown;
    dryRun?: unknown;
    year?: unknown;
    mode?: unknown;
  };
  // The old contract had yearly lists and an "add" mode. An upload now
  // replaces the one list, so refuse old requests rather than reinterpret them.
  if (body.year !== undefined || body.mode !== undefined) {
    throw new AppError(
      "bad_request",
      "The parent list no longer has years or an add mode. An upload replaces the whole list; use PUT to add one email.",
    );
  }
  if (typeof body.csv !== "string") throw new AppError("bad_request", "Attach the CSV export.");
  const parsed = parseAllowlistCsv(body.csv, typeof body.emailColumn === "string" ? body.emailColumn : undefined);
  const summary = {
    column: parsed.column,
    rowsRead: parsed.rowsRead,
    uniqueEmails: parsed.emails.length,
    duplicatesCollapsed: parsed.duplicatesCollapsed,
    invalidSkipped: parsed.invalidSkipped,
  };
  if (body.dryRun === true) return json({ ok: true, dryRun: true, ...summary });
  const result = await replaceAllowlist(db, parsed.emails);
  revalidatePublicDirectory();
  return json({ ok: true, ...summary, ...result });
});

/** Body: { email } adds one parent to the list. */
export const PUT = route(async (request: Request) => {
  const db = getDb();
  await requireAdmin(db, request.headers);
  const body = (await readJson(request)) as { email?: unknown; year?: unknown };
  refuseLegacyYear(body);
  await addAllowlistEmail(db, body.email);
  revalidatePublicDirectory();
  return json({ ok: true }, { status: 201 });
});

/** Body: { email } removes one parent from the list. */
export const DELETE = route(async (request: Request) => {
  const db = getDb();
  await requireAdmin(db, request.headers);
  const body = (await readJson(request)) as { email?: unknown; year?: unknown };
  refuseLegacyYear(body);
  await removeAllowlistEmail(db, body.email);
  revalidatePublicDirectory();
  return json({ ok: true });
});
