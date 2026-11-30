import { describe, expect, it } from "vitest";
import { assertSameOrigin } from "@/lib/http";

function post(url: string, headers: Record<string, string>) {
  return new Request(url, { method: "POST", headers });
}

describe("same-origin check on writes", () => {
  it("allows requests without an Origin header (non-browser clients carry no session cookie)", () => {
    expect(() => assertSameOrigin(post("http://localhost:3000/api/x", {}))).not.toThrow();
  });

  it("allows an Origin matching the Host or X-Forwarded-Host header", () => {
    expect(() =>
      assertSameOrigin(post("http://localhost:3000/api/x", { origin: "http://127.0.0.1:3517", host: "127.0.0.1:3517" })),
    ).not.toThrow();
    expect(() =>
      assertSameOrigin(
        post("http://internal:3000/api/x", {
          origin: "https://directory.example.org",
          "x-forwarded-host": "directory.example.org",
        }),
      ),
    ).not.toThrow();
  });

  it("refuses a request with no Origin that the browser marks as from another origin", () => {
    for (const site of ["cross-site", "same-site"]) {
      expect(() => assertSameOrigin(post("http://localhost:3000/api/x", { "sec-fetch-site": site }))).toThrow(
        /Cross-site/,
      );
    }
    for (const site of ["same-origin", "none"]) {
      expect(() => assertSameOrigin(post("http://localhost:3000/api/x", { "sec-fetch-site": site }))).not.toThrow();
    }
  });

  it("refuses another site's Origin, and junk", () => {
    for (const origin of ["https://evil.example", "null", "not a url"]) {
      expect(() =>
        assertSameOrigin(post("http://localhost:3000/api/x", { origin, host: "localhost:3000" })),
      ).toThrow(/Cross-site/);
    }
  });
});
