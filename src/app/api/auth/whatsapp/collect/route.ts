import { clearPendingWhatsAppCookieHeader, readCookie, SESSION_COOKIE, sessionCookieHeader } from "@/lib/auth/sign-in";
import { collectWhatsAppSignIn, hasPhoneSession, WHATSAPP_PENDING_COOKIE } from "@/lib/auth/whatsapp";
import { requestNow } from "@/lib/clock";
import { getDb } from "@/lib/db/pool";
import { json, route } from "@/lib/http";

/**
 * The waiting page polls this. Answers { status: "pending" | "expired" |
 * "signed-in" }; on "signed-in" it also sets the session cookie.
 */
export const POST = route(async (request: Request) => {
  const db = getDb();
  const now = requestNow(request.headers);
  const result = await collectWhatsAppSignIn(db, readCookie(request.headers, WHATSAPP_PENDING_COOKIE), now);
  if (result.status === "pending") return json({ status: "pending" });
  const headers = new Headers();
  if (result.status === "signed-in") headers.append("set-cookie", sessionCookieHeader(result.sessionSecret));
  headers.append("set-cookie", clearPendingWhatsAppCookieHeader());
  if (result.status === "signed-in") return json({ status: "signed-in" }, { headers });
  // The "I've sent it" button may have collected it first.
  const signedIn = await hasPhoneSession(db, readCookie(request.headers, SESSION_COOKIE), now);
  return json({ status: signedIn ? "signed-in" : "expired" }, { headers });
});
