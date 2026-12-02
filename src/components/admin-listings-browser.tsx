"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { setFeaturedAction } from "@/app/actions/admin";

export interface AdminListingRowData {
  id: string;
  name: string;
  businessEmail: string;
  isPublic: boolean;
  isFeatured: boolean;
  approved: boolean;
  hasPendingRevision: boolean;
  notForProfit: boolean;
  requestedTier: string;
  currentYearEntitlements: Array<{ tier: string; basis: string }>;
}

const BASIS_LABEL: Record<string, string> = { paid: "Paid", waiver: "Fee waived", nfp: "Not-for-profit", free: "Free" };
const TIER_LABEL: Record<string, string> = { standard: "Standard", premium: "Premium", nfp: "Not-for-profit" };

type StatusFilter = "all" | "public" | "hidden" | "featured" | "pending" | "nfp";
const VALID_FILTERS = new Set<StatusFilter>(["all", "public", "hidden", "featured", "pending", "nfp"]);

function parseFilter(value: string | undefined): StatusFilter {
  return value && VALID_FILTERS.has(value as StatusFilter) ? (value as StatusFilter) : "all";
}

function buildListingsUrl(q: string, filter: StatusFilter): string {
  const params = new URLSearchParams();
  if (q.trim()) params.set("q", q.trim());
  if (filter !== "all") params.set("status", filter);
  const qs = params.toString();
  return qs ? `/admin/listings?${qs}` : "/admin/listings";
}

export function AdminListingsBrowser({
  listings,
  year,
  freeMode,
  initialQuery = "",
  initialFilter = "all",
}: {
  listings: AdminListingRowData[];
  year: number;
  freeMode: boolean;
  initialQuery?: string;
  initialFilter?: string;
}) {
  const searchParams = useSearchParams();
  const urlQuery = searchParams.get("q") ?? "";
  const urlFilter = parseFilter(searchParams.get("status") ?? undefined);
  const urlKey = `${urlQuery}\0${urlFilter}`;
  const [syncedUrlKey, setSyncedUrlKey] = useState(urlKey);
  const [lastCommittedKey, setLastCommittedKey] = useState(urlKey);
  const [query, setQuery] = useState(initialQuery || urlQuery);
  const [filter, setFilter] = useState<StatusFilter>(() => parseFilter(initialFilter !== "all" ? initialFilter : urlFilter));
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  if (syncedUrlKey !== urlKey) {
    setSyncedUrlKey(urlKey);
    if (urlKey !== lastCommittedKey) {
      setLastCommittedKey(urlKey);
      if (query.trim() !== urlQuery) setQuery(urlQuery);
      if (filter !== urlFilter) setFilter(urlFilter);
    }
  }

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
  }, []);

  function commitUrl(nextQuery: string, nextFilter: StatusFilter) {
    const nextUrl = buildListingsUrl(nextQuery, nextFilter);
    const nextKey = `${nextQuery.trim()}\0${nextFilter}`;
    setLastCommittedKey(nextKey);
    const currentUrl = window.location.pathname + window.location.search;
    if (currentUrl !== nextUrl) {
      window.history.replaceState(null, "", nextUrl);
    }
  }

  function updateFilters(nextQuery: string, nextFilter: StatusFilter, immediate = false) {
    setQuery(nextQuery);
    setFilter(nextFilter);
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (immediate) {
      commitUrl(nextQuery, nextFilter);
    } else {
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        commitUrl(nextQuery, nextFilter);
      }, 150);
    }
  }

  function flushPendingUrl() {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
      commitUrl(query, filter);
    }
  }

  function resetFilters() {
    updateFilters("", "all", true);
    searchInputRef.current?.focus();
  }

  const currentListingsUrl = buildListingsUrl(query, filter);

  const counts = useMemo(
    () => ({
      all: listings.length,
      public: listings.filter((l) => l.isPublic).length,
      hidden: listings.filter((l) => !l.isPublic).length,
      featured: listings.filter((l) => l.isFeatured).length,
      pending: listings.filter((l) => l.hasPendingRevision).length,
      nfp: listings.filter((l) => l.notForProfit).length,
    }),
    [listings],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return listings.filter((l) => {
      if (filter === "public" && !l.isPublic) return false;
      if (filter === "hidden" && l.isPublic) return false;
      if (filter === "featured" && !l.isFeatured) return false;
      if (filter === "pending" && !l.hasPendingRevision) return false;
      if (filter === "nfp" && !l.notForProfit) return false;
      if (!q) return true;
      return (
        l.name.toLowerCase().includes(q) ||
        l.businessEmail.toLowerCase().includes(q) ||
        l.id.toLowerCase().includes(q)
      );
    });
  }, [listings, query, filter]);

  const filterChips: Array<{ id: StatusFilter; label: string; count: number }> = [
    { id: "all", label: "All", count: counts.all },
    { id: "public", label: "Public", count: counts.public },
    { id: "hidden", label: "Hidden", count: counts.hidden },
    { id: "featured", label: "Featured", count: counts.featured },
    { id: "pending", label: "Needs review", count: counts.pending },
    ...(counts.nfp > 0 ? [{ id: "nfp" as const, label: "Not-for-profit", count: counts.nfp }] : []),
  ];

  const isFiltered = query.trim().length > 0 || filter !== "all";

  return (
    <div className="admin-listings-browser stack">
      <div className="admin-filter-bar box">
        <div className="admin-search-row">
          <div className="field admin-search-field">
            <label htmlFor="admin-listing-search" className="sr-only">
              Search listings
            </label>
            <input
              ref={searchInputRef}
              id="admin-listing-search"
              type="search"
              value={query}
              onChange={(e) => updateFilters(e.target.value, filter)}
              onBlur={flushPendingUrl}
              placeholder="Name, owner email or ID…"
              autoComplete="off"
            />
          </div>
          <p className="admin-filter-count" aria-live="polite">
            Showing <strong>{filtered.length}</strong> of {listings.length}
            {isFiltered && (
              <>
                {" "}
                ·{" "}
                <button
                  type="button"
                  className="admin-text-btn"
                  onClick={resetFilters}
                >
                  Clear filters
                </button>
              </>
            )}
          </p>
        </div>

        <div className="admin-filter-chips" role="group" aria-label="Filter listings by status">
          {filterChips.map((chip) => {
            const active = filter === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                className={`admin-chip ${active ? "is-active" : ""}`}
                aria-pressed={active}
                onClick={() => updateFilters(query, chip.id, true)}
              >
                <span>{chip.label}</span>
                <span className="admin-chip-count">{chip.count}</span>
              </button>
            );
          })}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="empty admin-empty">
          <h3>No matching listings</h3>
          <p>Try a different search term or reset your active status filter.</p>
          {isFiltered && (
            <div className="actions-row" style={{ marginTop: 10 }}>
              <button
                type="button"
                className="btn btn-secondary btn-small"
                onClick={resetFilters}
              >
                Show all listings
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="admin-listing-list">
          <div className="admin-listing-head" aria-hidden="true">
            <span>Listing</span>
            <span>Status</span>
            <span>{year} entitlement</span>
            <span>Actions</span>
          </div>
          {filtered.map((l) => (
            <article key={l.id} className="admin-listing-row" data-testid="admin-listing-row">
              <div className="admin-listing-main">
                <h3 className="admin-listing-title">{l.name}</h3>
                <p className="admin-listing-meta">
                  <span>{l.businessEmail}</span>
                  <span className="admin-meta-sep" aria-hidden="true">
                    ·
                  </span>
                  <code className="admin-ref-chip" title="Listing ID. Matches the Stripe client reference.">
                    {l.id}
                  </code>
                </p>
              </div>

              <div className="admin-listing-status">
                <div className="badges">
                  {l.isPublic ? (
                    <span className="badge badge-live">Public</span>
                  ) : (
                    <span className="badge badge-hidden">Hidden</span>
                  )}
                  {l.isFeatured && <span className="badge badge-paid">Featured</span>}
                  {!l.approved && <span className="badge badge-pending">Not yet approved</span>}
                  {l.hasPendingRevision && l.approved && <span className="badge badge-pending">Change waiting</span>}
                  {l.notForProfit && <span className="badge badge-nfp">Not-for-profit</span>}
                </div>
                {!freeMode && (
                  <p className="small muted admin-tier-note">Asks for {TIER_LABEL[l.requestedTier] ?? l.requestedTier}</p>
                )}
              </div>

              <div className="admin-listing-entitlement">
                <span className="admin-mobile-label">{year} entitlement:</span>{" "}
                {l.currentYearEntitlements.length === 0 ? (
                  <span className="muted">None</span>
                ) : (
                  <span>
                    {l.currentYearEntitlements
                      .map((e) => `${TIER_LABEL[e.tier] ?? e.tier} · ${BASIS_LABEL[e.basis] ?? e.basis}`)
                      .join(", ")}
                  </span>
                )}
              </div>

              <div className="admin-listing-actions">
                <Link
                  className="btn btn-secondary btn-small"
                  href={`/admin/listings/${l.id}?returnTo=${encodeURIComponent(currentListingsUrl)}`}
                  onClick={flushPendingUrl}
                >
                  Edit
                </Link>
                {l.isPublic && (
                  <form action={setFeaturedAction} className="inline-form">
                    <input type="hidden" name="listingId" value={l.id} />
                    <input type="hidden" name="featured" value={l.isFeatured ? "false" : "true"} />
                    <button
                      className={`btn btn-small ${l.isFeatured ? "btn-secondary" : "btn-quiet"}`}
                      type="submit"
                    >
                      {l.isFeatured ? "Remove Featured" : "Mark Featured"}
                    </button>
                  </form>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
