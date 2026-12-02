import { clearPendingWhatsAppCookieHeader, readCookie, sessionCookieHeader } from "@/lib/auth/sign-in";
import { collectWhatsAppSignIn, WHATSAPP_PENDING_COOKIE } from "@/lib/auth/whatsapp";
import { requestNow } from "@/lib/clock";
import { getDb } from "@/lib/db/pool";
import { json, route } from "@/lib/http";

/**
 * The waiting page polls this. Answers { status: "pending" | "expired" |
 * "signed-in" }; on "signed-in" it also sets the session cookie.
 */
export const POST = route(async (request: Request) => {
  const result = await collectWhatsAppSignIn(
    getDb(),
    readCookie(request.headers, WHATSAPP_PENDING_COOKIE),
    requestNow(request.headers),
  );
  if (result.status !== "signed-in") return json({ status: result.status });
  const headers = new Headers();
  headers.append("set-cookie", sessionCookieHeader(result.sessionSecret));
  headers.append("set-cookie", clearPendingWhatsAppCookieHeader());
  return json({ status: "signed-in" }, { headers });
});
