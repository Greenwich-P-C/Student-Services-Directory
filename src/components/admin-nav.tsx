"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

export interface AdminTab {
  href: string;
  label: string;
}

export function AdminNav({
  tabs,
  current,
  pendingCount,
}: {
  tabs: AdminTab[];
  current: string;
  pendingCount?: number;
}) {
  const scrollerRef = useRef<HTMLElement | null>(null);
  const [overflow, setOverflow] = useState({ left: false, right: false });

  const updateOverflow = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    setOverflow({
      left: el.scrollLeft > 4,
      right: maxScroll > 4 && el.scrollLeft < maxScroll - 4,
    });
  }, []);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const active = el.querySelector<HTMLElement>('[aria-current="page"]');
    if (active && el.scrollWidth > el.clientWidth) {
      const navRect = el.getBoundingClientRect();
      const activeRect = active.getBoundingClientRect();
      const clippedLeft = activeRect.left < navRect.left + 12;
      const clippedRight = activeRect.right > navRect.right - 12;
      if (clippedLeft || clippedRight) {
        active.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "instant" });
      }
    }
    const raf = requestAnimationFrame(updateOverflow);
    window.addEventListener("resize", updateOverflow);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", updateOverflow);
    };
  }, [current, updateOverflow]);

  return (
    <div
      className="admin-nav-wrap"
      data-overflow-left={overflow.left ? "true" : undefined}
      data-overflow-right={overflow.right ? "true" : undefined}
    >
      <nav
        ref={scrollerRef}
        className="admin-nav"
        aria-label="Admin sections"
        onScroll={updateOverflow}
        onFocus={(e) => {
          const el = scrollerRef.current;
          const link = (e.target as HTMLElement).closest("a");
          if (el && link && el.scrollWidth > el.clientWidth) {
            link.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
          }
        }}
      >
        <ul className="admin-tabs">
          {tabs.map((t) => {
            const isActive = t.href === current;
            const showCount = t.href === "/admin" && typeof pendingCount === "number" && pendingCount > 0;
            return (
              <li key={t.href}>
                <Link href={t.href} aria-current={isActive ? "page" : undefined}>
                  <span>{t.label}</span>
                  {showCount && (
                    <span className="admin-tab-count" aria-label={`${pendingCount} waiting`}>
                      {pendingCount}
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
