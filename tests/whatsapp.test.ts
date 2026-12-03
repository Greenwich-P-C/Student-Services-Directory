import { createHmac, randomBytes } from "node:crypto";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { POST as collectRoute } from "@/app/api/auth/whatsapp/collect/route";
import { GET as meRoute } from "@/app/api/auth/me/route";
import { GET as ownListingsRoute } from "@/app/api/business/listings/route";
import { GET as verifyWebhook, POST as webhook } from "@/app/api/whatsapp/webhook/route";
import { addAllowlistPhone } from "@/lib/admin/allowlist";
import { pendingWhatsAppCookieName, sessionCookieName } from "@/lib/auth/cookies";
import { createPhoneSession, deleteAllSessions, deleteSession, sessionEmail, sessionIdentity } from "@/lib/auth/tokens";
import { getViewer } from "@/lib/auth/viewer";
import {
  codeFromMessage,
  collectWhatsAppSignIn,
  inboundTextMessages,
  pendingWhatsAppSignIn,
  recordWhatsAppMessage,
  signInMessageText,
  startWhatsAppSignIn,
  unrecognisedText,
  validWebhookSignature,
  WHATSAPP_CALLER_LIMIT,
  WHATSAPP_CLOCK_SKEW_S,
  WHATSAPP_REPLY_MONTHLY_CAP,
  WHATSAPP_REPLY_WINDOW_DAYS,
  reserveReply,
  WHATSAPP_CODE_TTL_MS,
  hashCaller,
  WHATSAPP_START_LIMIT,
  whatsAppLink,
  whatsAppSimulationEnabled,
} from "@/lib/auth/whatsapp";
import { migrate, MIGRATIONS_DIR } from "@/lib/db/migrate";
import { DEV_EMAIL_HASH_KEY, hashEmail } from "@/lib/email-hash";
import { extractPhones, hashPhone, normalizePhone } from "@/lib/phone";
import { FICTIONAL_MOBILES } from "@/lib/seed";
import { databaseUrl } from "./global-setup";
import { setupTestDb } from "./helpers/db";
import { cookieFor, NOW, phoneCookieFor, request } from "./helpers/fixtures";

const db = setupTestDb();
const [PARENT, OTHER] = FICTIONAL_MOBILES;
const APP_SECRET = "test-app-secret-not-real";
/** Documentation-only addresses (RFC 5737). */
const CALLER = "203.0.113.7";

/** A text message from `from` (wa_id digits) in Meta's webhook shape. */
/** `sentAt` defaults to now: Meta stamps each message with its send time. */
function webhookPayload(from: string, body: string, phoneNumberId = "1234567890", sentAt = new Date()) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "0",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "61491570313", phone_number_id: phoneNumberId },
              contacts: [{ profile: { name: "Test" }, wa_id: from }],
              messages: [{ from, id: "wamid.test", timestamp: String(Math.floor(sentAt.getTime() / 1000)), type: "text", text: { body } }],
            },
          },
        ],
      },
    ],
  };
}

function signed(payload: unknown, secret = APP_SECRET): Request {
  const body = JSON.stringify(payload);
  const signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  return new Request("http://localhost:3000/api/whatsapp/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature-256": signature },
    body,
  });
}

describe("phone numbers", () => {
  it("normalises Australian numbers, however they are written, to E.164", () => {
    for (const raw of ["0491 570 006", "+61 491 570 006", "61491570006", "491570006", "(0491) 570-006", "+61 (0)491 570 006", "0061491570006", "‪+61 491 570 006‬"]) {
      expect(normalizePhone(raw), raw).toBe("+61491570006");
    }
    for (const bad of ["", "12345", "0491 570", "+61 491 570 0066", "phone", "+0 123 456 789", 61491570006, null]) {
      expect(normalizePhone(bad), String(bad)).toBeNull();
    }
  });

  it("hashes the normalised number with the key, separately from emails", () => {
    expect(hashPhone("0491 570 006")).toEqual(hashPhone("+61491570006"));
    expect(hashPhone(PARENT)).toHaveLength(32);
    expect(Buffer.compare(hashPhone(PARENT, { EMAIL_HASH_KEY: "k".repeat(40) }), hashPhone(PARENT))).not.toBe(0);
    // The "phone:" prefix keeps a number from ever matching an email's hash.
    const plain = createHmac("sha256", DEV_EMAIL_HASH_KEY).update(PARENT).digest();
    expect(Buffer.compare(plain, hashPhone(PARENT))).not.toBe(0);
    expect(() => hashPhone("nope")).toThrow();
  });

  it("pulls numbers out of pasted text and drops everything else", () => {
    expect(extractPhones("Alex 0491 570 006\nSam: +61 491 570 156, Jo +61491570006; 999")).toEqual({
      phones: ["+61491570006", "+61491570156"],
      duplicatesCollapsed: 1,
      invalidSkipped: 0,
    });
  });
});

describe("sign-in codes", () => {
  it("finds the code in a message however it was typed", () => {
    expect(codeFromMessage(signInMessageText("K7P-4QX"))).toBe("K7P-4QX");
    expect(codeFromMessage("k7p4qx")).toBe("K7P-4QX");
    expect(codeFromMessage("hello, code is k7p-4qx thanks")).toBe("K7P-4QX");
    expect(codeFromMessage("Sign me in to the directory")).toBeNull();
    expect(codeFromMessage("ABCDEFG")).toBeNull();
    expect(codeFromMessage(undefined)).toBeNull();
  });

  it("builds a wa.me link with the message typed in, only when the business number is set", () => {
    expect(whatsAppLink("K7P-4QX", { WHATSAPP_BUSINESS_NUMBER: "0491 570 313" })).toBe(
      "https://wa.me/61491570313?text=Sign%20me%20in%20to%20the%20directory%3A%20K7P-4QX",
    );
    expect(whatsAppLink("K7P-4QX", {})).toBeNull();
  });

  it("allows simulated messages only off Vercel, in development or with E2E hooks", () => {
    expect(whatsAppSimulationEnabled({ NODE_ENV: "development" })).toBe(true);
    expect(whatsAppSimulationEnabled({ NODE_ENV: "production" })).toBe(false);
    expect(whatsAppSimulationEnabled({ NODE_ENV: "production", E2E_TEST_HOOKS: "1" })).toBe(true);
    expect(whatsAppSimulationEnabled({ NODE_ENV: "development", VERCEL: "1" })).toBe(false);
  });
});

describe("WhatsApp sign-in", () => {
  it("signs a listed parent's browser in once the code arrives from WhatsApp, and only once", async () => {
    await addAllowlistPhone(db.pool, PARENT);
    const started = await startWhatsAppSignIn(db.pool, CALLER, NOW);
    expect(started.code).toMatch(/^[A-Z2-9]{3}-[A-Z2-9]{3}$/);
    expect(await collectWhatsAppSignIn(db.pool, started.cookie, NOW)).toEqual({ status: "pending", code: started.code });

    expect(await recordWhatsAppMessage(db.pool, { from: "61491570006", text: signInMessageText(started.code) }, NOW)).toBe(
      "matched",
    );
    // Someone else sending the same code later changes nothing.
    expect(await recordWhatsAppMessage(db.pool, { from: "61491570156", text: started.code }, NOW)).toBe("unknown_code");

    const result = await collectWhatsAppSignIn(db.pool, started.cookie, NOW);
    expect(result.status).toBe("signed-in");
    if (result.status !== "signed-in") return;
    expect(await sessionIdentity(db.pool, result.sessionSecret, NOW)).toEqual({
      kind: "phone",
      phoneHash: hashPhone(PARENT),
      proofSeq: expect.any(Number),
    });
    // A phone session has no email, and the email reader refuses it.
    expect(await sessionEmail(db.pool, result.sessionSecret, NOW)).toBeNull();
    expect(await collectWhatsAppSignIn(db.pool, started.cookie, NOW)).toEqual({ status: "expired" });
  });

  it("refuses sign-in for an unrecognised WhatsApp number without creating a session, even on a second collect or late list addition", async () => {
    const started = await startWhatsAppSignIn(db.pool, CALLER, NOW);
    expect(await recordWhatsAppMessage(db.pool, { from: "61491570156", text: signInMessageText(started.code) }, NOW)).toBe(
      "unrecognised",
    );
    // Code is consumed and no phone hash was stored for the unrecognised sender.
    expect(await recordWhatsAppMessage(db.pool, { from: "61491570156", text: started.code }, NOW)).toBe("unknown_code");
    // `pendingWhatsAppSignIn` reports `refused: true` so reloading shows the refusal and retry replaces it.
    expect(await pendingWhatsAppSignIn(db.pool, started.cookie, NOW)).toMatchObject({
      code: started.code,
      matched: true,
      refused: true,
    });
    expect(await collectWhatsAppSignIn(db.pool, started.cookie, NOW)).toEqual({ status: "unrecognised" });
    // A second collector (e.g. another waiting tab or racing button) still sees "unrecognised", not "expired".
    expect(await collectWhatsAppSignIn(db.pool, started.cookie, NOW)).toEqual({ status: "unrecognised" });
    // Adding the number after the webhook already refused it still keeps browser and WhatsApp in agreement.
    await addAllowlistPhone(db.pool, OTHER);
    expect(await collectWhatsAppSignIn(db.pool, started.cookie, NOW)).toEqual({ status: "unrecognised" });
    const { rows } = await db.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM auth_sessions");
    expect(rows[0]!.n).toBe(0);
    // Once the code expires, collection reports expired.
    expect(await collectWhatsAppSignIn(db.pool, started.cookie, new Date(NOW.getTime() + WHATSAPP_CODE_TTL_MS + 1000))).toEqual({
      status: "expired",
    });
  });

  it("refuses collection and stays unrecognised on retry if a parent is removed before collecting", async () => {
    await addAllowlistPhone(db.pool, PARENT);
    const started = await startWhatsAppSignIn(db.pool, CALLER, NOW);
    expect(await recordWhatsAppMessage(db.pool, { from: "61491570006", text: started.code }, NOW)).toBe("matched");
    await db.pool.query("DELETE FROM allowlist_phones WHERE phone_hash = $1", [hashPhone(PARENT)]);
    expect(await collectWhatsAppSignIn(db.pool, started.cookie, NOW)).toEqual({ status: "unrecognised" });
    expect(await collectWhatsAppSignIn(db.pool, started.cookie, NOW)).toEqual({ status: "unrecognised" });
    const { rows } = await db.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM auth_sessions");
    expect(rows[0]!.n).toBe(0);
  });

  it("stores no code, secret or number in readable form", async () => {
    await addAllowlistPhone(db.pool, PARENT);
    const started = await startWhatsAppSignIn(db.pool, CALLER, NOW);
    await recordWhatsAppMessage(db.pool, { from: "61491570006", text: started.code }, NOW);
    const { rows } = await db.pool.query("SELECT row_to_json(w)::text AS t FROM whatsapp_sign_ins w");
    const dump = rows.map((r) => r.t).join(" ");
    for (const secret of [started.code, started.code.replace("-", ""), started.cookie.split(".")[0]!, "491570006"]) {
      expect(dump).not.toContain(secret);
    }
  });

  it("expires codes, and refuses a cookie whose code doesn't match its secret", async () => {
    const started = await startWhatsAppSignIn(db.pool, CALLER, NOW);
    const later = new Date(NOW.getTime() + WHATSAPP_CODE_TTL_MS + 1000);
    expect(await recordWhatsAppMessage(db.pool, { from: "61491570006", text: started.code }, later)).toBe("unknown_code");
    expect(await collectWhatsAppSignIn(db.pool, started.cookie, later)).toEqual({ status: "expired" });

    const fresh = await startWhatsAppSignIn(db.pool, CALLER, NOW);
    const [secret] = fresh.cookie.split(".");
    const other = fresh.code === "AAA-AAA" ? "BBB-BBB" : "AAA-AAA";
    expect(await pendingWhatsAppSignIn(db.pool, `${secret}.${other}`, NOW)).toBeNull();
    expect(await pendingWhatsAppSignIn(db.pool, "garbage", NOW)).toBeNull();
    expect(await pendingWhatsAppSignIn(db.pool, fresh.cookie, NOW)).toMatchObject({ code: fresh.code, matched: false });
  });

  it("ignores messages without a code or from an unreadable sender", async () => {
    expect(await recordWhatsAppMessage(db.pool, { from: "61491570006", text: "hi" }, NOW)).toBe("no_code");
    expect(await recordWhatsAppMessage(db.pool, { from: "12", text: "K7P-4QX" }, NOW)).toBe("bad_sender");
    expect(await recordWhatsAppMessage(db.pool, { from: "61491570006", text: "K7P-4QX" }, NOW)).toBe("unknown_code");
  });

  it("limits each caller, so one client can't lock other parents out", async () => {
    for (let i = 0; i < WHATSAPP_CALLER_LIMIT; i++) await startWhatsAppSignIn(db.pool, CALLER, NOW);
    await expect(startWhatsAppSignIn(db.pool, CALLER, NOW)).rejects.toMatchObject({ code: "rate_limited" });
    // Another caller is unaffected.
    const other = await startWhatsAppSignIn(db.pool, "198.51.100.9", NOW);
    // Only codes still waiting count: a finished sign-in frees its caller's slot.
    const shared = "192.0.2.44";
    const waiting = [];
    for (let i = 0; i < WHATSAPP_CALLER_LIMIT; i++) waiting.push(await startWhatsAppSignIn(db.pool, shared, NOW));
    await expect(startWhatsAppSignIn(db.pool, shared, NOW)).rejects.toMatchObject({ code: "rate_limited" });
    await recordWhatsAppMessage(db.pool, { from: "61491570006", text: waiting[0]!.code }, NOW);
    await expect(startWhatsAppSignIn(db.pool, shared, NOW)).resolves.toBeTruthy();
    expect(other.code).toBeTruthy();
    // The window moves on.
    await expect(startWhatsAppSignIn(db.pool, CALLER, new Date(NOW.getTime() + WHATSAPP_CODE_TTL_MS + 1000))).resolves.toBeTruthy();
    // The table holds only a keyed hash of the address.
    const { rows } = await db.pool.query("SELECT row_to_json(w)::text AS t FROM whatsapp_sign_ins w");
    expect(rows.map((r) => r.t).join(" ")).not.toContain("203.0.113");
    expect(Buffer.compare(hashCaller(CALLER), hashCaller("198.51.100.9"))).not.toBe(0);
  });

  it("counts callers without a trusted address as one caller", async () => {
    for (let i = 0; i < WHATSAPP_CALLER_LIMIT; i++) await startWhatsAppSignIn(db.pool, null, NOW);
    await expect(startWhatsAppSignIn(db.pool, null, NOW)).rejects.toMatchObject({ code: "rate_limited" });
    await expect(startWhatsAppSignIn(db.pool, CALLER, NOW)).resolves.toBeTruthy();
  });

  it("caps how many sign-ins can start in one window across all callers", async () => {
    await db.pool.query(
      `INSERT INTO whatsapp_sign_ins (browser_hash, code_hash, caller_hash, created_at, expires_at)
       SELECT sha256(('b' || g)::bytea), sha256(('c' || g)::bytea), sha256(('a' || g)::bytea), $1, $2
         FROM generate_series(1, $3) g`,
      [NOW, new Date(NOW.getTime() + WHATSAPP_CODE_TTL_MS), WHATSAPP_START_LIMIT],
    );
    await expect(startWhatsAppSignIn(db.pool, CALLER, NOW)).rejects.toMatchObject({ code: "rate_limited" });
    // The window moves on.
    await expect(startWhatsAppSignIn(db.pool, CALLER, new Date(NOW.getTime() + WHATSAPP_CODE_TTL_MS + 1000))).resolves.toBeTruthy();
  });

  it("keeps a matched code collectable when opening the session fails", async () => {
    await addAllowlistPhone(db.pool, PARENT);
    const started = await startWhatsAppSignIn(db.pool, CALLER, NOW);
    await recordWhatsAppMessage(db.pool, { from: "61491570006", text: started.code }, NOW);
    await db.pool.query(`
      CREATE FUNCTION fail_phone_session() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'session insert failed'; END $$;
      CREATE TRIGGER fail_phone_session BEFORE INSERT ON auth_sessions
        FOR EACH ROW WHEN (NEW.phone_hash IS NOT NULL) EXECUTE FUNCTION fail_phone_session();`);
    try {
      await expect(collectWhatsAppSignIn(db.pool, started.cookie, NOW)).rejects.toThrow(/session insert failed/);
    } finally {
      await db.pool.query("DROP TRIGGER fail_phone_session ON auth_sessions; DROP FUNCTION fail_phone_session();");
    }
    // The failed attempt rolled back, so the same browser can still collect.
    expect((await collectWhatsAppSignIn(db.pool, started.cookie, NOW)).status).toBe("signed-in");
  });

  it("gives a listed parent's number the right to like, and nothing else", async () => {
    await addAllowlistPhone(db.pool, PARENT);
    const listed = await phoneCookieFor(db.pool, PARENT);
    const unlisted = await phoneCookieFor(db.pool, OTHER);
    const viewer = await getViewer(db.pool, new Headers({ cookie: listed }));
    expect(viewer).toMatchObject({ email: null, isApprovedParent: true, isAdmin: false, businessId: null });
    expect((await getViewer(db.pool, new Headers({ cookie: unlisted })))?.isApprovedParent).toBe(false);

    const me = await (await meRoute(request("GET", "/api/auth/me", { cookie: listed }))).json();
    expect(me.viewer).toEqual({ email: null, isAdmin: false, isApprovedParent: true, businessId: null });
    // Business features need an email sign-in.
    expect((await ownListingsRoute(request("GET", "/api/business/listings", { cookie: listed }))).status).toBe(403);
    expect((await ownListingsRoute(request("GET", "/api/business/listings", { cookie: await cookieFor(db.pool, "o@example.test") }))).status).toBe(200);

    // Signing out deletes a phone session too.
    const bearer = listed.slice(`${sessionCookieName()}=`.length);
    await deleteSession(db.pool, bearer);
    expect(await getViewer(db.pool, new Headers({ cookie: listed }))).toBeNull();
  });

  it("signs a phone out everywhere without touching other numbers or email sessions", async () => {
    const phone = await phoneCookieFor(db.pool, PARENT);
    const sameNumber = await phoneCookieFor(db.pool, PARENT);
    const otherNumber = await phoneCookieFor(db.pool, OTHER);
    const business = await cookieFor(db.pool, "o@example.test");
    expect(await deleteAllSessions(db.pool, phone.slice(`${sessionCookieName()}=`.length), NOW)).toBe(2);
    expect(await getViewer(db.pool, new Headers({ cookie: sameNumber }))).toBeNull();
    expect(await getViewer(db.pool, new Headers({ cookie: otherNumber }))).not.toBeNull();
    expect(await getViewer(db.pool, new Headers({ cookie: business }))).not.toBeNull();
  });

  it("refuses a session row that holds both an email and a phone", async () => {
    await expect(
      db.pool.query(
        "INSERT INTO auth_sessions (token_hash, email_hash, phone_hash, created_at, expires_at) VALUES ($1, $2, $3, now(), now())",
        [randomBytes(32), hashEmail("a@example.test"), hashPhone(PARENT)],
      ),
    ).rejects.toThrow(/auth_sessions_one_identity/);
    const { secret } = await createPhoneSession(db.pool, hashPhone(PARENT), NOW);
    expect(secret).toMatch(/^[\w-]{43}$/);
  });
});

describe("collect route", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it.each(["test", "production"])("reports pending, then sets and clears cookies in %s", async (nodeEnv) => {
    vi.stubEnv("NODE_ENV", nodeEnv);
    vi.stubEnv("EMAIL_HASH_KEY", DEV_EMAIL_HASH_KEY);
    await addAllowlistPhone(db.pool, PARENT);
    const started = await startWhatsAppSignIn(db.pool, CALLER, NOW);
    const cookie = `${pendingWhatsAppCookieName()}=${started.cookie}`;
    const pending = await collectRoute(request("POST", "/api/auth/whatsapp/collect", { cookie }));
    expect(await pending.json()).toEqual({ status: "pending", code: started.code });

    await recordWhatsAppMessage(db.pool, { from: "61491570006", text: started.code }, NOW);
    const done = await collectRoute(request("POST", "/api/auth/whatsapp/collect", { cookie }));
    expect(await done.json()).toEqual({ status: "signed-in" });
    const cookies = done.headers.getSetCookie();
    if (nodeEnv === "production") {
      expect(cookies[0]).toMatch(/^__Host-ssd_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=31536000; Secure$/);
      expect(cookies.slice(1)).toEqual([
        "ssd_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure",
        "ssd_wa_pending=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure",
        "__Host-ssd_wa_pending=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure",
      ]);
    } else {
      expect(cookies[0]).toMatch(/^ssd_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=31536000$/);
      expect(cookies[1]).toBe("ssd_wa_pending=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
    }

    expect(await (await collectRoute(request("POST", "/api/auth/whatsapp/collect", { cookie }))).json()).toEqual({
      status: "expired",
    });
    // The "I've sent it" button and the poll raced, and this request lost:
    // the browser already holds the new session, so it reports success.
    const session = cookies[0]!.split(";")[0]!;
    const raced = await collectRoute(request("POST", "/api/auth/whatsapp/collect", { cookie: `${cookie}; ${session}` }));
    expect(await raced.json()).toEqual({ status: "signed-in" });
    // An expired answer never clears the pending cookie: another tab may own it now.
    expect(raced.headers.getSetCookie()).toEqual([]);
    // An email session doesn't count.
    const business = await cookieFor(db.pool, "o@example.test");
    expect(
      await (await collectRoute(request("POST", "/api/auth/whatsapp/collect", { cookie: `${cookie}; ${business}` }))).json(),
    ).toEqual({ status: "expired" });
    // Another site can't drive it.
    const cross = await collectRoute(request("POST", "/api/auth/whatsapp/collect", { cookie, origin: "https://evil.example" }));
    expect(cross.status).toBe(403);

    // An unrecognised number sets no session cookie and leaves the pending cookie alone so
    // another waiting tab in the same browser also gets "unrecognised" rather than "expired".
    const stranger = await startWhatsAppSignIn(db.pool, CALLER, NOW);
    const strangerCookie = `${pendingWhatsAppCookieName()}=${stranger.cookie}`;
    await recordWhatsAppMessage(db.pool, { from: "61491570156", text: stranger.code }, NOW);
    const refused = await collectRoute(request("POST", "/api/auth/whatsapp/collect", { cookie: strangerCookie }));
    expect(await refused.json()).toEqual({ status: "unrecognised" });
    expect(refused.headers.getSetCookie()).toEqual([]);
    const secondRefused = await collectRoute(request("POST", "/api/auth/whatsapp/collect", { cookie: strangerCookie }));
    expect(await secondRefused.json()).toEqual({ status: "unrecognised" });
  });
});

describe("Meta webhook", () => {
  beforeEach(() => {
    vi.stubEnv("WHATSAPP_APP_SECRET", APP_SECRET);
    vi.stubEnv("WHATSAPP_VERIFY_TOKEN", "verify-me");
    vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "1234567890");
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("answers Meta's subscription check only with the right token", async () => {
    const ok = await verifyWebhook(
      new Request("http://localhost:3000/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=12345"),
    );
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("12345");
    const wrong = await verifyWebhook(
      new Request("http://localhost:3000/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=12345"),
    );
    expect(wrong.status).toBe(403);
  });

  it("checks Meta's signature over the raw body", () => {
    expect(validWebhookSignature("{}", `sha256=${createHmac("sha256", "s").update("{}").digest("hex")}`, "s")).toBe(true);
    expect(validWebhookSignature("{}", `sha256=${createHmac("sha256", "s").update("{ }").digest("hex")}`, "s")).toBe(false);
    expect(validWebhookSignature("{}", null, "s")).toBe(false);
    expect(validWebhookSignature("{}", "sha256=zz", "s")).toBe(false);
  });

  it("refuses unsigned or wrongly signed posts, and needs an app secret", async () => {
    const started = await startWhatsAppSignIn(db.pool, CALLER, new Date());
    const payload = webhookPayload("61491570006", started.code);
    expect((await webhook(signed(payload, "wrong-secret"))).status).toBe(401);
    vi.stubEnv("WHATSAPP_APP_SECRET", "");
    expect((await webhook(signed(payload))).status).toBe(501);
    expect(await collectWhatsAppSignIn(db.pool, started.cookie)).toEqual({ status: "pending", code: started.code });
  });

  it("matches a signed message's code, replies once when a token is set, and ignores other numbers", async () => {
    await addAllowlistPhone(db.pool, PARENT);
    const started = await startWhatsAppSignIn(db.pool, CALLER, new Date());
    // Sent to a different business number on the same app: ignored.
    expect((await webhook(signed(webhookPayload("61491570006", started.code, "999")))).status).toBe(200);
    expect(await collectWhatsAppSignIn(db.pool, started.cookie)).toEqual({ status: "pending", code: started.code });

    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "token-not-real");
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    expect((await webhook(signed(webhookPayload("61491570006", started.code)))).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/^https:\/\/graph\.facebook\.com\/v[\d.]+\/1234567890\/messages$/);
    expect(JSON.parse(String(init.body))).toMatchObject({ messaging_product: "whatsapp", to: "61491570006", type: "text" });

    // Meta redelivers the same message: no second reply.
    expect((await webhook(signed(webhookPayload("61491570006", started.code)))).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await collectWhatsAppSignIn(db.pool, started.cookie)).status).toBe("signed-in");

    // An unrecognised number gets the not-recognised reply once and no session.
    const stranger = await startWhatsAppSignIn(db.pool, CALLER, new Date());
    expect((await webhook(signed(webhookPayload("61491570156", stranger.code)))).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, strangerInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(JSON.parse(String(strangerInit.body))).toMatchObject({
      messaging_product: "whatsapp",
      to: "61491570156",
      type: "text",
      text: { body: unrecognisedText("Greenwich Public School P&C") },
    });
    expect((await webhook(signed(webhookPayload("61491570156", stranger.code)))).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await collectWhatsAppSignIn(db.pool, stranger.cookie)).toEqual({ status: "unrecognised" });
  });

  it("refuses a message sent before its code was issued, such as a late redelivery", async () => {
    await addAllowlistPhone(db.pool, PARENT);
    await addAllowlistPhone(db.pool, OTHER);
    const started = await startWhatsAppSignIn(db.pool, CALLER, NOW);
    const before = new Date(NOW.getTime() - (WHATSAPP_CLOCK_SKEW_S + 5) * 1000);
    const late = { from: "61491570006", text: started.code };
    expect(await recordWhatsAppMessage(db.pool, { ...late, sentAt: before }, NOW)).toBe("unknown_code");
    // Within the allowed clock difference, or with no send time (simulated), it matches.
    const skewed = new Date(NOW.getTime() - (WHATSAPP_CLOCK_SKEW_S - 5) * 1000);
    expect(await recordWhatsAppMessage(db.pool, { ...late, sentAt: skewed }, NOW)).toBe("matched");
    const other = await startWhatsAppSignIn(db.pool, CALLER, NOW);
    expect(await recordWhatsAppMessage(db.pool, { from: "61491570156", text: other.code }, NOW)).toBe("matched");
  });

  it("ignores a webhook message without Meta's send time", async () => {
    const started = await startWhatsAppSignIn(db.pool, CALLER, new Date());
    const payload = webhookPayload("61491570006", started.code);
    delete (payload.entry[0]!.changes[0]!.value.messages[0] as { timestamp?: string }).timestamp;
    expect((await webhook(signed(payload))).status).toBe(200);
    expect(await collectWhatsAppSignIn(db.pool, started.cookie)).toEqual({ status: "pending", code: started.code });
  });

  it("stops replying at the free allowance cap over any 32 UTC days, and signs in anyway", async () => {
    await addAllowlistPhone(db.pool, PARENT);
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "token-not-real");
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    // Replies sent 31 days ago still count: a Meta month in the account's
    // time zone can span that many UTC days.
    const now = new Date();
    const day = (offset: number) => new Date(now.getTime() - offset * 86_400_000).toISOString().slice(0, 10);
    await db.pool.query("INSERT INTO whatsapp_reply_quota (utc_day, replies_sent) VALUES ($1, $2), ($3, 1)", [
      day(WHATSAPP_REPLY_WINDOW_DAYS - 1),
      WHATSAPP_REPLY_MONTHLY_CAP - 1,
      day(0),
    ]);
    const started = await startWhatsAppSignIn(db.pool, CALLER, now);
    expect((await webhook(signed(webhookPayload("61491570006", started.code)))).status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await collectWhatsAppSignIn(db.pool, started.cookie)).status).toBe("signed-in");
    // A day later the oldest day leaves the window and replies resume.
    expect(await reserveReply(db.pool, new Date(now.getTime() + 86_400_000))).toBe(true);
  });

  it("never reserves more replies than the cap, even when called at once", async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, () => reserveReply(db.pool, NOW)),
    );
    expect(results.filter(Boolean)).toHaveLength(20);
    await db.pool.query("UPDATE whatsapp_reply_quota SET replies_sent = $1", [WHATSAPP_REPLY_MONTHLY_CAP - 3]);
    const capped = await Promise.all(Array.from({ length: 10 }, () => reserveReply(db.pool, NOW)));
    expect(capped.filter(Boolean)).toHaveLength(3);
  });

  it("still signs in when the courtesy reply fails", async () => {
    await addAllowlistPhone(db.pool, PARENT);
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "token-not-real");
    // Meta's error body can echo the recipient; none of it may reach the logs except numeric codes.
    const metaError = { error: { message: "Recipient 61491570006 is not valid", code: 131026, error_subcode: 2494010 } };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(metaError), { status: 400 })));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const started = await startWhatsAppSignIn(db.pool, CALLER, new Date());
    expect((await webhook(signed(webhookPayload("61491570006", started.code)))).status).toBe(200);
    expect(errors).toHaveBeenCalled();
    const logged = errors.mock.calls.map((args) => args.map((a) => (a instanceof Error ? a.message : String(a))).join(" ")).join("\n");
    expect(logged).toContain("HTTP 400, Meta error 131026/2494010");
    expect(logged).not.toContain("491570006");
    errors.mockRestore();
    expect((await collectWhatsAppSignIn(db.pool, started.cookie)).status).toBe("signed-in");
  });

  it("reads only text messages from the payload", () => {
    const payload = webhookPayload("61491570006", "K7P-4QX", "1234567890", new Date("2026-11-20T00:00:00Z"));
    (payload.entry[0]!.changes[0]!.value.messages as unknown[]).push(
      { from: "61491570156", type: "image", image: { id: "1" } },
      { from: "61491570156", type: "text" },
    );
    expect(inboundTextMessages(payload)).toEqual([
      { from: "61491570006", text: "K7P-4QX", phoneNumberId: "1234567890", sentAt: new Date("2026-11-20T00:00:00Z") },
    ]);
    expect(inboundTextMessages({ entry: [{ changes: [{ field: "statuses", value: {} }] }] })).toEqual([]);
    expect(inboundTextMessages(null)).toEqual([]);
  });
});

describe("migration 0013", () => {
  const server = inject("testServerUrl");
  const created: string[] = [];
  let through12: string | undefined;

  afterAll(async () => {
    if (through12) await rm(through12, { recursive: true, force: true });
    const admin = new pg.Client({ connectionString: server });
    await admin.connect();
    for (const name of created) await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  });

  it("replaces the email list with a phone list, resets likes, keeps business sessions and stays readable by the previous build", async () => {
    const name = `ssd_test_mig13_${randomBytes(6).toString("hex")}`;
    const admin = new pg.Client({ connectionString: server });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    created.push(name);
    const url = databaseUrl(server, name);

    through12 = await mkdtemp(path.join(os.tmpdir(), "ssd-mig13-"));
    for (const file of await readdir(MIGRATIONS_DIR)) {
      if (/^\d{4}_.+\.sql$/.test(file) && file < "0013") await copyFile(path.join(MIGRATIONS_DIR, file), path.join(through12, file));
    }
    const env = { EMAIL_HASH_KEY: DEV_EMAIL_HASH_KEY };
    await migrate(url, through12, env, NOW);

    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      const { rows } = await client.query<{ id: string }>(
        `WITH b AS (INSERT INTO businesses (email) VALUES ('owner@example.test') RETURNING id)
         INSERT INTO listings (business_id) SELECT id FROM b RETURNING id`,
      );
      await client.query("INSERT INTO allowlist_emails (email_hash) VALUES ($1)", [hashEmail("p@example.test")]);
      await client.query("INSERT INTO likes (listing_id, email_hash, created_at) VALUES ($1, $2, now())", [
        rows[0]!.id,
        hashEmail("p@example.test"),
      ]);
      await client.query(
        "INSERT INTO auth_sessions (token_hash, email_hash, created_at, expires_at) VALUES ($1, $2, now(), now() + interval '1 day')",
        [randomBytes(32), hashEmail("owner@example.test")],
      );

      // 0012's sign-in budget and per-requester rows are untouched.
      await client.query("INSERT INTO magic_link_quota (utc_day, links_sent) VALUES ('2026-11-20', 7)");
      await client.query(
        `INSERT INTO auth_tokens (token_hash, email_hash, requester_hash, created_at, expires_at)
         VALUES ($1, $2, $3, now(), now() + interval '15 minutes')`,
        [randomBytes(32), hashEmail("owner@example.test"), randomBytes(32)],
      );

      // Later migrations may follow; 0013 runs first.
      expect((await migrate(url, MIGRATIONS_DIR, env, NOW))[0]).toBe("0013_whatsapp_parent_sign_in.sql");

      expect((await client.query("SELECT count(*)::int AS n FROM allowlist_emails")).rows[0].n).toBe(0);
      expect((await client.query("SELECT count(*)::int AS n FROM allowlist_phones")).rows[0].n).toBe(0);
      expect((await client.query("SELECT count(*)::int AS n FROM likes")).rows[0].n).toBe(0);

      // The previous build keeps serving on this schema until promotion, and
      // again after a rollback. Its queries (verbatim from before 0013) still
      // run: likes count zero and nobody is on its list.
      const listingId = rows[0]!.id;
      const phoneHash = hashPhone("+61491570006");
      await client.query("INSERT INTO allowlist_phones (phone_hash) VALUES ($1)", [phoneHash]);
      // The new build's like, as src/lib/likes.ts writes it.
      await client.query("INSERT INTO likes (listing_id, phone_hash, email_hash, created_at) VALUES ($1, $2, $2, now())", [listingId, phoneHash]);
      // 0013 only adds: the original key and its column are still there.
      expect((await client.query(
        `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'likes_pkey'`,
      )).rows).toEqual([{ def: "PRIMARY KEY (listing_id, email_hash)" }]);
      const oldEmail = hashEmail("p@example.test");
      const oldCount = await client.query(
        `SELECT (SELECT count(*)::int FROM likes k
                   JOIN allowlist_emails a ON a.email_hash = k.email_hash
                  WHERE k.listing_id = $1) AS like_count`,
        [listingId],
      );
      expect(oldCount.rows).toEqual([{ like_count: 0 }]);
      expect((await client.query("SELECT EXISTS (SELECT 1 FROM allowlist_emails WHERE email_hash = $1) AS p", [oldEmail])).rows).toEqual([{ p: false }]);
      expect((await client.query("SELECT listing_id FROM likes WHERE email_hash = $1 AND listing_id = ANY($2::uuid[])", [oldEmail, [listingId]])).rows).toEqual([]);
      await client.query("DELETE FROM likes WHERE listing_id = $1::uuid AND email_hash = $2", [listingId, oldEmail]);
      // The old build's like write, verbatim, still parses and runs: it
      // re-checks the now empty email list, so it inserts nothing and raises
      // no error, even for a request that passed its check before 0013.
      const oldLike = await client.query(
        `INSERT INTO likes (listing_id, email_hash, created_at)
         SELECT $1, $2, $3
          WHERE EXISTS (SELECT 1 FROM allowlist_emails WHERE email_hash = $2)
         ON CONFLICT DO NOTHING`,
        [listingId, oldEmail, new Date()],
      );
      expect(oldLike.rowCount).toBe(0);
      expect((await client.query("SELECT count(*)::int AS n FROM allowlist_emails")).rows[0].n).toBe(0);
      // The new build's like survives the old build's queries.
      expect((await client.query("SELECT count(*)::int AS n FROM likes")).rows[0].n).toBe(1);

      // An old admin page can still add an email during the cutover. The old
      // build's like for it then succeeds with no phone hash, and the new
      // build's count (joined on phone_hash) never includes it.
      await client.query("INSERT INTO allowlist_emails (email_hash) VALUES ($1)", [oldEmail]);
      const lateLike = await client.query(
        `INSERT INTO likes (listing_id, email_hash, created_at)
         SELECT $1, $2, $3
          WHERE EXISTS (SELECT 1 FROM allowlist_emails WHERE email_hash = $2)
         ON CONFLICT DO NOTHING`,
        [listingId, oldEmail, new Date()],
      );
      expect(lateLike.rowCount).toBe(1);
      const newCount = await client.query(
        `SELECT count(*)::int AS n FROM likes k JOIN allowlist_phones a ON a.phone_hash = k.phone_hash WHERE k.listing_id = $1`,
        [listingId],
      );
      expect(newCount.rows).toEqual([{ n: 1 }]);
      await client.query("DELETE FROM likes WHERE phone_hash IS NULL");
      await client.query("TRUNCATE allowlist_emails");
      expect((await client.query("SELECT email_hash, phone_hash FROM auth_sessions")).rows).toEqual([
        { email_hash: hashEmail("owner@example.test"), phone_hash: null },
      ]);
      expect((await client.query("SELECT links_sent FROM magic_link_quota")).rows).toEqual([{ links_sent: 7 }]);
      expect((await client.query("SELECT count(requester_hash)::int AS n FROM auth_tokens")).rows[0].n).toBe(1);
    } finally {
      await client.end();
    }
  });
});
