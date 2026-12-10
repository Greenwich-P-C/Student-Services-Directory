import Link from "next/link";
import { likeAction } from "@/app/actions/likes";
import { DirectoryIcon } from "@/components/directory-icon";
import { LikeSubmitButton } from "@/components/like-button";
import { MapLink } from "@/components/map-link";
import { formatAbn } from "@/lib/copy";
import { periodLabel, sessionMatches, sessionWhen } from "@/lib/listings/browse-params";
import type { BrowseFilters, PublicListing } from "@/lib/listings/public";
import { formatRegistrationDate, registrationStatus } from "@/lib/listings/registration";
import { upcomingCampDates } from "@/lib/listings/sample-camp-dates";
import { isMappableVenue, UNSTATED_SAMPLE_VENUE } from "@/lib/listings/session-location";
import { STATIC_ARTWORK_VERSION } from "@/lib/public-paths";

const REGISTRATION_LABELS = {
  upcoming: "Upcoming registrations",
  open: "Registrations open",
  closed: "Registrations closed",
  unknown: "Check registration dates",
};

const TILE_COLOURS = [
  { bg: "#e6eef9", fg: "#16448c" },
  { bg: "#e4f3ee", fg: "#165e4c" },
  { bg: "#ebeefc", fg: "#38438f" },
];

export function initials(name: string): string {
  const words = name
    .replace(/\(.*?\)/g, " ")
    .split(/[\s/:&-]+/)
    .map((w) => w.replace(/[^A-Za-z0-9]/g, ""))
    .filter(Boolean);
  return ((words[0]?.[0] ?? "?") + (words[1]?.[0] ?? "")).toUpperCase();
}

function ListingLogo({ listing }: { listing: PublicListing }) {
  // Real provider-uploaded logo stored in Postgres ALWAYS takes precedence.
  if (listing.logoMediaId) {
    return (
      <span className="logo-frame logo-frame-upload">
        {/* eslint-disable-next-line @next/next/no-img-element -- small stored logo; next/image would need a loader */}
        <img className="logo" src={`/api/media/${listing.logoMediaId}`} alt="" width={54} height={54} loading="lazy" decoding="async" />
      </span>
    );
  }
  if (listing.logoId) {
    return (
      <span className="logo-frame logo-frame-upload">
        {/* eslint-disable-next-line @next/next/no-img-element -- small stored logo; next/image would need a loader */}
        <img className="logo" src={`/api/logos/${listing.logoId}`} alt="" width={54} height={54} loading="lazy" decoding="async" />
      </span>
    );
  }
  if (listing.sampleArtwork?.logo) {
    return (
      <span
        className="logo-frame"
        style={{ backgroundColor: listing.sampleArtwork.logoBg ?? "#ffffff" }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- local pre-sized WebP provider logo */}
        <img
          className="logo logo-sample-img"
          src={`/listing-logos/${listing.sampleArtwork.logo}?v=${STATIC_ARTWORK_VERSION}`}
          alt=""
          width={54}
          height={54}
          loading="lazy"
          decoding="async"
        />
      </span>
    );
  }
  if (listing.sampleArtwork) {
    return (
      <span className="logo sample-logo" aria-hidden="true" style={{ backgroundColor: listing.sampleArtwork.colour }}>
        {listing.sampleArtwork.mark}
      </span>
    );
  }
  let colour = TILE_COLOURS[[...listing.name].reduce((n, c) => n + c.charCodeAt(0), 0) % TILE_COLOURS.length]!;
  if (listing.featured) colour = { bg: "#fef5e0", fg: "#8a5200" };
  else if (listing.notForProfit) colour = { bg: "#e4f3ee", fg: "#165e4c" };
  return (
    <svg className="logo" viewBox="0 0 54 54" aria-hidden="true">
      <rect width="54" height="54" rx="13" fill={colour.bg} />
      <text x="27" y="34" textAnchor="middle" fontSize="18" fontWeight="700" fill={colour.fg} fontFamily="var(--sans)">
        {initials(listing.name)}
      </text>
    </svg>
  );
}

function Heart({ filled }: { filled: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"
        fill={filled ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="2"
      />
    </svg>
  );
}

export interface LikeState {
  signedIn: boolean;
  canLike: boolean;
  liked: boolean;
}

/** Allow clean line breaks after slashes and dots (e.g. "Greenwich/Wollstonecraft", "(learnmusicatschool.com.au)") without changing innerText. */
function formatListingName(name: string) {
  if (!name.includes("/") && !name.includes(".")) return name;
  return name.split(/([/.])/).flatMap((part, i) => (part === "/" || part === "." ? [part, <wbr key={i} />] : [part]));
}

const CAMP_DATE_PREVIEW_LIMIT = 3;
const CAMP_NOTE_PREVIEW_LIMIT = 2;

/** Rows to show on a browse card: all of them when hiding the rest would hide only one. */
function campRowPreviewCount(total: number): number {
  return total <= CAMP_DATE_PREVIEW_LIMIT + 1 ? total : CAMP_DATE_PREVIEW_LIMIT;
}

export function ListingCard({
  listing,
  filters,
  today,
  like,
  back,
  headingLevel = 4,
  detailed = false,
  singleton = false,
  priority = false,
}: {
  listing: PublicListing;
  filters: BrowseFilters;
  today: Date;
  like: LikeState;
  back: string;
  headingLevel?: 1 | 2 | 3 | 4;
  detailed?: boolean;
  singleton?: boolean;
  priority?: boolean;
}) {
  const Heading = `h${headingLevel}` as "h1" | "h2" | "h3" | "h4";
  const nameId = `listing-name-${listing.id}`;
  const sampleBannerSlug = !listing.bannerMediaId ? listing.sampleArtwork?.banner : undefined;
  const v = STATIC_ARTWORK_VERSION;
  const bannerSrc = listing.bannerMediaId
    ? `/api/media/${listing.bannerMediaId}`
    : sampleBannerSlug
      ? `/listing-artwork/${sampleBannerSlug}.webp?v=${v}`
      : null;
  const bannerSrcSet = sampleBannerSlug
    ? `/listing-artwork/sm/${sampleBannerSlug}.webp?v=${v} 480w, /listing-artwork/md/${sampleBannerSlug}.webp?v=${v} 680w, /listing-artwork/${sampleBannerSlug}.webp?v=${v} 960w`
    : undefined;
  const tileSrc = listing.tileMediaId
    ? `/api/media/${listing.tileMediaId}`
    : listing.sampleArtwork?.tile && listing.sampleArtwork?.banner
      ? `/listing-artwork/tiles/${listing.sampleArtwork.banner}.webp?v=${v}`
      : null;
  const splitLayout = !detailed && singleton;
  const bannerSizes = detailed
    ? "(max-width: 780px) calc(100vw - 32px), 748px"
    : splitLayout
      ? "(max-width: 767px) calc(100vw - 34px), (max-width: 1199px) 36vw, 380px"
      : "(max-width: 767px) calc(100vw - 34px), (max-width: 1199px) calc(50vw - 32px), 495px";
  const eagerBanner = priority || detailed;
  const detailHref = back && back !== "/" ? `/listings/${listing.id}?from=${encodeURIComponent(back)}` : `/listings/${listing.id}`;
  const camp = upcomingCampDates(listing.campSchedule, today, { weekdays: filters.period === "holidays" });
  const campRows = detailed ? camp?.rows : camp?.rows.slice(0, campRowPreviewCount(camp.rows.length));
  const campNotes = detailed ? camp?.notes : camp?.notes.slice(0, CAMP_NOTE_PREVIEW_LIMIT);
  const hasMoreCampInfo = !detailed && camp && (
    camp.rows.length > (campRows?.length ?? 0) || camp.notes.length > CAMP_NOTE_PREVIEW_LIMIT
  );
  const sessions = listing.sessions
    .map((session) => ({
      session,
      when: sessionWhen(listing, session, { omitMissing: true }),
      location: session.location === UNSTATED_SAMPLE_VENUE ? "" : session.location,
    }))
    // A row that only says "School holidays" repeats what the camp dates already show.
    .filter(({ session, when, location }) =>
      when || location || session.transport !== "none" ||
      (session.period && !(session.period === "holidays" && camp?.rows.length)));
  const registration = listing.registration;
  const status = registration ? registrationStatus(registration, today) : null;
  const phoneHref = listing.contactPhone ? `tel:${listing.contactPhone.replace(/[^\d+]/g, "")}` : null;
  const emailHref = listing.contactEmail ? `mailto:${listing.contactEmail}` : null;
  const providerAction = registration
    ? { href: registration.url, label: status === "open" ? "Register with the club" : "Club registration details" }
    : listing.campSchedule?.href
      ? {
          href: listing.campSchedule.href,
          label: listing.campSchedule.linkLabel ?? (listing.campSchedule.kind === "care" ? "See vacation care details" : "See dates and book"),
        }
      : listing.website
        ? { href: listing.website, label: "Visit provider" }
        : null;
  const contactAction = detailed && !providerAction
    ? emailHref ? { href: emailHref, label: "Email provider" } : phoneHref ? { href: phoneHref, label: `Call ${listing.contactPhone}` } : null
    : null;
  const showEmail = detailed && emailHref && contactAction?.href !== emailHref;
  const showPhone = detailed && phoneHref && contactAction?.href !== phoneHref;
  const detailedWebsite = detailed && listing.website !== providerAction?.href ? listing.website : null;

  return (
    <article
      id={`listing-${listing.id}`}
      className={`card${listing.featured ? " card-paid" : ""}${detailed ? " card-detail" : " card-browse"}${splitLayout ? " card-split" : ""}`}
      aria-labelledby={nameId}
      data-testid="listing-card"
    >
      {bannerSrc && (
        <div className="banner-wrap">
          <picture>
            {splitLayout && tileSrc && (
              <source
                media="(min-width: 768px)"
                srcSet={tileSrc}
                width={800}
                height={600}
              />
            )}
            <img
              className="listing-banner"
              data-artwork={listing.bannerMediaId ?? listing.sampleArtwork?.banner}
              src={bannerSrc}
              srcSet={bannerSrcSet}
              sizes={bannerSrcSet ? bannerSizes : undefined}
              alt=""
              width={960}
              height={300}
              loading={eagerBanner ? "eager" : "lazy"}
              fetchPriority={eagerBanner ? "high" : undefined}
              decoding={eagerBanner ? "sync" : "async"}
            />
          </picture>
        </div>
      )}
      {!bannerSrc && splitLayout && tileSrc && (
        <div className="banner-wrap banner-wrap-tile-only">
          <picture>
            <img
              className="listing-banner"
              data-artwork={listing.tileMediaId ?? undefined}
              src={tileSrc}
              alt=""
              width={800}
              height={600}
              loading={eagerBanner ? "eager" : "lazy"}
              fetchPriority={eagerBanner ? "high" : undefined}
              decoding={eagerBanner ? "sync" : "async"}
            />
          </picture>
        </div>
      )}
      {!bannerSrc && !detailed && (
        <div
          className={`listing-poster${splitLayout && tileSrc ? " listing-poster-mobile-only" : ""}`}
          aria-hidden="true"
        >
          <ListingLogo listing={listing} />
        </div>
      )}
      <div className="card-body">
        <div className="card-top">
          <ListingLogo listing={listing} />
          <div>
            <Heading className="listing-name" id={nameId}>
              {detailed ? (
                formatListingName(listing.name)
              ) : (
                <Link href={detailHref} prefetch={false}>
                  {formatListingName(listing.name)}
                </Link>
              )}
            </Heading>
            {(!detailed || listing.labels.featured || listing.labels.byAppointment || listing.notForProfit || registration) && (
              <div className="badges">
                {!detailed && <span className="badge category-tag">{listing.category.name}</span>}
                {registration && <span className="badge category-tag">Seasonal sport</span>}
                {listing.labels.featured && (
                  <span className="badge badge-paid">
                    <DirectoryIcon name="star" />
                    {listing.labels.featured}
                  </span>
                )}
                {listing.labels.byAppointment && <span className="badge badge-appt">{listing.labels.byAppointment}</span>}
                {listing.notForProfit && <span className="badge badge-nfp">Not-for-profit</span>}
              </div>
            )}
            <div className="meta">
              {detailed && <>{listing.category.name} · </>}
              {registration && isMappableVenue(listing.area)
                ? <MapLink location={listing.area} lightboxOnMobile />
                : listing.area}
              {listing.yearMin !== null && listing.yearMax !== null && (
                <> · <span className="listing-years">{listing.labels.years}</span></>
              )}
            </div>
          </div>
        </div>

        {detailed && listing.description && <p className="desc">{listing.description}</p>}

        {registration && status && (
          <div className="registration-notice" role="group" aria-label="Seasonal registration">
            <div className="camp-date-label">
              <DirectoryIcon name="calendar" />
              {REGISTRATION_LABELS[status]}
            </div>
            {registration.opensOn && (status === "upcoming" || status === "unknown") && (
              <span>Opens <time dateTime={registration.opensOn}>{formatRegistrationDate(registration.opensOn)}</time></span>
            )}
            {registration.closesOn && (
              <span>{status === "closed" ? "Closed" : "Closes"} <time dateTime={registration.closesOn}>{formatRegistrationDate(registration.closesOn)}</time></span>
            )}
          </div>
        )}

        {camp && (
          <div className="camp-dates" aria-label="Upcoming camp dates" role="group">
            <div className="camp-date-label"><DirectoryIcon name="calendar" /> Camp dates</div>
            {camp.venue && (
              <div className="camp-venue">
                <DirectoryIcon name="pin" />
                <span>{isMappableVenue(camp.venue) ? <MapLink location={camp.venue} /> : camp.venue}</span>
              </div>
            )}
            {campRows?.length ? (
              <ul>
                {campRows.map(({ date, extras }) => (
                  <li key={JSON.stringify([date, ...extras])}>
                    <strong>{date}</strong>
                    {extras.map((extra, index) => <span key={index}> · {extra}</span>)}
                  </li>
                ))}
              </ul>
            ) : null}
            {campNotes?.map((note) => <span key={note}>{note}</span>)}
            {hasMoreCampInfo && (
              <Link href={detailHref} prefetch={false}>
                See all camp dates<span className="sr-only"> for {listing.name}</span>
              </Link>
            )}
          </div>
        )}

        {sessions.length > 0 && (
          <ul className="sessions" aria-label="Sessions">
            {sessions.map(({ session: s, when, location }) => {
              const match = sessionMatches(listing, s, filters);
              return (
                <li key={s.id} className={match ? "is-match" : undefined}>
                  {match && sessions.length > 1 && <span className="sr-only">Matches filters.</span>}
                  {when && (
                    <div className="session-datum">
                      <DirectoryIcon name="calendar" />
                      <span className="when">{when}</span>
                    </div>
                  )}
                  {(location || s.period) && (
                    <div className="session-datum session-context">
                      <DirectoryIcon name={location ? "pin" : "calendar"} />
                      <div>
                        {location && (isMappableVenue(location) ? <MapLink location={location} /> : location)}
                        {location && s.period && " · "}
                        {s.period && periodLabel(s.period)}
                      </div>
                    </div>
                  )}
                  {s.transport !== "none" && (
                    <div className="session-datum transport">
                      <DirectoryIcon name="bus" />
                      <div>
                        <strong>{s.transport === "walking_bus" ? "Walking bus from school" : "Pickup from school"}</strong>{" "}
                        <span>
                          — run by {listing.name}, not the school or P&amp;C
                          {s.transportNotes ? `. ${s.transportNotes}` : ""}
                        </span>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {(listing.abn || detailedWebsite || showEmail || showPhone) && (
          <dl className="facts">
            {listing.abn && (
              <div>
                <dt>ABN</dt>
                <dd>{formatAbn(listing.abn)}</dd>
              </div>
            )}
            {(detailedWebsite || showEmail || showPhone) && (
              <div>
                <dt className="contact-label"><DirectoryIcon name="contact" /> Contact</dt>
                <dd className="contact-links">
                  {detailedWebsite && (
                    <a href={detailedWebsite} rel="noopener nofollow" target="_blank" data-analytics-provider={listing.id}>
                      Provider website<span className="sr-only"> for {listing.name} (opens in a new tab)</span>
                    </a>
                  )}
                  {showEmail && <a href={emailHref}>{listing.contactEmail}</a>}
                  {showPhone && <a href={phoneHref}>{listing.contactPhone}</a>}
                </dd>
              </div>
            )}
          </dl>
        )}

        {!detailed && listing.description && <p className="desc">{listing.description}</p>}

        <div className="card-foot">
          {providerAction ? (
            <a className="btn btn-small" href={providerAction.href} rel="noopener nofollow" target="_blank" data-analytics-provider={listing.id}>
              {providerAction.label}<span className="sr-only"> for {listing.name} (opens in a new tab)</span>
            </a>
          ) : contactAction ? (
            <a className="btn btn-small" href={contactAction.href}>{contactAction.label}</a>
          ) : !detailed && (
            <Link className="btn btn-small" href={detailHref} prefetch={false}>
              View activity details<span className="sr-only"> for {listing.name}</span>
            </Link>
          )}
          <div className="card-reaction">
            {listing.likeCount > 0 && (
              <span className="likes" data-testid="like-count">
                <Heart filled />
                {listing.labels.likes}{like.liked && like.canLike ? ", including you" : ""}
              </span>
            )}
            {!like.signedIn ? (
              <Link className="like" href={`/sign-in/whatsapp?next=${encodeURIComponent(back)}`} prefetch={false}>
                <Heart filled={false} />
                Sign in to like
              </Link>
            ) : like.liked || like.canLike ? (
              <form action={likeAction} className="inline-form">
                <input type="hidden" name="listingId" value={listing.id} />
                <input type="hidden" name="intent" value={like.liked ? "unlike" : "like"} />
                <input type="hidden" name="back" value={back} />
                <LikeSubmitButton liked={like.liked} listingName={listing.name} />
              </form>
            ) : (
              <span className="like-note">Only listed parents signed in with WhatsApp can like.</span>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}
