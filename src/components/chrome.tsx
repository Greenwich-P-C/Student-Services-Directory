import Link from "next/link";
import type { Viewer } from "@/lib/auth/viewer";
import { OCG_PARENT_GUIDANCE_URL } from "@/lib/copy";
import { isFreeListingsMode } from "@/lib/config";
import { STATIC_ARTWORK_VERSION } from "@/lib/public-paths";
import { signOut } from "@/app/actions/auth";

/** Name shown in the header and footer. */
export function organisationName(): string {
  return process.env.SITE_ORGANISATION?.trim() || "Greenwich Public School P&C";
}

/**
 * Decorative book mark for the directory.
 * Non-endorsement disclosures are in the footer.
 */
export function BrandMark() {
  return (
    <span className="brand-crest">
      {/* eslint-disable-next-line @next/next/no-img-element -- local pre-sized WebP mark */}
      <img
        src={`/pc-logo.webp?v=${STATIC_ARTWORK_VERSION}`}
        srcSet={`/pc-logo-96.webp?v=${STATIC_ARTWORK_VERSION} 96w, /pc-logo.webp?v=${STATIC_ARTWORK_VERSION} 160w`}
        sizes="(max-width: 639px) 48px, 80px"
        alt=""
        width={46}
        height={46}
        decoding="async"
      />
    </span>
  );
}

export function SiteHeader({ viewer }: { viewer: Viewer | null }) {
  return (
    <header className="site-header">
      <Link className="brand" href="/">
        <BrandMark />
        <div className="brand-text">
          <p className="kicker">{organisationName()}</p>
          <p className="site-title"><span>Student</span>{" "}<span>services directory</span></p>
        </div>
      </Link>
      <span className="masthead-marks" aria-hidden="true" />
      <nav className="account" aria-label="Account">
        {viewer ? (
          <>
            <div className="account-links">
              {viewer.isAdmin && (
                <Link className="pill-link" href="/admin" prefetch={false}>
                  Admin
                </Link>
              )}
              {viewer.email !== null && (
                <Link className="pill-link" href="/business" prefetch={false}>
                  My listings
                </Link>
              )}
              <form action={signOut} className="inline-form">
                <button type="submit">Sign out</button>
              </form>
            </div>
            <small>{viewer.email !== null ? `Signed in as ${viewer.email}` : "Signed in with WhatsApp"}</small>
          </>
        ) : (
          <Link className="pill-link masthead-sign-in" href="/sign-in" prefetch={false}>
            Parent sign-in
          </Link>
        )}
      </nav>
      <Link className="pill-link masthead-provider-entry" href="/list-an-activity">
        List an activity
      </Link>
    </header>
  );
}

export function SiteFooter({ analyticsEnabled = false }: { analyticsEnabled?: boolean }) {
  const freeMode = isFreeListingsMode();
  return (
    <footer className="site-footer" id="disclaimer">
      <div className="footer-inner">
        <p>
          <strong>Local activities after school and in the holidays.</strong>{" "}
          {freeMode ? "Listings are free for the current school year." : "Providers pay a yearly listing fee. Not-for-profits list free."}{" "}
          The P&amp;C does not check or endorse anyone listed here.{" "}
          <Link href="/list-an-activity">List an activity</Link>{" · "}
          <a href="#before-you-book">Read before you book</a>
        </p>
        <div className="footer-main">
          <h2 id="before-you-book">Before you book</h2>
          <p>
            Volunteers on the {organisationName()} run this directory. Providers write their own listings.{" "}
            <strong>The P&amp;C and the school do not endorse, recommend or verify any provider</strong>, and do not check
            qualifications, insurance or Working With Children Checks.
          </p>
          <p>Any walking bus or pickup from school is run by the provider, not by the school or the P&amp;C.</p>
          <p>
            Check each provider&rsquo;s Working With Children Check yourself.{" "}
            <a href={OCG_PARENT_GUIDANCE_URL} rel="noopener" target="_blank">
              NSW Office of the Children&rsquo;s Guardian guidance for parents&nbsp;↗
            </a>
          </p>
        </div>
        {analyticsEnabled && (
          <p>
            The P&amp;C uses Google Analytics and its cookies to count visits, filter use and provider website clicks on the public directory.{" "}
            <a href="https://policies.google.com/technologies/partner-sites">How Google uses this data</a>
          </p>
        )}
      </div>
    </footer>
  );
}
