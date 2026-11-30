import { beforeEach, describe, expect, it } from "vitest";
import type { EmailPayload, EmailTransport } from "@/lib/auth/senders";
import {
  DAILY_NOTIFICATION_CAP,
  MONTHLY_NOTIFICATION_CAP,
  notifyAdminsOfSubmission,
  notifyBusinessOfDecision,
  reserveNotificationQuota,
} from "@/lib/email/notifications";
import { createListing } from "@/lib/listings/editor";
import { setupTestDb } from "./helpers/db";
import { ADMIN, listingInput, makeAdmin, makeCategory, NOW } from "./helpers/fixtures";

const db = setupTestDb();
const OWNER = "owner@example.test";

function memoryTransport(): { transport: EmailTransport; sent: EmailPayload[] } {
  const sent: EmailPayload[] = [];
  return {
    sent,
    transport: {
      name: "memory",
      async sendEmail(payload) {
        sent.push(payload);
        return {};
      },
    },
  };
}

describe("Slice 4: email notifications, 1-hour cooldown & UTC quota caps", () => {
  let sport: number;

  beforeEach(async () => {
    await makeAdmin(db.pool, ADMIN);
    sport = await makeCategory(db.pool);
  });

  it("emails all admins on new submission, enforces 1-hour cooldown on repeated edits, and emails business on decision", async () => {
    await makeAdmin(db.pool, "admin2@example.test");
    const { listingId } = await createListing(db.pool, OWNER, listingInput(sport, { name: "Tennis Stars" }), NOW);
    const { transport, sent } = memoryTransport();

    const first = await notifyAdminsOfSubmission(
      db.pool,
      { listingId, listingName: "Tennis Stars", businessEmail: OWNER, kind: "new", baseUrl: "https://dir.test" },
      { now: NOW, transport },
    );
    expect(first).toEqual({ sent: 2, failed: 0 });
    expect(sent.map((m) => m.to).sort()).toEqual(["admin2@example.test", ADMIN]);
    expect(sent[0]!.text).toContain("https://dir.test/admin");

    // Edit 10 minutes later -> suppressed by 1-hour cooldown
    const tooSoon = await notifyAdminsOfSubmission(
      db.pool,
      { listingId, listingName: "Tennis Stars", businessEmail: OWNER, kind: "edit", baseUrl: "https://dir.test" },
      { now: new Date(NOW.getTime() + 10 * 60 * 1000), transport },
    );
    expect(tooSoon.skipped).toBe("cooldown");
    expect(sent).toHaveLength(2);

    // Edit 61 minutes later -> allowed
    const afterCooldown = await notifyAdminsOfSubmission(
      db.pool,
      { listingId, listingName: "Tennis Stars", businessEmail: OWNER, kind: "edit", baseUrl: "https://dir.test" },
      { now: new Date(NOW.getTime() + 61 * 60 * 1000), transport },
    );
    expect(afterCooldown).toEqual({ sent: 2, failed: 0 });
    expect(sent).toHaveLength(4);

    // Business decision email (rejected with note)
    const rej = await notifyBusinessOfDecision(
      db.pool,
      {
        listingId,
        listingName: "Tennis Stars",
        businessEmail: OWNER,
        decision: "rejected",
        note: "Please add your ABN",
        baseUrl: "https://dir.test",
      },
      { now: NOW, transport },
    );
    expect(rej).toEqual({ sent: 1, failed: 0 });
    expect(sent[4]!.to).toBe(OWNER);
    expect(sent[4]!.text).toContain("Please add your ABN");
  });

  it("enforces atomic 35/UTC-day cap under concurrent reservations across distinct listings", async () => {
    const june15 = new Date("2026-06-15T02:00:00Z");
    const results = await Promise.all(
      Array.from({ length: 50 }, () => reserveNotificationQuota(db.pool, 1, june15)),
    );
    const granted = results.filter(Boolean).length;
    expect(granted).toBe(DAILY_NOTIFICATION_CAP);

    const { rows } = await db.pool.query<{ recipients_used: number }>(
      "SELECT recipients_used FROM notification_quota WHERE utc_day = $1::date",
      ["2026-06-15"],
    );
    expect(rows[0]?.recipients_used).toBe(DAILY_NOTIFICATION_CAP);

    // Next UTC day resets daily cap
    const nextDay = new Date("2026-06-16T00:00:01Z");
    expect(await reserveNotificationQuota(db.pool, 1, nextDay)).toBe(true);
  });

  it("enforces the 1,000/UTC-month cap across days in the same UTC month", async () => {
    const june15 = new Date("2026-06-15T02:00:00Z");
    // Seed 995 recipients used across earlier days of June 2026
    await db.pool.query(
      `INSERT INTO notification_quota (utc_day, recipients_used)
       VALUES ('2026-06-01', 500), ('2026-06-02', 495)`,
    );
    expect(await reserveNotificationQuota(db.pool, 5, june15)).toBe(true);
    // 1,000 reached for June 2026 -> even 1 more on a fresh day in June is refused
    expect(await reserveNotificationQuota(db.pool, 1, new Date("2026-06-20T02:00:00Z"))).toBe(false);
    // July 2026 resets monthly cap
    expect(await reserveNotificationQuota(db.pool, 1, new Date("2026-07-01T00:00:01Z"))).toBe(true);
    expect(MONTHLY_NOTIFICATION_CAP).toBe(1000);
  });

  it("never throws when the email transport fails", async () => {
    const { listingId } = await createListing(db.pool, OWNER, listingInput(sport, { name: "Resilient" }), NOW);
    const brokenTransport: EmailTransport = {
      name: "broken",
      async sendEmail() {
        throw new Error("Resend 500");
      },
    };
    const outcome = await notifyBusinessOfDecision(
      db.pool,
      { listingId, listingName: "Resilient", businessEmail: OWNER, decision: "approved" },
      { now: NOW, transport: brokenTransport },
    );
    expect(outcome.failed).toBe(1);
  });
});
