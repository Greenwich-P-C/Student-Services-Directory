"use client";

import { useActionState } from "react";
import { importAllowlistAction, previewAllowlistAction, type AllowlistPreview } from "@/app/actions/admin";

export function AllowlistUpload() {
  const [state, action, pending] = useActionState<AllowlistPreview, FormData>(previewAllowlistAction, {});
  const p = state.preview;
  return (
    <div className="stack">
      <form action={action} className="form box" encType="multipart/form-data">
        <h2>Upload the family form export</h2>
        <p className="hint">
          Export the Google Form responses as CSV. Only the email column is read. Child names, classes, phone numbers and
          every other column are ignored and never stored. The upload replaces the whole list: parents not in the file
          come off it.
        </p>
        {state.error && (
          <p className="flash flash-error" role="alert">
            {state.error}
          </p>
        )}
        <div className="row-2">
          <div className="field">
            <label htmlFor="csv">CSV file</label>
            <input id="csv" name="csv" type="file" accept=".csv,text/csv" required />
          </div>
          <div className="field">
            <label htmlFor="emailColumn">Email column (only if there is more than one)</label>
            <input id="emailColumn" name="emailColumn" type="text" placeholder="e.g. Email address" />
          </div>
        </div>
        <div>
          <button className="btn btn-secondary" type="submit" disabled={pending}>
            {pending ? "Reading…" : "Preview"}
          </button>
        </div>
      </form>

      {p && (
        <section className="box" data-testid="allowlist-preview" aria-labelledby="preview-h">
          <h2 id="preview-h">Preview: nothing is stored yet</h2>
          <dl className="kv">
            <dt>Email column</dt>
            <dd>{p.column}</dd>
            <dt>Rows read</dt>
            <dd>{p.rowsRead}</dd>
            <dt>Unique emails</dt>
            <dd data-testid="preview-unique">{p.uniqueEmails}</dd>
            <dt>Duplicates collapsed</dt>
            <dd data-testid="preview-duplicates">{p.duplicatesCollapsed}</dd>
            <dt>Not an email (skipped)</dt>
            <dd data-testid="preview-invalid">{p.invalidSkipped}</dd>
          </dl>
          <p className="hint">
            Only a one-way hash of each lowercased email is stored. Parents not in this file come off the list, and their
            likes stop counting.
          </p>
          <form action={importAllowlistAction} className="actions-row">
            <input type="hidden" name="emails" value={JSON.stringify(p.emails)} />
            <button className="btn" type="submit">
              Replace the list with {p.uniqueEmails} emails
            </button>
          </form>
        </section>
      )}
    </div>
  );
}
