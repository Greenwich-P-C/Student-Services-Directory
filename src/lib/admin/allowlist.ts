import { createHash } from "node:crypto";
import { parse } from "csv-parse/sync";
import type pg from "pg";
import { withTransaction, type Queryable } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { extractPhones, hashPhone, normalizePhone, PASTED_PHONES_MAX_CHARS } from "@/lib/phone";

/*
 * The list of current parents is a list of phone numbers: parents sign in
 * with WhatsApp (owner decision, 2026-12-01). It comes from the family form's
 * CSV export or a pasted WhatsApp group member list. Only keyed hashes are
 * stored; see src/lib/phone.ts.
 */

/** Serialises every change to the parent list. */
const LIST_LOCK = 727003;

/** 2 MB is far more than a school's family form export. */
export const ALLOWLIST_CSV_MAX_BYTES = 2_000_000;
export { PASTED_PHONES_MAX_CHARS };

export interface ParsedAllowlist {
  /** Where the numbers came from: the CSV column's header, or "Pasted list". */
  column: string;
  /** Unique numbers in E.164 form. Nothing else from the input is kept. */
  phones: string[];
  rowsRead: number;
  duplicatesCollapsed: number;
  invalidSkipped: number;
}

const PHONE_HEADER = /phone|mobile|whats\s*app|cell/i;

/**
 * Pull parent phone numbers out of the family form's CSV export. Only the
 * phone column is read; every other column (names, classes, emails and so
 * on) is ignored and never returned. Pass `phoneColumn` when the header is
 * ambiguous.
 */
export function parseAllowlistCsv(csv: string, phoneColumn?: string): ParsedAllowlist {
  if (csv.length > ALLOWLIST_CSV_MAX_BYTES) throw new AppError("bad_request", "That CSV is too large.");
  let records: string[][];
  try {
    records = parse(csv, { bom: true, skip_empty_lines: true, relax_column_count: true, trim: true });
  } catch {
    throw new AppError("bad_request", "That file isn't a readable CSV.");
  }
  const [header, ...rows] = records;
  if (!header) throw new AppError("bad_request", "The CSV is empty.");

  const headers = header.map((h) => h.trim());
  let index: number;
  if (phoneColumn !== undefined) {
    index = headers.findIndex((h) => h.toLowerCase() === phoneColumn.trim().toLowerCase());
    if (index === -1) throw new AppError("bad_request", `No column called "${phoneColumn}".`, { headers });
  } else {
    const candidates = headers.flatMap((h, i) => (PHONE_HEADER.test(h) ? [i] : []));
    if (candidates.length !== 1) {
      throw new AppError(
        "bad_request",
        candidates.length === 0
          ? "No phone column found. Choose the column that holds parents' mobile numbers."
          : "More than one phone column. Choose the one that holds parents' WhatsApp numbers.",
        { headers: candidates.map((i) => headers[i]) },
      );
    }
    index = candidates[0]!;
  }

  const unique = new Set<string>();
  let invalidSkipped = 0;
  let nonEmpty = 0;
  for (const row of rows) {
    const raw = row[index];
    if (!raw) continue;
    nonEmpty++;
    const phone = normalizePhone(raw);
    if (phone) unique.add(phone);
    else invalidSkipped++;
  }
  // Refuse rather than let a wrong column or broken export wipe the list.
  if (unique.size === 0) {
    throw new AppError("bad_request", `No valid phone numbers in the "${headers[index]}" column.`);
  }
  return {
    column: headers[index]!,
    phones: [...unique].sort(),
    rowsRead: rows.length,
    duplicatesCollapsed: nonEmpty - invalidSkipped - unique.size,
    invalidSkipped,
  };
}

/** Deterministic digest of the current allowlist hashes, used to detect stale preview confirmations. */
export function computeAllowlistFingerprint(hashes: Iterable<string>): string {
  const sorted = [...hashes].sort();
  const digest = createHash("sha256");
  digest.update(`${sorted.length}\0`);
  for (const hex of sorted) {
    digest.update(hex);
    digest.update("\n");
  }
  return digest.digest("hex");
}

/**
 * The confirm step must carry the fingerprint its preview was built from.
 * Without one, `replaceAllowlist` would skip the stale-preview check and
 * overwrite changes made since the preview, so the confirm action refuses a
 * missing or malformed value. Direct callers of `replaceAllowlist` (tests,
 * scripts) may still omit it.
 */
export function requirePreviewFingerprint(raw: string): string {
  const value = raw.trim();
  if (!/^[0-9a-f]{64}$/.test(value)) {
    throw new AppError("conflict", "This preview is incomplete. Run Preview again before replacing the list.");
  }
  return value;
}

export async function allowlistFingerprint(db: Queryable): Promise<string> {
  const { rows } = await db.query<{ phone_hash: Buffer }>("SELECT phone_hash FROM allowlist_phones");
  return computeAllowlistFingerprint(rows.map((r) => r.phone_hash.toString("hex")));
}

/** Pull numbers out of pasted text, such as a WhatsApp group's member list. */
export function parsePastedPhones(text: string): ParsedAllowlist {
  if (text.length > PASTED_PHONES_MAX_CHARS) throw new AppError("bad_request", "That list is too long.");
  const extracted = extractPhones(text);
  if (extracted.phones.length === 0) throw new AppError("bad_request", "No phone numbers found in the pasted text.");
  return {
    column: "Pasted list",
    phones: extracted.phones,
    rowsRead: text.split(/\r?\n/).filter((line) => line.trim()).length,
    duplicatesCollapsed: extracted.duplicatesCollapsed,
    invalidSkipped: extracted.invalidSkipped,
  };
}

/**
 * There is one list of current parents. An upload replaces it: numbers
 * missing from the new list come off it, and their likes stop counting.
 * Only the hashes are stored.
 */
export async function replaceAllowlist(
  db: pg.Pool,
  phones: string[],
  expectedFingerprint?: string,
): Promise<{ added: number; removed: number; total: number }> {
  const clean = [...new Set(phones.map((p) => normalizePhone(p)).filter((p): p is string => !!p))];
  if (clean.length === 0) throw new AppError("bad_request", "The list has no valid phone numbers.");
  return replaceHashes(db, clean.map((p) => hashPhone(p)), expectedFingerprint);
}

/**
 * Replace the list from hashes made at preview time (hex), so the admin's
 * browser never gets the numbers back. Anything that isn't a 32-byte hash is
 * dropped.
 */
export async function replaceAllowlistHashes(
  db: pg.Pool,
  hexHashes: string[],
  expectedFingerprint?: string,
): Promise<{ added: number; removed: number; total: number }> {
  const clean = [...new Set(hexHashes.filter((h) => /^[0-9a-f]{64}$/.test(h)))];
  if (clean.length === 0) throw new AppError("bad_request", "The list has no valid phone numbers.");
  return replaceHashes(db, clean.map((h) => Buffer.from(h, "hex")), expectedFingerprint);
}

async function replaceHashes(
  db: pg.Pool,
  hashes: Buffer[],
  expectedFingerprint: string | undefined,
): Promise<{ added: number; removed: number; total: number }> {
  return withTransaction(db, async (client) => {
    // One change to the list at a time, so an upload commits exactly the file.
    await client.query("SELECT pg_advisory_xact_lock($1)", [LIST_LOCK]);
    if (expectedFingerprint) {
      const currentFingerprint = await allowlistFingerprint(client);
      if (currentFingerprint !== expectedFingerprint) {
        throw new AppError(
          "conflict",
          "The parent list changed after this preview was created. Run Preview again before replacing the list.",
        );
      }
    }
    const removed = await client.query("DELETE FROM allowlist_phones WHERE NOT (phone_hash = ANY($1::bytea[]))", [
      hashes,
    ]);
    const inserted = await client.query(
      "INSERT INTO allowlist_phones (phone_hash) SELECT unnest($1::bytea[]) ON CONFLICT DO NOTHING",
      [hashes],
    );
    const { rows } = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM allowlist_phones");
    return { added: inserted.rowCount ?? 0, removed: removed.rowCount ?? 0, total: rows[0]!.n };
  });
}

/** Add one parent during the school year. Adding one already on the list is a conflict. */
export async function addAllowlistPhone(db: pg.Pool, rawPhone: unknown): Promise<void> {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw new AppError("bad_request", "Enter a valid mobile number, such as 0491 570 156 or +61 491 570 156.");
  const rowCount = await withTransaction(db, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock($1)", [LIST_LOCK]);
    const result = await client.query("INSERT INTO allowlist_phones (phone_hash) VALUES ($1) ON CONFLICT DO NOTHING", [
      hashPhone(phone),
    ]);
    return result.rowCount;
  });
  if (!rowCount) throw new AppError("conflict", "That number is already on the list.");
}

/** Remove one parent. Their likes are kept but stop counting. */
export async function removeAllowlistPhone(db: pg.Pool, rawPhone: unknown): Promise<void> {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw new AppError("bad_request", "Enter a valid mobile number, such as 0491 570 156 or +61 491 570 156.");
  const rowCount = await withTransaction(db, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock($1)", [LIST_LOCK]);
    const result = await client.query("DELETE FROM allowlist_phones WHERE phone_hash = $1", [hashPhone(phone)]);
    return result.rowCount;
  });
  if (!rowCount) throw new AppError("not_found", "That number isn't on the list.");
}

export async function allowlistCount(db: Queryable): Promise<number> {
  const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM allowlist_phones");
  return rows[0]!.n;
}
