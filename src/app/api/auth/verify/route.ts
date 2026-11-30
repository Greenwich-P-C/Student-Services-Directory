import { completeSignIn, safeNextPath, sessionCookieHeader } from "@/lib/auth/sign-in";
import { getDb } from "@/lib/db/pool";
import { json, readJson, route } from "@/lib/http";

/**
 * Exchange a magic-link token for a session. POST only, so link scanners
 * that prefetch the emailed URL can't burn the single-use token.
 */
export const POST = route(async (request: Request) => {
  const body = (await readJson(request)) as { token?: unknown; next?: unknown };
  const signedIn = await completeSignIn(getDb(), typeof body.token === "string" ? body.token : "");
  if (!signedIn) {
    return json(
      { error: "invalid_link", message: "That sign-in link has expired or was already used. Ask for a new one." },
      { status: 400 },
    );
  }
  return json(
    { ok: true, email: signedIn.email, next: safeNextPath(body.next) },
    { headers: { "set-cookie": sessionCookieHeader(signedIn.sessionSecret) } },
  );
});
