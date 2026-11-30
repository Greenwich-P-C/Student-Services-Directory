/**
 * Builds one migrated template database per test run. Each test file then
 * clones it (CREATE DATABASE ... TEMPLATE), so files run in parallel against
 * real, isolated Postgres databases.
 *
 * TEST_DATABASE_URL points at a server where we may create databases
 * (`npm run db:local` prints one). It defaults to the local dev cluster.
 */
import pg from "pg";
import type { TestProject } from "vitest/node";
import { migrate } from "../src/lib/db/migrate";

export const DEFAULT_TEST_DATABASE_URL = "postgres://postgres@127.0.0.1:54329/postgres";

declare module "vitest" {
  export interface ProvidedContext {
    testServerUrl: string;
    templateDatabase: string;
  }
}

export function databaseUrl(serverUrl: string, database: string): string {
  const url = new URL(serverUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

export default async function setup(project: TestProject) {
  const serverUrl = process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL;
  const template = `ssd_test_tpl_${process.pid}`;
  const admin = new pg.Client({ connectionString: serverUrl });
  try {
    await admin.connect();
  } catch (error) {
    throw new Error(
      `Tests need Postgres at ${serverUrl}. Run \`npm run db:local\` or set TEST_DATABASE_URL.`,
      { cause: error },
    );
  }
  await admin.query(`DROP DATABASE IF EXISTS ${template}`);
  await admin.query(`CREATE DATABASE ${template}`);
  await migrate(databaseUrl(serverUrl, template));
  project.provide("testServerUrl", serverUrl);
  project.provide("templateDatabase", template);

  return async () => {
    await admin.query(`DROP DATABASE IF EXISTS ${template} WITH (FORCE)`);
    await admin.end();
  };
}
