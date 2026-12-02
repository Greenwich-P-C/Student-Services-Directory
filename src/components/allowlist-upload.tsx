"use client";

import { startTransition, useActionState, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { importAllowlistAction, previewAllowlistAction, type AllowlistPreview } from "@/app/actions/admin";

const emptySubscribe = () => () => {};

export function AllowlistUpload() {
  const [state, action, pending] = useActionState<AllowlistPreview, FormData>(previewAllowlistAction, {});
  const [inputVersion, setInputVersion] = useState(0);
  const [emailColumn, setEmailColumn] = useState("");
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
      <form action={action} onSubmit={handlePreviewSubmit} className="form box" encType="multipart/form-data">
        <input type="hidden" name="inputVersion" value={inputVersion} />
        <div>
          <h2>Upload the family form export</h2>
          <p className="hint">
            Export the Google Form responses as CSV. Only the email column is read; child names, classes, phone numbers
            and every other column are ignored and never stored. Preview runs first before replacing the list.
          </p>
        </div>
        {error && (
          <div ref={errorRef} className="flash flash-error" role="alert">
            <p style={{ margin: 0 }}>
              <strong>{error}</strong>
            </p>
            <p className="small" style={{ margin: "4px 0 0" }}>
              If your file uses a custom column header, enter the exact header from row 1 in the Email column field
              below, re-select your CSV file, and click Preview again.
            </p>
          </div>
        )}
        <div className="row-2">
          <div className="field">
            <label htmlFor="csv">CSV file</label>
            <input id="csv" name="csv" type="file" accept=".csv,text/csv" required onChange={markInputsChanged} />
          </div>
          <div className="field">
            <label htmlFor="emailColumn">Email column header (optional)</label>
            <input
              id="emailColumn"
              name="emailColumn"
              type="text"
              value={emailColumn}
              placeholder="e.g. Email address"
              aria-describedby="email-col-hint"
              onChange={(e) => {
                setEmailColumn(e.target.value);
                markInputsChanged();
              }}
            />
            <p className="hint" id="email-col-hint">
              Leave blank to auto-detect, or enter the exact header name if your CSV has a custom or multiple email
              columns.
            </p>
          </div>
        </div>
        {isStale && (
          <p className="flash flash-info" role="status" style={{ margin: 0 }}>
            File or column changed — click <strong>Preview</strong> to inspect the new selection before replacing the
            list.
          </p>
        )}
        {p && (
          <p className="flash flash-info allowlist-nojs-stale" role="status" style={{ margin: 0 }}>
            File or column changed — click <strong>Preview</strong> to inspect it before replacing the list.
          </p>
        )}
        <div>
          <button className="btn" type="submit" disabled={pending}>
            {pending ? "Reading…" : "Preview"}
          </button>
        </div>
      </form>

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
              Preview ({p.fileName}): nothing is stored yet
            </h2>
          </div>

          <div
            className={`admin-allowlist-impact ${p.willRemove > 0 ? "is-warning" : "is-safe"}`}
            data-testid="allowlist-impact"
          >
            <p style={{ margin: 0 }}>
              <strong>
                {p.currentTotal} {p.currentTotal === 1 ? "parent" : "parents"} now → {p.uniqueEmails} after replace
              </strong>{" "}
              ({p.willAdd} added, {p.willRemove} removed, {p.unchanged} unchanged).
            </p>
            {p.willRemove > 0 && (
              <p className="small" style={{ margin: "4px 0 0" }}>
                <strong>{p.willRemove}</strong> {p.willRemove === 1 ? "parent" : "parents"} currently on the list{" "}
                {p.willRemove === 1 ? "is" : "are"} not in this CSV and will lose like access until added again.
              </p>
            )}
          </div>

          <dl className="admin-preview-stats">
            <div>
              <dt>Email column</dt>
              <dd>{p.column}</dd>
            </div>
            <div>
              <dt>Rows read</dt>
              <dd>{p.rowsRead}</dd>
            </div>
            <div>
              <dt>Unique emails</dt>
              <dd data-testid="preview-unique">{p.uniqueEmails}</dd>
            </div>
            <div>
              <dt>Duplicates collapsed</dt>
              <dd data-testid="preview-duplicates">{p.duplicatesCollapsed}</dd>
            </div>
            <div>
              <dt>Not an email (skipped)</dt>
              <dd data-testid="preview-invalid">{p.invalidSkipped}</dd>
            </div>
          </dl>
          <p className="hint">
            Only a one-way hash of each lowercased email is stored. Parents not in this file come off the list, and
            their likes stop counting.
          </p>
          <form action={importAllowlistAction} className="actions-row">
            <input type="hidden" name="emails" value={JSON.stringify(p.emails)} />
            <input type="hidden" name="baselineFingerprint" value={p.baselineFingerprint} />
            <button className={`btn ${p.willRemove > 0 ? "btn-danger" : ""}`} type="submit">
              Replace the list with {p.uniqueEmails} emails
            </button>
          </form>
        </section>
      )}
    </div>
  );
}
