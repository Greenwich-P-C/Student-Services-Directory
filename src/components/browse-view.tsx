"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { ActiveChipStrip } from "@/components/active-chip-strip";
import { DirectoryIcon } from "@/components/directory-icon";
import { DirectoryToolbar } from "@/components/directory-toolbar";
import { FilterPanel } from "@/components/filter-panel";
import { HolidaySchedule } from "@/components/holiday-schedule";
import { ListingCard } from "@/components/listing-card";
import { PhoneFilterDrawer } from "@/components/phone-filter-drawer";
import type { SchoolCalendar } from "@/lib/calendar/school-dates";
import type { Category } from "@/lib/admin/categories";
import {
  activeKeys,
  chipLabel,
  filterListings,
  readSelection,
  removeFilter,
  selectionHref,
  selectionToFilters,
  type BrowseSelection,
} from "@/lib/listings/browse-params";
import type { PublicListing } from "@/lib/listings/public";

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

function isModifiedClick(event: MouseEvent<HTMLAnchorElement>) {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0;
}

function readWindowSelection(): { selection: BrowseSelection; error?: string } {
  const params: Record<string, string | string[]> = {};
  const sp = new URLSearchParams(window.location.search);
  for (const key of new Set(sp.keys())) {
    const all = sp.getAll(key);
    params[key] = all.length > 1 ? all : all[0]!;
  }
  return readSelection(params);
}

export interface BrowseViewProps {
  allListings: PublicListing[];
  calendar: SchoolCalendar;
  categories: Category[];
  initialSelection: BrowseSelection;
  initialError?: string;
  initialNotice?: string;
  todayIso: string;
  viewer: { signedIn: boolean; canLike: boolean; unrecognisedParent?: boolean };
  likedIds: string[];
}

/**
 * Interactive browse directory.
 *
 * Server-renders the exact initial selection for crawlers and no-JS visitors,
 * then applies all filter, period-tab, chip and clear interactions instantly
 * in memory (<5 ms) without waiting on a server round-trip.
 */
export function BrowseView({
  allListings,
  calendar,
  categories,
  initialSelection,
  initialError,
  initialNotice,
  todayIso,
  viewer,
  likedIds,
}: BrowseViewProps) {
  const initialHref = selectionHref(initialSelection);
  const [state, setState] = useState<{
    sourceHref: string;
    selection: BrowseSelection;
    error?: string;
  }>({
    sourceHref: initialHref,
    selection: initialSelection,
    error: initialError,
  });

  // Sync local selection when navigating from another route (e.g. Back to filtered listings).
  if (state.sourceHref !== initialHref) {
    setState({ sourceHref: initialHref, selection: initialSelection, error: initialError });
  }

  const { selection, error } = state;
  const resultsRef = useRef<HTMLElement>(null);
  const today = useMemo(() => new Date(todayIso), [todayIso]);
  const likedSet = useMemo(() => new Set(likedIds), [likedIds]);
  const filters = useMemo(() => selectionToFilters(selection), [selection]);
  const listings = useMemo(() => filterListings(allListings, filters), [allListings, filters]);
  const pickerCategories = useMemo(() => {
    const liveCategoryIds = new Set(allListings.map((listing) => listing.category.id));
    return categories.filter((category) => liveCategoryIds.has(category.id));
  }, [allListings, categories]);
  const active = useMemo(() => activeKeys(selection), [selection]);
  const labels = useMemo(() => active.map((k) => chipLabel(k, selection, categories)), [active, selection, categories]);
  const back = useMemo(() => selectionHref(selection), [selection]);

  // Empty state (A1-F13): what each single removal would give, computed instantly in memory.
  const removals = useMemo(() => {
    if (listings.length > 0 || active.length === 0) return [];
    return active.map((key) => {
      const without = removeFilter(selection, key);
      return {
        key,
        label: chipLabel(key, selection, categories),
        href: selectionHref(without),
        nextSelection: without,
        count: filterListings(allListings, selectionToFilters(without)).length,
      };
    });
  }, [listings.length, active, selection, categories, allListings]);

  const groups = useMemo(() => {
    const map = new Map<string, PublicListing[]>();
    for (const listing of listings) {
      const list = map.get(listing.category.name) ?? [];
      list.push(listing);
      map.set(listing.category.name, list);
    }
    return [...map.entries()];
  }, [listings]);

  const applySelection = useCallback((nextSelection: BrowseSelection, mode: "replace" | "push" = "replace") => {
    const nextHref = selectionHref(nextSelection);
    setState((prev) => ({ sourceHref: prev.sourceHref, selection: nextSelection, error: undefined }));
    if (typeof window !== "undefined") {
      const current = `${window.location.pathname}${window.location.search}`;
      if (current !== nextHref) {
        if (mode === "push") window.history.pushState(null, "", nextHref);
        else window.history.replaceState(null, "", nextHref);
      }
    }
  }, []);

  // Keep browser Back/Forward in sync with instant filter history.
  useEffect(() => {
    const onPopState = () => {
      if (window.location.pathname !== "/") return;
      const parsed = readWindowSelection();
      setState((prev) => ({
        sourceHref: prev.sourceHref,
        selection: parsed.selection,
        error: parsed.error,
      }));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // Notify UsageAnalytics after the DOM reflects the new filter count.
  useEffect(() => {
    window.dispatchEvent(new Event("ssd:browse-filters"));
  }, [back, active.length]);

  const handleSelectionLink = useCallback(
    (nextSelection: BrowseSelection) => (event: MouseEvent<HTMLAnchorElement>) => {
      if (isModifiedClick(event)) return;
      event.preventDefault();
      applySelection(nextSelection, "push");
    },
    [applySelection],
  );

  const panelProps = { selection, categories: pickerCategories, resultCount: listings.length, onSelect: applySelection };

  function showResults() {
    const results = resultsRef.current;
    results?.focus({ preventScroll: true });
    results?.scrollIntoView({ block: "start" });
  }

  // Find the first listing that renders a banner so it gets eager + fetchPriority="high" for LCP.
  const firstBannerListingId = useMemo(
    () => listings.find((l) => Boolean(l.bannerMediaId || l.sampleArtwork?.banner || l.tileMediaId))?.id ?? null,
    [listings],
  );

  return (
    <>
      <DirectoryToolbar page="browse" signedIn={viewer.signedIn} returnTo={back} selection={selection}
        activeFilterCount={active.length} onPeriodClick={handleSelectionLink}>
        <PhoneFilterDrawer activeCount={active.length}>
          <FilterPanel {...panelProps} idPrefix="drawer" closeHref={back} onShowResults={showResults} />
        </PhoneFilterDrawer>
      </DirectoryToolbar>
      <div className="layout">
        <aside className="side" aria-label="Filters">
          <div className="bar">
            <ActiveChipStrip>
              {active.map((key, i) => {
                const nextSelection = removeFilter(selection, key);
                return (
                  <a
                    key={key}
                    className="active-chip"
                    href={selectionHref(nextSelection)}
                    aria-label={`Remove filter: ${labels[i]}`}
                    onClick={handleSelectionLink(nextSelection)}
                  >
                    {labels[i]} <span className="active-chip-remove"><DirectoryIcon name="close" /></span>
                  </a>
                );
              })}
            </ActiveChipStrip>
            <div className="bar-foot">
              <p className="result-count" aria-live="polite" data-testid="result-count">
                <strong>{plural(listings.length, "listing", "listings")}</strong>{" "}
                {labels.length > 0
                  ? `${listings.length === 1 ? "matches" : "match"} ${labels.join(" + ")}.`
                  : "in the directory."}
              </p>
              {active.length > 0 && (
                <Link className="clear-all" href="/" prefetch={false} onClick={handleSelectionLink({})}>
                  Clear all
                </Link>
              )}
            </div>
          </div>
          <div className="panel-inline">
            <FilterPanel {...panelProps} idPrefix="side" />
          </div>
        </aside>

        <section className="results" aria-labelledby="results-heading" tabIndex={-1} ref={resultsRef}>
          <h1 id="results-heading" className="sr-only">
            Listings
          </h1>
          {error && (
            <p className="flash flash-error" role="alert">
              {error} Showing everything instead.
            </p>
          )}
          {viewer.unrecognisedParent ? (
            <p className="flash flash-info" role="status">
              Your WhatsApp number isn&rsquo;t recognised as a current parent on the P&amp;C&rsquo;s list, so you
              can&rsquo;t like listings. Changed your number?{" "}
              <a href="https://greenwich-p.schools.nsw.gov.au/p-c">Ask the P&amp;C to update it</a>.
            </p>
          ) : (
            initialNotice === "not-on-list" && (
              <p className="flash flash-info" role="status">
                Only parents on the P&amp;C&rsquo;s parent list can like listings, after signing in with WhatsApp from
                the number the P&amp;C has for you.
              </p>
            )
          )}

          {groups.map(([category, items]) => (
            <div className="group" key={category} data-category={category}>
              <h2 className="group-h">
                <span>{category}</span> <small>{plural(items.length, "listing", "listings")}</small>
              </h2>
              <div className={`cards${items.length === 1 ? " cards-single" : items.length === 2 ? " cards-pair" : ""}`}>
                {items.map((listing) => (
                  <ListingCard
                    key={listing.id}
                    listing={listing}
                    filters={filters}
                    today={today}
                    back={back}
                    headingLevel={3}
                    singleton={items.length === 1}
                    priority={listing.id === firstBannerListingId}
                    like={{
                      signedIn: viewer.signedIn,
                      canLike: viewer.canLike,
                      liked: likedSet.has(listing.id),
                    }}
                  />
                ))}
              </div>
            </div>
          ))}

          {listings.length === 0 && (
            <div className="empty" data-testid="empty-state">
              <h2>{active.length > 0 ? "Nothing matches all of those filters" : "No listings yet"}</h2>
              {active.length > 0 ? (
                <>
                  <p>A listing has to match every filter in one session. Try loosening one:</p>
                  <ul>
                    {removals.map((r) => (
                      <li key={r.key}>
                        <a href={r.href} onClick={handleSelectionLink(r.nextSelection)}>
                          Remove {r.label}
                        </a>{" "}
                        — {plural(r.count, "listing", "listings")}
                      </li>
                    ))}
                    <li>
                      <Link href="/" prefetch={false} onClick={handleSelectionLink({})}>
                        Clear all filters
                      </Link>{" "}
                      — {plural(allListings.length, "listing", "listings")}
                    </li>
                  </ul>
                </>
              ) : (
                <p>Listings appear here once the P&amp;C approves them.</p>
              )}
            </div>
          )}
          {selection.period === "holidays" && <HolidaySchedule listings={listings} filters={filters} now={today} back={back} calendar={calendar} />}
        </section>
      </div>
    </>
  );
}
