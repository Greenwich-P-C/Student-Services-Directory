/**
 * Prepare the end-to-end run: a fresh database with deterministic synthetic
 * fixtures. Run by `npm run e2e` before Playwright starts the server.
 */
import pg from "pg";
import { approveRevision } from "../src/lib/admin/approvals";
import { migrate } from "../src/lib/db/migrate";
import { hashEmail } from "../src/lib/email-hash";
import { createListing, submitRevision, type ListingRecord, type SessionRecord } from "../src/lib/listings/editor";
import { UNSTATED_SAMPLE_VENUE } from "../src/lib/listings/session-location";
import { E2E_DATABASE_URL, E2E_SERVER_URL, NOW } from "./env";

const now = new Date(NOW);
const ADMIN = "admin@example.test";

async function main() {
  const admin = new pg.Client({ connectionString: E2E_SERVER_URL });
  await admin.connect();
  await admin.query("DROP DATABASE IF EXISTS ssd_e2e WITH (FORCE)");
  await admin.query("CREATE DATABASE ssd_e2e");
  await admin.end();
  await migrate(E2E_DATABASE_URL);

  const db = new pg.Pool({ connectionString: E2E_DATABASE_URL, max: 2 });
  await db.query("INSERT INTO admins (email, added_by) VALUES ($1, 'e2e')", [ADMIN]);
  const cat = new Map<string, number>();
  for (const name of ["Music", "Sport", "Tutoring"]) {
    const { rows } = await db.query<{ id: number }>("INSERT INTO categories (name) VALUES ($1) RETURNING id", [name]);
    cat.set(name, rows[0]!.id);
  }

  const session = (s: Partial<SessionRecord>): SessionRecord => ({
    weekday: 4,
    startTime: "15:30",
    endTime: "16:30",
    location: "Test venue",
    period: "term",
    transport: "none",
    transportNotes: null,
    ...s,
  });
  const listing = (category: string, name: string, s: Partial<ListingRecord> = {}): ListingRecord => ({
    name,
    categoryId: cat.get(category)!,
    description: `${name}: an invented provider for end-to-end tests.`,
    area: "Testville",
    contactEmail: null,
    contactPhone: null,
    website: null,
    logoId: null,
    abn: "01234567890",
    notForProfit: false,
    tier: "standard",
    yearMin: 0,
    yearMax: 6,
    wwccConditionAccepted: true,
    byAppointment: false,
    sessions: [session({})],
    ...s,
  });

  let n = 0;
  async function add(
    owner: string,
    input: ListingRecord,
    opts: { approve?: boolean; entitlement?: { tier: "standard" | "premium"; basis: "paid" | "waiver" } | null } = {},
  ) {
    const { listingId, revisionId } = await createListing(db, owner, input, now);
    if (opts.approve !== false) await approveRevision(db, ADMIN, revisionId, now, { freeMode: false });
    const ent = opts.entitlement === undefined ? { tier: input.tier, basis: "paid" as const } : opts.entitlement;
    if (ent) {
      await db.query(
        `INSERT INTO entitlements (listing_id, tier, year, basis, payment_ref, confirmed_by, confirmed_at)
         VALUES ($1, $2, 2026, $3, $4, $5, $6)`,
        [listingId, ent.tier, ent.basis, ent.basis === "paid" ? `cs_test_e2e_${++n}` : null, ADMIN, now],
      );
    }
    return listingId;
  }

  await add("owner-a@example.test", listing("Sport", "Thursday Bus Club", {
    website: "https://provider.example.test/booking?source=directory",
    sessions: [session({ transport: "walking_bus" })],
  }));
  await add(
    "owner-a@example.test",
    listing("Sport", "Split Days Club", {
      sessions: [session({ transport: "none" }), session({ weekday: 1, transport: "walking_bus" })],
    }),
  );
  await add(
    "owner-b@example.test",
    listing("Tutoring", "Appointment Bus Tutor", {
      byAppointment: true,
      sessions: [session({ weekday: null, startTime: null, endTime: null, period: "both", transport: "walking_bus" })],
    }),
  );
  await add(
    "owner-b@example.test",
    listing("Tutoring", "Appointment Plain Tutor", {
      byAppointment: true,
      sessions: [session({ weekday: null, startTime: null, endTime: null, period: "both" })],
    }),
  );
  await add("owner-c@example.test", listing("Sport", "Premium Paid Swim", {
    tier: "premium",
    sessions: [session({ weekday: 2, location: "12 Example Street, Testville NSW 2000" })],
  }));
  await add(
    "owner-c@example.test",
    listing("Music", "Waived Premium Strings", { tier: "premium", sessions: [session({ weekday: 3 })] }),
    { entitlement: { tier: "premium", basis: "waiver" } },
  );
  const upgrade = await add("owner-upgrade@example.test", listing("Music", "Upgrade Pending Piano", { sessions: [session({ weekday: 5 })] }));
  await submitRevision(
    db,
    "owner-upgrade@example.test",
    upgrade,
    listing("Music", "Upgrade Pending Piano", { tier: "premium", description: "Premium upgrade waiting.", sessions: [session({ weekday: 5 })] }),
    now,
  );
  // A long unbreakable token, like the real "Keyboard Lessons (learnmusicatschool.com.au)".
  await add(
    "owner-e@example.test",
    listing("Music", "Keyboard Studio (averyverylongwebaddressexample.example.org)", {
      abn: null,
      yearMin: null,
      yearMax: null,
      sessions: [
        session({ weekday: 2, period: null }),
        session({ weekday: null, startTime: null, endTime: null, period: null, location: UNSTATED_SAMPLE_VENUE }),
      ],
    }),
  );
  await add("owner-d@example.test", listing("Music", "Unpaid Approved Choir"), { entitlement: null });
  await add("owner-d@example.test", listing("Sport", "Unapproved Hockey"), { approve: false });
  await add("owner-e@example.test", listing("Sport", "Likeable Netball", { sessions: [session({ weekday: 6, startTime: "08:00", endTime: "09:00" })] }));

  // Parents: one set per Playwright project so specs can run for both widths.
  const parents = ["phone", "desktop"].flatMap((p) => [
    `parent-${p}@example.test`,
    `leaver-${p}@example.test`,
    `sso-parent-${p}@example.test`,
  ]);
  await db.query("INSERT INTO allowlist_emails (email_hash) SELECT unnest($1::bytea[])", [
    parents.map((e) => hashEmail(e)),
  ]);
  // Background likes from listed parents, so counts are not all zero.
  const fans = ["fan1@example.test", "fan2@example.test"].map((e) => hashEmail(e));
  await db.query("INSERT INTO allowlist_emails (email_hash) SELECT unnest($1::bytea[])", [fans]);
  await db.query(
    `INSERT INTO likes (listing_id, email_hash, created_at)
     SELECT l.id, f.email_hash, $1 FROM listings l JOIN listing_revisions r ON r.id = l.live_revision_id,
       unnest($2::bytea[]) AS f(email_hash)
      WHERE r.name = 'Thursday Bus Club'`,
    [now, fans],
  );
  await db.end();
  console.log(`E2E database ready at ${E2E_DATABASE_URL}`);
}

await main();
