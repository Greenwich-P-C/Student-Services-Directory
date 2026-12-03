import { redirect } from "next/navigation";
import { safeNextPath } from "@/lib/auth/sign-in";

/**
 * Parents and P&C admins sign in with WhatsApp (owner decisions, 2026-12-01
 * and 2026-12-02), so signing in goes straight to the WhatsApp page, which
 * starts a code and shows it with its QR. The email form, for providers and
 * as an admin backup, has its own page so parents never see it here.
 */
export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const next = safeNextPath(typeof params.next === "string" ? params.next : "/");
  const query = new URLSearchParams();
  if (next !== "/") query.set("next", next);
  // Older links sent email flags here; the email form has its own page now.
  if (params.expired === "1" || params.use === "email") {
    if (params.expired === "1") query.set("expired", "1");
    if (params.use === "email") query.set("use", "email");
    redirect(`/sign-in/email?${query.toString()}`);
  }
  const rest = query.toString();
  redirect(rest ? `/sign-in/whatsapp?${rest}` : "/sign-in/whatsapp");
}
