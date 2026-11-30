import Link from "next/link";
import { SiteFooter, SiteHeader } from "@/components/chrome";
import { analyticsMeasurementId } from "@/lib/config";

export default function NotFound() {
  return (
    <>
      <SiteHeader viewer={null} />
      <main id="main">
        <div className="page page-narrow">
          <h1>Not found</h1>
          <p className="lede">
            That page or listing isn&rsquo;t here. A listing only shows once the P&amp;C has approved it and it is current
            for this year.
          </p>
          <p>
            <Link className="btn" href="/">
              Browse all listings
            </Link>
          </p>
        </div>
      </main>
      <SiteFooter analyticsEnabled={Boolean(analyticsMeasurementId())} />
    </>
  );
}
