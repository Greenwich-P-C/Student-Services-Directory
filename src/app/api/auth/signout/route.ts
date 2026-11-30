import { clearSessionCookieHeader, readCookie, SESSION_COOKIE } from "@/lib/auth/sign-in";
import { deleteSession } from "@/lib/auth/tokens";
import { getDb } from "@/lib/db/pool";
import { json, route } from "@/lib/http";

export const POST = route(async (request: Request) => {
  await deleteSession(getDb(), readCookie(request.headers, SESSION_COOKIE));
  const headers = new Headers();
  headers.append("set-cookie", clearSessionCookieHeader());
  return json({ ok: true }, { headers });
});
