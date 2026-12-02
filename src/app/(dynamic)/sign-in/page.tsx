import type { Metadata } from "next";
import { startWhatsAppAction } from "@/app/actions/auth";
import { SignInForm } from "@/components/sign-in-form";
import { safeNextPath } from "@/lib/auth/sign-in";

export const metadata: Metadata = { title: "Sign in" };

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const next = safeNextPath(typeof params.next === "string" ? params.next : "/");
  const expired = params.expired === "1";
  return (
    <div className="page page-narrow">
      <h1>Sign in</h1>
      {expired && (
        <p className="flash flash-error" role="alert">
          That sign-in link has expired or was already used. Ask for a new one below.
        </p>
      )}
      {params.use === "email" && (
        <p className="flash flash-info" role="status">
          Providers and P&amp;C admins sign in with email. Ask for a link below.
        </p>
      )}
      <p className="lede">
        There&rsquo;s no password, and you stay signed in on this device for a year. Browsing never needs a sign-in.
      </p>

      <section className="box stack" aria-labelledby="parents-h">
        <h2 id="parents-h">Parents</h2>
        <p style={{ margin: 0 }}>
          Sign in with WhatsApp to like listings. You&rsquo;ll send the P&amp;C a short code from the mobile number the
          P&amp;C has for you.
        </p>
        <form action={startWhatsAppAction}>
          <input type="hidden" name="next" value={next} />
          <button className="btn" type="submit">
            Sign in with WhatsApp
          </button>
        </form>
      </section>

      <section className="stack" aria-labelledby="providers-h" style={{ marginTop: 14 }}>
        <h2 id="providers-h">Providers and P&amp;C admins</h2>
        <p className="hint">We&rsquo;ll email you a link that signs you in.</p>
        <SignInForm next={next} />
      </section>

      <div className="box" style={{ marginTop: 14 }}>
        <h2>Who needs to sign in?</h2>
        <ul>
          <li>
            <strong>Parents</strong> only to like a listing, with WhatsApp.
          </li>
          <li>
            <strong>Providers</strong> to create or edit their listings, with email.
          </li>
          <li>
            <strong>P&amp;C admins</strong> to approve listings and record payments, with email.
          </li>
        </ul>
      </div>
    </div>
  );
}
