import { timingSafeEqual } from "node:crypto";
import {
  inboundTextMessages,
  recordWhatsAppMessage,
  sendSignInConfirmation,
  sendUnrecognisedReply,
  validWebhookSignature,
} from "@/lib/auth/whatsapp";
import { getDb } from "@/lib/db/pool";
import { json } from "@/lib/http";

/*
 * Meta's WhatsApp Cloud API webhook. Meta calls GET once to verify the
 * subscription, then POSTs every inbound message. Only text messages that
 * carry a live sign-in code do anything. See README "WhatsApp sign-in".
 */

/** Meta's payloads are small; anything far larger isn't from Meta. */
const MAX_BODY_CHARS = 1_000_000;

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Subscription check: echo hub.challenge when hub.verify_token matches WHATSAPP_VERIFY_TOKEN. */
export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const expected = process.env.WHATSAPP_VERIFY_TOKEN?.trim();
  const token = params.get("hub.verify_token") ?? "";
  const challenge = params.get("hub.challenge") ?? "";
  if (!expected || params.get("hub.mode") !== "subscribe" || !sameText(token, expected) || !/^[\w-]{1,200}$/.test(challenge)) {
    return new Response("Forbidden", { status: 403 });
  }
  return new Response(challenge, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
}

export async function POST(request: Request): Promise<Response> {
  const appSecret = process.env.WHATSAPP_APP_SECRET?.trim();
  if (!appSecret) return json({ error: "not_configured" }, { status: 501 });
  const raw = await request.text();
  if (raw.length > MAX_BODY_CHARS) return json({ error: "too_large" }, { status: 413 });
  if (!validWebhookSignature(raw, request.headers.get("x-hub-signature-256"), appSecret)) {
    return json({ error: "bad_signature" }, { status: 401 });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return json({ error: "bad_request" }, { status: 400 });
  }

  const ownNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  const db = getDb();
  for (const message of inboundTextMessages(payload)) {
    // Ignore messages to any other number on the same Meta app.
    if (ownNumberId && message.phoneNumberId !== ownNumberId) continue;
    // Meta stamps every message with its send time; without one, the
    // freshness check in recordWhatsAppMessage can't run, so ignore it.
    if (!message.sentAt) continue;
    const outcome = await recordWhatsAppMessage(db, message);
    if (outcome !== "matched" && outcome !== "unrecognised") continue;
    try {
      if (outcome === "matched") await sendSignInConfirmation(db, message.from);
      else await sendUnrecognisedReply(db, message.from);
    } catch (error) {
      // The message is already recorded; a failed courtesy reply mustn't make Meta retry it.
      console.error(error);
    }
  }
  // Always 200 for a signed payload, or Meta retries it for days.
  return json({ ok: true });
}
