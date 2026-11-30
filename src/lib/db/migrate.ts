import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { DEV_EMAIL_HASH_KEY, emailHashKey } from "../email-hash";
import { DEFAULT_TERM1_STARTS, listingYear } from "../time/sydney";

export const MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../db/migrations",
);

/**
 * Apply every db/migrations/NNNN_*.sql file not yet recorded in
 * schema_migrations, in filename order, each in its own transaction.
 * Returns the names applied.
 */
/**
 * The connection for migrations. The advisory lock below is session-level, so
 * it needs a direct connection, not Neon's transaction pooler. Prefer
 * DATABASE_URL_UNPOOLED (set by the Neon integration), else DATABASE_URL, and
 * refuse a Neon pooled host ("-pooler." in the hostname).
 */
export function migrationUrl(env: Record<string, string | undefined> = process.env): string {
  const url = env.DATABASE_URL_UNPOOLED || env.DATABASE_URL;
  if (!url) throw new Error("Set DATABASE_URL_UNPOOLED or DATABASE_URL.");
  if (new URL(url).hostname.includes("-pooler.")) {
    throw new Error("Migrations need a direct connection. Set DATABASE_URL_UNPOOLED to Neon's non-pooled URL.");
  }
  return url;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * The key for migrations that hash stored emails. A deployed database must be
 * given its real EMAIL_HASH_KEY: falling back to the public development key
 * would hash its rows irrecoverably under the wrong key. Only a database on
 * this machine may use the development key. Null means "not supplied", and
 * such a migration refuses to run if it has rows to convert.
 */
export function migrationEmailHashKey(connectionString: string, env: Record<string, string | undefined>): string | null {
  if (env.EMAIL_HASH_KEY?.trim()) return emailHashKey(env);
  // Query parameters such as ?host= can send pg somewhere other than the URL's
  // host, so any query string fails closed.
  const url = new URL(connectionString);
  return LOCAL_HOSTS.has(url.hostname) && url.search === "" ? DEV_EMAIL_HASH_KEY : null;
}

/** The Sydney listing year now, from stored Term 1 dates when the table exists yet. */
async function currentYearForMigration(client: pg.Client, now: Date): Promise<number> {
  const starts = new Map<number, string>(Object.entries(DEFAULT_TERM1_STARTS).map(([y, d]) => [Number(y), d]));
  const exists = await client.query<{ t: string | null }>("SELECT to_regclass('school_years')::text AS t");
  if (exists.rows[0]?.t) {
    const { rows } = await client.query<{ year: number; d: string }>(
      "SELECT year, to_char(term1_start, 'YYYY-MM-DD') AS d FROM school_years",
    );
    for (const r of rows) starts.set(Number(r.year), r.d);
  }
  return listingYear(now, starts);
}

export async function migrate(
  connectionString: string,
  dir = MIGRATIONS_DIR,
  env: Record<string, string | undefined> = process.env,
  now: Date = new Date(),
): Promise<string[]> {
  const key = migrationEmailHashKey(connectionString, env);
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    // Migrations that hash stored emails read the key from this setting.
    // Always set it, even to "": a value inherited from the role, database or
    // connection options must never stand in for the deployment's key.
    await client.query("SELECT set_config('app.email_hash_key', $1, false)", [key ?? ""]);
    // Serialise concurrent runs (e.g. two preview deploys on one branch),
    // before touching any table.
    await client.query("SELECT pg_advisory_lock(727001)");
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          name text PRIMARY KEY,
          applied_at timestamptz NOT NULL DEFAULT now()
        )`);
      const files = (await readdir(dir)).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
      const { rows } = await client.query<{ name: string }>("SELECT name FROM schema_migrations");
      const done = new Set(rows.map((r) => r.name));
      const applied: string[] = [];
      for (const file of files) {
        if (done.has(file)) continue;
        const sql = await readFile(path.join(dir, file), "utf8");
        // Read by migrations that keep only the current year's rows.
        const year = await currentYearForMigration(client, now);
        await client.query("SELECT set_config('app.current_listing_year', $1, false)", [String(year)]);
        await client.query("BEGIN");
        try {
          await client.query(sql);
          await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK");
          throw new Error(`Migration ${file} failed: ${(error as Error).message}`, { cause: error });
        }
        applied.push(file);
      }
      return applied;
    } finally {
      await client.query("SELECT pg_advisory_unlock(727001)");
    }
  } finally {
    await client.end();
  }
}
