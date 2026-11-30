import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

type HeaderRule = { source: string; headers: { key: string; value: string }[] };

async function rules(): Promise<HeaderRule[]> {
  return (await nextConfig.headers!()) as HeaderRule[];
}

function value(rule: HeaderRule | undefined, key: string): string | undefined {
  return rule?.headers.find((h) => h.key.toLowerCase() === key.toLowerCase())?.value;
}

describe("security headers", () => {
  it("applies framing, sniffing, referrer and permissions policies to every path", async () => {
    const all = await rules();
    const everywhere = all.find((r) => r.source === "/:path*");
    expect(value(everywhere, "X-Frame-Options")).toBe("DENY");
    expect(value(everywhere, "X-Content-Type-Options")).toBe("nosniff");
    expect(value(everywhere, "Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(value(everywhere, "Permissions-Policy")).toMatch(/camera=\(\)/);
    const csp = value(everywhere, "Content-Security-Policy");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
  });

  it("keeps the sign-in link page's stricter referrer policy after the general rule, so it wins", async () => {
    const all = await rules();
    const general = all.findIndex((r) => r.source === "/:path*");
    const verify = all.findIndex((r) => r.source === "/auth/verify");
    expect(general).toBe(0);
    expect(verify).toBeGreaterThan(general);
    expect(value(all[verify], "Referrer-Policy")).toBe("strict-origin");
  });

  it("keeps uploaded images under default-src 'none', overriding the general policy", async () => {
    const all = await rules();
    const general = all.findIndex((r) => r.source === "/:path*");
    const images = all.findIndex((r) => r.source === "/api/:kind(media|logos)/:id");
    expect(images).toBeGreaterThan(general);
    expect(value(all[images], "Content-Security-Policy")).toMatch(/^default-src 'none'/);
  });
});

describe("security.txt", () => {
  it("names a contact and has not expired", async () => {
    const text = await readFile(path.resolve("public/.well-known/security.txt"), "utf8");
    expect(text).toMatch(/^Contact: https:\/\/\S+$/m);
    const expires = /^Expires: (\S+)$/m.exec(text)?.[1];
    expect(expires).toBeDefined();
    const at = new Date(expires!);
    expect(Number.isNaN(at.getTime())).toBe(false);
    // RFC 9116: renew before it lapses, and keep it under about a year ahead.
    expect(at.getTime()).toBeGreaterThan(Date.now());
    expect(at.getTime() - Date.now()).toBeLessThan(366 * 24 * 60 * 60 * 1000);
  });
});
