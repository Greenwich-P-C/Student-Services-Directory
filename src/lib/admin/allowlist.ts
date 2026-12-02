import { createHash } from "node:crypto";
import { parse } from "csv-parse/sync";
import type pg from "pg";
import { withTransaction, type Queryable } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { normalizeEmail } from "@/lib/email";
import { hashEmail } from "@/lib/email-hash";

/** Serialises every change to the parent list. */
const LIST_LOCK = 727003;

/** 2 MB is far more than a school's family form export. */
export const ALLOWLIST_CSV_MAX_BYTES = 2_000_000;

export interface ParsedAllowlist {
  /** The header of the column the emails came from. */
  column: string;
  /** Unique, lowercased emails. Nothing else from the file is kept. */
  emails: string[];
  rowsRead: number;
  duplicatesCollapsed: number;
  invalidSkipped: number;
}

/**
 * Pull parent emails out of the family form's CSV export. Only the email
 * column is read; every other column (child names, classes, phones and so on)
 * is ignored and never returned. Pass `emailColumn` when the header is
 * ambiguous.
 */
export function parseAllowlistCsv(csv: string, emailColumn?: string): ParsedAllowlist {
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
  if (emailColumn !== undefined) {
    index = headers.findIndex((h) => h.toLowerCase() === emailColumn.trim().toLowerCase());
    if (index === -1) throw new AppError("bad_request", `No column called "${emailColumn}".`, { headers });
  } else {
    const candidates = headers.flatMap((h, i) => (/e-?mail/i.test(h) ? [i] : []));
    if (candidates.length !== 1) {
      throw new AppError(
        "bad_request",
        candidates.length === 0
          ? "No email column found. Choose the column that holds parent emails."
          : "More than one email column. Choose the one that holds parent emails.",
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
    const email = normalizeEmail(raw);
    if (email) unique.add(email);
    else invalidSkipped++;
  }
  // Refuse rather than let a wrong column or broken export wipe a year's list.
  if (unique.size === 0) {
    throw new AppError("bad_request", `No valid email addresses in the "${headers[index]}" column.`);
  }
  return {
    column: headers[index]!,
    emails: [...unique].sort(),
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
  const { rows } = await db.query<{ email_hash: Buffer }>("SELECT email_hash FROM allowlist_emails");
  return computeAllowlistFingerprint(rows.map((r) => r.email_hash.toString("hex")));
}

/**
 * There is one list of current parents (owner decision, 2026-11-30). An
 * upload replaces it: emails missing from the file come off the list, and
 * their likes stop counting. Only the hashes are stored.
 */
export async function replaceAllowlist(
  db: pg.Pool,
  emails: string[],
  expectedFingerprint?: string,
): Promise<{ added: number; removed: number; total: number }> {
  const clean = [...new Set(emails.map((e) => normalizeEmail(e)).filter((e): e is string => !!e))];
  if (clean.length === 0) throw new AppError("bad_request", "The list has no valid email addresses.");
  const hashes = clean.map((e) => hashEmail(e));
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
    const removed = await client.query("DELETE FROM allowlist_emails WHERE NOT (email_hash = ANY($1::bytea[]))", [
      hashes,
    ]);
    const inserted = await client.query(
      "INSERT INTO allowlist_emails (email_hash) SELECT unnest($1::bytea[]) ON CONFLICT DO NOTHING",
      [hashes],
    );
    const { rows } = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM allowlist_emails");
    return { added: inserted.rowCount ?? 0, removed: removed.rowCount ?? 0, total: rows[0]!.n };
  });
}

/** Add one parent during the school year. Adding one already on the list is a conflict. */
export async function addAllowlistEmail(db: pg.Pool, rawEmail: unknown): Promise<void> {
  const email = normalizeEmail(rawEmail);
  if (!email) throw new AppError("bad_request", "Enter a valid email address.");
  const rowCount = await withTransaction(db, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock($1)", [LIST_LOCK]);
    const result = await client.query("INSERT INTO allowlist_emails (email_hash) VALUES ($1) ON CONFLICT DO NOTHING", [
      hashEmail(email),
    ]);
    return result.rowCount;
  });
  if (!rowCount) throw new AppError("conflict", "That email is already on the list.");
}

/** Remove one parent. Their likes are kept but stop counting. */
export async function removeAllowlistEmail(db: pg.Pool, rawEmail: unknown): Promise<void> {
  const email = normalizeEmail(rawEmail);
  if (!email) throw new AppError("bad_request", "Enter a valid email address.");
  const rowCount = await withTransaction(db, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock($1)", [LIST_LOCK]);
    const result = await client.query("DELETE FROM allowlist_emails WHERE email_hash = $1", [hashEmail(email)]);
    return result.rowCount;
  });
  if (!rowCount) throw new AppError("not_found", "That email isn't on the list.");
}

export async function allowlistCount(db: Queryable): Promise<number> {
  const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM allowlist_emails");
  return rows[0]!.n;
}
