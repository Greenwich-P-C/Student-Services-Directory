"use client";

import { startTransition, useActionState, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { importAllowlistAction, previewAllowlistAction, type AllowlistPreview } from "@/app/actions/admin";

const emptySubscribe = () => () => {};

export function AllowlistUpload() {
  const [state, action, pending] = useActionState<AllowlistPreview, FormData>(previewAllowlistAction, {});
  const [inputVersion, setInputVersion] = useState(0);
  const [phoneColumn, setPhoneColumn] = useState("");
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const previewRef = useRef<HTMLElement | null>(null);
  const errorRef = useRef<HTMLDivElement | null>(null);
  const hydrated = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );

  const versionMatches = state.inputVersion === inputVersion;
  const isStale = Boolean(hasSubmitted && (state.preview || state.error) && !versionMatches);
  const p = versionMatches ? state.preview : undefined;
  const error = versionMatches ? state.error : undefined;

  useEffect(() => {
    if (p && previewRef.current) {
      previewRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } else if (error && errorRef.current) {
      errorRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [p, error, state.previewId]);

  function markInputsChanged() {
    setInputVersion((v) => v + 1);
  }

  function handlePreviewSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    formData.set("inputVersion", String(inputVersion));
    setHasSubmitted(true);
    startTransition(() => {
      action(formData);
    });
  }

  return (
    <div
      className="stack allowlist-upload"
      data-hydrated={hydrated ? "true" : undefined}
      data-has-preview={p ? "true" : undefined}
    >
      <section className="form box" aria-labelledby="replace-h">
        <div>
          <h2 id="replace-h">Replace the parent list</h2>
          <p className="hint">
            Upload the family form&rsquo;s CSV export, or paste the members of the P&amp;C&rsquo;s WhatsApp group. Only
            phone numbers are read. Names, children, classes and every other detail are ignored and never stored.
            Preview runs first before replacing the list.
          </p>
        </div>
        {error && (
          <div ref={errorRef} className="flash flash-error" role="alert">
            <p style={{ margin: 0 }}>
              <strong>{error}</strong>
            </p>
            <p className="small" style={{ margin: "4px 0 0" }}>
              If your file uses a custom column header, enter the exact header from row 1 in the Phone column field
              below, re-select your CSV file, and preview again.
            </p>
          </div>
        )}
        {/*
          Two forms, so each has a truly required input. The no-JavaScript
          stale-preview rule in admin.css reads #csv:valid as "a file is chosen".
        */}
        <form
          action={action}
          onSubmit={handlePreviewSubmit}
          className="form"
          encType="multipart/form-data"
        >
          <input type="hidden" name="inputVersion" value={inputVersion} />
          <div className="row-2">
            <div className="field">
              <label htmlFor="csv">CSV file</label>
              <input id="csv" name="csv" type="file" accept=".csv,text/csv" required onChange={markInputsChanged} />
            </div>
            <div className="field">
              <label htmlFor="phoneColumn">Phone column header (optional)</label>
              <input
                id="phoneColumn"
                name="phoneColumn"
                type="text"
                value={phoneColumn}
                placeholder="e.g. Mobile number"
                aria-describedby="phone-col-hint"
                onChange={(e) => {
                  setPhoneColumn(e.target.value);
                  markInputsChanged();
                }}
              />
              <p className="hint" id="phone-col-hint">
                Leave blank to auto-detect, or enter the exact header name if your CSV has more than one phone column.
              </p>
            </div>
          </div>
          <div>
            <button className="btn" type="submit" disabled={pending}>
              {pending ? "Reading…" : "Preview CSV"}
            </button>
          </div>
        </form>
        <form action={action} onSubmit={handlePreviewSubmit} className="form">
          <input type="hidden" name="inputVersion" value={inputVersion} />
          <div className="field">
            <label htmlFor="pasted">Or paste phone numbers instead, one per line</label>
            <textarea
              id="pasted"
              name="pasted"
              rows={6}
              required
              placeholder={"+61 491 570 156\n0491 570 157"}
              onChange={markInputsChanged}
            />
          </div>
          <div>
            <button className="btn" type="submit" disabled={pending}>
              {pending ? "Reading…" : "Preview pasted numbers"}
            </button>
          </div>
        </form>
        {isStale && (
          <p className="flash flash-info" role="status" style={{ margin: 0 }}>
            File, column or pasted numbers changed — preview again to inspect the new selection before replacing the
            list.
          </p>
        )}
        {p && (
          <p className="flash flash-info allowlist-nojs-stale" role="status" style={{ margin: 0 }}>
            File, column or pasted numbers changed — preview again to inspect them before replacing the list.
          </p>
        )}
      </section>

      {p && (
        <section
          ref={previewRef}
          className="box admin-preview-card stack"
          data-testid="allowlist-preview"
          aria-labelledby="preview-h"
        >
          <div>
            <span className="badge badge-paid">Step 2 of 2 · Not saved yet</span>
            <h2 id="preview-h" style={{ marginTop: 6 }}>
              Preview: nothing is stored yet
            </h2>
          </div>

          <div
            className={`admin-allowlist-impact ${p.willRemove > 0 ? "is-warning" : "is-safe"}`}
            data-testid="allowlist-impact"
          >
            <p style={{ margin: 0 }}>
              <strong>
                {p.currentTotal} {p.currentTotal === 1 ? "parent" : "parents"} now → {p.uniquePhones} after replace
              </strong>{" "}
              ({p.willAdd} added, {p.willRemove} removed, {p.unchanged} unchanged).
            </p>
            {p.willRemove > 0 && (
              <p className="small" style={{ margin: "4px 0 0" }}>
                <strong>{p.willRemove}</strong> {p.willRemove === 1 ? "parent" : "parents"} currently on the list{" "}
                {p.willRemove === 1 ? "is" : "are"} not in this list and will lose like access until added again.
              </p>
            )}
          </div>

          <dl className="admin-preview-stats">
            <div>
              <dt>Read from</dt>
              <dd>{p.column}</dd>
            </div>
            <div>
              <dt>Rows read</dt>
              <dd>{p.rowsRead}</dd>
            </div>
            <div>
              <dt>Unique numbers</dt>
              <dd data-testid="preview-unique">{p.uniquePhones}</dd>
            </div>
            <div>
              <dt>Duplicates collapsed</dt>
              <dd data-testid="preview-duplicates">{p.duplicatesCollapsed}</dd>
            </div>
            <div>
              <dt>Not a phone number (skipped)</dt>
              <dd data-testid="preview-invalid">{p.invalidSkipped}</dd>
            </div>
          </dl>
          <p className="hint">
            Only a one-way keyed hash of each number is stored. Parents not in this list come off it, and their likes
            stop counting.
          </p>
          <form action={importAllowlistAction} className="actions-row">
            <input type="hidden" name="phoneHashes" value={JSON.stringify(p.phoneHashes)} />
            <input type="hidden" name="baselineFingerprint" value={p.baselineFingerprint} />
            <button className={`btn ${p.willRemove > 0 ? "btn-danger" : ""}`} type="submit">
              Replace the list with {p.uniquePhones} numbers
            </button>
          </form>
        </section>
      )}
    </div>
  );
}
