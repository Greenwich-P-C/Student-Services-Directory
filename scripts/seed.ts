/**
 * Load the prototype data set (see src/lib/seed.ts). Refuses to touch a database that already has data
 * unless --reset or --add-missing is passed, and never resets a production deployment.
 *
 *   npm run db:seed
 *   npm run db:seed -- --reset
 *   npm run db:seed:missing
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { searchPublicListings } from "../src/lib/listings/public";
import { seedMissingSynthetic, seedSynthetic, truncateAll } from "../src/lib/seed";

function argValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set. For local development run `npm run db:local` first.");
  process.exit(1);
}
const reset = process.argv.includes("--reset");
const addMissing = process.argv.includes("--add-missing");
if (reset && addMissing) {
  console.error("Pass either --reset or --add-missing, not both.");
  process.exit(1);
}
if (reset && (process.env.VERCEL_ENV === "production" || process.env.NODE_ENV === "production")) {
  console.error("Refusing to reset a production database.");
  process.exit(1);
}
const nowArg = argValue("--now");
const now = nowArg ? new Date(nowArg) : new Date();
if (Number.isNaN(now.getTime())) {
  console.error(`Invalid --now timestamp: ${nowArg}`);
  process.exit(1);
}
const fixtureOut = argValue("--write-fixture");

const db = new pg.Pool({ connectionString: url, max: 2 });
try {
  if (addMissing) {
    const result = await seedMissingSynthetic(db, now);
    const visible = await searchPublicListings(db, {}, now);
    const addedNames = Object.keys(result.added);
    console.log(
      `Additive seed for ${result.year}: added ${addedNames.length} (${addedNames.join(", ") || "none"}), kept ${result.existing.length} existing. Publicly visible now: ${visible.length}.`,
    );
  } else {
    const { rows } = await db.query<{ n: number }>(
      "SELECT (SELECT count(*) FROM listings) + (SELECT count(*) FROM categories) AS n",
    );
    if (Number(rows[0]?.n) > 0) {
      if (!reset) {
        console.error(
          "The database already has data. Pass --add-missing for a safe additive update or --reset to replace it locally.",
        );
        process.exit(1);
      }
      await truncateAll(db);
    }
    const summary = await seedSynthetic(db, now);
    if (fixtureOut) {
      mkdirSync(path.dirname(fixtureOut), { recursive: true });
      writeFileSync(fixtureOut, JSON.stringify({ now: now.toISOString(), ...summary }, null, 2));
    }
    console.log(`Seeded ${Object.keys(summary.listings).length} prototype listings for ${summary.year}.`);
  }
} finally {
  await db.end();
}
