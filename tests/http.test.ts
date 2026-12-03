import { describe, expect, it } from "vitest";
import { AppError } from "@/lib/errors";
import { assertSameOrigin, errorResponse, readJson } from "@/lib/http";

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

describe("JSON bodies", () => {
  function streamedBody(parts: Uint8Array[], declaredSize?: number) {
    let reads = 0;
    let canceled = false;
    const body = new ReadableStream({
      pull(controller) {
        const part = parts[reads++];
        if (part) controller.enqueue(part);
        else controller.close();
      },
      cancel() {
        canceled = true;
      },
    }, { highWaterMark: 0 });
    const init = {
      method: "POST",
      body,
      duplex: "half",
      headers: declaredSize === undefined ? undefined : { "content-length": String(declaredSize) },
    } as const;
    return { request: new Request("https://directory.example.test/api/x", init), reads: () => reads, canceled: () => canceled };
  }

  it("rejects an oversized declared length before reading", async () => {
    const body = streamedBody([new Uint8Array(5)], 5);
    await expect(readJson(body.request, 4)).rejects.toThrow("Request too large.");
    expect(body.reads()).toBe(0);
  });

  it.each([undefined, 2])("counts actual bytes and cancels the stream (declared length %s)", async (declaredSize) => {
    const body = streamedBody([new Uint8Array(3), new Uint8Array(2), new Uint8Array(5)], declaredSize);
    await expect(readJson(body.request, 4)).rejects.toThrow("Request too large.");
    expect(body.reads()).toBe(2);
    expect(body.canceled()).toBe(true);
  });

  it("decodes split UTF-8 characters and measures the byte limit", async () => {
    const bytes = new TextEncoder().encode('{"name":"é"}');
    const split = bytes.indexOf(0xc3) + 1;
    const parts = [bytes.slice(0, split), bytes.slice(split)];
    await expect(readJson(streamedBody(parts).request, bytes.length)).resolves.toEqual({ name: "é" });
    await expect(readJson(streamedBody(parts).request, bytes.length - 1)).rejects.toThrow("Request too large.");
  });
});

it("keeps validation details in JSON responses", async () => {
  const details = { fieldErrors: { email: ["Enter an email address."] } };
  const response = errorResponse(new AppError("bad_request", "Check the form.", details));
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ details });
});

it("keeps provider delivery details out of unavailable responses", async () => {
  const response = errorResponse(new AppError("unavailable", "Try again shortly.", { delivery: "refused" }));
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "unavailable", message: "Try again shortly." });
});
