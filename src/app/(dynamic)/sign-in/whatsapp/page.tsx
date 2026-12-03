import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import { simulateWhatsAppAction, startWhatsAppAction } from "@/app/actions/auth";
import { AutoSubmit } from "@/components/auto-submit";
import { WhatsAppQr } from "@/components/whatsapp-qr";
import { WhatsAppWaiter } from "@/components/whatsapp-waiter";
import { redirect } from "next/navigation";
import { pendingWhatsAppCookieName, sessionCookieName } from "@/lib/auth/cookies";
import { readCookie, safeNextPath } from "@/lib/auth/sign-in";
import {
  hasPhoneSession,
  pendingWhatsAppSignIn,
  signInMessageText,
  whatsAppBusinessNumber,
  whatsAppLink,
  whatsAppSimulationEnabled,
} from "@/lib/auth/whatsapp";
import { requestNow } from "@/lib/clock";
import { getDb } from "@/lib/db/pool";
import { displayPhone } from "@/lib/phone";

export const metadata: Metadata = { title: "Sign in with WhatsApp", robots: { index: false } };

const parentHelp = (
  <p className="hint parent-sign-in-help">
    Anyone can browse the directory. Parents on the P&amp;C&rsquo;s list can sign in to like listings.
    The directory uses a coded version of your WhatsApp number to match you to the list.
    Changed your number? <a href="https://greenwich-p.schools.nsw.gov.au/p-c">Ask the P&amp;C to update it</a>.
  </p>
);

function withNext(path: string, next: string, flag?: string): string {
  const params = new URLSearchParams();
  if (next !== "/") params.set("next", next);
  if (flag) params.set(flag, "1");
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

export default async function WhatsAppSignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const next = safeNextPath(typeof params.next === "string" ? params.next : "/");
  const h = await headers();
  const cookie = (await cookies()).get(pendingWhatsAppCookieName())?.value;
  const db = getDb();
  const now = requestNow(h);
  const rawPending = await pendingWhatsAppSignIn(db, cookie, now);
  // If the pending code was already refused, show the unrecognised-parent page
  // instead of waiting on it or auto-starting a new code behind the user's back.
  if (rawPending?.refused && params.unrecognised !== "1") {
    redirect(withNext("/sign-in/whatsapp", next, "unrecognised"));
  }
  const pending = rawPending && !rawPending.refused ? rawPending : null;
  // Already signed in with WhatsApp, e.g. the poll and "I've sent it" both
  // collected the same code and this one lost the race: go on.
  if (!pending && (await hasPhoneSession(db, readCookie(h, sessionCookieName()), now))) redirect(next);
  const businessNumber = whatsAppBusinessNumber();
  const simulate = whatsAppSimulationEnabled();

  // Providers sign in by email; P&C admins can too, as a backup.
  const emailLink = (
    <p className="muted" style={{ marginTop: 14 }}>
      Listing a business, or a P&amp;C admin who can&rsquo;t use WhatsApp?{" "}
      <Link href={withNext("/sign-in/email", next)} prefetch={false}>
        Sign in with email
      </Link>
      .
    </p>
  );

  if (!businessNumber && !simulate) {
    return (
      <div className="page page-narrow">
        <h1>Sign in with WhatsApp</h1>
        <p className="flash flash-error" role="alert">
          WhatsApp sign-in isn&rsquo;t set up yet. Please try again later.
        </p>
        <p>
          <Link className="btn btn-secondary" href="/" prefetch={false}>
            Back to the directory
          </Link>
        </p>
        {parentHelp}
        {emailLink}
      </div>
    );
  }

  if (!pending) {
    // Start a code straight away unless one just expired, hit the limit or
    // came from an unrecognised number: then the person asks again, so they
    // can read the message and an idle tab can't keep making codes.
    const autoStart = params.expired !== "1" && params.busy !== "1" && params.unrecognised !== "1";
    return (
      <div className="page page-narrow">
        <h1>Sign in with WhatsApp</h1>
        {params.unrecognised === "1" && (
          <p className="flash flash-error" role="alert">
            We didn&rsquo;t recognise your WhatsApp number as a parent on the P&amp;C&rsquo;s list. Make sure you sent
            the code from the mobile number you gave the P&amp;C, or{" "}
            <a href="https://greenwich-p.schools.nsw.gov.au/p-c">ask the P&amp;C to add or update it</a>.
          </p>
        )}
        {params.expired === "1" && (
          <p className="flash flash-error" role="alert">
            That code has expired. Get a new one below.
          </p>
        )}
        {params.busy === "1" && (
          <p className="flash flash-error" role="alert">
            Too many sign-in codes were requested. Try again in 10 minutes.
          </p>
        )}
        <p className="lede">
          You&rsquo;ll send a short code to the P&amp;C from WhatsApp, from the mobile number the P&amp;C has for you.
          We never message you first, and there&rsquo;s no password.
        </p>
        <form action={startWhatsAppAction} className="form box">
          <input type="hidden" name="next" value={next} />
          {autoStart && <AutoSubmit claimKey="ssd-whatsapp-start" />}
          <div>
            <button className="btn" type="submit">
              Get a sign-in code
            </button>
          </div>
        </form>
        {parentHelp}
        {emailLink}
      </div>
    );
  }

  const link = whatsAppLink(pending.code);
  const message = signInMessageText(pending.code);
  return (
    <div className="page page-narrow">
      <h1>Send your code from WhatsApp</h1>
      {params.waiting === "1" && !pending.matched && (
        <p className="flash flash-error" role="alert">
          Your message hasn&rsquo;t arrived yet. Send it from WhatsApp, then try again.
        </p>
      )}
      <section className="box stack" aria-labelledby="code-h">
        <h2 id="code-h">Your code</h2>
        <p className="wa-code" data-testid="whatsapp-code">
          {pending.code}
        </p>
        {link && <WhatsAppQr link={link} />}
        {link && (
          <p>
            <a className="btn" href={link} rel="noopener">
              Open WhatsApp and send
            </a>
          </p>
        )}
        <p className="hint">
          {businessNumber ? (
            <>
              Or send this message to <strong>{displayPhone(businessNumber)}</strong> on WhatsApp:{" "}
            </>
          ) : (
            <>Send this message on WhatsApp: </>
          )}
          <q>{message}</q>
        </p>
        <p className="hint">
          Send it from the phone number the P&amp;C has for you. The code works once and expires in 10 minutes. Only
          send a code shown on your own screen, never one someone else gives you: it would sign them in as you.
        </p>
        <WhatsAppWaiter
          next={next}
          code={pending.code}
          expiredHref={withNext("/sign-in/whatsapp", next, "expired")}
          unrecognisedHref={withNext("/sign-in/whatsapp", next, "unrecognised")}
        />
      </section>
      {parentHelp}
      {emailLink}

      {simulate && (
        <form action={simulateWhatsAppAction} className="form box" data-testid="whatsapp-simulate">
          <h2>Development only</h2>
          <p className="hint">Pretend this number sent the code from WhatsApp. Never shown on Vercel.</p>
          <input type="hidden" name="next" value={next} />
          <div className="field">
            <label htmlFor="simulate-phone">Phone number</label>
            <input id="simulate-phone" name="phone" type="tel" defaultValue="0491 570 156" style={{ maxWidth: 240 }} />
          </div>
          <div>
            <button className="btn btn-secondary" type="submit">
              Simulate the message
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
