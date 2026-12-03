"use client";

import { useRouter } from "next/navigation";
import {
  useEffectEvent,
  useLayoutEffect,
  useOptimistic,
  useRef,
  useSyncExternalStore,
  useTransition,
  type ChangeEvent,
} from "react";
import type { Category } from "@/lib/admin/categories";
import {
  DAYS,
  FILTER_FORM_BASELINE,
  PERIOD_OPTIONS,
  readSelection,
  selectionHref,
  TIME_PRESETS,
  TRANSPORT_OPTIONS,
  UNAVAILABLE_CATEGORY_LABEL,
  YEAR_OPTIONS,
  type BrowseSelection,
} from "@/lib/listings/browse-params";

const subscribeToHydration = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;

function readForm(form: HTMLFormElement, changedControl?: string): BrowseSelection | undefined {
  const raw: Record<string, string> = {};
  for (const [key, value] of new FormData(form)) {
    if (typeof value === "string") raw[key] = value;
  }
  const { selection, error } = readSelection(raw, changedControl);
  return error ? undefined : selection;
}

function Chip({
  name,
  value,
  checked,
  label,
  square,
  idPrefix,
  onChange,
}: {
  name: string;
  value: string;
  checked: boolean;
  label: string;
  square?: boolean;
  idPrefix: string;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  const id = `${idPrefix}-${name}-${value || "any"}`;
  return (
    <label className={`opt${square ? " opt-sq" : ""}`} htmlFor={id}>
      <input id={id} type="radio" name={name} value={value} checked={checked} onChange={onChange} />
      {label}
    </label>
  );
}

/**
 * Apply changes to the browse URL immediately, with a plain GET fallback.
 */
export function FilterPanel({
  selection: appliedSelection,
  categories,
  resultCount,
  idPrefix,
  closeHref,
  onShowResults,
  onSelect,
}: {
  selection: BrowseSelection;
  categories: Category[];
  resultCount: number;
  idPrefix: string;
  /** Set in the phone drawer: a no-JS way to close it that keeps the current filters. */
  closeHref?: string;
  onShowResults?: () => void;
  /** Instant in-memory filter handler from BrowseView; falls back to router.replace if omitted. */
  onSelect?: (nextSelection: BrowseSelection, mode?: "replace" | "push") => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [selection, selectOptimistically] = useOptimistic(appliedSelection);
  const formRef = useRef<HTMLFormElement>(null);
  // The native GET button remains available if hydration never happens.
  const hydrated = useSyncExternalStore(subscribeToHydration, clientSnapshot, serverSnapshot);
  const groupId = (g: string) => `${idPrefix}-${g}`;
  const unavailableCategory =
    selection.category !== undefined && !categories.some((category) => category.id === selection.category);

  function applyFilters(nextSelection: BrowseSelection, mode: "replace" | "push" = "replace") {
    if (onSelect) {
      onSelect(nextSelection, mode);
      return;
    }
    startTransition(() => {
      selectOptimistically(nextSelection);
      router.replace(selectionHref(nextSelection), { scroll: false });
    });
  }

  const applyEarlySelection = useEffectEvent(() => {
    const form = formRef.current;
    const earlySelection = form && readForm(form);
    if (earlySelection && selectionHref(earlySelection) !== selectionHref(appliedSelection)) {
      applyFilters(earlySelection);
    }
  });

  useLayoutEffect(() => {
    // Read native control changes before the enhanced form can reset them.
    applyEarlySelection();
  }, []);

  function changeFilter(event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) {
    const { form, name } = event.currentTarget;
    const nextSelection = form && readForm(form, name);
    if (nextSelection) applyFilters(nextSelection);
  }

  return (
    <form
      className="panel"
      method="get"
      action="/"
      ref={formRef}
      aria-labelledby={groupId("title")}
      onSubmit={(event) => {
        event.preventDefault();
        const nextSelection = readForm(event.currentTarget);
        if (nextSelection) applyFilters(nextSelection);
      }}
    >
      <input type="hidden" name={FILTER_FORM_BASELINE} value={`${appliedSelection.period ?? ""}:${appliedSelection.day ?? ""}`} />
      <div className="panel-head">
        <h2 id={groupId("title")}>Filters</h2>
        {closeHref && (
          <a
            className="close-drawer"
            href={closeHref}
            onClick={(event) => {
              const drawer = event.currentTarget.closest("details");
              if (!drawer) return;
              event.preventDefault();
              drawer.open = false;
              drawer.querySelector("summary")?.focus();
            }}
          >
            Close
          </a>
        )}
      </div>

      <div className="panel-groups">
        <div className="category-field">
          <label htmlFor={groupId("category")}>Category</label>
          <select id={groupId("category")} name="category" value={selection.category ?? ""} onChange={changeFilter}>
            <option value="">Any category</option>
            {unavailableCategory && <option value={selection.category} hidden>{UNAVAILABLE_CATEGORY_LABEL}</option>}
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        <fieldset>
          <legend>When in the year</legend>
          <div className="opts">
            <Chip idPrefix={idPrefix} name="period" value="" checked={!selection.period} label="Any" onChange={changeFilter} />
            {PERIOD_OPTIONS.map((p) => (
              <Chip key={p.key} idPrefix={idPrefix} name="period" value={p.key} checked={selection.period === p.key} label={p.label} onChange={changeFilter} />
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend>Day</legend>
          <div className="opts">
            <Chip idPrefix={idPrefix} name="day" value="" checked={!selection.day} label="Any" onChange={changeFilter} />
            {DAYS.map((d) => (
              <Chip key={d.key} idPrefix={idPrefix} name="day" value={d.key} checked={selection.day === d.key} label={d.short} onChange={changeFilter} square />
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend>Year level</legend>
          <div className="opts">
            <Chip idPrefix={idPrefix} name="year" value="" checked={selection.year === undefined} label="Any" onChange={changeFilter} />
            {YEAR_OPTIONS.map((y) => (
              <Chip
                key={y}
                idPrefix={idPrefix}
                name="year"
                value={y === 0 ? "K" : String(y)}
                checked={selection.year === y}
                label={y === 0 ? "K" : String(y)}
                onChange={changeFilter}
                square
              />
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend>Time</legend>
          <div className="opts">
            <Chip idPrefix={idPrefix} name="time" value="" checked={!selection.time} label="Any time" onChange={changeFilter} />
            {TIME_PRESETS.map((t) => (
              <Chip key={t.key} idPrefix={idPrefix} name="time" value={t.key} checked={selection.time === t.key} label={t.label} onChange={changeFilter} />
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend>Getting there</legend>
          <div className="opts">
            <Chip idPrefix={idPrefix} name="transport" value="" checked={!selection.transport} label="Any" onChange={changeFilter} />
            {TRANSPORT_OPTIONS.map((t) => (
              <Chip
                key={t.key}
                idPrefix={idPrefix}
                name="transport"
                value={t.key}
                checked={selection.transport === t.key}
                label={t.label}
                onChange={changeFilter}
              />
            ))}
          </div>
        </fieldset>
      </div>

      <div className="panel-actions">
        {!hydrated && (
          <button className="btn" type="submit">Apply filters</button>
        )}
        {/* A plain anchor closes the phone drawer even without JS; with JS, reset instantaneously and close drawer. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a
          className="clear-link"
          href="/"
          onClick={(event) => {
            if (!onSelect || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
              return;
            }
            event.preventDefault();
            const drawer = event.currentTarget.closest("details");
            if (drawer) drawer.open = false;
            applyFilters({}, "push");
          }}
        >
          Clear all
        </a>
        {(closeHref || pending) && (
          <span className={hydrated && onShowResults && !pending ? "sr-only" : "hint"} role="status">
            {pending ? "Updating listings…" : `${resultCount} ${resultCount === 1 ? "listing matches" : "listings match"}`}
          </span>
        )}
        {hydrated && onShowResults && (
          <button
            className="btn"
            type="button"
            onClick={(event) => {
              const drawer = event.currentTarget.closest("details");
              if (drawer) drawer.open = false;
              onShowResults();
            }}
          >
            Show {resultCount} {resultCount === 1 ? "result" : "results"}
          </button>
        )}
      </div>
    </form>
  );
}
