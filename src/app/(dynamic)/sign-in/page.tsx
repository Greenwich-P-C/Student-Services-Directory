import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { startWhatsAppAction } from "@/app/actions/auth";
import { safeNextPath } from "@/lib/auth/sign-in";

export const metadata: Metadata = { title: "Sign in" };

/**
 * Parents and P&C admins sign in with WhatsApp (owner decisions, 2026-12-01
 * and 2026-12-02). The email form lives on its own page so parents never see
 * it here; providers and admins in need of the backup follow the link.
 */
export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const next = safeNextPath(typeof params.next === "string" ? params.next : "/");
  // Older links sent email flags here; the email form has its own page now.
  if (params.expired === "1" || params.use === "email") {
    const query = new URLSearchParams();
    if (next !== "/") query.set("next", next);
    if (params.expired === "1") query.set("expired", "1");
    if (params.use === "email") query.set("use", "email");
    redirect(`/sign-in/email?${query.toString()}`);
  }
  const emailHref = next === "/" ? "/sign-in/email" : `/sign-in/email?next=${encodeURIComponent(next)}`;
  return (
    <div className="page page-narrow">
      <h1>Sign in</h1>
      <p className="lede">
        There&rsquo;s no password, and you stay signed in on this device for a year. Browsing never needs a sign-in.
      </p>

      <section className="box stack" aria-labelledby="whatsapp-h">
        <h2 id="whatsapp-h">Sign in with WhatsApp</h2>
        <p style={{ margin: 0 }}>
          You&rsquo;ll send the P&amp;C a short code from WhatsApp, from the mobile number the P&amp;C has for you.
          Parents can then like listings, and P&amp;C admins can open the admin console.
        </p>
        <form action={startWhatsAppAction}>
          <input type="hidden" name="next" value={next} />
          <button className="btn" type="submit">
            Sign in with WhatsApp
          </button>
        </form>
      </section>

      <p className="muted" style={{ marginTop: 14 }}>
        Listing a business?{" "}
        <Link href={emailHref} prefetch={false}>
          Providers sign in with email
        </Link>
        .
      </p>
    </div>
  );
}
