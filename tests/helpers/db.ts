import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, inject } from "vitest";
import { closeDb } from "@/lib/db/pool";
import { truncateAll } from "@/lib/seed";
import { databaseUrl } from "../global-setup";

export interface TestDb {
  pool: pg.Pool;
  url: string;
}

/**
 * Give this test file its own database cloned from the migrated template,
 * point DATABASE_URL (used by route handlers) at it, and empty every table
 * before each test.
 */
export function setupTestDb(options: { truncateBeforeEach?: boolean } = {}): TestDb {
  const handle = {} as TestDb;
  const server = inject("testServerUrl");
  const template = inject("templateDatabase");
  const name = `ssd_test_${randomBytes(6).toString("hex")}`;

  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: server });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name} TEMPLATE ${template}`);
    await admin.end();
    handle.url = databaseUrl(server, name);
    handle.pool = new pg.Pool({ connectionString: handle.url, max: 4 });
    process.env.DATABASE_URL = handle.url;
  });

  if (options.truncateBeforeEach !== false) {
    beforeEach(async () => {
      await truncateAll(handle.pool);
    });
  }

  afterAll(async () => {
    await closeDb();
    await handle.pool?.end();
    const admin = new pg.Client({ connectionString: server });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  });

  return handle;
}
