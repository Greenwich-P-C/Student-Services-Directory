import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { hashPhone } from "@/lib/phone";
import { filterListings } from "@/lib/listings/browse-params";
import { searchPublicListings, getPublicListing } from "@/lib/listings/public";
import { listOwnListings } from "@/lib/listings/editor";
import { FICTIONAL_MOBILES, SEED_PARENTS, seedMissingSynthetic, seedSynthetic } from "@/lib/seed";
import { setupTestDb } from "./helpers/db";
import { NOW } from "./helpers/fixtures";

const db = setupTestDb();

async function columns(table: string): Promise<string[]> {
  const { rows } = await db.pool.query(
    "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position",
    [table],
  );
  return rows.map((r) => r.column_name);
}

describe("schema", () => {
  it("has every table from #2", async () => {
    const { rows } = await db.pool.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name",
    );
    expect(rows.map((r) => r.table_name)).toEqual(
      expect.arrayContaining([
        "admins",
        "allowlist_phones",
        "auth_tokens",
        "businesses",
        "categories",
        "entitlements",
        "likes",
        "listing_revisions",
        "listings",
        "sessions",
        "whatsapp_sign_ins",
      ]),
    );
  });

  it("keeps entitlements as their own records with tier and year, and no paid flag on listings", async () => {
    expect(await columns("entitlements")).toEqual(
      expect.arrayContaining(["listing_id", "tier", "year", "payment_ref", "confirmed_by", "confirmed_at"]),
    );
    for (const table of ["listings", "listing_revisions"]) {
      expect((await columns(table)).filter((c) => /paid/.test(c))).toEqual([]);
    }
  });

  it("stores only a phone hash on the parent list, with no years", async () => {
    expect(await columns("allowlist_phones")).toEqual(["phone_hash"]);
    // The old email list stays, empty, only so the previous build can serve during cutover.
    expect((await db.pool.query("SELECT count(*)::int AS n FROM allowlist_emails")).rows[0].n).toBe(0);
  });

  it("has no plain email or phone column in parent-facing tables", async () => {
    for (const table of ["allowlist_phones", "likes", "auth_tokens", "auth_sessions", "whatsapp_sign_ins"]) {
      expect(await columns(table)).not.toContain("email");
      expect(await columns(table)).not.toContain("phone");
    }
  });

  it("has no column that could hold a WWCC number, child name, class or phone outside provider contacts", async () => {
    const { rows } = await db.pool.query(
      "SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public'",
    );
    const all = rows.map((r) => `${r.table_name}.${r.column_name}`);
    expect(all.filter((c) => /wwcc/.test(c))).toEqual(["listing_revisions.wwcc_condition_accepted"]);
    // Parent and admin phone numbers are kept only as 32-byte keyed hashes.
    const hashed = rows.filter((r) => r.column_name === "phone_hash");
    expect(hashed.map((r) => r.table_name).sort()).toEqual([
      "admins",
      "allowlist_phones",
      "auth_sessions",
      "likes",
      "whatsapp_sign_ins",
    ]);
    expect(hashed.every((r) => r.data_type === "bytea")).toBe(true);
    // admins.phone_set_seq and auth_sessions.phone_proof_seq are sequence values, not numbers.
    expect(all.filter((c) => /child|class|phone/.test(c) && !c.endsWith(".phone_hash")).sort()).toEqual([
      "admins.phone_set_seq",
      "auth_sessions.phone_proof_seq",
      "listing_revisions.contact_phone",
    ]);
    for (const column of ["phone_set_seq", "phone_proof_seq"]) {
      expect(rows.find((r) => r.column_name === column)?.data_type).toBe("bigint");
    }
  });

  it("enforces lowercase emails in the database too", async () => {
    await expect(db.pool.query("INSERT INTO admins (email) VALUES ('Mixed@Example.test')")).rejects.toThrow();
    // A text email can't be smuggled into the hash column.
    await expect(
      db.pool.query("INSERT INTO allowlist_phones (phone_hash) VALUES (convert_to('+61491570006', 'UTF8'))"),
    ).rejects.toThrow();
  });
});

describe("prototype seed", () => {
  it("exercises the acceptance cases", async () => {
    const { listings } = await seedSynthetic(db.pool, NOW);
    const all = await searchPublicListings(db.pool, {}, NOW);
    const visible = all.map((l) => l.name);
    expect(visible).not.toContain("Lane Cove Theatre Company"); // last year's entitlement only
    expect(visible).not.toContain("Norths Basketball"); // never approved
    expect(visible).not.toContain("Australian Girls Choir"); // approved, no entitlement
    expect(visible).toEqual(
      expect.arrayContaining([
        "Greenwich/Wollstonecraft Scout Group",
        "St Giles Friday Kids",
        "St Michael's Parish Lane Cove: Catholic Scripture (SRE)",
        "State Soccer Holiday Camps",
        "Junior Basketball Academy (The Y)",
      ]),
    ); // not-for-profits + both January holiday camps
    expect(visible.some((n) => /primary ethics/i.test(n))).toBe(false); // owner: do not list

    // Both newly added January 2027 holiday camps appear under the holidays filter for 2026.
    const holidayNames = (
      await searchPublicListings(db.pool, { period: "holidays" }, new Date("2026-11-25T00:00:00.000Z"))
    ).map((l) => l.name);
    expect(holidayNames).toEqual(
      expect.arrayContaining([
        "Australian Sports Camps (ASC)",
        "Galuwa Recreation Centre",
        "Junior Basketball Academy (The Y)",
        "State Soccer Holiday Camps",
      ]),
    );

    const yearThreeHolidays = { yearLevel: 3, period: "holidays" } as const;
    expect((await searchPublicListings(db.pool, yearThreeHolidays, NOW)).map((l) => l.name)).toContain(
      "Galuwa Recreation Centre",
    );
    expect(filterListings(all, yearThreeHolidays).map((l) => l.name)).toContain("Galuwa Recreation Centre");

    // Featured only for a paid Premium; the fee-waived Premium is listed, not Featured.
    expect(all.filter((l) => l.featured).map((l) => [l.name, l.labels.featured])).toEqual([
      ["Kids! Multi-Sport Academy", "Featured"],
    ]);
    expect(all.find((l) => l.name === "Bricks 4 Kidz")).toMatchObject({ featured: false, labels: { featured: null } });

    // No seed listing offers a Thursday walking bus: Kids! runs its bus on
    // Tuesday and the Scouts meet on Thursday with no bus. The rule itself is
    // covered by the browse fixtures.
    const thursdayBus = (await searchPublicListings(db.pool, { weekday: 4, transport: "walking_bus" }, NOW)).map((l) => l.name);
    expect(thursdayBus).toEqual([]);
    expect(all.some((l) => l.byAppointment)).toBe(false);

    // Pending Standard -> Premium edit leaves Standard live.
    const galuwa = (await getPublicListing(db.pool, listings["Galuwa Recreation Centre"]!, NOW))!;
    expect(galuwa.featured).toBe(false);
    const galuwaOwn = await listOwnListings(db.pool, "galuwa@owners.example.test");
    expect(galuwaOwn[0]!.live?.tier).toBe("standard");
    expect(galuwaOwn[0]!.pending?.tier).toBe("premium");

    const kids = (await getPublicListing(db.pool, listings["Kids! Multi-Sport Academy"]!, NOW))!;
    expect(kids.likeCount).toBe(3); // parent6 has dropped off the list

    // Filters only match what a flyer actually states: no year levels on the
    // keyboard flyer, no term/holidays on the Scout flyer.
    expect((await searchPublicListings(db.pool, { yearLevel: 0 }, NOW)).map((l) => l.name)).not.toContain(
      "Keyboard Lessons (learnmusicatschool.com.au)",
    );
    expect(
      (await searchPublicListings(db.pool, { weekday: 4, period: "term" }, NOW)).map((l) => l.name),
    ).not.toContain("Greenwich/Wollstonecraft Scout Group");
    expect(all.find((l) => l.name.startsWith("Keyboard Lessons"))?.labels.years).toBe("Year levels not stated");
  });

  it("refreshes only the unchanged published prototype details", async () => {
    const { listings } = await seedSynthetic(db.pool, NOW);
    const galuwaId = listings["Galuwa Recreation Centre"]!;
    const academyId = listings["Junior Basketball Academy (The Y)"]!;
    const sportsCampsId = listings["Australian Sports Camps (ASC)"]!;
    const oldCopy = "Multi-sport school holiday camps (tennis, pickleball, soccer and basketball) at one Lane Cove centre. Half day $70, full day $90, full week $330, after care $16. Camps run in December 2026 and January–February 2027.";
    await db.pool.query("UPDATE listing_revisions SET description = $2 WHERE listing_id = $1", [galuwaId, oldCopy]);
    await db.pool.query("UPDATE listing_revisions SET description = 'A newer description.' WHERE listing_id = $1", [sportsCampsId]);
    await db.pool.query(
      "UPDATE sessions SET location = 'North Sydney Boys High School' WHERE revision_id = (SELECT live_revision_id FROM listings WHERE id = $1)",
      [academyId],
    );

    const migration = await readFile(new URL("../db/migrations/0016_launch_listing_details.sql", import.meta.url), "utf8");
    await db.pool.query(migration);

    const [galuwa] = await listOwnListings(db.pool, "galuwa@owners.example.test");
    expect(galuwa?.live?.description).toContain("$90 for one full day");
    expect(galuwa?.pending?.description).toBe(oldCopy);
    expect((await getPublicListing(db.pool, sportsCampsId, NOW))?.description).toBe("A newer description.");
    expect((await getPublicListing(db.pool, academyId, NOW))?.sessions[0]?.location).toContain("127 Falcon Street");
  });

  it("leaves the ABN blank for newsletter listings and attaches their sample artwork", async () => {
    await seedSynthetic(db.pool, NOW);
    const all = await searchPublicListings(db.pool, {}, NOW);
    for (const listing of all) {
      expect(listing.abn).toBeNull();
      expect(listing.labels.abn).toBeNull();
      const artwork = listing.sampleArtwork;
      expect(artwork).toMatchObject({
        banner: expect.any(String),
        mark: expect.any(String),
        colour: expect.any(String),
        logo: expect.stringMatching(/\.webp$/),
        logoBg: expect.stringMatching(/^#[0-9a-f]{6}$/i),
      });
      const { banner, tile } = artwork!;
      expect(await sharp(`public/listing-artwork/${banner}.webp`).metadata()).toMatchObject({
        format: "webp", width: 960, height: 300,
      });
      if (tile) {
        expect(await sharp(`public/listing-artwork/tiles/${banner}.webp`).metadata()).toMatchObject({
          format: "webp", width: 800, height: 600,
        });
      }
    }
  });

  it("keeps family data synthetic and leaves out named individuals' contact details", async () => {
    await seedSynthetic(db.pool, NOW);
    const { rows } = await db.pool.query(`
      SELECT email FROM admins UNION ALL SELECT email FROM businesses`);
    // Sign-in accounts and family data never use a real address.
    for (const { email } of rows) expect(email).toMatch(/@([a-z0-9-]+\.)*example\.test$/);
    // Parent numbers are ACMA's fictional mobiles, so no real phone can sign in.
    const fictional = new Set<string>(FICTIONAL_MOBILES);
    expect([...SEED_PARENTS.current, ...SEED_PARENTS.removed].every((p) => fictional.has(p))).toBe(true);
    // Parent rows hold only hashes, and every one is a seeded synthetic parent.
    const parentHashes = new Set(
      [...SEED_PARENTS.current, ...SEED_PARENTS.removed].map((p) => hashPhone(p).toString("hex")),
    );
    const { rows: hashed } = await db.pool.query(
      "SELECT phone_hash FROM allowlist_phones UNION ALL SELECT phone_hash FROM likes",
    );
    expect(hashed.length).toBeGreaterThan(0);
    for (const { phone_hash } of hashed) expect(parentHashes.has(phone_hash.toString("hex"))).toBe(true);

    // The Scout volunteer's personal email and mobile are not used.
    const { rows: contacts } = await db.pool.query(
      "SELECT contact_email, contact_phone FROM listing_revisions WHERE name LIKE 'Greenwich/Wollstonecraft Scout%'",
    );
    expect(contacts).toEqual([{ contact_email: null, contact_phone: null }]);
    // No personal mailbox domains (business addresses only).
    const { rows: emails } = await db.pool.query(
      "SELECT contact_email FROM listing_revisions WHERE contact_email IS NOT NULL",
    );
    for (const { contact_email } of emails) expect(contact_email).not.toMatch(/@(gmail|outlook|hotmail|yahoo|nsw\.scouts)\./i);
  });

  it("idempotently adds missing camps to an already-seeded database without touching existing listings", async () => {
    const initial = await seedSynthetic(db.pool, NOW);
    const kidsId = initial.listings["Kids! Multi-Sport Academy"]!;
    const soccerId = initial.listings["State Soccer Holiday Camps"]!;
    const jbaId = initial.listings["Junior Basketball Academy (The Y)"]!;

    // Simulate an already-seeded prototype database predating the two new camps.
    await db.pool.query("DELETE FROM listings WHERE id = ANY($1::uuid[])", [[soccerId, jbaId]]);
    const beforeNames = (await searchPublicListings(db.pool, { period: "holidays" }, NOW)).map((l) => l.name);
    expect(beforeNames).not.toContain("State Soccer Holiday Camps");
    expect(beforeNames).not.toContain("Junior Basketball Academy (The Y)");

    // First additive pass inserts only the two missing camps and preserves existing records.
    const first = await seedMissingSynthetic(db.pool, NOW);
    expect(Object.keys(first.added).sort()).toEqual([
      "Junior Basketball Academy (The Y)",
      "State Soccer Holiday Camps",
    ]);
    expect(first.existing).toContain("Kids! Multi-Sport Academy");

    const afterNames = (await searchPublicListings(db.pool, { period: "holidays" }, NOW)).map((l) => l.name);
    expect(afterNames).toEqual(
      expect.arrayContaining(["State Soccer Holiday Camps", "Junior Basketball Academy (The Y)"]),
    );
    const kidsAfter = await getPublicListing(db.pool, kidsId, NOW);
    expect(kidsAfter?.likeCount).toBe(3);

    // Second additive pass is a no-op.
    const second = await seedMissingSynthetic(db.pool, NOW);
    expect(Object.keys(second.added)).toEqual([]);
  });
});
