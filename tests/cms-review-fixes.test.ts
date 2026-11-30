import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { PATCH as adminPatchRoute } from "@/app/api/admin/listings/[id]/route";
import { POST as approveRoute } from "@/app/api/admin/revisions/[id]/approve/route";
import { POST as rejectRoute } from "@/app/api/admin/revisions/[id]/reject/route";
import { GET as cronSchoolYearsRoute } from "@/app/api/cron/school-years/route";
import { approveRevision, listPendingRevisions, rejectRevision } from "@/lib/admin/approvals";
import { deleteCategory } from "@/lib/admin/categories";
import {
  adminEditLiveListing,
  adminSaveAndApprovePending,
  adminUpdatePendingRevision,
  parseAdminListingInput,
} from "@/lib/admin/editor";
import { recordEntitlement } from "@/lib/admin/entitlements";
import type { EmailPayload, EmailTransport } from "@/lib/auth/senders";
import {
  DAILY_NOTIFICATION_CAP,
  notifyAdminsOfSubmission,
  notifyBusinessOfDecision,
} from "@/lib/email/notifications";
import { createListing, deleteOwnListing, getOwnListing, submitRevision } from "@/lib/listings/editor";
import { MAX_ORPHAN_MEDIA_PER_BUSINESS, uploadMedia } from "@/lib/listings/media";
import { getPublicListing } from "@/lib/listings/public";
import {
  parseNswDoeTerm1Start,
  setSchoolYearStartAdmin,
  syncSchoolYearFromNswDoe,
} from "@/lib/time/school-years";
import { setupTestDb } from "./helpers/db";
import {
  ADMIN,
  cookieFor,
  listingInput,
  makeAdmin,
  makeCategory,
  makeVisibleListing,
  NOW,
  params,
} from "./helpers/fixtures";

const db = setupTestDb();
const OWNER = "owner@example.test";

describe("Code review regression tests (Sol findings #1-#8)", () => {
  let sport: number;

  beforeEach(async () => {
    await makeAdmin(db.pool, ADMIN);
    sport = await makeCategory(db.pool);
  });

  it("#1: rejects stale expectedPendingRevisionId, stale expectedLiveRevisionId, and malformed approval JSON", async () => {
    const id = await makeVisibleListing(db.pool, sport, { name: "Guard Co" }, { owner: OWNER });
    const { revisionId: revA } = await submitRevision(db.pool, OWNER, id, listingInput(sport, { name: "Sub A" }), NOW);
    // Business replaces A with B while admin has A open
    await submitRevision(db.pool, OWNER, id, listingInput(sport, { name: "Sub B" }), NOW);

    await expect(
      adminUpdatePendingRevision(db.pool, id, parseAdminListingInput(listingInput(sport, { name: "Admin Edit" })), {
        expectedPendingRevisionId: revA,
      }),
    ).rejects.toMatchObject({ code: "conflict" });

    await expect(
      adminSaveAndApprovePending(
        db.pool,
        ADMIN,
        id,
        parseAdminListingInput(listingInput(sport, { name: "Admin Edit" })),
        { expectedPendingRevisionId: revA },
        NOW,
      ),
    ).rejects.toMatchObject({ code: "conflict" });

    // Stale live revision on direct live edit
    await expect(
      adminEditLiveListing(
        db.pool,
        ADMIN,
        id,
        parseAdminListingInput(listingInput(sport, { name: "Stale Live" })),
        { expectedLiveRevisionId: "00000000-0000-4000-8000-000000000001" },
        NOW,
      ),
    ).rejects.toMatchObject({ code: "conflict" });

    // Malformed approval JSON -> 400
    const adminCookie = await cookieFor(db.pool, ADMIN);
    const badRes = await approveRoute(
      new Request(`http://example.test/api/admin/revisions/${revA}/approve`, {
        method: "POST",
        headers: {
          cookie: adminCookie,
          "content-type": "application/json",
          origin: "http://example.test",
          host: "example.test",
        },
        body: "{bad json",
      }),
      params(revA),
    );
    expect(badRes.status).toBe(400);
  });

  it("#2 & #3: parses official NSW 2027 student date (ignoring staff dev days), blocks rollover TOCTOU, and reports frozen on admin override", async () => {
    const nsw2027Html = `
      <h1>2027 NSW public school term dates</h1>
      <h2>Eastern division</h2>
      <p>Term 1 — Staff development days: Wednesday 27 January to Tuesday 2 February.
         Students: Wednesday 3 February to Friday 9 April.</p>
    `;
    expect(parseNswDoeTerm1Start(nsw2027Html, 2027)).toBe("2027-02-03");

    const nsw2027DatedHtml = `
      <h1>2027 NSW public school term dates</h1>
      <h2>Eastern division</h2>
      <p>Term 1 — Staff development days: Wednesday 27 January 2027 to Tuesday 2 February 2027.
         Students: Wednesday 3 February 2027 to Friday 9 April 2027.</p>
    `;
    expect(parseNswDoeTerm1Start(nsw2027DatedHtml, 2027)).toBe("2027-02-03");

    // TOCTOU race: sync starts 1s before rollover (2028-02-01 fallback), crosses midnight during fetch
    let clock = new Date("2028-01-31T12:59:59Z"); // 23:59:59 AEDT on 31 Jan 2028
    const rolloverFetch: typeof fetch = async () => {
      clock = new Date("2028-01-31T13:00:05Z"); // 00:00:05 AEDT on 1 Feb 2028 (rolled over!)
      return new Response(
        "<h1>2028 NSW term dates</h1><p>Eastern division Term 1 Students: Thursday 3 February to Friday 7 April</p>",
        { status: 200 },
      );
    };
    const toctouRes = await syncSchoolYearFromNswDoe(db.pool, 2028, () => clock, rolloverFetch);
    expect(toctouRes).toEqual({ status: "frozen", reason: "active", year: 2028, term1Start: "2028-02-01" });

    // Admin override on future year prevents automatic sync from overwriting and reports "frozen" + "admin_override"
    await setSchoolYearStartAdmin(db.pool, 2029, "2029-02-05", NOW);
    const mockFetch: typeof fetch = async () =>
      new Response("<h1>2029 NSW term dates</h1><p>Eastern division Term 1 Students: Tuesday 1 February to Friday 7 April</p>", {
        status: 200,
      });
    const res = await syncSchoolYearFromNswDoe(db.pool, 2029, NOW, mockFetch);
    expect(res).toEqual({ status: "frozen", reason: "admin_override", year: 2029, term1Start: "2029-02-05" });
  });

  it("#4: explicit grantFeatured=false clears a previously saved pending grant_featured=true on approval", async () => {
    const { listingId, revisionId } = await createListing(db.pool, OWNER, listingInput(sport, { name: "Clear Featured" }), NOW);
    await adminUpdatePendingRevision(
      db.pool,
      listingId,
      parseAdminListingInput(listingInput(sport, { name: "Clear Featured" })),
      { grantFeatured: true },
    );
    await approveRevision(db.pool, ADMIN, revisionId, NOW, { grantFeatured: false });
    const pub = await getPublicListing(db.pool, listingId, NOW);
    expect(pub).not.toBeNull();
    expect(pub?.featured).toBe(false);
  });

  it("#5 & #6: uses APP_BASE_URL, uses paid-mode dashboard link when unpublished, and does not advance cooldown on quota denial", async () => {
    const sent: EmailPayload[] = [];
    const transport: EmailTransport = {
      name: "memory",
      async sendEmail(p) {
        sent.push(p);
        return {};
      },
    };
    const env = { APP_BASE_URL: "https://directory.greenwichpnc.org.au" };
    const { listingId } = await createListing(db.pool, OWNER, listingInput(sport, { name: "Quota Test" }), NOW);

    // Exhaust daily quota on 2026-06-15
    const day1 = new Date("2026-06-15T23:50:00Z");
    await db.pool.query("INSERT INTO notification_quota (utc_day, recipients_used) VALUES ('2026-06-15', $1)", [
      DAILY_NOTIFICATION_CAP,
    ]);
    const denied = await notifyAdminsOfSubmission(
      db.pool,
      { listingId, listingName: "Quota Test", businessEmail: OWNER, kind: "new" },
      { now: day1, transport, env },
    );
    expect(denied.skipped).toBe("quota");

    // 15 minutes later (still within 1-hour window, but new UTC day): MUST send because denied attempt didn't advance cooldown!
    const day2 = new Date("2026-06-16T00:05:00Z");
    const allowed = await notifyAdminsOfSubmission(
      db.pool,
      { listingId, listingName: "Quota Test", businessEmail: OWNER, kind: "edit" },
      { now: day2, transport, env },
    );
    expect(allowed.sent).toBe(1);
    expect(sent[0]!.text).toContain("https://directory.greenwichpnc.org.au/admin");

    // Paid-mode approval reports isPublished=false when unpaid and isPublished=true when already entitled
    const unpaid = await createListing(db.pool, OWNER, listingInput(sport, { name: "Paid Mode Co" }), NOW);
    const unpaidApproval = await approveRevision(db.pool, ADMIN, unpaid.revisionId, NOW, { freeMode: false });
    expect(unpaidApproval.isPublished).toBe(false);

    const paidId = await makeVisibleListing(db.pool, sport, { name: "Already Paid Co" }, { owner: OWNER });
    const paidEdit = await submitRevision(db.pool, OWNER, paidId, listingInput(sport, { name: "Already Paid Co v2" }), NOW);
    const paidApproval = await approveRevision(db.pool, ADMIN, paidEdit.revisionId, NOW, { freeMode: false });
    expect(paidApproval.isPublished).toBe(true);

    // Paid-mode unpublished approval links to /business dashboard, not public /listings/:id
    await notifyBusinessOfDecision(
      db.pool,
      {
        listingId: unpaid.listingId,
        listingName: "Paid Mode Co",
        businessEmail: OWNER,
        decision: "approved",
        isPublished: unpaidApproval.isPublished,
      },
      { now: day2, transport, env },
    );
    expect(sent[1]!.text).toContain("https://directory.greenwichpnc.org.au/business");
    expect(sent[1]!.text).not.toContain(`/listings/${unpaid.listingId}`);
  });

  it("#7: bounds unattached media uploads per business", async () => {
    const png = await sharp({ create: { width: 100, height: 100, channels: 3, background: { r: 10, g: 20, b: 30 } } })
      .png()
      .toBuffer();
    for (let i = 0; i < MAX_ORPHAN_MEDIA_PER_BUSINESS; i++) {
      await uploadMedia(db.pool, OWNER, "logo", png);
    }
    await expect(uploadMedia(db.pool, OWNER, "logo", png)).rejects.toMatchObject({ code: "rate_limited" });
  });

  it("#8: soft-deleted listing does not block category removal (archives cleanly instead)", async () => {
    const tempCat = await makeCategory(db.pool, "Temp Category");
    const id = await makeVisibleListing(db.pool, tempCat, { name: "Soon Deleted" }, { owner: OWNER });
    // Still active -> blocked
    await expect(deleteCategory(db.pool, tempCat)).rejects.toMatchObject({ code: "conflict" });
    // After soft-delete -> archives cleanly
    await deleteOwnListing(db.pool, OWNER, id, NOW);
    const res = await deleteCategory(db.pool, tempCat);
    expect(res).toEqual({ archived: true });
  });

  it("R2-01: rejects stale expectedPendingVersion after another admin saves pending edits in place", async () => {
    const { listingId, revisionId } = await createListing(db.pool, OWNER, listingInput(sport, { name: "Admin Race Co" }), NOW);
    // Admin A edits pending revision in place: edit_version advances 1 -> 2
    const saved = await adminUpdatePendingRevision(
      db.pool,
      listingId,
      parseAdminListingInput(listingInput(sport, { name: "Admin A Edit" })),
      { expectedPendingRevisionId: revisionId, expectedPendingVersion: 1 },
    );
    expect(saved.editVersion).toBe(2);

    // Admin B still holding editVersion=1 gets conflict on save, save&approve, approve, and reject
    await expect(
      adminUpdatePendingRevision(
        db.pool,
        listingId,
        parseAdminListingInput(listingInput(sport, { name: "Admin B Clobber" })),
        { expectedPendingRevisionId: revisionId, expectedPendingVersion: 1 },
      ),
    ).rejects.toMatchObject({ code: "conflict" });

    await expect(
      adminSaveAndApprovePending(
        db.pool,
        ADMIN,
        listingId,
        parseAdminListingInput(listingInput(sport, { name: "Admin B Approve" })),
        { expectedPendingRevisionId: revisionId, expectedPendingVersion: 1 },
        NOW,
      ),
    ).rejects.toMatchObject({ code: "conflict" });

    await expect(
      approveRevision(db.pool, ADMIN, revisionId, NOW, { expectedPendingVersion: 1 }),
    ).rejects.toMatchObject({ code: "conflict" });

    await expect(
      rejectRevision(db.pool, ADMIN, revisionId, "Stale", NOW, { expectedPendingVersion: 1 }),
    ).rejects.toMatchObject({ code: "conflict" });

    // Current version=2 succeeds
    await approveRevision(db.pool, ADMIN, revisionId, NOW, { expectedPendingVersion: 2 });
    expect((await getPublicListing(db.pool, listingId, NOW))?.name).toBe("Admin A Edit");
  });

  it("R2-02: never selects Term 1 end date or preceding iCal staff VEVENT date", () => {
    const yearOnEndOnly = `
      <h1>NSW term dates</h1>
      <h2>Eastern division</h2>
      <p>Term 1 — Students: Wednesday 3 February to Friday 9 April 2027.</p>
    `;
    expect(parseNswDoeTerm1Start(yearOnEndOnly, 2027)).toBe("2027-02-03");

    const multiVeventIcs = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "DTSTART;VALUE=DATE:20270127",
      "SUMMARY:Term 1 Eastern Division staff development day",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "DTSTART;VALUE=DATE:20270203",
      "SUMMARY:Term 1 Eastern Division students start",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    expect(parseNswDoeTerm1Start(multiVeventIcs, 2027)).toBe("2027-02-03");
  });

  it("R2-04: saving unchecked Featured (false) on an already-Featured listing stays false instead of rechecking", async () => {
    const { listingId, revisionId } = await createListing(db.pool, OWNER, listingInput(sport, { name: "Featured Co" }), NOW);
    await approveRevision(db.pool, ADMIN, revisionId, NOW, { grantFeatured: true });
    expect((await getPublicListing(db.pool, listingId, NOW))?.featured).toBe(true);

    // Business submits an edit -> grantFeatured is NULL (unset), inherits isFeatured=true
    const { revisionId: editRev } = await submitRevision(
      db.pool,
      OWNER,
      listingId,
      listingInput(sport, { name: "Featured Co Edited" }),
      NOW,
    );
    const beforeSave = (await listPendingRevisions(db.pool, NOW)).find((i) => i.listingId === listingId)!;
    expect(beforeSave.pending.grantFeatured).toBeNull();
    expect(beforeSave.isFeatured).toBe(true);

    // Admin unchecks Featured and clicks Save changes -> stores explicit false
    await adminUpdatePendingRevision(
      db.pool,
      listingId,
      parseAdminListingInput(listingInput(sport, { name: "Featured Co Edited" })),
      { grantFeatured: false, expectedPendingRevisionId: editRev },
    );
    const afterSave = (await listPendingRevisions(db.pool, NOW)).find((i) => i.listingId === listingId)!;
    expect(afterSave.pending.grantFeatured).toBe(false);
    expect(afterSave.pending.grantFeatured ?? afterSave.isFeatured).toBe(false);

    // Approving without override respects saved false and removes Featured
    await approveRevision(db.pool, ADMIN, editRev, NOW);
    expect((await getPublicListing(db.pool, listingId, NOW))?.featured).toBe(false);
  });

  it("R2-05: paid-mode approval returns isPublished=false when NFP listing clears notForProfit flag", async () => {
    const nfpId = await makeVisibleListing(
      db.pool,
      sport,
      { name: "Community NFP", notForProfit: true, abn: null },
      { owner: OWNER, entitlement: "nfp", year: 2026 },
    );
    const { revisionId } = await submitRevision(
      db.pool,
      OWNER,
      nfpId,
      listingInput(sport, { name: "Now Commercial", notForProfit: false, abn: "01234567890" }),
      NOW,
    );
    const approval = await approveRevision(db.pool, ADMIN, revisionId, NOW, { freeMode: false });
    expect(approval.isPublished).toBe(false);
    expect(await getPublicListing(db.pool, nfpId, NOW)).toBeNull();
  });

  it("R2-06 & R2-07: ON DELETE RESTRICT protects attached media and withdrawn pending revisions detach old uploads", async () => {
    const png = await sharp({ create: { width: 100, height: 100, channels: 3, background: { r: 20, g: 30, b: 40 } } })
      .png()
      .toBuffer();
    const imgA = await uploadMedia(db.pool, OWNER, "logo", png);
    const imgB = await uploadMedia(db.pool, OWNER, "logo", png);

    const { listingId } = await createListing(
      db.pool,
      OWNER,
      listingInput(sport, { name: "Media Co", logoMediaId: imgA.id }),
      NOW,
    );

    // Referenced media cannot be deleted directly (ON DELETE RESTRICT -> 23001)
    await expect(db.pool.query("DELETE FROM listing_media WHERE id = $1", [imgA.id])).rejects.toMatchObject({
      code: "23001",
    });

    // Replacing pending revision with imgB automatically detaches and reclaims imgA
    await submitRevision(db.pool, OWNER, listingId, listingInput(sport, { name: "Media Co v2", logoMediaId: imgB.id }), NOW);
    const { rows: leftover } = await db.pool.query("SELECT id FROM listing_media WHERE id = $1", [imgA.id]);
    expect(leftover).toHaveLength(0);
  });

  it("R2-08: paid-mode cutover allows recording paid entitlement over an existing free grant", async () => {
    const { listingId, revisionId } = await createListing(db.pool, OWNER, listingInput(sport, { name: "Cutover Co" }), NOW);
    await approveRevision(db.pool, ADMIN, revisionId, NOW, { freeMode: true });

    // Switch to paid mode: admin records paid standard entitlement over the free grant
    const paid = await recordEntitlement(
      db.pool,
      ADMIN,
      { basis: "paid", listingId, tier: "standard", year: 2026, paymentRef: "cs_cutover_1" },
      NOW,
      { freeMode: false },
    );
    expect(paid.basis).toBe("paid");
    expect(paid.paymentRef).toBe("cs_cutover_1");
  });

  it("R3-01: pending API writes require positive integer expectedPendingVersion (and revisionId on PATCH)", async () => {
    const { listingId, revisionId } = await createListing(db.pool, OWNER, listingInput(sport, { name: "Strict API Co" }), NOW);
    const adminCookie = await cookieFor(db.pool, ADMIN);
    const headers = {
      cookie: adminCookie,
      "content-type": "application/json",
      origin: "http://example.test",
      host: "example.test",
    };

    // Approve without body or with string version -> 400
    expect(
      (await approveRoute(new Request(`http://example.test/api/admin/revisions/${revisionId}/approve`, { method: "POST", headers }), params(revisionId))).status,
    ).toBe(400);
    expect(
      (
        await approveRoute(
          new Request(`http://example.test/api/admin/revisions/${revisionId}/approve`, {
            method: "POST",
            headers,
            body: JSON.stringify({ expectedPendingVersion: "1" }),
          }),
          params(revisionId),
        )
      ).status,
    ).toBe(400);

    // Reject without expectedPendingVersion -> 400
    expect(
      (
        await rejectRoute(
          new Request(`http://example.test/api/admin/revisions/${revisionId}/reject`, {
            method: "POST",
            headers,
            body: JSON.stringify({ note: "Missing version" }),
          }),
          params(revisionId),
        )
      ).status,
    ).toBe(400);

    // PATCH pending without expectedPendingRevisionId -> 400
    expect(
      (
        await adminPatchRoute(
          new Request(`http://example.test/api/admin/listings/${listingId}`, {
            method: "PATCH",
            headers,
            body: JSON.stringify({ ...listingInput(sport, { name: "No RevId" }), target: "pending", expectedPendingVersion: 1 }),
          }),
          params(listingId),
        )
      ).status,
    ).toBe(400);
  });

  it("R3-02: calendar parser rejects Western division, general term-start without students, and cross-section HTML", () => {
    // Western student event preceding Eastern student event -> picks Eastern (Feb 3, NOT Feb 10)
    const westernFirstIcs = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "DTSTART;VALUE=DATE:20270210",
      "SUMMARY:Term 1 Western Division students start",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "DTSTART;VALUE=DATE:20270203",
      "SUMMARY:Term 1 Eastern Division students start",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    expect(parseNswDoeTerm1Start(westernFirstIcs, 2027)).toBe("2027-02-03");

    // Eastern general term-start (without students) preceding Eastern student Day 1 -> skips Jan 28, picks Feb 3
    const generalFirstIcs = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "DTSTART;VALUE=DATE:20270128",
      "SUMMARY:Term 1 Eastern Division begins",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "DTSTART;VALUE=DATE:20270203",
      "SUMMARY:Term 1 Eastern Division students start",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    expect(parseNswDoeTerm1Start(generalFirstIcs, 2027)).toBe("2027-02-03");

    // Compact HTML where Eastern has no student date and Western does -> returns null instead of crossing sections
    const compactHtml = `
      <h1>2027 NSW term dates</h1>
      <h2>Eastern division</h2><p>Term 1 — Staff development days: 27 January to 2 February.</p>
      <h2>Western division</h2><p>Term 1 — Students: Wednesday 10 February to Friday 9 April.</p>
    `;
    expect(parseNswDoeTerm1Start(compactHtml, 2027)).toBeNull();
  });

  it("R3-05: repeated approved image replacements reclaim superseded media instead of exhausting the 30-asset cap", async () => {
    const png = await sharp({ create: { width: 100, height: 100, channels: 3, background: { r: 40, g: 50, b: 60 } } })
      .png()
      .toBuffer();
    const first = await uploadMedia(db.pool, OWNER, "logo", png);
    const { listingId, revisionId } = await createListing(
      db.pool,
      OWNER,
      listingInput(sport, { name: "Reclaim Co", logoMediaId: first.id }),
      NOW,
    );
    await approveRevision(db.pool, ADMIN, revisionId, NOW);

    // Replace and approve a new logo 12 times in a row — old logos are reclaimed on every superseding approval
    let currentLogoId = first.id;
    for (let i = 0; i < 12; i++) {
      const next = await uploadMedia(db.pool, OWNER, "logo", png);
      const { revisionId: nextRev } = await submitRevision(
        db.pool,
        OWNER,
        listingId,
        listingInput(sport, { name: `Reclaim Co ${i}`, logoMediaId: next.id }),
        NOW,
      );
      await approveRevision(db.pool, ADMIN, nextRev, NOW);
      const { rows: oldRows } = await db.pool.query("SELECT id FROM listing_media WHERE id = $1", [currentLogoId]);
      expect(oldRows).toHaveLength(0);
      currentLogoId = next.id;
    }

    // Only the 1 active logo remains in Neon Postgres
    const { rows: remaining } = await db.pool.query(
      "SELECT id FROM listing_media WHERE business_id = (SELECT business_id FROM listings WHERE id = $1)",
      [listingId],
    );
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.id).toBe(currentLogoId);
  });

  it("R4-01: parses published NSW Education heading-before-Term-1 layout and ignores iCal Term 1 end event", () => {
    const publishedNswLayout = `
      <h1>2027 NSW public school term dates</h1>
      <h2>Eastern division</h2>
      <h3>First to last days for students</h3>
      <ul>
        <li>Term 1: Wednesday 3 February to Friday 9 April</li>
        <li>Term 2: Tuesday 27 April to Friday 2 July</li>
      </ul>
      <h3>Staff development days</h3>
      <p>Term 1: Wednesday 27 January to Tuesday 2 February</p>
    `;
    expect(parseNswDoeTerm1Start(publishedNswLayout, 2027)).toBe("2027-02-03");

    const endBeforeStartIcs = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "DTSTART;VALUE=DATE:20270409",
      "SUMMARY:Term 1 Eastern Division students last day",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "DTSTART;VALUE=DATE:20270203",
      "SUMMARY:Term 1 Eastern Division students start",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    expect(parseNswDoeTerm1Start(endBeforeStartIcs, 2027)).toBe("2027-02-03");
  });

  it("R4-03: in-place pending image replacements via Save changes immediately reclaim replaced uploads", async () => {
    const png = await sharp({ create: { width: 100, height: 100, channels: 3, background: { r: 70, g: 80, b: 90 } } })
      .png()
      .toBuffer();
    let current = await uploadMedia(db.pool, OWNER, "logo", png);
    const { listingId } = await createListing(
      db.pool,
      OWNER,
      listingInput(sport, { name: "Pending Replace Co", logoMediaId: current.id }),
      NOW,
    );

    // Replace the pending revision's logo in place 14 times (> MAX_ORPHAN_MEDIA_PER_BUSINESS = 12)
    for (let i = 0; i < 14; i++) {
      const next = await uploadMedia(db.pool, OWNER, "logo", png);
      await adminUpdatePendingRevision(
        db.pool,
        listingId,
        parseAdminListingInput(listingInput(sport, { name: "Pending Replace Co", logoMediaId: next.id })),
      );
      const { rows: oldRows } = await db.pool.query("SELECT id FROM listing_media WHERE id = $1", [current.id]);
      expect(oldRows).toHaveLength(0);
      current = next;
    }
  });

  it("R4-04: rejecting a first submission keeps its images intact for the provider's resubmission draft", async () => {
    const png = await sharp({ create: { width: 100, height: 100, channels: 3, background: { r: 90, g: 40, b: 40 } } })
      .png()
      .toBuffer();
    const logo = await uploadMedia(db.pool, OWNER, "logo", png);
    const { listingId, revisionId } = await createListing(
      db.pool,
      OWNER,
      listingInput(sport, { name: "Draft Keep Co", logoMediaId: logo.id }),
      NOW,
    );

    await rejectRevision(db.pool, ADMIN, revisionId, "Please fix typo", NOW);

    // Provider's resubmission draft (lastRejected) still has its uploaded logo intact
    const own = await getOwnListing(db.pool, OWNER, listingId);
    expect(own.lastRejected?.logoMediaId).toBe(logo.id);
    const { rows: keptRows } = await db.pool.query("SELECT id FROM listing_media WHERE id = $1", [logo.id]);
    expect(keptRows).toHaveLength(1);

    // When the provider resubmits keeping the same logo, it stays intact
    await submitRevision(db.pool, OWNER, listingId, listingInput(sport, { name: "Draft Keep Co Fixed", logoMediaId: logo.id }), NOW);
    const { rows: stillKept } = await db.pool.query("SELECT id FROM listing_media WHERE id = $1", [logo.id]);
    expect(stillKept).toHaveLength(1);

    // When replaced with a new logo, the old one is reclaimed
    const logo2 = await uploadMedia(db.pool, OWNER, "logo", png);
    await submitRevision(db.pool, OWNER, listingId, listingInput(sport, { name: "Draft Keep Co New Logo", logoMediaId: logo2.id }), NOW);
    const { rows: reclaimed } = await db.pool.query("SELECT id FROM listing_media WHERE id = $1", [logo.id]);
    expect(reclaimed).toHaveLength(0);
  });

  it("R5-01 & R5-02: never reads Term 2 or School development days when Term 1 student date is absent, and secures cron route", async () => {
    const tbcTerm1 = `
      <h1>2027 NSW public school term dates</h1>
      <h2>Eastern division</h2>
      <h3>First to last days for students</h3>
      <ul>
        <li>Term 1: Date to be confirmed</li>
        <li>Term 2: Thursday 29 April to Friday 2 July</li>
      </ul>
    `;
    expect(parseNswDoeTerm1Start(tbcTerm1, 2027)).toBeNull();

    const omittedTerm1WithSchoolDev = `
      <h1>2027 NSW public school term dates</h1>
      <h2>Eastern division</h2>
      <h3>First to last days for students</h3>
      <ul>
        <li>Term 2: Tuesday 27 April to Friday 2 July</li>
      </ul>
      <h3>School development days</h3>
      <ul>
        <li>Term 1: Thursday 28 January to Tuesday 2 February</li>
      </ul>
    `;
    expect(parseNswDoeTerm1Start(omittedTerm1WithSchoolDev, 2027)).toBeNull();

    // R6-01: inline "School development days — students do not attend — 28 January to 2 February"
    const devNotAttendOnly = `
      <h1>2027 NSW term dates</h1>
      <h2>Eastern division</h2>
      <p>Term 1 — School development days — students do not attend — Thursday 28 January to Tuesday 2 February.</p>
    `;
    expect(parseNswDoeTerm1Start(devNotAttendOnly, 2027)).toBeNull();

    const devNotAttendThenStudents = `
      <h1>2027 NSW term dates</h1>
      <h2>Eastern division</h2>
      <p>Term 1 — School development days — students do not attend — Thursday 28 January to Tuesday 2 February.
         Students: Wednesday 3 February to Friday 9 April.</p>
    `;
    expect(parseNswDoeTerm1Start(devNotAttendThenStudents, 2027)).toBe("2027-02-03");

    // R7-01: unpunctuated School development days paragraph before separate Students paragraph
    const unpunctuatedDevPara = `
      <h1>2027 NSW term dates</h1>
      <h2>Eastern division</h2>
      <p>Term 1</p>
      <p>School development days — Thursday 28 January to Tuesday 2 February</p>
      <p>Students: Wednesday 3 February to Friday 9 April</p>
    `;
    expect(parseNswDoeTerm1Start(unpunctuatedDevPara, 2027)).toBe("2027-02-03");

    // R7-01: development-day removal must keep sentence boundary and not glue next sentence to "students"
    const gluedSentenceGuard = `
      <h1>2027 NSW term dates</h1>
      <h2>Eastern division</h2>
      <p>Term 1 students — School development days are Thursday 28 January to Tuesday 2 February. Parent orientation is Friday 29 January.</p>
    `;
    expect(parseNswDoeTerm1Start(gluedSentenceGuard, 2027)).toBeNull();

    // R8-01: HTML source line wraps inside paragraphs, table rows, and development-day clauses
    const wrappedStudentsPara = `
      <h1>2027 NSW term dates</h1>
      <h2>Eastern division</h2>
      <p>Term 1 — Students:\n  Wednesday 3 February to Friday 9 April</p>
    `;
    expect(parseNswDoeTerm1Start(wrappedStudentsPara, 2027)).toBe("2027-02-03");

    const indentedTableRow = `
      <h1>2027 NSW term dates</h1>
      <h2>Eastern division</h2>
      <h3>First to last days for students</h3>
      <table>
        <tr>
          <td>Term 1</td>
          <td>
            Wednesday 3 February to Friday 9 April
          </td>
        </tr>
      </table>
    `;
    expect(parseNswDoeTerm1Start(indentedTableRow, 2027)).toBe("2027-02-03");

    const wrappedDevClause = `
      <h1>2027 NSW term dates</h1>
      <h2>Eastern division</h2>
      <p>Term 1 — School development days —\nstudents are away from Thursday 28 January to Tuesday 2 February.</p>
      <p>Students: Wednesday 3 February to Friday 9 April</p>
    `;
    expect(parseNswDoeTerm1Start(wrappedDevClause, 2027)).toBe("2027-02-03");

    // R9-01: <hr> and <pre> line breaks stay boundaries
    const hrBoundaryHtml = `
      <h1>2027 NSW term dates</h1><h2>Eastern division</h2>
      <div>Term 1 details for students
      <hr>
      Parent orientation: Friday 29 January</div>
      <p>Term 1 starts 3 February 2027 for students.</p>
    `;
    expect(parseNswDoeTerm1Start(hrBoundaryHtml, 2027)).toBe("2027-02-03");

    const preBoundaryHtml = `
      <h1>2027 NSW term dates</h1><h2>Eastern division</h2>
      <pre>Term 1 details for students
Parent orientation: Friday 29 January</pre >
      <p>Term 1 starts 3 February 2027 for students.</p>
    `;
    expect(parseNswDoeTerm1Start(preBoundaryHtml, 2027)).toBe("2027-02-03");

    // R11-01: Layout B must never cross rendered block boundaries (<hr>, </p>, <pre>)
    const hrColonBoundaryHtml = `
      <h1>2027 NSW term dates</h1><h2>Eastern division</h2>
      <p>Term 1 information for students:</p>
      <hr>
      <p>Friday 29 January: parent orientation</p>
      <p>Term 1 starts 3 February 2027 for students.</p>
    `;
    expect(parseNswDoeTerm1Start(hrColonBoundaryHtml, 2027)).toBe("2027-02-03");

    const preColonClosingSpaceHtml = `
      <h1>2027 NSW term dates</h1><h2>Eastern division</h2>
      <pre>Term 1 Students:
Friday 29 January parent orientation</pre >
      <p>Term 1 starts 3 February 2027 for students.</p>
    `;
    expect(parseNswDoeTerm1Start(preColonClosingSpaceHtml, 2027)).toBe("2027-02-03");

    const dateFirstListBoundaryHtml = `
      <h1>2027 NSW term dates</h1><h2>Eastern division</h2>
      <p>Term 1 information for students:</p>
      <ul>
        <li>Friday 29 January — parent orientation</li>
        <li>Students: Wednesday 3 February to Friday 9 April</li>
      </ul>
    `;
    expect(parseNswDoeTerm1Start(dateFirstListBoundaryHtml, 2027)).toBe("2027-02-03");

    // R12-01: Split headings with <br> must still act as section cutoffs
    const splitWesternHeadingHtml = `
      <h1>2027 NSW term dates</h1><h2>Eastern division</h2>
      <p>Term 1: Dates to be confirmed</p>
      <h2>Western<br>division</h2>
      <p>Term 1 Students: Wednesday 10 February</p>
    `;
    expect(parseNswDoeTerm1Start(splitWesternHeadingHtml, 2027)).toBeNull();

    const splitStaffDevHeadingHtml = `
      <h1>2027 NSW term dates</h1><h2>Eastern division</h2>
      <h3>First to last days for students</h3>
      <p>Dates to be confirmed</p>
      <h3>Staff<br>development days</h3>
      <p>Term 1: Friday 29 January</p>
    `;
    expect(parseNswDoeTerm1Start(splitStaffDevHeadingHtml, 2027)).toBeNull();

    const splitTerm2HeadingHtml = `
      <h1>2027 NSW term dates</h1><h2>Eastern division</h2>
      <p>Term 1: Dates to be confirmed</p>
      <h3>Term<br>2</h3>
      <p>Students: Friday 29 January</p>
    `;
    expect(parseNswDoeTerm1Start(splitTerm2HeadingHtml, 2027)).toBeNull();

    // R13-01: Separate HTML blocks ("...students</h3><p>Attend...") must not trigger Layout A
    const crossBlockStudentsAttendHtml = `
      <h1>2027 NSW term dates</h1>
      <h2>Eastern division</h2>
      <h3>Term 1 information for students</h3>
      <p>Attend orientation if you are new to the school.</p>
      <p>Term 1 orientation: Friday 29 January</p>
      <p>Students: Wednesday 3 February</p>
    `;
    expect(parseNswDoeTerm1Start(crossBlockStudentsAttendHtml, 2027)).toBe("2027-02-03");

    // Cron route rejects missing/wrong CRON_SECRET
    const prevSecret = process.env.CRON_SECRET;
    try {
      process.env.CRON_SECRET = "test-cron-secret-value";
      const noAuth = await cronSchoolYearsRoute(new Request("http://example.test/api/cron/school-years"));
      expect(noAuth.status).toBe(401);
      const wrongAuth = await cronSchoolYearsRoute(
        new Request("http://example.test/api/cron/school-years", {
          headers: { authorization: "Bearer wrong-secret" },
        }),
      );
      expect(wrongAuth.status).toBe(401);
    } finally {
      if (prevSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prevSecret;
    }
  });
});
