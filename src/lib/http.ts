import { AppError, isAppError } from "@/lib/errors";

export function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  if (!headers.has("cache-control")) headers.set("cache-control", "no-store");
  return new Response(JSON.stringify(data), { ...init, headers });
}

export function errorResponse(error: unknown): Response {
  if (isAppError(error)) {
    return json({ error: error.code, message: error.message, details: error.details }, { status: error.status });
  }
  console.error(error);
  return json({ error: "internal", message: "Something went wrong." }, { status: 500 });
}

/**
 * Reject state-changing requests from other sites. Browsers always send
 * Origin on cross-site POST/PUT/DELETE; the session cookie is also SameSite=Lax.
 * If something in between strips Origin, the browser's Sec-Fetch-Site header
 * still marks a request from another origin. A request with neither header
 * comes from a non-browser client, which a CSRF attack can't drive.
 */
export function assertSameOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  if (origin === null) {
    const site = request.headers.get("sec-fetch-site");
    if (site === "cross-site" || site === "same-site") {
      throw new AppError("forbidden", "Cross-site request refused.");
    }
    return;
  }
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new AppError("forbidden", "Cross-site request refused.");
  }
  // Same rule Next.js uses for server actions: the Origin host must match the
  // host the request was sent to.
  const forwarded = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const allowed = new Set(
    [forwarded, request.headers.get("host"), new URL(request.url).host].filter((h): h is string => !!h),
  );
  if (!allowed.has(originHost)) throw new AppError("forbidden", "Cross-site request refused.");
}

/** Read a JSON object body. Anything else (null, an array, a number) is a 400. */
export async function readJson(request: Request, maxBytes = 100_000): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > maxBytes) throw new AppError("bad_request", "Request too large.");
  if (!text) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new AppError("bad_request", "Send JSON.");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new AppError("bad_request", "Send a JSON object.");
  }
  return value as Record<string, unknown>;
}

async function run(request: Request, handler: () => Promise<Response>): Promise<Response> {
  try {
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) assertSameOrigin(request);
    return await handler();
  } catch (error) {
    return errorResponse(error);
  }
}

/** Wrap a route handler: same-origin check on writes, AppErrors become JSON. */
export function route(handler: (request: Request) => Promise<Response>) {
  return (request: Request): Promise<Response> => run(request, () => handler(request));
}

export type IdParams = { params: Promise<{ id: string }> };

/** Like `route`, for routes under a dynamic [id] segment. */
export function idRoute(handler: (request: Request, id: string) => Promise<Response>) {
  return (request: Request, context: IdParams): Promise<Response> =>
    run(request, async () => handler(request, (await context.params).id));
}
