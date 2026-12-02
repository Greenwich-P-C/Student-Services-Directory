import { randomBytes } from "node:crypto";
import { copyFile, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { migrate, migrationEmailHashKey, MIGRATIONS_DIR } from "@/lib/db/migrate";
import { DEV_EMAIL_HASH_KEY, hashEmail } from "@/lib/email-hash";
import { databaseUrl } from "./global-setup";
import { NOW } from "./helpers/fixtures";

const HASH_MIGRATION = "0010_hash_parent_emails.sql";
const server = inject("testServerUrl");
const created: string[] = [];
let earlier: string | undefined;
/** Migrations up to and including the hash migration: later ones drop the tables it fills. */
let throughHash: string | undefined;

afterAll(async () => {
  if (earlier) await rm(earlier, { recursive: true, force: true });
  if (throughHash) await rm(throughHash, { recursive: true, force: true });
  const admin = new pg.Client({ connectionString: server });
  await admin.connect();
  for (const name of created) await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.end();
});

/** A database migrated to just before the hash migration. */
async function databaseBeforeHashing(): Promise<{ url: string; db: pg.Client }> {
  const name = `ssd_test_mig_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: server });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  created.push(name);
  const url = databaseUrl(server, name);
  if (!earlier) {
    earlier = await mkdtemp(path.join(os.tmpdir(), "ssd-mig-"));
    throughHash = await mkdtemp(path.join(os.tmpdir(), "ssd-mig-"));
    for (const file of await readdir(MIGRATIONS_DIR)) {
      if (/^\d{4}_.+\.sql$/.test(file) && file < HASH_MIGRATION) {
        await copyFile(path.join(MIGRATIONS_DIR, file), path.join(earlier, file));
      }
      if (/^\d{4}_.+\.sql$/.test(file) && file <= HASH_MIGRATION) {
        await copyFile(path.join(MIGRATIONS_DIR, file), path.join(throughHash, file));
      }
    }
  }
  await migrate(url, earlier, { EMAIL_HASH_KEY: DEV_EMAIL_HASH_KEY }, NOW);
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  return { url, db };
}

describe("hashing stored parent emails", () => {
  it("keeps this school year's list as the one list, hashes likes with the app's key, and drops old sign-ins", async () => {
    // Non-ASCII in both the key and an address, to pin pgcrypto to Node's HMAC.
    const env = { EMAIL_HASH_KEY: "clé-de-hachage-pour-les-courriels-ключ" };
    const { url, db } = await databaseBeforeHashing();
    try {
      const { rows } = await db.query<{ id: string }>(
        `WITH b AS (INSERT INTO businesses (email) VALUES ('owner@example.test') RETURNING id)
         INSERT INTO listings (business_id) SELECT id FROM b RETURNING id`,
      );
      const listingId = rows[0]!.id;
      await db.query(
        `INSERT INTO allowlist_emails (year, email) VALUES
           (2025, 'left@example.test'), (2025, 'pär@example.test'),
           (2026, 'pär@example.test'), (2026, 'p2@example.test'),
           (2027, 'early@example.test')`,
      );
      await db.query(
        "INSERT INTO likes (listing_id, email, created_at) VALUES ($1, 'pär@example.test', $2), ($1, 'left@example.test', $2)",
        [listingId, NOW],
      );
      await db.query(
        `INSERT INTO auth_sessions (token_hash, email, created_at, expires_at)
         VALUES ($1, 'pär@example.test', now(), now() + interval '1 day')`,
        [randomBytes(32)],
      );
      await db.query(
        `INSERT INTO auth_tokens (token_hash, email, created_at, expires_at)
         VALUES ($1, 'pär@example.test', now(), now() + interval '1 hour')`,
        [randomBytes(32)],
      );

      // 20 November 2026 in Sydney is in the 2026 listing year.
      expect(await migrate(url, throughHash!, env, NOW)).toContain(HASH_MIGRATION);

      const hex = (emails: string[]) => emails.map((e) => hashEmail(e, env).toString("hex")).sort();
      const list = await db.query<{ email_hash: Buffer }>("SELECT * FROM allowlist_emails");
      expect(list.rows.map((r) => r.email_hash.toString("hex")).sort()).toEqual(hex(["pär@example.test", "p2@example.test"]));
      const likes = await db.query<{ email_hash: Buffer; created_at: Date }>("SELECT email_hash, created_at FROM likes");
      expect(likes.rows.map((r) => r.email_hash.toString("hex")).sort()).toEqual(hex(["pär@example.test", "left@example.test"]));
      expect(likes.rows.every((r) => r.created_at.getTime() === NOW.getTime())).toBe(true);
      expect((await db.query("SELECT 1 FROM auth_sessions")).rows).toHaveLength(0);
      expect((await db.query("SELECT 1 FROM auth_tokens")).rows).toHaveLength(0);
      // Likes still cascade when their listing goes.
      await db.query("DELETE FROM listings WHERE id = $1", [listingId]);
      expect((await db.query("SELECT 1 FROM likes")).rows).toHaveLength(0);
      // Admin and business emails stay readable for notifications and checkout.
      expect((await db.query("SELECT email FROM businesses")).rows).toEqual([{ email: "owner@example.test" }]);
    } finally {
      await db.end();
    }
  });

  it("refuses to convert rows without a key, leaving them untouched", async () => {
    const { db } = await databaseBeforeHashing();
    try {
      await db.query("INSERT INTO allowlist_emails (year, email) VALUES (2026, 'p1@example.test')");
      const sql = await readFile(path.join(MIGRATIONS_DIR, HASH_MIGRATION), "utf8");
      await db.query("BEGIN");
      await expect(db.query(sql)).rejects.toThrow(/Set EMAIL_HASH_KEY/);
      await db.query("ROLLBACK");
      expect((await db.query("SELECT email FROM allowlist_emails")).rows).toEqual([{ email: "p1@example.test" }]);
    } finally {
      await db.end();
    }
  });

  it("ignores a key inherited from database settings when the runner has none", async () => {
    const { url, db } = await databaseBeforeHashing();
    try {
      await db.query("INSERT INTO allowlist_emails (year, email) VALUES (2026, 'p1@example.test')");
      const name = new URL(url).pathname.slice(1);
      await db.query(`ALTER DATABASE ${name} SET app.email_hash_key = 'a-stale-key-left-on-the-database-xxxxxxxx'`);
    } finally {
      await db.end();
    }
    // A query string rules out the development key, so the runner has no key.
    const withQuery = `${url}?application_name=ssd-migrate-test`;
    await expect(migrate(withQuery, throughHash!, {}, NOW)).rejects.toThrow(/Set EMAIL_HASH_KEY/);
    const check = new pg.Client({ connectionString: url });
    await check.connect();
    try {
      expect((await check.query("SELECT email FROM allowlist_emails")).rows).toEqual([{ email: "p1@example.test" }]);
    } finally {
      await check.end();
    }
  });

  it("waits behind an old-app query that reads likes and then the allowlist, without deadlocking", async () => {
    const { url, db: oldApp } = await databaseBeforeHashing();
    try {
      await oldApp.query("INSERT INTO allowlist_emails (year, email) VALUES (2026, 'p1@example.test')");
      // The old like-count query opens likes first, then allowlist_emails.
      await oldApp.query("BEGIN");
      await oldApp.query("SELECT count(*) FROM likes");
      const migration = migrate(url, throughHash!, { EMAIL_HASH_KEY: DEV_EMAIL_HASH_KEY }, NOW);
      const watcher = new pg.Client({ connectionString: url });
      await watcher.connect();
      try {
        // Wait until the migration is queued on a lock.
        for (let i = 0; i < 100; i++) {
          const { rows } = await watcher.query("SELECT 1 FROM pg_locks WHERE NOT granted AND locktype = 'relation'");
          if (rows.length) break;
          await new Promise((r) => setTimeout(r, 20));
        }
      } finally {
        await watcher.end();
      }
      // With the old lock order the migration would hold allowlist_emails here
      // and this read would deadlock.
      await expect(oldApp.query("SELECT count(*) FROM allowlist_emails")).resolves.toBeTruthy();
      await oldApp.query("COMMIT");
      await expect(migration).resolves.toContain(HASH_MIGRATION);
    } finally {
      await oldApp.end();
    }
  });

  it("uses the development key only for a database on this machine", () => {
    expect(migrationEmailHashKey("postgres://u@127.0.0.1:54329/x", {})).toBe(DEV_EMAIL_HASH_KEY);
    expect(migrationEmailHashKey("postgres://u@localhost/x", {})).toBe(DEV_EMAIL_HASH_KEY);
    expect(migrationEmailHashKey("postgres://u@ep-x.neon.tech/db", {})).toBeNull();
    // pg honours ?host=, so a local-looking URL with a query can't use the dev key.
    expect(migrationEmailHashKey("postgres://u@127.0.0.1:5432/x?host=ep-x.neon.tech", {})).toBeNull();
    expect(migrationEmailHashKey("postgres://u@localhost/x?sslmode=require", {})).toBeNull();
    const key = "k".repeat(40);
    expect(migrationEmailHashKey("postgres://u@ep-x.neon.tech/db", { EMAIL_HASH_KEY: key })).toBe(key);
    expect(() => migrationEmailHashKey("postgres://u@ep-x.neon.tech/db", { EMAIL_HASH_KEY: "short" })).toThrow(/32/);
  });
});
