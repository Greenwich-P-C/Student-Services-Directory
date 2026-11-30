import Link from "next/link";

export default function NotFound() {
  return (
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
  );
}
