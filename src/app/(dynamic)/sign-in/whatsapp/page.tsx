import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import { finishWhatsAppAction, simulateWhatsAppAction, startWhatsAppAction } from "@/app/actions/auth";
import { WhatsAppQr } from "@/components/whatsapp-qr";
import { WhatsAppWaiter } from "@/components/whatsapp-waiter";
import { redirect } from "next/navigation";
import { readCookie, safeNextPath, SESSION_COOKIE } from "@/lib/auth/sign-in";
import {
  hasPhoneSession,
  pendingWhatsAppSignIn,
  signInMessageText,
  WHATSAPP_PENDING_COOKIE,
  whatsAppBusinessNumber,
  whatsAppLink,
  whatsAppSimulationEnabled,
} from "@/lib/auth/whatsapp";
import { requestNow } from "@/lib/clock";
import { getDb } from "@/lib/db/pool";
import { displayPhone } from "@/lib/phone";

export const metadata: Metadata = { title: "Sign in with WhatsApp", robots: { index: false } };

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
  const cookie = (await cookies()).get(WHATSAPP_PENDING_COOKIE)?.value;
  const db = getDb();
  const now = requestNow(h);
  const pending = await pendingWhatsAppSignIn(db, cookie, now);
  // Already signed in with WhatsApp, e.g. the poll and "I've sent it" both
  // collected the same code and this one lost the race: go on.
  if (!pending && (await hasPhoneSession(db, readCookie(h, SESSION_COOKIE), now))) redirect(next);
  const businessNumber = whatsAppBusinessNumber();
  const simulate = whatsAppSimulationEnabled();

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
      </div>
    );
  }

  if (!pending) {
    return (
      <div className="page page-narrow">
        <h1>Sign in with WhatsApp</h1>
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
          <div>
            <button className="btn" type="submit">
              Get a sign-in code
            </button>
          </div>
        </form>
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
          Send it from the phone number the P&amp;C has for you. The code works once and expires in 10 minutes.
        </p>
        <WhatsAppWaiter next={next} expiredHref={withNext("/sign-in/whatsapp", next, "expired")} />
        <form action={finishWhatsAppAction}>
          <input type="hidden" name="next" value={next} />
          <button className="btn btn-secondary" type="submit">
            I&rsquo;ve sent it
          </button>
        </form>
      </section>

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
