"use client";

import { useEffect, useRef, useState } from "react";
import { finishWhatsAppAction } from "@/app/actions/auth";

const POLL_MS = 3000;

/**
 * Checks every few seconds, and again when the parent comes back from
 * WhatsApp, whether their message has arrived. The "I've sent it" button
 * runs the same check, so the page never has two requests collecting the
 * same sign-in at once. Without JavaScript the button posts the form instead.
 *
 * Tabs of one browser share the pending sign-in cookie. If another tab
 * started a newer code, this tab's code no longer counts, so it reloads to
 * show the current one.
 */
export function WhatsAppWaiter({
  next,
  expiredHref,
  unrecognisedHref,
  code,
}: {
  next: string;
  expiredHref: string;
  unrecognisedHref: string;
  code: string;
}) {
  const checkRef = useRef<((manual: boolean) => Promise<void>) | null>(null);
  const [notArrived, setNotArrived] = useState(false);

  useEffect(() => {
    let stopped = false;
    let inFlight: Promise<void> | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function collect(manual: boolean) {
      clearTimeout(timer);
      try {
        const response = await fetch("/api/auth/whatsapp/collect", { method: "POST" });
        const body = (await response.json().catch(() => ({}))) as { status?: string; code?: string };
        if (body.status === "pending" && body.code && body.code !== code) {
          stopped = true;
          window.location.reload();
          return;
        }
        if (body.status === "signed-in") {
          stopped = true;
          window.location.assign(next);
          return;
        }
        if (body.status === "unrecognised") {
          stopped = true;
          window.location.assign(unrecognisedHref);
          return;
        }
        if (body.status === "expired") {
          stopped = true;
          window.location.assign(expiredHref);
          return;
        }
        if (manual && body.status === "pending") setNotArrived(true);
      } catch {
        // Offline for a moment: try again on the next tick.
      }
    }

    async function check(manual: boolean) {
      if (stopped) return;
      // One collector at a time: a press during a poll waits for that poll.
      while (inFlight) await inFlight;
      if (stopped) return;
      const current = collect(manual);
      inFlight = current;
      try {
        await current;
      } finally {
        inFlight = null;
      }
      if (!stopped) {
        clearTimeout(timer);
        timer = setTimeout(() => void check(false), POLL_MS);
      }
    }

    function onVisible() {
      if (document.visibilityState === "visible") void check(false);
    }

    checkRef.current = check;
    timer = setTimeout(() => void check(false), POLL_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      checkRef.current = null;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [next, expiredHref, unrecognisedHref, code]);

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    const check = checkRef.current;
    if (!check) return; // Not hydrated yet: let the form post.
    event.preventDefault();
    setNotArrived(false);
    void check(true);
  }

  return (
    <>
      <p className="muted" role="status" aria-live="polite" data-testid="whatsapp-waiting">
        Waiting for your message. This page signs you in as soon as it arrives.
      </p>
      {notArrived && (
        <p className="flash flash-error" role="alert">
          Your message hasn&rsquo;t arrived yet. Send it from WhatsApp, then try again.
        </p>
      )}
      <form action={finishWhatsAppAction} onSubmit={onSubmit}>
        <input type="hidden" name="next" value={next} />
        <button className="btn btn-secondary" type="submit">
          I&rsquo;ve sent it
        </button>
      </form>
    </>
  );
}
