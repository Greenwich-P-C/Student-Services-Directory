import { lstat, readdir, writeFile } from "node:fs/promises";
import { closeDb, getDb } from "../src/lib/db/pool";

const fixedPaths = [
  "public/directory-share-v4.png",
  "public/pc-email-logo.png",
  "public/pc-logo-96.webp",
  "public/pc-logo.webp",
  "src/app/apple-icon.png",
  "src/app/favicon.ico",
  "src/app/icon.svg",
];
const artworkDirectories = [
  "public/listing-artwork",
  "public/listing-artwork/md",
  "public/listing-artwork/sm",
  "public/listing-artwork/tiles",
  "public/listing-logos",
];

async function artworkPaths(): Promise<string[]> {
  const groups = await Promise.all(artworkDirectories.map(async (directory) => {
    const entries = await readdir(directory, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && /^[a-z0-9-]+\.webp$/.test(entry.name))
      .map((entry) => `${directory}/${entry.name}`);
  }));
  return [...fixedPaths, ...groups.flat()];
}

try {
  // Write only to paths already present in the checkout. Database rows supply
  // the bytes, so a row cannot select an arbitrary destination on disk.
  const paths = await artworkPaths();
  const { rows } = await getDb().query<{ path: string; bytes: Buffer }>(
    "SELECT path, bytes FROM site_artwork WHERE path = ANY($1::text[])",
    [paths],
  );
  const artwork = new Map(rows.map(({ path, bytes }) => [path, bytes]));
  const missing = paths.filter((path) => !artwork.get(path)?.length);
  if (missing.length) throw new Error(`Missing site artwork: ${missing.join(", ")}`);
  if (paths.some((path) => !Buffer.isBuffer(artwork.get(path)))) {
    throw new Error("Site artwork values must be binary.");
  }

  const stats = await Promise.all(paths.map((path) => lstat(path)));
  if (stats.some((stat) => !stat.isFile())) throw new Error("Site artwork destinations must be regular files.");

  for (const path of paths) await writeFile(path, artwork.get(path)!);
  console.log(`Applied ${paths.length} site artwork files.`);
} finally {
  await closeDb();
}
