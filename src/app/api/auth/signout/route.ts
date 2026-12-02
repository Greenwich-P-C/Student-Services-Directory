import { sessionCookieName } from "@/lib/auth/cookies";
import { readCookie, sessionCookieHeaders } from "@/lib/auth/sign-in";
import { deleteSession } from "@/lib/auth/tokens";
import { getDb } from "@/lib/db/pool";
import { json, route } from "@/lib/http";

export const POST = route(async (request: Request) => {
  await deleteSession(getDb(), readCookie(request.headers, sessionCookieName()));
  return json({ ok: true }, { headers: sessionCookieHeaders(null) });
});
