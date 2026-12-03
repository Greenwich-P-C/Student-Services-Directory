import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as requestRoute } from "@/app/api/auth/request/route";
import { POST as verifyRoute } from "@/app/api/auth/verify/route";
import { POST as signoutRoute } from "@/app/api/auth/signout/route";
import { GET as meRoute } from "@/app/api/auth/me/route";
import { completeSignIn, requestSignIn, requesterAddress, safeNextPath } from "@/lib/auth/sign-in";
import type { MagicLinkMessage, MagicLinkSender } from "@/lib/auth/senders";
import {
  bearerSecretHash,
  createSession,
  deleteAllSessions,
  hashRequester,
  hashSecret,
  issueMagicLinkToken,
  MAGIC_LINK_DAILY_CAP,
  MAGIC_LINK_LIMIT,
  MAGIC_LINK_MONTHLY_CAP,
  MAGIC_LINK_REQUESTER_LIMIT,
  SESSION_TTL_MS,
  sessionEmail,
} from "@/lib/auth/tokens";
import { AppError } from "@/lib/errors";
import { getViewer } from "@/lib/auth/viewer";
import { DEV_EMAIL_HASH_KEY, emailHashKey, hashEmail, openEmail, sealEmail } from "@/lib/email-hash";
import { setupTestDb } from "./helpers/db";
import { makeAdmin, NOW, request } from "./helpers/fixtures";

const db = setupTestDb();

/** A fake sender: proves routes don't care which sender delivers the link. */
function fakeSender(): MagicLinkSender & { sent: MagicLinkMessage[] } {
  const sent: MagicLinkMessage[] = [];
  return { name: "fake", sent, send: async (m) => (sent.push(m), {}) };
}

function tokenFrom(url: string): string {
  return new URL(url).searchParams.get("token")!;
}

describe("magic-link tokens", () => {
  it("issues a working link for any email, lowercased, through whichever sender is given", async () => {
    const sender = fakeSender();
    await requestSignIn(db.pool, {
      email: "  New.Person@Example.TEST ",
      sender,
      now: NOW,
    });
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]!.to).toBe("new.person@example.test");
    expect(sender.sent[0]!.url).toMatch(/^http:\/\/localhost:3000\/auth\/verify\?token=/);

    const signedIn = await completeSignIn(db.pool, tokenFrom(sender.sent[0]!.url), NOW);
    expect(signedIn?.email).toBe("new.person@example.test");
  });

  it("stores only a SHA-256 hash of the token", async () => {
    const issued = await issueMagicLinkToken(db.pool, "someone@example.test", NOW);
    const { rows } = await db.pool.query("SELECT token_hash FROM auth_tokens");
    expect(rows).toHaveLength(1);
    const secret = issued.token.split(".")[0]!;
    expect(Buffer.compare(rows[0].token_hash, hashSecret(secret))).toBe(0);
    expect(Buffer.compare(rows[0].token_hash, bearerSecretHash(issued.token)!)).toBe(0);
    expect(rows[0].token_hash.toString("utf8")).not.toContain(secret);
  });

  it("stores only hashes in tokens and sessions, with the email riding in the link and cookie", async () => {
    const sender = fakeSender();
    await requestSignIn(db.pool, { email: "Private.Parent@Example.test", sender, now: NOW });
    const signedIn = await completeSignIn(db.pool, tokenFrom(sender.sent[0]!.url), NOW);
    expect(signedIn?.email).toBe("private.parent@example.test");

    const dump = await db.pool.query(
      `SELECT string_agg(t, ' ') AS all FROM (
         SELECT row_to_json(a)::text AS t FROM auth_tokens a
         UNION ALL SELECT row_to_json(s)::text FROM auth_sessions s) x`,
    );
    expect(String(dump.rows[0].all).toLowerCase()).not.toContain("private.parent");
    const { rows } = await db.pool.query("SELECT email_hash FROM auth_sessions");
    expect(rows).toEqual([{ email_hash: hashEmail("private.parent@example.test") }]);
    for (const table of ["auth_tokens", "auth_sessions"]) {
      const { rows: cols } = await db.pool.query<{ column_name: string }>(
        "SELECT column_name FROM information_schema.columns WHERE table_name = $1 ORDER BY column_name",
        [table],
      );
      expect(cols.map((c) => c.column_name).filter((c) => /email/.test(c))).toEqual(["email_hash"]);
    }
    // The cookie carries the sealed email; the server reads it from there.
    expect(await sessionEmail(db.pool, signedIn!.sessionSecret, NOW)).toBe("private.parent@example.test");
  });

  it("refuses a cookie whose holder reseals a different email under their own secret", async () => {
    const { secret: bearer } = await createSession(db.pool, "real.parent@example.test", NOW);
    const ownSecret = bearer.split(".")[0]!;
    const forged = `${ownSecret}.${sealEmail(ownSecret, "admin@example.test").toString("base64url")}`;
    expect(await sessionEmail(db.pool, forged, NOW)).toBeNull();
    expect(await sessionEmail(db.pool, `${ownSecret}.AAAA`, NOW)).toBeNull();
    expect(await sessionEmail(db.pool, ownSecret, NOW)).toBeNull();
    expect(await sessionEmail(db.pool, bearer, NOW)).toBe("real.parent@example.test");
  });

  it("can't read a session's email with the wrong secret or tampered bytes", async () => {
    const sealed = sealEmail("a".repeat(43), "someone@example.test");
    expect(openEmail("a".repeat(43), sealed)).toBe("someone@example.test");
    expect(openEmail("b".repeat(43), sealed)).toBeNull();
    const tampered = Buffer.from(sealed);
    tampered[tampered.length - 1]! ^= 1;
    expect(openEmail("a".repeat(43), tampered)).toBeNull();
    // A link or cookie alone isn't enough: opening also needs the server's key.
    expect(openEmail("a".repeat(43), sealed, { EMAIL_HASH_KEY: "z".repeat(40) })).toBeNull();
  });

  it("treats a bearer sealing something other than an address as invalid, not a server error", async () => {
    // Real rows exist for these secrets, so the sealed payload is what's judged.
    const session = await createSession(db.pool, "odd@example.test", NOW);
    const sessionSecret = session.secret.split(".")[0]!;
    const issued = await issueMagicLinkToken(db.pool, "odd@example.test", NOW);
    const linkSecret = issued.token.split(".")[0]!;
    for (const junk of ["not an address", "Odd@Example.test"]) {
      const forgedCookie = `${sessionSecret}.${sealEmail(sessionSecret, junk).toString("base64url")}`;
      await expect(sessionEmail(db.pool, forgedCookie, NOW)).resolves.toBeNull();
      const forgedLink = `${linkSecret}.${sealEmail(linkSecret, junk).toString("base64url")}`;
      await expect(completeSignIn(db.pool, forgedLink, NOW)).resolves.toBeNull();
    }
    // A damaged copy didn't spend the real link.
    expect((await completeSignIn(db.pool, issued.token, NOW))?.email).toBe("odd@example.test");
    expect(await completeSignIn(db.pool, issued.token, NOW)).toBeNull();
  });

  it("signs in with the longest internationalised address the app accepts", async () => {
    // 239 code units but 695 UTF-8 bytes, since each 界 takes three.
    const email = `p@${"界".repeat(45)}.${"界".repeat(45)}.${"界".repeat(45)}.${"界".repeat(45)}.${"界".repeat(48)}.test`;
    expect(email.length).toBeLessThanOrEqual(254);
    const issued = await issueMagicLinkToken(db.pool, email, NOW);
    expect((await completeSignIn(db.pool, issued.token, NOW))?.email).toBe(email);
  });

  it("works once: a used link fails and creates no session", async () => {
    const { token } = await issueMagicLinkToken(db.pool, "once@example.test", NOW);
    expect(await completeSignIn(db.pool, token, NOW)).not.toBeNull();
    expect(await completeSignIn(db.pool, token, NOW)).toBeNull();
    const { rows } = await db.pool.query("SELECT count(*)::int AS n FROM auth_sessions");
    expect(rows[0].n).toBe(1);
  });

  it("expires after 15 minutes and then creates no session", async () => {
    const { token } = await issueMagicLinkToken(db.pool, "late@example.test", NOW);
    const later = new Date(NOW.getTime() + 15 * 60 * 1000);
    expect(await completeSignIn(db.pool, token, later)).toBeNull();
    const { rows } = await db.pool.query("SELECT count(*)::int AS n FROM auth_sessions");
    expect(rows[0].n).toBe(0);
  });

  it("needs EMAIL_HASH_KEY in production and keys the hash with it", () => {
    expect(() => emailHashKey({ NODE_ENV: "production" })).toThrow(/EMAIL_HASH_KEY/);
    expect(() => emailHashKey({ EMAIL_HASH_KEY: "too-short" })).toThrow(/32 characters/);
    expect(emailHashKey({ NODE_ENV: "test" })).toBe(DEV_EMAIL_HASH_KEY);
    const other = { EMAIL_HASH_KEY: "x".repeat(40), NODE_ENV: "production" };
    expect(hashEmail("a@example.test", other)).toHaveLength(32);
    expect(Buffer.compare(hashEmail("a@example.test", other), hashEmail("a@example.test"))).not.toBe(0);
  });

  it("rejects garbage tokens", async () => {
    expect(await completeSignIn(db.pool, "not-a-token", NOW)).toBeNull();
    expect(await completeSignIn(db.pool, "x".repeat(43), NOW)).toBeNull();
  });

  it("throttles link requests per email", async () => {
    for (let i = 0; i < MAGIC_LINK_LIMIT; i++) await issueMagicLinkToken(db.pool, "spam@example.test", NOW);
    await expect(issueMagicLinkToken(db.pool, "spam@example.test", NOW)).rejects.toMatchObject({ code: "rate_limited" });
    const later = new Date(NOW.getTime() + 16 * 60 * 1000);
    await expect(issueMagicLinkToken(db.pool, "spam@example.test", later)).resolves.toBeTruthy();
  });

  it("holds the limit when requests for one email arrive at once", async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () => issueMagicLinkToken(db.pool, "burst@example.test", NOW)),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(MAGIC_LINK_LIMIT);
    const { rows } = await db.pool.query("SELECT count(*)::int AS n FROM auth_tokens WHERE email_hash = $1", [
      hashEmail("burst@example.test"),
    ]);
    expect(rows[0].n).toBe(MAGIC_LINK_LIMIT);
  });

  it("withdraws a link the sender fails to deliver, so it neither works nor uses up the limit", async () => {
    const delivered: MagicLinkMessage[] = [];
    const failing: MagicLinkSender = {
      name: "failing",
      send: async (m) => {
        delivered.push(m);
        throw new AppError("unavailable", "We couldn't send the email just now.");
      },
    };
    for (let i = 0; i < MAGIC_LINK_LIMIT + 2; i++) {
      await expect(
        requestSignIn(db.pool, { email: "unlucky@example.test", sender: failing, now: NOW }),
      ).rejects.toMatchObject({ code: "unavailable" });
    }
    expect((await db.pool.query("SELECT count(*)::int AS n FROM auth_tokens")).rows[0].n).toBe(0);
    expect((await db.pool.query("SELECT COALESCE(sum(links_sent), 0)::int AS n FROM magic_link_quota")).rows[0].n).toBe(0);
    expect(await completeSignIn(db.pool, tokenFrom(delivered[0]!.url), NOW)).toBeNull();

    const sender = fakeSender();
    await requestSignIn(db.pool, { email: "unlucky@example.test", sender, now: NOW });
    expect(sender.sent).toHaveLength(1);
  });

  it("keeps a link valid and counted when delivery is unknown, since the provider may have sent it", async () => {
    const delivered: MagicLinkMessage[] = [];
    const timedOut: MagicLinkSender = {
      name: "timed-out",
      send: async (m) => {
        delivered.push(m);
        throw new AppError("unavailable", "We couldn't confirm the email was sent.", { delivery: "unknown" });
      },
    };
    await expect(requestSignIn(db.pool, { email: "maybe@example.test", sender: timedOut, now: NOW })).rejects.toMatchObject({
      code: "unavailable",
    });
    expect((await db.pool.query("SELECT COALESCE(sum(links_sent), 0)::int AS n FROM magic_link_quota")).rows[0].n).toBe(1);
    expect((await completeSignIn(db.pool, tokenFrom(delivered[0]!.url), NOW))?.email).toBe("maybe@example.test");
  });

  it("drops links that expired over a day ago when issuing a new one", async () => {
    const lastWeek = new Date(NOW.getTime() - 7 * 24 * 60 * 60 * 1000);
    const stale = await issueMagicLinkToken(db.pool, "old@example.test", lastWeek);
    const recent = await issueMagicLinkToken(db.pool, "recent@example.test", new Date(NOW.getTime() - 60 * 60 * 1000));
    await issueMagicLinkToken(db.pool, "new@example.test", NOW);
    const { rows } = await db.pool.query<{ token_hash: Buffer }>("SELECT token_hash FROM auth_tokens");
    const kept = rows.map((r) => r.token_hash.toString("hex"));
    expect(kept).not.toContain(bearerSecretHash(stale.token)!.toString("hex"));
    expect(kept).toContain(bearerSecretHash(recent.token)!.toString("hex"));
    expect(kept).toHaveLength(2);
  });

  it("withdraws the link when building its URL fails before anything is sent", async () => {
    const sender = fakeSender();
    await expect(
      requestSignIn(db.pool, { email: "nourl@example.test", sender, now: NOW, env: { NODE_ENV: "production" } }),
    ).rejects.toThrow(/APP_BASE_URL/);
    expect(sender.sent).toHaveLength(0);
    expect((await db.pool.query("SELECT count(*)::int AS n FROM auth_tokens")).rows[0].n).toBe(0);
    expect((await db.pool.query("SELECT COALESCE(sum(links_sent), 0)::int AS n FROM magic_link_quota")).rows[0].n).toBe(0);
  });

  it("caps sign-in links per UTC day across all addresses, and resets the next day", async () => {
    const day = NOW.toISOString().slice(0, 10);
    await db.pool.query("INSERT INTO magic_link_quota (utc_day, links_sent) VALUES ($1, $2)", [
      day,
      MAGIC_LINK_DAILY_CAP - 1,
    ]);
    await issueMagicLinkToken(db.pool, "first@example.test", NOW);
    await expect(issueMagicLinkToken(db.pool, "second@example.test", NOW)).rejects.toMatchObject({
      code: "rate_limited",
      message: expect.stringMatching(/Sign-in emails are paused/),
    });
    const tomorrow = new Date(NOW.getTime() + 24 * 60 * 60 * 1000);
    await expect(issueMagicLinkToken(db.pool, "second@example.test", tomorrow)).resolves.toBeTruthy();
  });

  it("caps sign-in links per UTC month", async () => {
    // Spread the month's allowance over earlier days so no single day is full.
    const monthStart = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), 1));
    await db.pool.query("INSERT INTO magic_link_quota (utc_day, links_sent) VALUES ($1, $2)", [
      monthStart.toISOString().slice(0, 10),
      MAGIC_LINK_MONTHLY_CAP,
    ]);
    await expect(issueMagicLinkToken(db.pool, "monthly@example.test", NOW)).rejects.toMatchObject({
      code: "rate_limited",
    });
    const nextMonth = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth() + 1, 2));
    await expect(issueMagicLinkToken(db.pool, "monthly@example.test", nextMonth)).resolves.toBeTruthy();
  });

  it("caps links requested from one IP address, whatever the email, storing only a keyed hash of it", async () => {
    for (let i = 0; i < MAGIC_LINK_REQUESTER_LIMIT; i++) {
      await issueMagicLinkToken(db.pool, `visitor${i}@example.test`, NOW, { requester: "203.0.113.7" });
    }
    await expect(
      issueMagicLinkToken(db.pool, "one-more@example.test", NOW, { requester: "203.0.113.7" }),
    ).rejects.toMatchObject({ code: "rate_limited", message: expect.stringMatching(/this connection/) });
    await expect(
      issueMagicLinkToken(db.pool, "one-more@example.test", NOW, { requester: "198.51.100.2" }),
    ).resolves.toBeTruthy();
    await expect(issueMagicLinkToken(db.pool, "no-address@example.test", NOW)).resolves.toBeTruthy();
    const later = new Date(NOW.getTime() + 61 * 60 * 1000);
    await expect(
      issueMagicLinkToken(db.pool, "one-more@example.test", later, { requester: "203.0.113.7" }),
    ).resolves.toBeTruthy();

    const dump = await db.pool.query("SELECT string_agg(row_to_json(a)::text, ' ') AS all FROM auth_tokens a");
    expect(String(dump.rows[0].all)).not.toContain("203.0.113.7");
    const { rows } = await db.pool.query("SELECT count(*)::int AS n FROM auth_tokens WHERE requester_hash = $1", [
      hashRequester("203.0.113.7"),
    ]);
    expect(rows[0].n).toBe(MAGIC_LINK_REQUESTER_LIMIT + 1);
  });

  it("trusts the requester's IP address only on Vercel, which sets the header itself", () => {
    const headers = new Headers({ "x-vercel-forwarded-for": "203.0.113.7, 10.0.0.1", "x-forwarded-for": "198.51.100.9" });
    expect(requesterAddress(headers, {})).toBeNull();
    expect(requesterAddress(headers, { VERCEL: "1" })).toBe("203.0.113.7");
    expect(requesterAddress(new Headers({ "x-forwarded-for": "198.51.100.9" }), { VERCEL: "1" })).toBe("198.51.100.9");
    expect(requesterAddress(new Headers(), { VERCEL: "1" })).toBeNull();
  });

  it("only keeps same-site relative next paths", () => {
    expect(safeNextPath("/business")).toBe("/business");
    expect(safeNextPath("//evil.example")).toBe("/");
    expect(safeNextPath("https://evil.example")).toBe("/");
    expect(safeNextPath("/\\evil.example")).toBe("/");
    expect(safeNextPath(undefined)).toBe("/");
  });
});

describe("sessions and roles", () => {
  it("lasts a year, so it survives browser restarts", async () => {
    const { token } = await issueMagicLinkToken(db.pool, "parent@example.test", NOW);
    const signedIn = (await completeSignIn(db.pool, token, NOW))!;
    expect(signedIn.expiresAt.getTime() - NOW.getTime()).toBe(SESSION_TTL_MS);
    const in364Days = new Date(NOW.getTime() + 364 * 24 * 3600 * 1000);
    expect(await sessionEmail(db.pool, signedIn.sessionSecret, in364Days)).toBe("parent@example.test");
    const in366Days = new Date(NOW.getTime() + 366 * 24 * 3600 * 1000);
    expect(await sessionEmail(db.pool, signedIn.sessionSecret, in366Days)).toBeNull();
  });

  it("gives admin access only to emails on the admin list", async () => {
    await makeAdmin(db.pool, "admin@example.test");
    for (const [email, isAdmin] of [
      ["Admin@Example.test", true],
      ["parent@example.test", false],
    ] as const) {
      const { token } = await issueMagicLinkToken(db.pool, email, NOW);
      const s = (await completeSignIn(db.pool, token, NOW))!;
      const viewer = await getViewer(db.pool, new Headers({ cookie: `ssd_session=${s.sessionSecret}` }), NOW);
      expect(viewer?.isAdmin).toBe(isAdmin);
    }
  });

  it("signs one account out on every device, leaving other accounts signed in", async () => {
    const phone = await createSession(db.pool, "parent@example.test", NOW);
    const laptop = await createSession(db.pool, "parent@example.test", NOW);
    const other = await createSession(db.pool, "other@example.test", NOW);

    expect(await deleteAllSessions(db.pool, "not-a-bearer", NOW)).toBe(0);
    expect(await deleteAllSessions(db.pool, laptop.secret, NOW)).toBe(2);
    expect(await sessionEmail(db.pool, phone.secret, NOW)).toBeNull();
    expect(await sessionEmail(db.pool, laptop.secret, NOW)).toBeNull();
    expect(await sessionEmail(db.pool, other.secret, NOW)).toBe("other@example.test");
  });
});

describe("auth routes", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    vi.stubEnv("MAGIC_LINK_SENDER", undefined);
    vi.stubEnv("RESEND_API_KEY", undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("logs the link in development, then signs in with a long-lived HttpOnly cookie, and signs out", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const res = await requestRoute(request("POST", "/api/auth/request", { body: { email: "dev@example.test", next: "/business" } }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true });
    const line = String(log.mock.calls.at(-1)?.[0]);
    expect(line).toContain("to=dev@example.test");
    const url = new URL(line.slice(line.indexOf("url=") + 4));
    expect(url.searchParams.get("next")).toBe("/business");

    const verify = await verifyRoute(
      request("POST", "/api/auth/verify", { body: { token: url.searchParams.get("token"), next: "/business" } }),
    );
    expect(verify.status).toBe(200);
    expect(await verify.json()).toMatchObject({ ok: true, email: "dev@example.test", next: "/business" });
    const cookie = verify.headers.get("set-cookie")!;
    expect(cookie).toMatch(/^ssd_session=[\w-]{43}\.[\w-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=31536000/);

    const sessionCookie = cookie.split(";")[0]!;
    const me = await (await meRoute(request("GET", "/api/auth/me", { cookie: sessionCookie }))).json();
    // Account fields only: the email hash never leaves the server.
    expect(me.viewer).toEqual({ email: "dev@example.test", isAdmin: false, isApprovedParent: false, businessId: null });

    const out = await signoutRoute(request("POST", "/api/auth/signout", { cookie: sessionCookie }));
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
    const after = await (await meRoute(request("GET", "/api/auth/me", { cookie: sessionCookie }))).json();
    expect(after.viewer).toBeNull();
  });

  it("refuses a reused token with 400 and no cookie", async () => {
    const { token } = await issueMagicLinkToken(db.pool, "reuse@example.test", NOW);
    await verifyRoute(request("POST", "/api/auth/verify", { body: { token } }));
    const again = await verifyRoute(request("POST", "/api/auth/verify", { body: { token } }));
    expect(again.status).toBe(400);
    expect(again.headers.get("set-cookie")).toBeNull();
  });

  it("sets and clears a host-only secure production cookie and ignores the old name", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("EMAIL_HASH_KEY", DEV_EMAIL_HASH_KEY);
    const { token } = await issueMagicLinkToken(db.pool, "provider@example.test", NOW);
    const verify = await verifyRoute(request("POST", "/api/auth/verify", { body: { token } }));
    const [header, ...legacyClears] = verify.headers.getSetCookie();
    expect(header).toMatch(/^__Host-ssd_session=[\w.-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=31536000; Secure$/);
    expect(legacyClears).toEqual([
      "ssd_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure",
      "ssd_wa_pending=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure",
    ]);
    const cookie = header!.split(";")[0]!;
    const legacy = cookie.replace("__Host-", "");
    const me = async (cookie: string) => (await meRoute(request("GET", "/api/auth/me", { cookie }))).json();
    expect((await me(legacy)).viewer).toBeNull();
    expect((await me(`${legacy}; ${cookie}`)).viewer.email).toBe("provider@example.test");

    const out = await signoutRoute(request("POST", "/api/auth/signout", { cookie }));
    expect(out.headers.getSetCookie()).toEqual([
      "__Host-ssd_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure",
      ...legacyClears,
    ]);
    expect((await me(cookie)).viewer).toBeNull();
  });

  it("answers 503 with a safe message, not 500, when Resend refuses the send, and keeps no token", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("MAGIC_LINK_FROM", "noreply@example.test");
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"message":"domain is not verified"}', { status: 403 })));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await requestRoute(request("POST", "/api/auth/request", { body: { email: "parent@example.test" } }));
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body).toMatchObject({ error: "unavailable", message: expect.stringMatching(/couldn't send the email/) });
      expect(JSON.stringify(body)).not.toContain("not verified");
      expect(String(log.mock.calls[0]?.[0])).toContain("Resend failed (403)");
      expect((await db.pool.query("SELECT count(*)::int AS n FROM auth_tokens")).rows[0].n).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("refuses cross-site posts", async () => {
    const res = await requestRoute(
      request("POST", "/api/auth/request", { body: { email: "x@example.test" }, origin: "https://evil.example" }),
    );
    expect(res.status).toBe(403);
  });

  it("rejects an invalid email", async () => {
    const res = await requestRoute(request("POST", "/api/auth/request", { body: { email: "nope" } }));
    expect(res.status).toBe(400);
  });

  it("answers 400, not 500, to a JSON body that isn't an object", async () => {
    for (const body of [null, [], 42, "text"]) {
      expect((await requestRoute(request("POST", "/api/auth/request", { body }))).status).toBe(400);
      expect((await verifyRoute(request("POST", "/api/auth/verify", { body }))).status).toBe(400);
    }
  });
});
