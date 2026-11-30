import { requestSignIn, requesterAddress } from "@/lib/auth/sign-in";
import { getDb } from "@/lib/db/pool";
import { json, readJson, route } from "@/lib/http";

/**
 * Request a magic link. Body: { email, next? }. Always answers { ok: true }
 * for a valid email.
 */
export const POST = route(async (request: Request) => {
  const body = (await readJson(request)) as { email?: unknown; next?: unknown };
  await requestSignIn(getDb(), {
    email: typeof body.email === "string" ? body.email : "",
    next: body.next,
    requester: requesterAddress(request.headers),
  });
  return json({ ok: true });
});
