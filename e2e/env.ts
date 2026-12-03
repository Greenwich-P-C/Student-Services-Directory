/** Shared settings for the end-to-end run (read by prepare, config and specs). */
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");

export const E2E_STATE_DIR = process.env.E2E_STATE_DIR ?? path.join(root, ".task", "e2e");
export const SCREENSHOT_DIR = process.env.E2E_SCREENSHOT_DIR ?? path.join(root, ".task", "screenshots");

const server = process.env.TEST_DATABASE_URL ?? "postgres://postgres@127.0.0.1:54329/postgres";
const dbUrl = new URL(server);
dbUrl.pathname = "/ssd_e2e";
export const E2E_SERVER_URL = server;
export const E2E_DATABASE_URL = dbUrl.toString();

export const PORT_DEFAULT = Number(process.env.E2E_PORT ?? 3517);

/**
 * Parent WhatsApp numbers for the run, one set per Playwright project. All are
 * mobiles ACMA reserves for fiction (see FICTIONAL_MOBILES in src/lib/seed.ts).
 */
export const E2E_PHONES = {
  phone: { parent: "+61491571266", leaver: "+61491571491" },
  desktop: { parent: "+61491571804", leaver: "+61491572549" },
  /** Background likes, so counts are not all zero. */
  fans: ["+61491572665", "+61491572983"],
  /** Never on the list. */
  visitor: "+61491573770",
  /** A P&C admin's WhatsApp number, not a parent. Used by the desktop project only. */
  admin: "+61491573087",
} as const;

/** 11:00 on Friday 20 November 2026, Sydney time (AEDT). */
export const NOW = "2026-11-20T00:00:00.000Z";
/** Just before & at Term 1 2027 rollover (2027-02-03 00:00 AEDT). */
export const BEFORE_MIDNIGHT = "2027-02-02T12:59:59.000Z";
export const AFTER_MIDNIGHT = "2027-02-02T13:00:00.000Z";
