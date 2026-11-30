/**
 * Runs once when a server instance starts. A production server without
 * EMAIL_HASH_KEY would serve public pages but fail every sign-in and like, so
 * it refuses to start instead. The build itself doesn't need the key.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { emailHashKey } = await import("@/lib/email-hash");
  emailHashKey();
}
