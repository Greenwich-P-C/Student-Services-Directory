import type { Metadata } from "next";
import Link from "next/link";
import { SignInForm } from "@/components/sign-in-form";
import { safeNextPath } from "@/lib/auth/sign-in";

export const metadata: Metadata = { title: "Sign in with email" };

/**
 * Email sign-in: how providers sign in, and a backup for P&C admins when
 * WhatsApp isn't available (owner decision, 2026-12-02). Kept off the main
 * sign-in page so parents only see WhatsApp there.
 */
export default async function EmailSignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const next = safeNextPath(typeof params.next === "string" ? params.next : "/");
  const expired = params.expired === "1";
  const whatsAppHref = next === "/" ? "/sign-in" : `/sign-in?next=${encodeURIComponent(next)}`;
  return (
    <div className="page page-narrow">
      <h1>Sign in with email</h1>
      {expired && (
        <p className="flash flash-error" role="alert">
          That sign-in link has expired or was already used. Ask for a new one below.
        </p>
      )}
      {params.use === "email" && (
        <p className="flash flash-info" role="status">
          Provider pages need an email sign-in. Ask for a link below.
        </p>
      )}
      <p className="lede">
        For providers listing a business, and for P&amp;C admins when WhatsApp isn&rsquo;t available. We&rsquo;ll email
        you a link that signs you in. There&rsquo;s no password.
      </p>
      <SignInForm next={next} />
      <p className="muted" style={{ marginTop: 14 }}>
        Parents sign in with WhatsApp.{" "}
        <Link href={whatsAppHref} prefetch={false}>
          Go to WhatsApp sign-in
        </Link>
        .
      </p>
    </div>
  );
}
