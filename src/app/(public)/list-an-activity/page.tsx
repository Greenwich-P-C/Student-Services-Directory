import type { Metadata } from "next";
import Link from "next/link";
import { isFreeListingsMode } from "@/lib/config";
import { TIER_PRICES_AUD } from "@/lib/payments/pay-url";

export const metadata: Metadata = { title: "List an activity" };

export default function ListAnActivityPage() {
  const free = isFreeListingsMode();
  return (
    <div className="page page-narrow">
      <Link href="/" className="back-link">← Browse activities</Link>
      <h1>List an activity</h1>
      <p className="lede">Offer an activity or holiday program for Greenwich Public School families? Submit it to the P&amp;C directory.</p>
      <section className="box provider-guide" aria-labelledby="listing-steps">
        <h2 id="listing-steps">How it works</h2>
        <ol>
          <li>Sign in with your business email. We&rsquo;ll send you a link.</li>
          <li>Add the activity, who it&rsquo;s for, where and when it runs, and how families can book.</li>
          <li>A P&amp;C volunteer reviews your submission before it appears in the directory.</li>
        </ol>
        <h2>Listing fee</h2>
        <p>
          {free ? "Listings are free for the current school year."
            : `Standard listings cost A$${TIER_PRICES_AUD.standard} per school year. Premium listings cost A$${TIER_PRICES_AUD.premium}. Not-for-profits list free.`}
        </p>
        <p>
          <Link className="btn" href={{ pathname: "/sign-in/email", query: { next: "/business/listings/new" } }} prefetch={false}>
            Sign in with email to start
          </Link>
        </p>
        <p>Already listed? <Link href="/business" prefetch={false}>Manage your listings</Link>.</p>
      </section>
    </div>
  );
}
