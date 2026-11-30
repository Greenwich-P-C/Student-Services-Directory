import type pg from "pg";
import { configuredEmailTransport, type EmailTransport } from "@/lib/auth/senders";
import { safeAppBaseUrl, type Env } from "@/lib/config";
import { withTransaction } from "@/lib/db/pool";

/**
 * Directory-only notification caps, preserving headroom on Resend's free tier
 * (100/day, 3,000/month) for sign-in magic links.
 */
export const DAILY_NOTIFICATION_CAP = 35;
export const MONTHLY_NOTIFICATION_CAP = 1_000;
/** Suppress repeated admin notifications for edits to the same listing within 1 hour. */
export const PENDING_EDIT_COOLDOWN_MS = 60 * 60 * 1000;

/** Advisory lock key dedicated to serialising notification_quota reservations. */
const QUOTA_LOCK_KEY = 734291;

function utcDayString(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function utcMonthBounds(now: Date): { start: string; nextStart: string } {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth(); // 0-indexed
  const start = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
  const nextStart = new Date(Date.UTC(y, m + 1, 1)).toISOString().slice(0, 10);
  return { start, nextStart };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Atomically reserve `recipientCount` directory notification slots against BOTH
 * the 35/UTC-day and 1,000/UTC-month caps. Magic-link emails never call this.
 */
export async function reserveNotificationQuota(
  db: pg.Pool,
  recipientCount: number,
  now: Date = new Date(),
): Promise<boolean> {
  if (recipientCount <= 0) return false;
  const day = utcDayString(now);
  const { start, nextStart } = utcMonthBounds(now);

  return withTransaction(db, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock($1)", [QUOTA_LOCK_KEY]);
    const { rows } = await client.query<{ day_used: number; month_used: number }>(
      `SELECT
         COALESCE((SELECT recipients_used FROM notification_quota WHERE utc_day = $1::date), 0)::int AS day_used,
         COALESCE((SELECT SUM(recipients_used) FROM notification_quota WHERE utc_day >= $2::date AND utc_day < $3::date), 0)::int AS month_used`,
      [day, start, nextStart],
    );
    const { day_used, month_used } = rows[0] ?? { day_used: 0, month_used: 0 };
    if (
      day_used + recipientCount > DAILY_NOTIFICATION_CAP ||
      month_used + recipientCount > MONTHLY_NOTIFICATION_CAP
    ) {
      return false;
    }
    await client.query(
      `INSERT INTO notification_quota (utc_day, recipients_used)
       VALUES ($1::date, $2)
       ON CONFLICT (utc_day) DO UPDATE
         SET recipients_used = notification_quota.recipients_used + EXCLUDED.recipients_used`,
      [day, recipientCount],
    );
    return true;
  });
}

/**
 * Atomically claim the per-listing 1-hour cooldown AND reserve `recipientCount`
 * directory notification slots against BOTH the 35/UTC-day and 1,000/UTC-month
 * caps in one transaction. Neither cooldown nor quota is mutated if the other
 * check fails.
 */
async function claimCooldownAndReserveQuota(
  db: pg.Pool,
  listingId: string,
  recipientCount: number,
  now: Date,
): Promise<"ok" | "cooldown" | "quota"> {
  if (recipientCount <= 0) return "quota";
  const day = utcDayString(now);
  const { start, nextStart } = utcMonthBounds(now);
  const cutoff = new Date(now.getTime() - PENDING_EDIT_COOLDOWN_MS);

  return withTransaction(db, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock($1)", [QUOTA_LOCK_KEY]);

    const { rows: cdRows } = await client.query<{ last_notified_at: Date }>(
      "SELECT last_notified_at FROM listing_notification_cooldown WHERE listing_id = $1 FOR UPDATE",
      [listingId],
    );
    if (cdRows[0] && cdRows[0].last_notified_at.getTime() > cutoff.getTime()) {
      return "cooldown";
    }

    const { rows: qRows } = await client.query<{ day_used: number; month_used: number }>(
      `SELECT
         COALESCE((SELECT recipients_used FROM notification_quota WHERE utc_day = $1::date), 0)::int AS day_used,
         COALESCE((SELECT SUM(recipients_used) FROM notification_quota WHERE utc_day >= $2::date AND utc_day < $3::date), 0)::int AS month_used`,
      [day, start, nextStart],
    );
    const { day_used, month_used } = qRows[0] ?? { day_used: 0, month_used: 0 };
    if (
      day_used + recipientCount > DAILY_NOTIFICATION_CAP ||
      month_used + recipientCount > MONTHLY_NOTIFICATION_CAP
    ) {
      return "quota";
    }

    await client.query(
      `INSERT INTO listing_notification_cooldown (listing_id, last_notified_at)
       VALUES ($1, $2)
       ON CONFLICT (listing_id) DO UPDATE SET last_notified_at = EXCLUDED.last_notified_at`,
      [listingId, now],
    );
    await client.query(
      `INSERT INTO notification_quota (utc_day, recipients_used)
       VALUES ($1::date, $2)
       ON CONFLICT (utc_day) DO UPDATE
         SET recipients_used = notification_quota.recipients_used + EXCLUDED.recipients_used`,
      [day, recipientCount],
    );
    return "ok";
  });
}

export interface NotificationOutcome {
  sent: number;
  failed: number;
  skipped?: "no_admins" | "cooldown" | "quota" | "error";
}

function resolveBaseUrl(baseUrl?: string, env: Env = process.env): string {
  if (baseUrl) return baseUrl.trim().replace(/\/+$/, "");
  return safeAppBaseUrl(env);
}

function resolveOrgName(env: Env = process.env): string {
  return env.SITE_ORGANISATION?.trim() || "Greenwich Public School P&C";
}

/**
 * Post-commit best-effort email to all P&C admins when a business creates a
 * listing or submits edits. Never throws.
 */
export async function notifyAdminsOfSubmission(
  db: pg.Pool,
  input: {
    listingId: string;
    listingName: string;
    businessEmail: string;
    kind: "new" | "edit";
    baseUrl?: string;
  },
  options: { now?: Date; transport?: EmailTransport; env?: Env } = {},
): Promise<NotificationOutcome> {
  try {
    const now = options.now ?? new Date();
    const env = options.env ?? process.env;
    const { rows: adminRows } = await db.query<{ email: string }>("SELECT email FROM admins ORDER BY email");
    const recipients = adminRows.map((r) => r.email);
    if (recipients.length === 0) return { sent: 0, failed: 0, skipped: "no_admins" };

    const claimed = await claimCooldownAndReserveQuota(db, input.listingId, recipients.length, now);
    if (claimed === "cooldown") return { sent: 0, failed: 0, skipped: "cooldown" };
    if (claimed === "quota") {
      console.warn(`[notifications] skipped admin submission email for ${input.listingId}: quota cap reached`);
      return { sent: 0, failed: 0, skipped: "quota" };
    }

    const base = resolveBaseUrl(input.baseUrl, env);
    const org = resolveOrgName(env);
    const reviewUrl = `${base}/admin`;
    const editUrl = `${base}/admin/listings/${input.listingId}`;
    const actionLabel = input.kind === "new" ? "New listing submitted" : "Listing edit submitted";
    const subject = `[${org}] ${actionLabel}: ${input.listingName}`;
    const text = [
      `${actionLabel} for review in the ${org} Student Services Directory.`,
      "",
      `Listing: ${input.listingName}`,
      `Submitted by: ${input.businessEmail}`,
      "",
      `Review queue: ${reviewUrl}`,
      `Edit directly: ${editUrl}`,
    ].join("\n");
    const html = `<!doctype html>
<html lang="en">
  <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #162338; line-height: 1.5; margin: 0; padding: 24px; background: #f8f6f1;">
    <div style="max-width: 520px; margin: 0 auto; background: #ffffff; border: 1px solid #d9d4c9; border-radius: 12px; padding: 24px;">
      <h1 style="font-size: 18px; margin: 0 0 12px; color: #0f3d7a;">${escapeHtml(actionLabel)}</h1>
      <p style="margin: 0 0 12px;"><strong>${escapeHtml(input.listingName)}</strong> was submitted by ${escapeHtml(input.businessEmail)}.</p>
      <p style="margin: 0 0 16px;">
        <a href="${escapeHtml(reviewUrl)}" style="display: inline-block; background: #1450a3; color: #ffffff; text-decoration: none; font-weight: 600; padding: 10px 16px; border-radius: 8px; margin-right: 8px;">Open approvals</a>
        <a href="${escapeHtml(editUrl)}" style="display: inline-block; background: #eef2f7; color: #0f3d7a; text-decoration: none; font-weight: 600; padding: 10px 16px; border-radius: 8px;">Edit submission</a>
      </p>
    </div>
  </body>
</html>`;

    const transport = options.transport ?? configuredEmailTransport(env);
    let sent = 0;
    let failed = 0;
    for (const to of recipients) {
      try {
        await transport.sendEmail({ to, subject, text, html });
        sent++;
      } catch (err) {
        failed++;
        console.error(`[notifications] failed to email admin ${to}:`, err);
      }
    }
    return { sent, failed };
  } catch (err) {
    console.error("[notifications] unexpected error notifying admins:", err);
    return { sent: 0, failed: 0, skipped: "error" };
  }
}

/**
 * Post-commit best-effort email to the business owner when a P&C admin
 * approves or rejects their submission. Never throws.
 */
export async function notifyBusinessOfDecision(
  db: pg.Pool,
  input: {
    listingId: string;
    listingName: string;
    businessEmail: string;
    decision: "approved" | "rejected";
    isPublished?: boolean;
    note?: string | null;
    baseUrl?: string;
  },
  options: { now?: Date; transport?: EmailTransport; env?: Env } = {},
): Promise<NotificationOutcome> {
  try {
    const now = options.now ?? new Date();
    const env = options.env ?? process.env;
    const reserved = await reserveNotificationQuota(db, 1, now);
    if (!reserved) {
      console.warn(`[notifications] skipped decision email for ${input.listingId}: quota cap reached`);
      return { sent: 0, failed: 0, skipped: "quota" };
    }

    const base = resolveBaseUrl(input.baseUrl, env);
    const org = resolveOrgName(env);
    const approved = input.decision === "approved";
    const isPublished = input.isPublished ?? true;
    const linkUrl = approved
      ? isPublished
        ? `${base}/listings/${input.listingId}`
        : `${base}/business`
      : `${base}/business/listings/${input.listingId}`;
    const subject = approved
      ? isPublished
        ? `[${org}] Your listing is live: ${input.listingName}`
        : `[${org}] Your listing is approved: ${input.listingName}`
      : `[${org}] Changes requested for your listing: ${input.listingName}`;
    const lines = approved
      ? isPublished
        ? [
            `Good news — a P&C admin has approved your listing "${input.listingName}" in the ${org} Student Services Directory.`,
            "",
            `View your live listing: ${linkUrl}`,
            `Manage or edit anytime: ${base}/business`,
          ]
        : [
            `A P&C admin has approved your listing "${input.listingName}" in the ${org} Student Services Directory.`,
            "Visit your dashboard to check its publication status or complete payment.",
            "",
            `Open your dashboard: ${linkUrl}`,
          ]
      : [
          `A P&C admin reviewed your submission for "${input.listingName}" and could not approve it yet.`,
          ...(input.note ? ["", `Note from the P&C: ${input.note}`] : []),
          "",
          `Update and resubmit here: ${linkUrl}`,
        ];
    const text = lines.join("\n");
    const html = `<!doctype html>
<html lang="en">
  <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #162338; line-height: 1.5; margin: 0; padding: 24px; background: #f8f6f1;">
    <div style="max-width: 520px; margin: 0 auto; background: #ffffff; border: 1px solid #d9d4c9; border-radius: 12px; padding: 24px;">
      <h1 style="font-size: 18px; margin: 0 0 12px; color: #0f3d7a;">${
        approved ? (isPublished ? "Your listing is live" : "Your listing is approved") : "Changes requested for your listing"
      }</h1>
      <p style="margin: 0 0 12px;">${
        approved
          ? isPublished
            ? `A P&amp;C admin has approved <strong>${escapeHtml(input.listingName)}</strong> for the current school year.`
            : `A P&amp;C admin has approved <strong>${escapeHtml(input.listingName)}</strong>. Visit your dashboard to check its publication status.`
          : `A P&amp;C admin reviewed <strong>${escapeHtml(input.listingName)}</strong> and could not approve it yet.`
      }</p>
      ${
        !approved && input.note
          ? `<p style="margin: 0 0 14px; padding: 10px 12px; background: #f8f6f1; border-radius: 8px;"><strong>Note from the P&amp;C:</strong> ${escapeHtml(input.note)}</p>`
          : ""
      }
      <p style="margin: 0;">
        <a href="${escapeHtml(linkUrl)}" style="display: inline-block; background: #1450a3; color: #ffffff; text-decoration: none; font-weight: 600; padding: 10px 16px; border-radius: 8px;">${
          approved ? (isPublished ? "View your listing" : "Open your dashboard") : "Edit and resubmit"
        }</a>
      </p>
    </div>
  </body>
</html>`;

    const transport = options.transport ?? configuredEmailTransport(env);
    await transport.sendEmail({ to: input.businessEmail, subject, text, html });
    return { sent: 1, failed: 0 };
  } catch (err) {
    console.error(`[notifications] failed to email business ${input.businessEmail}:`, err);
    return { sent: 0, failed: 1, skipped: "error" };
  }
}
