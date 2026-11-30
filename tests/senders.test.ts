import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  configuredEmailTransport,
  configuredSender,
  deliveryOutcome,
  EMAIL_UNAVAILABLE_MESSAGE,
  EMAIL_UNCONFIRMED_MESSAGE,
  redactForLog,
  RESEND_API_URL,
  resendSender,
} from "@/lib/auth/senders";
import { requestSignIn } from "@/lib/auth/sign-in";
import { setupTestDb } from "./helpers/db";
import { NOW } from "./helpers/fixtures";

const db = setupTestDb();

describe("configured sender", () => {
  it("defaults to the console sender when RESEND_API_KEY is unset", () => {
    expect(configuredSender({}).name).toBe("console");
  });

  it("auto-selects resend when RESEND_API_KEY is set and MAGIC_LINK_SENDER is unset", () => {
    expect(configuredSender({ RESEND_API_KEY: "re_test_123" }).name).toBe("resend");
  });

  it("respects an explicit MAGIC_LINK_SENDER=console even when RESEND_API_KEY is set", () => {
    expect(configuredSender({ MAGIC_LINK_SENDER: "console", RESEND_API_KEY: "re_test_123" }).name).toBe("console");
  });

  it.each([
    { NODE_ENV: "production" },
    { NODE_ENV: "production", MAGIC_LINK_SENDER: "console", RESEND_API_KEY: "re_test_123" },
    { NODE_ENV: "production", E2E_TEST_HOOKS: "1", VERCEL: "1" },
  ])("refuses console logging on a deployment with %j", (env) => {
    expect(() => configuredSender(env)).toThrow("Configure an email sender for this deployment.");
    expect(() => configuredEmailTransport(env)).toThrow("Configure an email sender for this deployment.");
  });

  it("keeps the console sender for the local end-to-end production build", () => {
    const env = { NODE_ENV: "production", E2E_TEST_HOOKS: "1" };
    expect(configuredSender(env).name).toBe("console");
    expect(configuredEmailTransport(env).name).toBe("console");
  });

  it("keeps the Gmail API seam failing clearly until configured", async () => {
    const sender = configuredSender({ MAGIC_LINK_SENDER: "gmail" });
    expect(sender.name).toBe("gmail");
    await expect(sender.send({ to: "a@example.test", url: "http://x", expiresAt: NOW })).rejects.toMatchObject({
      code: "not_configured",
    });
  });

  it("refuses an unknown sender name", () => {
    expect(() => configuredSender({ MAGIC_LINK_SENDER: "carrier-pigeon" })).toThrow();
  });
});

describe("Resend sender", () => {
  it("fails clearly when RESEND_API_KEY or MAGIC_LINK_FROM is missing", async () => {
    await expect(
      resendSender({ MAGIC_LINK_FROM: "Directory <noreply@example.test>" }).send({
        to: "parent@example.test",
        url: "https://example.test/auth/verify?token=abc",
        expiresAt: NOW,
      }),
    ).rejects.toMatchObject({ code: "not_configured" });

    await expect(
      resendSender({ RESEND_API_KEY: "re_test_123" }).send({
        to: "parent@example.test",
        url: "https://example.test/auth/verify?token=abc",
        expiresAt: NOW,
      }),
    ).rejects.toMatchObject({ code: "not_configured" });
  });

  it("posts a text and HTML magic-link email to Resend", async () => {
    const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
    const fakeFetch = vi.fn<typeof fetch>(async (input, init) => {
      calls.push({ input, init });
      return new Response(JSON.stringify({ id: "email_123" }), { status: 200 });
    });

    const sender = resendSender(
      {
        RESEND_API_KEY: "re_test_secret",
        MAGIC_LINK_FROM: "Greenwich P&C <noreply@greenwichpnc.org.au>",
        SITE_ORGANISATION: "Greenwich Public School P&C",
      },
      fakeFetch,
    );

    const url = "https://greenwichpnc.org.au/auth/verify?token=tok123&next=%2Fbusiness";
    await sender.send({ to: "parent@example.test", url, expiresAt: NOW });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.input).toBe(RESEND_API_URL);
    expect(calls[0]!.init?.method).toBe("POST");
    expect(calls[0]!.init?.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0]!.init?.headers).toEqual({
      Authorization: "Bearer re_test_secret",
      "Content-Type": "application/json",
    });

    const payload = JSON.parse(String(calls[0]!.init?.body));
    expect(payload.from).toBe("Greenwich P&C <noreply@greenwichpnc.org.au>");
    expect(payload.to).toEqual(["parent@example.test"]);
    expect(payload.subject).toContain("Greenwich Public School P&C");
    expect(payload.text).toContain(url);
    expect(payload.html).toContain(url.replace(/&/g, "&amp;"));
  });

  it("logs Resend's refusal and throws a safe 503 when Resend responds with an error", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fakeFetch = vi.fn<typeof fetch>(
      async () =>
        new Response(
          '{"message":"The greenwichpnc.org.au domain is not verified. Cannot send to parent@example.test."}',
          { status: 403 },
        ),
    );
    const sender = resendSender(
      { RESEND_API_KEY: "re_bad", MAGIC_LINK_FROM: "noreply@greenwichpnc.org.au" },
      fakeFetch,
    );

    const failure = sender.send({
      to: "parent@example.test",
      url: "https://greenwichpnc.org.au/auth/verify?token=t",
      expiresAt: NOW,
    });
    await expect(failure).rejects.toMatchObject({
      code: "unavailable",
      status: 503,
      message: EMAIL_UNAVAILABLE_MESSAGE,
      details: { delivery: "refused" },
    });
    const line = String(log.mock.calls[0]?.[0]);
    expect(line).toContain("Resend failed (403)");
    expect(line).toContain("not verified");
    // Resend quoted the recipient; the log must not.
    expect(line).not.toContain("parent@example.test");
    expect(line).toContain("[address]");
    log.mockRestore();
  });

  it("treats a 5xx answer as an unknown outcome, and a 4xx as a refusal", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const env = { RESEND_API_KEY: "re_x", MAGIC_LINK_FROM: "noreply@example.test" };
    const message = { to: "admin@example.test", subject: "s", text: "t", html: "h" };
    for (const [status, delivery] of [
      [504, "unknown"],
      [500, "unknown"],
      [429, "refused"],
      [422, "refused"],
    ] as const) {
      const transport = configuredEmailTransport(env, vi.fn<typeof fetch>(async () => new Response("", { status })));
      await expect(transport.sendEmail(message)).rejects.toMatchObject({ details: { delivery } });
    }
    log.mockRestore();
  });

  it("keeps every form of the recipient out of the logged provider text", () => {
    const to = "o'neil.family+kids@example.test";
    const body = JSON.stringify({ message: `Invalid \`to\` field: ${to.toUpperCase()} and ${to}` });
    const logged = redactForLog(body, to);
    // The whole address goes, including the part before an apostrophe.
    expect(logged.toLowerCase()).not.toContain("o'");
    expect(logged).not.toContain("example.test");
    // An address cut by the length limit leaves no fragment behind.
    const cut = redactForLog(`${"x".repeat(290)} someone.else@example.test`, to);
    expect(cut).not.toMatch(/someone/);
    expect(redactForLog("Service Unavailable", to)).toBe("Service Unavailable");
  });

  it("redacts a long unbroken provider body in linear time", () => {
    const started = performance.now();
    expect(redactForLog("a".repeat(20_000), "x@example.test")).toBe("a".repeat(300));
    expect(redactForLog(`${"a".repeat(19_000)}@b`, "x@example.test")).toBe("[address]");
    expect(performance.now() - started).toBeLessThan(250);
  });

  it("reports a timeout as an unknown outcome, since Resend may have sent it", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fakeFetch = vi.fn<typeof fetch>(async () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });
    const transport = configuredEmailTransport({ RESEND_API_KEY: "re_x", MAGIC_LINK_FROM: "noreply@example.test" }, fakeFetch);
    const failure = transport.sendEmail({ to: "admin@example.test", subject: "s", text: "t", html: "h" });
    await expect(failure).rejects.toMatchObject({
      code: "unavailable",
      message: EMAIL_UNCONFIRMED_MESSAGE,
      details: { delivery: "unknown" },
    });
    expect(deliveryOutcome(await failure.catch((e: unknown) => e))).toBe("unknown");
    expect(String(log.mock.calls[0]?.[0])).toContain("delivery unknown");
    log.mockRestore();
  });
});

describe("console fallback in requestSignIn", () => {
  beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("logs the sign-in link in development when no email sender is configured", async () => {
    await requestSignIn(db.pool, {
      email: "dev@example.test",
      env: {},
      now: NOW,
    });
    expect(console.info).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(console.info).mock.calls[0]?.[0])).toContain("to=dev@example.test");
  });
});
