"use client";

import { useActionState } from "react";
import { requestLinkAction, type SignInFormState } from "@/app/actions/auth";

export function SignInForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState<SignInFormState, FormData>(requestLinkAction, {});
  return (
    <form action={action} className="form box" noValidate>
      <input type="hidden" name="next" value={next} />
      <div className="field">
        <label htmlFor="email">Email address</label>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          inputMode="email"
          required
          defaultValue={state.email ?? ""}
          aria-invalid={state.error ? true : undefined}
          aria-describedby={state.error ? "email-error email-hint" : "email-hint"}
        />
        <p className="hint" id="email-hint">
          Parents: use the email you gave on the school&rsquo;s family form. Providers and admins: use your usual email.
        </p>
        {state.error && (
          <p className="error-text" id="email-error" role="alert">
            {state.error}
          </p>
        )}
      </div>
      <div>
        <button className="btn" type="submit" disabled={pending}>
          {pending ? "Sending…" : "Email me a sign-in link"}
        </button>
      </div>
    </form>
  );
}
