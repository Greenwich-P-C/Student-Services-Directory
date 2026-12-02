import { mkdirSync } from "node:fs";
import path from "node:path";
import type { BrowserContext, Page, TestInfo } from "@playwright/test";
import pg from "pg";
import { sessionCookieName } from "../src/lib/auth/cookies";
import { createPhoneSession, createSession } from "../src/lib/auth/tokens";
import { hashPhone } from "../src/lib/phone";
import { E2E_DATABASE_URL, E2E_PHONES, PORT_DEFAULT, SCREENSHOT_DIR } from "./env";

let pool: pg.Pool | undefined;
export function db(): pg.Pool {
  pool ??= new pg.Pool({ connectionString: E2E_DATABASE_URL, max: 2 });
  return pool;
}

async function setSessionCookie(context: BrowserContext, secret: string): Promise<void> {
  // Playwright derives Secure from the scheme when given a URL. Chromium
  // accepts Secure cookies on loopback, so pass the host and path directly.
  await context.addCookies([{
    name: sessionCookieName({ NODE_ENV: "production" }),
    value: secret,
    domain: "127.0.0.1",
    path: "/",
    secure: true,
    httpOnly: true,
    sameSite: "Lax",
  }]);
}

/** Sign in as `email` by creating a session row and setting its cookie. */
export async function signInAs(context: BrowserContext, email: string): Promise<void> {
  const { secret } = await createSession(db(), email);
  await setSessionCookie(context, secret);
}

/** Sign in as a parent with WhatsApp number `phone` by creating a session row and setting its cookie. */
export async function signInAsParent(context: BrowserContext, phone: string): Promise<void> {
  // As if a code was issued now: it takes the next proof sequence value.
  const { rows } = await db().query<{ seq: string }>("SELECT nextval('whatsapp_proof_seq')::text AS seq");
  const { secret } = await createPhoneSession(db(), hashPhone(phone), new Date(), rows[0]!.seq);
  await setSessionCookie(context, secret);
}

/** This project's parent numbers. */
export function phones(testInfo: TestInfo): { parent: string; leaver: string } {
  return E2E_PHONES[who(testInfo)];
}

/** A per-project suffix, so specs that write data can run for both widths. */
export function who(testInfo: TestInfo): "phone" | "desktop" {
  return testInfo.project.name === "phone" ? "phone" : "desktop";
}

export async function listingIdByName(name: string): Promise<string> {
  const { rows } = await db().query<{ listing_id: string }>(
    "SELECT listing_id FROM listing_revisions WHERE name = $1 ORDER BY seq LIMIT 1",
    [name],
  );
  if (!rows[0]) throw new Error(`No listing named ${name}`);
  return rows[0].listing_id;
}

/** Save a captioned full-page screenshot to the git-ignored screenshot folder. */
export async function capture(
  page: Page,
  testInfo: TestInfo,
  name: string,
  caption: string,
  options: { fullPage?: boolean } = {},
): Promise<void> {
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const file = path.join(SCREENSHOT_DIR, `${who(testInfo)}-${name}.png`);
  await page.screenshot({ path: file, fullPage: options.fullPage ?? true });
  testInfo.annotations.push({ type: "screenshot", description: `${path.basename(file)}: ${caption}` });
  const captions = path.join(SCREENSHOT_DIR, "captions.tsv");
  const { appendFileSync } = await import("node:fs");
  appendFileSync(captions, `${path.basename(file)}\t${caption}\n`);
}

export const DEFAULT_BASE = `http://127.0.0.1:${PORT_DEFAULT}`;
