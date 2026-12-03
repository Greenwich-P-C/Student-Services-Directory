import { pendingWhatsAppCookieName, sessionCookieName } from "@/lib/auth/cookies";
import { clearPendingWhatsAppCookieHeader, readCookie, sessionCookieHeaders } from "@/lib/auth/sign-in";
import { collectWhatsAppSignIn, hasPhoneSession } from "@/lib/auth/whatsapp";
import { requestNow } from "@/lib/clock";
import { getDb } from "@/lib/db/pool";
import { json, route } from "@/lib/http";

/**
 * The waiting page polls this. Answers { status: "pending" | "expired" |
 * "unrecognised" | "signed-in" }; on "signed-in" it also sets the session
 * cookie. On "unrecognised" it leaves the pending cookie alone so any other
 * waiting tab of this browser also sees "unrecognised" instead of "expired";
 * `pendingWhatsAppSignIn` ignores refused rows, so starting a new code
 * replaces it cleanly.
 */
export const POST = route(async (request: Request) => {
  const db = getDb();
  const now = requestNow(request.headers);
  const result = await collectWhatsAppSignIn(db, readCookie(request.headers, pendingWhatsAppCookieName()), now);
  if (result.status === "signed-in") {
    const headers = sessionCookieHeaders(result.sessionSecret);
    headers.append("set-cookie", clearPendingWhatsAppCookieHeader());
    return json({ status: "signed-in" }, { headers });
  }
  if (result.status === "unrecognised") return json({ status: "unrecognised" });
  // The code lets a tab tell when another tab of this browser replaced its code.
  if (result.status === "pending") return json({ status: "pending", code: result.code });
  // Expired. Leave the pending cookie alone: another tab may have just
  // replaced it with a new code, and it expires by itself. If this browser
  // already holds a parent session, the sign-in worked elsewhere.
  const signedIn = await hasPhoneSession(db, readCookie(request.headers, sessionCookieName()), now);
  return json({ status: signedIn ? "signed-in" : "expired" });
});
