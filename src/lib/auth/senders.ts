import { testHooksEnabled } from "@/lib/clock";
import { isProduction, type Env } from "@/lib/config";
import { AppError } from "@/lib/errors";

export interface MagicLinkMessage {
  to: string;
  url: string;
  expiresAt: Date;
}

export type SendResult = Record<string, never>;

/** One interface for every way of delivering a sign-in link. */
export interface MagicLinkSender {
  readonly name: string;
  send(message: MagicLinkMessage): Promise<SendResult>;
}

/** Development default: write the link to the server log. */
export function consoleSender(log: (line: string) => void = console.info): MagicLinkSender {
  return {
    name: "console",
    async send({ to, url, expiresAt }) {
      log(`[magic-link] to=${to} expires=${expiresAt.toISOString()} url=${url}`);
      return {};
    },
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function magicLinkEmailBodies(url: string, orgName: string): { subject: string; text: string; html: string } {
  const subject = `Your sign-in link for the ${orgName} Student Services Directory`;
  const text = [
    `Sign in to the ${orgName} Student Services Directory:`,
    "",
    url,
    "",
    "This link works once and expires in 15 minutes.",
    "If you did not request this email, you can ignore it.",
  ].join("\n");
  const safeOrg = escapeHtml(orgName);
  const safeUrl = escapeHtml(url);
  const crestUrl = escapeHtml(new URL("/pc-email-logo.png?v=4", url).href);
  // Match the directory masthead and paper palette with inline styles for email clients.
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
  </head>
  <body style="margin: 0; padding: 0; background: #eee8d7;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#eee8d7">
      <tr>
        <td align="center" style="padding: 24px 12px;">
          <!--[if mso]><table role="presentation" width="560" cellspacing="0" cellpadding="0" border="0"><tr><td><![endif]-->
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width: 560px; font-family: Arial, sans-serif; color: #172033;">
            <tr>
              <td bgcolor="#0f326b" style="padding: 20px 24px; border-bottom: 5px solid #ffce58;">
                <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td width="58" valign="middle" style="padding-right: 14px;">
                      <img src="${crestUrl}" width="58" height="58" alt="" style="display: block; border: 0;">
                    </td>
                    <td valign="middle">
                      <p style="margin: 0 0 4px; color: #ffffff; font-size: 13px; font-weight: bold; line-height: 1.3;">${safeOrg}</p>
                      <p style="margin: 0; color: #ffce58; font-family: 'Arial Narrow', Arial, sans-serif; font-size: 22px; font-weight: bold; line-height: 1.1; text-transform: uppercase;">Student Services Directory</p>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td bgcolor="#faf6e8" style="padding: 26px 24px 24px; border: 1px solid #ddd3b9; border-top: 0;">
                <h1 style="margin: 0 0 10px; font-family: Georgia, serif; font-size: 30px; line-height: 1.15; color: #172033;">Sign in to the directory</h1>
                <p style="margin: 0 0 20px; font-size: 16px; line-height: 1.5;">This link works once and expires in 15 minutes.</p>
                <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td bgcolor="#16448c" style="border-radius: 8px; mso-padding-alt: 12px 24px;">
                      <a href="${safeUrl}" style="display: inline-block; padding: 12px 24px; mso-padding-alt: 0; border-radius: 8px; color: #ffffff; font-family: Arial, sans-serif; font-size: 16px; font-weight: bold; line-height: 22px; text-decoration: none;">Sign in</a>
                    </td>
                  </tr>
                </table>
                <div style="margin-top: 24px; padding-top: 16px; border-top: 1px solid #ddd3b9; color: #4b5870; font-size: 14px; line-height: 1.5;">
                  <p style="margin: 0 0 6px;">If the button doesn&rsquo;t work, copy and paste this link into your browser.</p>
                  <p style="margin: 0 0 16px; word-break: break-all;"><a href="${safeUrl}" style="color: #16448c; text-decoration: underline; word-break: break-all;">${safeUrl}</a></p>
                  <p style="margin: 0;">If you didn&rsquo;t ask for this link, you can ignore this email.</p>
                </div>
              </td>
            </tr>
          </table>
          <!--[if mso]></td></tr></table><![endif]-->
        </td>
      </tr>
    </table>
  </body>
</html>`;
  return { subject, text, html };
}

export const RESEND_API_URL = "https://api.resend.com/emails";
export const RESEND_TIMEOUT_MS = 10_000;

/** What a visitor sees when the email provider refuses the send. */
export const EMAIL_UNAVAILABLE_MESSAGE = "We couldn't send the email just now. Try again in a few minutes.";
/** What a visitor sees when the provider may or may not have accepted it (timeout, lost response). */
export const EMAIL_UNCONFIRMED_MESSAGE =
  "We couldn't confirm the email was sent. Check your inbox, or try again in a few minutes.";

/**
 * How a failed send ended, in `AppError.details.delivery`: "refused" means the
 * provider answered and did not send; "unknown" means it may have sent.
 */
export type DeliveryOutcome = "refused" | "unknown";

export function deliveryOutcome(error: unknown): DeliveryOutcome | undefined {
  if (!(error instanceof AppError) || typeof error.details !== "object" || error.details === null) return undefined;
  const delivery = (error.details as { delivery?: unknown }).delivery;
  return delivery === "refused" || delivery === "unknown" ? delivery : undefined;
}

/**
 * Provider error text can quote the recipient; keep it out of the logs. The
 * known recipient goes first (any case, plain or JSON-escaped), then any
 * whitespace-free run containing "@". Applied to the whole text before it is
 * shortened, so a cut can't leave part of an address behind.
 */
export function redactForLog(text: string, recipient: string, maxLength = 300): string {
  let out = text.slice(0, 20_000);
  for (const form of [recipient, JSON.stringify(recipient).slice(1, -1)]) {
    if (form) out = out.replace(new RegExp(form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "[address]");
  }
  // One linear pass: any whitespace-delimited run containing "@" goes.
  return out
    .split(/(\s+)/)
    .map((part) => (part.includes("@") ? "[address]" : part))
    .join("")
    .slice(0, maxLength);
}

/**
 * POST one email to Resend. A refusal or network failure is logged here with
 * Resend's status and message (addresses redacted), then surfaces as a 503
 * with a safe message, so a misconfigured domain shows up in the logs instead
 * of as an anonymous 500. Only a 4xx answer means Resend definitely did not
 * send; after a 5xx, timeout or dropped connection it may have.
 */
async function postToResend(
  env: Env,
  fetchFn: typeof fetch,
  email: { to: string; subject: string; text: string; html: string },
): Promise<void> {
  const apiKey = env.RESEND_API_KEY?.trim();
  const from = env.MAGIC_LINK_FROM?.trim();
  if (!apiKey) throw new AppError("not_configured", "RESEND_API_KEY is not set.");
  if (!from) throw new AppError("not_configured", "MAGIC_LINK_FROM is not set.");

  let response: Response;
  try {
    response = await fetchFn(RESEND_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from, to: [email.to], subject: email.subject, text: email.text, html: email.html }),
      signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
    });
  } catch (error) {
    // A timeout or dropped connection can follow an accepted send.
    const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    console.error(`[email] Resend request failed, delivery unknown: ${redactForLog(reason, email.to)}`);
    throw new AppError("unavailable", EMAIL_UNCONFIRMED_MESSAGE, { delivery: "unknown" });
  }

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    const detail = redactForLog(body || response.statusText, email.to);
    const refused = response.status >= 400 && response.status < 500;
    console.error(
      `[email] Resend failed (${response.status}${refused ? "" : ", delivery unknown"}): ${detail}`,
    );
    throw refused
      ? new AppError("unavailable", EMAIL_UNAVAILABLE_MESSAGE, { delivery: "refused" })
      : new AppError("unavailable", EMAIL_UNCONFIRMED_MESSAGE, { delivery: "unknown" });
  }
}

/**
 * Resend free-tier sender (100 emails/day, 3,000/month).
 * Requires RESEND_API_KEY and MAGIC_LINK_FROM (e.g.
 * "Greenwich Public School P&C <noreply@greenwichpnc.org.au>").
 */
export function resendSender(
  env: Env = process.env,
  fetchFn: typeof fetch = fetch,
): MagicLinkSender {
  return {
    name: "resend",
    async send({ to, url }) {
      const orgName = env.SITE_ORGANISATION?.trim() || "Greenwich Public School P&C";
      const { subject, text, html } = magicLinkEmailBodies(url, orgName);
      await postToResend(env, fetchFn, { to, subject, text, html });
      return {};
    },
  };
}

/**
 * Seam for an optional Google Workspace Gmail API sender (#8).
 * Not implemented; Resend free tier is the active email sender.
 */
export function gmailSender(): MagicLinkSender {
  return {
    name: "gmail",
    async send() {
      throw new AppError("not_configured", "The Gmail API sender is not set up yet (#8).");
    },
  };
}

export interface EmailPayload {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface EmailTransport {
  readonly name: string;
  sendEmail(payload: EmailPayload): Promise<SendResult>;
}

export function consoleEmailTransport(log: (line: string) => void = console.info): EmailTransport {
  return {
    name: "console",
    async sendEmail({ to, subject, text }) {
      log(`[email] to=${to} subject=${JSON.stringify(subject)} body=${JSON.stringify(text.slice(0, 200))}`);
      return {};
    },
  };
}

export function resendEmailTransport(
  env: Env = process.env,
  fetchFn: typeof fetch = fetch,
): EmailTransport {
  return {
    name: "resend",
    async sendEmail({ to, subject, text, html }) {
      await postToResend(env, fetchFn, { to, subject, text, html });
      return {};
    },
  };
}

function configuredSenderName(env: Env): string {
  const explicit = env.MAGIC_LINK_SENDER?.trim();
  const choice = explicit || (env.RESEND_API_KEY?.trim() ? "resend" : "console");
  if (choice === "console" && (env.VERCEL || (isProduction(env) && !testHooksEnabled(env)))) {
    throw new AppError("not_configured", "Configure an email sender for this deployment.");
  }
  return choice;
}

export function configuredEmailTransport(env: Env = process.env, fetchFn: typeof fetch = fetch): EmailTransport {
  const choice = configuredSenderName(env);
  switch (choice) {
    case "console":
      return consoleEmailTransport();
    case "resend":
      return resendEmailTransport(env, fetchFn);
    case "gmail":
      return {
        name: "gmail",
        async sendEmail() {
          throw new AppError("not_configured", "The Gmail API sender is not set up yet (#8).");
        },
      };
    default:
      throw new Error(`Unknown MAGIC_LINK_SENDER: ${choice}`);
  }
}

/**
 * The sender chosen by MAGIC_LINK_SENDER. When unset, uses "resend" if
 * RESEND_API_KEY is configured, otherwise "console" for local development.
 */
export function configuredSender(env: Env = process.env, fetchFn: typeof fetch = fetch): MagicLinkSender {
  const choice = configuredSenderName(env);
  switch (choice) {
    case "console":
      return consoleSender();
    case "resend":
      return resendSender(env, fetchFn);
    case "gmail":
      return gmailSender();
    default:
      throw new Error(`Unknown MAGIC_LINK_SENDER: ${choice}`);
  }
}
