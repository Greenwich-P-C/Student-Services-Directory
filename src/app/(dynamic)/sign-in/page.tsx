import type { Metadata } from "next";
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
      <p className="lede">
        We&rsquo;ll email you a link that signs you in. There&rsquo;s no password, and you stay signed in on this device
        for a year.
      </p>
      <SignInForm next={next} />
      <div className="box">
        <h2>Who needs to sign in?</h2>
        <ul>
          <li>
            <strong>Parents</strong> only to like a listing. Browsing never needs a sign-in.
          </li>
          <li>
            <strong>Providers</strong> to create or edit their listings.
          </li>
          <li>
            <strong>P&amp;C admins</strong> to approve listings and record payments.
          </li>
        </ul>
      </div>
    </div>
  );
}
