import { migrate, migrationUrl } from "../src/lib/db/migrate";

let url: string;
try {
  url = migrationUrl();
} catch (error) {
  console.error(`${(error as Error).message} For local development run \`npm run db:local\` first.`);
  process.exit(1);
}

const applied = await migrate(url);
console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Database is up to date.");
