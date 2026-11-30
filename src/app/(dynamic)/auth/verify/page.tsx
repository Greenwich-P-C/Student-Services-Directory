import type { Metadata } from "next";
import { finishSignInAction } from "@/app/actions/auth";
import { safeNextPath } from "@/lib/auth/sign-in";

// The URL holds a sign-in token, so send only the origin as a referrer. See
// next.config.ts for why this isn't "no-referrer".
export const metadata: Metadata = { title: "Finish signing in", robots: { index: false }, referrer: "strict-origin" };

/**
 * The emailed link lands here. Signing in takes a button press (a POST), so
 * email scanners that open links can't use up the single-use token.
 */
export default async function VerifyPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const token = typeof params.token === "string" ? params.token : "";
  const next = safeNextPath(typeof params.next === "string" ? params.next : "/");
  return (
    <div className="page page-narrow">
      <h1>Finish signing in</h1>
      {token ? (
        <form action={finishSignInAction} className="form box">
          <input type="hidden" name="token" value={token} />
          <input type="hidden" name="next" value={next} />
          <p>Press the button to sign in on this device.</p>
          <div>
            <button className="btn" type="submit">
              Sign in
            </button>
          </div>
        </form>
      ) : (
        <p className="flash flash-error">This link is missing its code. Ask for a new sign-in link.</p>
      )}
    </div>
  );
}
