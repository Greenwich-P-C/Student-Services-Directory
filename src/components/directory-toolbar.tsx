import Link from "next/link";
import type { MouseEventHandler, ReactNode } from "react";
import { BrandMark } from "@/components/chrome";
import { DirectoryIcon } from "@/components/directory-icon";
import { PERIOD_OPTIONS, selectionHref, withPeriod, type BrowseSelection } from "@/lib/listings/browse-params";

const ACTIVITY_PERIODS = [
  { period: undefined, label: "All activities", icon: null },
  ...PERIOD_OPTIONS.map(({ key, label }) => ({
    period: key,
    label,
    icon: key === "term" ? "calendar" : "tent",
  } as const)),
] as const;

export function DirectoryToolbar({
  page,
  signedIn,
  returnTo,
  selection = {},
  activeFilterCount,
  onPeriodClick,
  children,
}: {
  page: "browse" | "calendar";
  signedIn: boolean;
  returnTo: string;
  selection?: BrowseSelection;
  activeFilterCount?: number;
  onPeriodClick?: (selection: BrowseSelection) => MouseEventHandler<HTMLAnchorElement>;
  children?: ReactNode;
}) {
  return (
    <div className="browse-toolbar" data-analytics-filters={activeFilterCount ? returnTo : ""} data-analytics-filter-count={activeFilterCount}>
      <span className="compact-brand" aria-hidden="true">
        <BrandMark />
        <span>Student services</span>
      </span>
      <div className="browse-actions">
        <Link className="toolbar-calendar" href="/calendar" prefetch={false} aria-current={page === "calendar" ? "page" : undefined}>
          Calendar
        </Link>
        {!signedIn && (
          <nav aria-label="Account">
            <Link
              className="toolbar-sign-in"
              href={returnTo === "/" ? "/sign-in" : { pathname: "/sign-in", query: { next: returnTo } }}
              prefetch={false}
            >
              Parent sign-in
            </Link>
          </nav>
        )}
        {children}
      </div>
      <nav className="activity-periods" aria-label="Activity period">
        {ACTIVITY_PERIODS.map(({ period, label, icon }) => {
          const nextSelection = withPeriod(selection, period);
          return (
            <a key={label} href={selectionHref(nextSelection)}
              aria-current={page === "browse" && selection.period === period ? "page" : undefined}
              onClick={onPeriodClick?.(nextSelection)}>
              {icon && <DirectoryIcon name={icon} />}
              <span>{label}</span>
            </a>
          );
        })}
      </nav>
    </div>
  );
}
