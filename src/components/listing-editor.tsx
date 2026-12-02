"use client";

import { useActionState, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { saveListingAction, type EditorState } from "@/app/actions/business";
import { ImageCropUploader } from "@/components/image-crop-uploader";
import type { RegistrationWindow } from "@/lib/listings/registration";

const emptySubscribe = () => () => {};
/** Matches the 20-session cap enforced by `listingInputSchema` / `adminListingInputSchema` (`src/lib/listings/input.ts`). */
const MAX_SESSION_ROWS = 20;

export interface EditorSession {
  weekday: number | null;
  startTime: string | null;
  endTime: string | null;
  location: string;
  period: string | null;
  transport: string;
  transportNotes: string | null;
}

export interface EditorInitial {
  name: string;
  categoryId: number | null;
  description: string;
  area: string;
  contactEmail: string | null;
  contactPhone: string | null;
  website: string | null;
  logoId: string | null;
  logoMediaId?: string | null;
  bannerMediaId?: string | null;
  tileMediaId?: string | null;
  abn: string | null;
  notForProfit: boolean;
  tier: "standard" | "premium";
  yearMin: number | null;
  yearMax: number | null;
  byAppointment: boolean;
  registration?: RegistrationWindow | null;
  wwccConditionAccepted: boolean;
  sessions: EditorSession[];
}

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const YEARS = Array.from({ length: 13 }, (_, y) => ({ value: String(y), label: y === 0 ? "Kindergarten" : `Year ${y}` }));

const FIELD_LABELS: Record<string, string> = {
  name: "Name",
  categoryId: "Category",
  description: "Description",
  area: "Suburb or area",
  contactEmail: "Contact email",
  contactPhone: "Contact phone",
  website: "Website",
  abn: "ABN",
  tier: "Listing tier",
  registration: "Registration",
  yearMin: "Youngest year",
  yearMax: "Oldest year",
  wwccConditionAccepted: "Working With Children Check condition",
  sessions: "Sessions",
};

export function ListingEditor({
  listingId,
  initial,
  categories,
  wwccText,
  prices,
  freeMode = true,
  mode = "business",
  serverAction,
  hasPending = false,
  expectedLiveRevisionId = null,
  expectedPendingRevisionId = null,
  expectedPendingVersion = null,
  initialFeatured = false,
  pendingGrantFeatured = null,
  isPublic = false,
}: {
  listingId: string | null;
  initial: EditorInitial;
  categories: { id: number; name: string }[];
  wwccText: string;
  prices: { standard: number; premium: number };
  freeMode?: boolean;
  mode?: "business" | "admin";
  serverAction?: (prev: EditorState, form: FormData) => Promise<EditorState>;
  hasPending?: boolean;
  expectedLiveRevisionId?: string | null;
  expectedPendingRevisionId?: string | null;
  expectedPendingVersion?: number | null;
  initialFeatured?: boolean;
  pendingGrantFeatured?: boolean | null;
  isPublic?: boolean;
}) {
  const [state, action, pending] = useActionState<EditorState, FormData>(serverAction ?? saveListingAction, {});
  const [uploadingSlots, setUploadingSlots] = useState<Record<string, boolean>>({});
  const baseRows = Math.min(MAX_SESSION_ROWS, Math.max(initial.sessions.length, 1));
  const ssrRows = Math.min(MAX_SESSION_ROWS, Math.max(initial.sessions.length + 2, 3));
  const [revealedRows, setRevealedRows] = useState(baseRows);
  const hydrated = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
  const formRef = useRef<HTMLFormElement>(null);
  const onSlotUploading = useCallback((slot: string, active: boolean) => {
    setUploadingSlots((prev) => (prev[slot] === active ? prev : { ...prev, [slot]: active }));
  }, []);
  const uploadingAny = Object.values(uploadingSlots).some(Boolean);
  const submitDisabled = pending || uploadingAny;
  const v = state.values;
  const text = (key: string, fallback: string | null | undefined) => (v ? (v[key] ?? "") : (fallback ?? ""));
  const checked = (key: string, fallback: boolean) => (v ? v[key] === "on" : fallback);
  // Always keep SSR spare rows mounted across hydration so delayed JS never discards typed values.
  const rows = Math.min(MAX_SESSION_ROWS, Math.max(ssrRows, revealedRows));
  const err = (key: string) => state.fieldErrors?.[key]?.[0];
  const describedBy = (key: string, hint?: boolean) =>
    [err(key) ? `${key}-error` : null, hint ? `${key}-hint` : null].filter(Boolean).join(" ") || undefined;
  const isAdmin = mode === "admin";
  const saveBarRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    const spares = form.querySelectorAll<HTMLFieldSetElement>('fieldset[data-spare-row="true"]');
    for (const fs of spares) {
      const idx = Number(fs.dataset.rowIndex);
      if (Number.isFinite(idx) && idx < revealedRows) {
        fs.hidden = false;
        continue;
      }
      const hasInput = Array.from(fs.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input, select")).some(
        (el) => {
          if (el.tagName === "SELECT") {
            if (el.name.endsWith("-period")) return el.value !== "" && el.value !== "term";
            return el.value !== "" && el.value !== "none";
          }
          return el.value.trim() !== "";
        },
      );
      if (!hasInput) {
        fs.hidden = true;
      }
    }
  }, [state.attempt, revealedRows]);

  function handleAddSession() {
    const form = formRef.current;
    const firstHidden = form?.querySelector<HTMLFieldSetElement>('fieldset[data-spare-row="true"][hidden]');
    if (firstHidden) {
      firstHidden.hidden = false;
      const idx = Number(firstHidden.dataset.rowIndex);
      setRevealedRows((n) => Math.min(MAX_SESSION_ROWS, Math.max(n + 1, Number.isFinite(idx) ? idx + 1 : n + 1)));
      return;
    }
    setRevealedRows((n) => Math.min(MAX_SESSION_ROWS, Math.max(n, rows) + 1));
  }

  const handleFocusCapture = useCallback(
    (event: React.FocusEvent<HTMLFormElement>) => {
      if (!isAdmin) return;
      const target = event.target as HTMLElement | null;
      const bar = saveBarRef.current;
      if (!target || !bar || bar.contains(target)) return;
      const barRect = bar.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const safeBottom = barRect.top - 16;
      if (targetRect.bottom > safeBottom) {
        window.scrollBy({ top: targetRect.bottom - safeBottom, behavior: "smooth" });
      }
    },
    [isAdmin],
  );

  return (
    // React resets a form after its action runs, and <select> ignores a changed
    // defaultValue, so remount after each failed attempt to restore every field.
    <form
      ref={formRef}
      key={state.attempt ?? 0}
      action={action}
      className="form"
      encType="multipart/form-data"
      noValidate
      onFocusCapture={handleFocusCapture}
    >
      {listingId && <input type="hidden" name="listingId" value={listingId} />}
      {isAdmin && <input type="hidden" name="expectedLiveRevisionId" value={expectedLiveRevisionId ?? ""} />}
      {isAdmin && <input type="hidden" name="expectedPendingRevisionId" value={expectedPendingRevisionId ?? ""} />}
      {isAdmin && <input type="hidden" name="expectedPendingVersion" value={expectedPendingVersion ?? ""} />}
      {isAdmin && <input type="hidden" name="initialFeatured" value={initialFeatured ? "true" : "false"} />}
      {isAdmin && (
        <input
          type="hidden"
          name="pendingGrantFeatured"
          value={pendingGrantFeatured === null ? "unset" : String(pendingGrantFeatured)}
        />
      )}
      <input type="hidden" name="sessionRows" value={rows} />
      <input type="hidden" name="logoId" value={initial.logoId ?? ""} />
      {freeMode && <input type="hidden" name="tier" value={initial.tier || "standard"} />}

      {state.error && (
        <div className="flash flash-error" role="alert">
          <p style={{ margin: 0 }}>
            <strong>{state.error}</strong>
          </p>
          {state.fieldErrors && (
            <ul style={{ margin: "6px 0 0" }}>
              {Object.entries(state.fieldErrors).map(([key, messages]) => (
                <li key={key}>
                  {FIELD_LABELS[key] ?? key}: {messages?.[0]}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="box stack">
        <h2>About the service</h2>
        <div className="listing-type stack">
          <div className="field">
            <label htmlFor="listingType">Listing type</label>
            <select id="listingType" name="listingType" defaultValue={text("listingType", initial.registration ? "seasonal-sport" : "regular")}>
              <option value="regular">Regular activity</option>
              <option value="seasonal-sport">Seasonal sport</option>
            </select>
          </div>
          <div className="registration-fields stack" role="group" aria-label="Seasonal registration" aria-describedby={describedBy("registration")}>
            {err("registration") && <p className="error-text" id="registration-error">{err("registration")}</p>}
            <div className="row-2">
              <div className="field">
                <label htmlFor="registrationOpensOn">Registrations open</label>
                <input id="registrationOpensOn" name="registrationOpensOn" type="date" defaultValue={text("registrationOpensOn", initial.registration?.opensOn)} />
              </div>
              <div className="field">
                <label htmlFor="registrationClosesOn">Registrations close</label>
                <input id="registrationClosesOn" name="registrationClosesOn" type="date" defaultValue={text("registrationClosesOn", initial.registration?.closesOn)} />
              </div>
            </div>
            <div className="field">
              <label htmlFor="registrationUrl">Club registration link</label>
              <input id="registrationUrl" name="registrationUrl" type="url" maxLength={500} defaultValue={text("registrationUrl", initial.registration?.url)} />
            </div>
            <p className="hint">
              {isAdmin
                ? "Add known registration dates. The listing stays visible outside registration dates. Sessions can be left blank if the schedule is still to come."
                : "Add the dates you know. The listing stays visible outside registration dates. You can leave sessions blank if the schedule is still to come."}
            </p>
          </div>
        </div>
        <div className="field">
          <label htmlFor="name">Name</label>
          <input id="name" name="name" type="text" required defaultValue={text("name", initial.name)} aria-describedby={describedBy("name")} />
          {err("name") && <p className="error-text" id="name-error">{err("name")}</p>}
        </div>
        <div className="row-2">
          <div className="field">
            <label htmlFor="categoryId">Category</label>
            <select id="categoryId" name="categoryId" required defaultValue={text("categoryId", initial.categoryId ? String(initial.categoryId) : "")}>
              <option value="">Choose a category</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            {err("categoryId") && <p className="error-text">{err("categoryId")}</p>}
          </div>
          <div className="field">
            <label htmlFor="area">Suburb or area</label>
            <input id="area" name="area" type="text" required defaultValue={text("area", initial.area)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor="description">Description</label>
          <textarea id="description" name="description" maxLength={4000} defaultValue={text("description", initial.description)} />
        </div>
        <div className="row-2">
          <div className="field">
            <label htmlFor="yearMin">Youngest year</label>
            <select id="yearMin" name="yearMin" defaultValue={text("yearMin", initial.yearMin === null ? "" : String(initial.yearMin))}>
              <option value="">{isAdmin ? "Not stated" : "Choose"}</option>
              {YEARS.map((y) => (
                <option key={y.value} value={y.value}>
                  {y.label}
                </option>
              ))}
            </select>
            {err("yearMin") && <p className="error-text">{err("yearMin")}</p>}
          </div>
          <div className="field">
            <label htmlFor="yearMax">Oldest year</label>
            <select id="yearMax" name="yearMax" defaultValue={text("yearMax", initial.yearMax === null ? "" : String(initial.yearMax))}>
              <option value="">{isAdmin ? "Not stated" : "Choose"}</option>
              {YEARS.map((y) => (
                <option key={y.value} value={y.value}>
                  {y.label}
                </option>
              ))}
            </select>
            {err("yearMax") && <p className="error-text">{err("yearMax")}</p>}
          </div>
        </div>
      </div>

      <div className="box stack">
        <h2>Contact and business details</h2>
        <div className="row-2">
          <div className="field">
            <label htmlFor="website">Website</label>
            <input id="website" name="website" type="url" placeholder="https://" defaultValue={text("website", initial.website)} />
            {err("website") && <p className="error-text">{err("website")}</p>}
          </div>
          <div className="field">
            <label htmlFor="contactEmail">Contact email</label>
            <input id="contactEmail" name="contactEmail" type="email" defaultValue={text("contactEmail", initial.contactEmail)} />
          </div>
          <div className="field">
            <label htmlFor="contactPhone">Contact phone</label>
            <input id="contactPhone" name="contactPhone" type="tel" defaultValue={text("contactPhone", initial.contactPhone)} />
          </div>
          <div className="field">
            <label htmlFor="abn">ABN</label>
            <input
              id="abn"
              name="abn"
              type="text"
              inputMode="numeric"
              defaultValue={text("abn", initial.abn)}
              aria-describedby={describedBy("abn", true)}
            />
            <p className="hint" id="abn-hint">
              Businesses show their 11-digit ABN. Not-for-profits can leave it blank.
            </p>
            {err("abn") && <p className="error-text" id="abn-error">{err("abn")}</p>}
          </div>
        </div>
        <label className="check">
          <input type="checkbox" name="notForProfit" defaultChecked={checked("notForProfit", initial.notForProfit)} />
          <span>
            {isAdmin ? "This provider is a not-for-profit." : "We are a not-for-profit."}
          </span>
        </label>
      </div>

      <div className="box stack">
        <h2>Images (optional)</h2>
        <p className="hint" style={{ marginTop: 0 }}>
          Crop each image to fit before uploading. Images are automatically resized and optimised to WebP.
        </p>
        <ImageCropUploader
          slot="logo"
          fieldName="logoMediaId"
          label="Logo (square, 256×256)"
          hint={
            isAdmin
              ? "Shown beside the listing title. Without one, initials are shown."
              : "Shown beside your listing title. Without one we show your initials."
          }
          initialMediaId={text("logoMediaId", initial.logoMediaId) || null}
          listingId={isAdmin ? listingId : undefined}
          onUploadingChange={(active) => onSlotUploading("logo", active)}
        />
        <ImageCropUploader
          slot="banner"
          fieldName="bannerMediaId"
          label="Banner (wide, 960×300)"
          hint={
            isAdmin
              ? "Shown at the top of the listing card and social share preview."
              : "Shown at the top of your listing card and social share preview."
          }
          initialMediaId={text("bannerMediaId", initial.bannerMediaId) || null}
          listingId={isAdmin ? listingId : undefined}
          onUploadingChange={(active) => onSlotUploading("banner", active)}
        />
        <ImageCropUploader
          slot="tile"
          fieldName="tileMediaId"
          label="Tile (4:3, 800×600)"
          hint="Used for split-layout Featured cards on desktop."
          initialMediaId={text("tileMediaId", initial.tileMediaId) || null}
          listingId={isAdmin ? listingId : undefined}
          onUploadingChange={(active) => onSlotUploading("tile", active)}
        />
        {initial.logoId && !initial.logoMediaId && (
          <label className="check">
            <input type="checkbox" name="removeLogo" /> <span>Remove the previous legacy logo</span>
          </label>
        )}
      </div>

      {!freeMode && (
        <fieldset className="box stack">
          <legend className="sr-only">Listing tier</legend>
          <h2>Listing tier</h2>
          <label className="check">
            <input type="radio" name="tier" value="standard" defaultChecked={(v ? v.tier : initial.tier) !== "premium"} />
            <span>
              <strong>Standard</strong>, A${prices.standard} a year
            </span>
          </label>
          <label className="check">
            <input type="radio" name="tier" value="premium" defaultChecked={(v ? v.tier : initial.tier) === "premium"} />
            <span>
              <strong>Premium</strong>, A${prices.premium} a year: shown first in your category with the label
              &ldquo;Featured&rdquo; once paid
            </span>
          </label>
          <p className="hint">Not-for-profits pay nothing whichever they choose.</p>
        </fieldset>
      )}

      <div className="box stack">
        <h2>Sessions</h2>
        <label className="check">
          <input type="checkbox" name="byAppointment" defaultChecked={checked("byAppointment", initial.byAppointment)} />
          <span>
            <strong>By appointment.</strong>{" "}
            {isAdmin
              ? "Families book a time with the provider, so the listing shows for any day or time filter. Sessions still need a location, and transport if offered."
              : "Families book a time with you, so your listing shows for any day or time filter. Sessions still need a location, and transport if you offer it."}
          </span>
        </label>
        <p className="hint">
          {isAdmin
            ? "Add each regular session. Leave spare rows blank. Any walking bus or pickup is run by the provider, not the school or P&C."
            : "Add each regular session. Leave spare rows blank. Any walking bus or pickup is run by you, not the school or P&C."}
        </p>
        {err("sessions") && <p className="error-text">{err("sessions")}</p>}
        {Array.from({ length: rows }, (_, i) => {
          const s = initial.sessions[i];
          const key = (f: string) => `session-${i}-${f}`;
          // Preserve unstated (null) period on existing sessions instead of silently turning it into "term" (#12).
          const defaultPeriod = s ? (s.period ?? "") : "term";
          return (
            <fieldset
              className="session-row"
              key={i}
              data-spare-row={i >= baseRows ? "true" : undefined}
              data-row-index={i}
            >
              <legend>
                Session {i + 1}
                {i > 0 && !s ? " (optional)" : ""}
              </legend>
              <div className="session-grid">
                <div className="field">
                  <label htmlFor={key("weekday")}>Day</label>
                  <select id={key("weekday")} name={key("weekday")} defaultValue={text(key("weekday"), s?.weekday ? String(s.weekday) : "")}>
                    <option value="">No fixed day</option>
                    {DAYS.map((d, n) => (
                      <option key={d} value={n + 1}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor={key("startTime")}>Starts</label>
                  <input id={key("startTime")} name={key("startTime")} type="time" defaultValue={text(key("startTime"), s?.startTime)} />
                </div>
                <div className="field">
                  <label htmlFor={key("endTime")}>Ends</label>
                  <input id={key("endTime")} name={key("endTime")} type="time" defaultValue={text(key("endTime"), s?.endTime)} />
                </div>
                <div className="field">
                  <label htmlFor={key("period")}>When in the year</label>
                  <select id={key("period")} name={key("period")} defaultValue={text(key("period"), defaultPeriod)}>
                    <option value="">{isAdmin ? "Not stated" : "Choose"}</option>
                    <option value="term">Term time</option>
                    <option value="holidays">School holidays</option>
                    <option value="both">Both</option>
                  </select>
                </div>
              </div>
              <div className="row-2">
                <div className="field">
                  <label htmlFor={key("location")}>Location</label>
                  <input id={key("location")} name={key("location")} type="text" defaultValue={text(key("location"), s?.location)} />
                </div>
                <div className="field">
                  <label htmlFor={key("transport")}>Getting there</label>
                  <select id={key("transport")} name={key("transport")} defaultValue={text(key("transport"), s?.transport ?? "none")}>
                    <option value="none">Families bring their children</option>
                    <option value="walking_bus">
                      {isAdmin ? "Walking bus from school (run by provider)" : "Walking bus from school (run by you)"}
                    </option>
                    <option value="pickup">
                      {isAdmin ? "Pickup from school (run by provider)" : "Pickup from school (run by you)"}
                    </option>
                  </select>
                </div>
              </div>
              <div className="field">
                <label htmlFor={key("transportNotes")}>Transport notes (optional)</label>
                <input id={key("transportNotes")} name={key("transportNotes")} type="text" defaultValue={text(key("transportNotes"), s?.transportNotes)} />
              </div>
            </fieldset>
          );
        })}
        {hydrated && revealedRows < MAX_SESSION_ROWS && (
          <div>
            <button
              type="button"
              className="btn btn-secondary btn-small"
              onClick={handleAddSession}
            >
              + Add another session
            </button>
          </div>
        )}
      </div>

      {isAdmin ? (
        <div className="box stack">
          <h2>P&amp;C placement</h2>
          <label className="check">
            <input
              type="checkbox"
              name="grantFeatured"
              defaultChecked={checked("grantFeatured", initialFeatured)}
              disabled={!hasPending && !isPublic}
            />
            <span>
              <strong>Featured</strong> — show first in this category for the current school year.
              {hasPending && " Takes effect when this submission is approved."}
              {!hasPending && !isPublic && " Available once the listing is live for the current school year."}
            </span>
          </label>
        </div>
      ) : (
        <div className="wwcc-box">
          <label className="check">
            <input
              type="checkbox"
              name="wwccConditionAccepted"
              required
              defaultChecked={checked("wwccConditionAccepted", initial.wwccConditionAccepted)}
              aria-describedby={describedBy("wwccConditionAccepted")}
            />
            <span>
              <strong>Condition of listing:</strong> {wwccText} The P&amp;C does not check this; we never ask for or show
              WWCC numbers.
            </span>
          </label>
          {err("wwccConditionAccepted") && (
            <p className="error-text" id="wwccConditionAccepted-error">
              {err("wwccConditionAccepted")}
            </p>
          )}
        </div>
      )}

      <div ref={isAdmin ? saveBarRef : undefined} className={`actions-row ${isAdmin ? "editor-save-bar" : ""}`}>
        {isAdmin ? (
          hasPending ? (
            <>
              <button
                className="btn btn-secondary"
                type="submit"
                name="intent"
                value="save_pending"
                disabled={submitDisabled}
              >
                {uploadingAny ? "Uploading image…" : pending ? "Saving…" : "Save changes"}
              </button>
              <button
                className="btn"
                type="submit"
                name="intent"
                value="save_and_approve"
                disabled={submitDisabled}
              >
                {uploadingAny ? "Uploading image…" : pending ? "Approving…" : "Save & approve"}
              </button>
            </>
          ) : (
            <button className="btn" type="submit" name="intent" value="save_live" disabled={submitDisabled}>
              {uploadingAny ? "Uploading image…" : pending ? "Publishing…" : "Save & publish"}
            </button>
          )
        ) : (
          <>
            <button className="btn" type="submit" disabled={submitDisabled}>
              {uploadingAny
                ? "Uploading image…"
                : pending
                  ? "Sending…"
                  : listingId
                    ? "Send changes for approval"
                    : "Send for approval"}
            </button>
            <span className="hint">A P&amp;C admin checks every new listing and every change before it goes live.</span>
          </>
        )}
      </div>
    </form>
  );
}
