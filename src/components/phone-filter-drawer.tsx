"use client";

import { useEffect, useRef, type ReactNode } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Progressive-enhancement wrapper around the no-JS `<details class="drawer">`.
 * Without JavaScript, the native `<details>` drawer opens and submits via GET.
 * With JavaScript, opening the drawer traps Tab/Shift+Tab inside the panel,
 * closes on Escape, and restores focus to the Filters button so keyboard users
 * can never tab into listings covered by the overlay.
 */
export function PhoneFilterDrawer({
  activeCount,
  children,
}: {
  activeCount: number;
  children: ReactNode;
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const summaryRef = useRef<HTMLElement>(null);
  const panelWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const details = detailsRef.current;
    if (!details) return;

    const getFocusables = (): HTMLElement[] => {
      const panel = panelWrapRef.current;
      if (!panel) return [];
      return [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => {
        if (el.offsetParent === null && getComputedStyle(el).position !== "fixed") return false;
        // Radio inputs are visually hidden (1x1 opacity 0) inside labels but remain focusable via offsetParent !== null;
        // check dimensions or visibility instead of excluding radio inputs.
        return getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).display !== "none";
      });
    };

    // CSS determines where the drawer is available. Observe its layout
    // instead of maintaining a second breakpoint in JavaScript.
    const isVisible = () => details.getClientRects().length > 0;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!details.open || !isVisible()) return;
      if (event.key === "Escape") {
        event.preventDefault();
        details.open = false;
        summaryRef.current?.focus();
        return;
      }
      if (event.key !== "Tab") return;
      const items = getFocusables();
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement as HTMLElement | null;
      const inside = active !== null && panelWrapRef.current?.contains(active);

      if (event.shiftKey) {
        if (!inside || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else {
        if (!inside || active === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    const closeWhenHidden = () => {
      if (!details.open || isVisible()) return;
      details.open = false;
      const focused = document.activeElement;
      if (focused === document.body || details.contains(focused)) {
        document.querySelector<HTMLSelectElement>(".panel-inline select")?.focus({ preventScroll: true });
      }
    };
    const availability = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(closeWhenHidden);

    const onToggle = () => {
      if (details.open) {
        if (!isVisible()) {
          details.open = false;
          return;
        }
        const items = getFocusables();
        // Focus the Close link or first control inside the drawer on open.
        if (items[0]) items[0].focus();
      }
    };

    details.addEventListener("toggle", onToggle);
    document.addEventListener("keydown", onKeyDown, true);
    if (availability) availability.observe(details);
    else window.addEventListener("resize", closeWhenHidden);
    return () => {
      details.removeEventListener("toggle", onToggle);
      document.removeEventListener("keydown", onKeyDown, true);
      if (availability) availability.disconnect();
      else window.removeEventListener("resize", closeWhenHidden);
    };
  }, []);

  return (
    <details className="drawer" ref={detailsRef}>
      <summary className="btn-filters" ref={summaryRef}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M2 3.5h12M4.5 8h7M6.5 12.5h3"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
        Filters <span className="count-pill">{activeCount}</span>
      </summary>
      <div
        className="drawer-sheet"
        ref={panelWrapRef}
        role="dialog"
        aria-modal="true"
        aria-label="Filter listings"
      >
        {children}
      </div>
    </details>
  );
}
