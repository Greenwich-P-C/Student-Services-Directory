"use client";

import { useCallback, useEffect, useRef, useState, type FocusEvent, type ReactNode } from "react";

/**
 * Keeps the horizontally scrollable phone filter strip aligned when keyboard
 * focus moves to a chip near or past the right edge, and exposes overflow
 * direction attributes so CSS renders a subtle scroll fade cue when chips
 * extend beyond the viewport.
 */
export function ActiveChipStrip({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState<{ left: boolean; right: boolean }>({ left: false, right: false });

  const updateOverflow = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const left = el.scrollLeft > 4;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setOverflow((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  useEffect(() => {
    updateOverflow();
    const el = ref.current;
    if (!el) return;
    window.addEventListener("resize", updateOverflow);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateOverflow) : null;
    observer?.observe(el);
    return () => {
      window.removeEventListener("resize", updateOverflow);
      observer?.disconnect();
    };
  }, [updateOverflow, children]);

  function handleFocus(event: FocusEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement | null;
    if (!target || typeof target.scrollIntoView !== "function") return;
    target.scrollIntoView({ block: "nearest", inline: "center", behavior: "instant" });
    updateOverflow();
  }

  return (
    <div
      className="bar-row-wrap"
      data-overflow-left={overflow.left ? "true" : undefined}
      data-overflow-right={overflow.right ? "true" : undefined}
    >
      <div className="bar-row" ref={ref} onFocus={handleFocus} onScroll={updateOverflow}>
        {children}
      </div>
    </div>
  );
}
