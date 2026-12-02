"use client";

import { useEffect } from "react";

const POLL_MS = 3000;

/**
 * Checks every few seconds, and again when the parent comes back from
 * WhatsApp, whether their message has arrived. The "I've sent it" button
 * does the same without JavaScript.
 */
export function WhatsAppWaiter({ next, expiredHref }: { next: string; expiredHref: string }) {
  useEffect(() => {
    let stopped = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function check() {
      if (stopped || inFlight) return;
      inFlight = true;
      clearTimeout(timer);
      try {
        const response = await fetch("/api/auth/whatsapp/collect", { method: "POST" });
        const body = (await response.json().catch(() => ({}))) as { status?: string };
        if (body.status === "signed-in") {
          stopped = true;
          window.location.assign(next);
          return;
        }
        if (body.status === "expired") {
          stopped = true;
          window.location.assign(expiredHref);
          return;
        }
      } catch {
        // Offline for a moment: try again on the next tick.
      } finally {
        inFlight = false;
      }
      if (!stopped) timer = setTimeout(check, POLL_MS);
    }

    function onVisible() {
      if (document.visibilityState === "visible") void check();
    }

    timer = setTimeout(check, POLL_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [next, expiredHref]);

  return (
    <p className="muted" role="status" aria-live="polite" data-testid="whatsapp-waiting">
      Waiting for your message. This page signs you in as soon as it arrives.
    </p>
  );
}
