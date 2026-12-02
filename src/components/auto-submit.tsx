"use client";

import { useEffect, useRef } from "react";

/**
 * Submits the enclosing form once, as soon as the page loads, so a person
 * goes straight to the next step. Without JavaScript nothing happens and the
 * form's own button does the job. Only a browser running the page submits,
 * so link previews and crawlers that fetch the URL start nothing.
 */
export function AutoSubmit() {
  const ref = useRef<HTMLSpanElement>(null);
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    ref.current?.closest("form")?.requestSubmit();
  }, []);
  return <span ref={ref} hidden />;
}
