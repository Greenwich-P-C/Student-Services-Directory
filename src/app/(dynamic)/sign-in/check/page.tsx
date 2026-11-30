import type { Metadata } from "next";

export const metadata: Metadata = { title: "Check your email" };

export default function CheckEmailPage() {
  return (
    <div className="page page-narrow">
      <h1>Check your email</h1>
      <p className="lede">
        If that address can sign in, a link is on its way. It works once, for 15 minutes. You can close this page.
      </p>
      <p className="muted">Didn&rsquo;t get it? Check your spam folder, or go back and ask for another link.</p>
    </div>
  );
}
