"use client";

import { useEffect, useRef } from "react";

/** How long one tab's start blocks another tab from starting its own. */
const CLAIM_MS = 8000;

/**
 * Submits the enclosing form once, as soon as the page loads, so a person
 * goes straight to the next step. Without JavaScript nothing happens and the
 * form's own button does the job. Only a browser running the page submits,
 * so link previews and crawlers that fetch the URL start nothing.
 *
 * Tabs of one browser share the start's cookie. If two tabs opened at once
 * both started, each would show its own code while only the last cookie
 * counts. So a tab claims the start in localStorage first; a tab that finds
 * a fresh claim waits for the other's cookie, then reloads to show the same
 * code. Without storage it just submits.
 */
export function AutoSubmit({ claimKey }: { claimKey: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    const form = ref.current?.closest("form");
    if (!form) return;
    let claimedElsewhere = false;
    try {
      const claimedAt = Number(window.localStorage.getItem(claimKey) ?? 0);
      claimedElsewhere = Date.now() - claimedAt < CLAIM_MS;
      if (!claimedElsewhere) window.localStorage.setItem(claimKey, String(Date.now()));
    } catch {
      // Storage blocked: start as usual.
    }
    if (claimedElsewhere) {
      const timer = setTimeout(() => window.location.reload(), 1500);
      return () => clearTimeout(timer);
    }
    form.requestSubmit();
  }, [claimKey]);
  return <span ref={ref} hidden />;
}
