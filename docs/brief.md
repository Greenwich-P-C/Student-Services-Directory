# Product brief

Settled with the owner on 2026-11-20 (AEDT). It passed an independent readiness review on the same date. Change a decision here only with the owner's agreement, and record the date and reason.

## Goal

A public directory of student-life services (sport, tutoring, music, languages and so on) for one NSW school, run by the school's P&C. Businesses pay a small fee to list, and approved school parents can like listings after signing in with WhatsApp. Running costs must be as close to zero as possible.

## Decisions

### Operator and money

- The P&C runs the directory and receives the fees. It has a `.org.au` domain and Google Workspace for Nonprofits.
- Not-for-profits list for free. An admin confirms eligibility from an ACNC or incorporated-association number.
- Standard listings cost A$20 and Premium listings A$100 a year.
- Every tier runs from 00:00 Australia/Sydney on NSW Eastern Division Term 1 Day 1 (students start) until 00:00 on the next year's Term 1 Day 1, synced from the NSW Dept of Education calendar with 1 February as fallback for unseeded years (owner decision, 2026-11-27; updated from 31 December). While free-to-list mode is active (owner decision, 2026-11-27), approval auto-grants a current-school-year free entitlement and expired listings renew via business resubmission + admin approval. There is no pro-rata. Admins may waive the fee for listings that join in October–December when paid mode is enabled.
- A payment entitles one listing to one tier for one calendar year. Store it as its own record (listing, tier, year, payment reference, the admin who confirmed it, and when). Do not use a single `paid` flag on the listing.

### Payments, v1

- One Stripe Payment Link per tier. The listing editor's Pay button adds `client_reference_id=<listing id>` and `prefilled_email` to the link URL.
- An admin finds the payment in Stripe, matches it by reference, and records the entitlement. There are no webhooks and no automated billing.
- Stripe's standard Australian domestic card rate is 1.65% + A$0.30, about A$0.63 on A$20. The nonprofit discount covers donations only, so it does not apply here.

### Vetting and disclosure

- An admin approves every new listing and every edit. While an edit waits for approval, the approved version stays live.
- Businesses show their ABN when supplied. Listings omit unstated details (owner, 2026-11-22 AEDT).
- WWCC: the provider accepts a listing condition that everyone working with children holds a WWCC clearance where the law requires one. Do not store or show WWCC numbers. The footer links to the NSW Office of the Children's Guardian guidance for parents (owner, 2026-11-22 AEDT). The P&C does not verify checks.
- Featured cards are labelled "Featured" (owner decision, 2026-11-27; updated from "Featured (paid)" to cover both free and paid featured listings). The footer states that the P&C does not endorse or verify providers.
- Visual brand direction (owner decision, 2026-11-25 AEDT): Greenwich Public School royal blue and warm paper surfaces, with the Greenwich Public School P&C Association Inc. logo in the header, favicons and social share image. Prototype listings use provider logos and banners from Community Notices or provider websites. Public provider marketing may show children from outside Greenwich Public School. Keep identifiable Greenwich students and personal contact details out of listing artwork. Uploaded business logos in Postgres take precedence. Junior Basketball Academy (The Y) retains its public website.
- Search indexing (owner decision, 2026-11-27 AEDT): allow crawling and indexing of the public directory and visible listings on `greenwichpnc.org.au`. Keep previews and account pages out of search.
- Analytics (owner decision, 2026-11-27 AEDT): run Google Analytics by default on public browse and listing pages, with a footer disclosure. Record visits, filter counts and provider website clicks. Exclude account pages, email addresses, sign-in tokens and URL query strings.

### Parents and likes

- Anyone can browse. Signing in is needed only to like a listing.
- A like belongs to an approved parent's phone number, one per listing, and parents can unlike. A like counts only while its number is on the parent list or set on a P&C admin entry (owner decisions, 2026-12-01 and 2026-12-03 AEDT; admins with a WhatsApp number count as parents by default). Likes carry over between school years and stop counting only while that number is off both lists (owner decision, 2026-11-30 AEDT; updated from counting against the current year's list). Listings show "Liked by N parents".
- The parent list holds WhatsApp phone numbers (owner decision, 2026-12-01 AEDT; updated from parent emails). It comes from the P&C's annual family form, a Google Form also used for access to the WhatsApp class groups, or from the members of the P&C's WhatsApp group. The family form needs a consent line covering directory sign-in. There is one active list of current parents, with no years (owner decision, 2026-11-30 AEDT). An admin uploads the form's CSV, or pastes the group's member numbers, and that replaces the list: anyone not in it comes off it. During the school year admins can add or remove single numbers. Store only a keyed hash (HMAC-SHA256 with `EMAIL_HASH_KEY`) of the number in E.164 form (owner decision, 2026-12-01 AEDT). Likes, WhatsApp sign-ins and parent sessions store the same hash, never the number as text. Admin and business emails stay as text because the app emails them and prefills Stripe checkout. Duplicate rows collapse on the number. Never import child names or classes.

### Accounts

- Parents sign in with WhatsApp only (owner decision, 2026-12-01 AEDT). The site shows a short code, and the parent sends it from WhatsApp to the P&C's business number. Meta's webhook gives the sender's number, which signs that browser in only when the number is on the parent allowlist or set on an admin entry; an unrecognised number is not signed in and sees a message explaining it isn't recognised as a parent on the P&C's list (owner decision, 2026-12-03 AEDT). The P&C never messages a parent first, and messages people send to a business are free.
- Businesses sign in with a magic link sent by email. Admins are the emails on an admin list. Admins sign in with WhatsApp from the number on their admin entry, stored only as a keyed hash like a parent's, and keep the emailed link as a backup (owner decision, 2026-12-02 AEDT). Admins with a WhatsApp number count as parents by default for signing in and liking listings (owner decision, 2026-12-03 AEDT). Only a WhatsApp sign-in whose code was issued after the number was set gets admin rights. Signing in starts a WhatsApp code at once and shows it with its QR; the email form has its own page, so parents don't see it (owner decisions, 2026-12-02 AEDT). An email sign-in can't like listings.
- Accepted risk (owner decision, 2026-12-02 AEDT): a WhatsApp code signs in whichever browser showed it, so someone who talks an admin into sending a code they supplied gets an admin session. The code page warns people to send only a code shown on their own screen. The owner declined trusted devices and a WhatsApp confirmation code for admins.
- Sessions last a long time, so parents rarely need to sign in again.
- Cloudflare Zero Trust / Access SSO was removed on 2026-11-26 (AEDT) by owner decision.
- A business account can own more than one listing.

### Listings, sessions and filters

- **Listing fields:** name, category (from an admin-managed list), description, suburb or area, contact details and website, logo, ABN, not-for-profit flag, tier, year-level range, WWCC condition accepted, a "by appointment" flag, and sessions.
- **Session fields:** weekday, start and end time, location, whether it runs in term time, holidays or both, and transport (none, walking bus from school, or pickup from school) with notes. The provider runs any transport, not the P&C or the school.
- **Filters:** category, weekday, time window, transport offered, year level, and term or holidays.
- The browse masthead scrolls into a sticky toolbar with the activity-period shortcuts and Parent sign-in. Phones and tablets open filters from the toolbar. Desktop keeps the filter panel alongside the listings.
- The public category picker shows categories with at least one live listing. Providers and admins can still use empty categories.
- The directory shows published camp dates on listing cards, in the holiday timetable and in the monthly calendar. The P&C can edit those dates in Admin → Calendar. Published dates are separate from recurring sessions. A provider's overall booking window leaves individual dates and availability for the provider to confirm.
- Seasonal sports listings show the club's registration link and any known dates. If the dates do not establish a status, parents can check with the club. Sessions are optional. The listing stays visible outside the registration window so parents can find the club year-round, subject to the usual approval and school-year entitlement. Registration status changes at midnight in Australia/Sydney, and registration stays open through the closing date (year-round visibility chosen by the owner on 29 November 2026 AEDT).
- P&C admins can manage P&C events, including hiding imported events, and edit term dates and pupil-free days in Admin → Calendar. The public calendar and holiday schedule use those edits. The first student day of Term 1 also sets the listing year.
- Filter changes apply immediately once the page's scripts load. The plain GET form is available while scripts are loading or unavailable. The mobile drawer shows the result count in its close button.
- School holidays clears the weekday selection. Selecting a weekday switches to Term time. The After school preset matches sessions that start between 3 pm and 5 pm, inclusive. Explicit API time windows still constrain both the start and finish.
- Filters match within a single session. "Thursday + walking bus" returns a listing only if one of its sessions is on Thursday and offers the walking bus.
- A "by appointment" listing matches any weekday or time filter. It still needs a session that matches every other filter, transport included, and it shows a "By appointment" badge.
- **Ordering within a category:** Featured listings first, alphabetically, then everyone else alphabetically. A listing shows its like count from its first like. The count does not change the order.

### Stack

Changed by the owner on 2026-11-20 (AEDT): the app runs on Vercel with Neon Postgres instead of Cloudflare Workers and D1, because a Vercel deployment can't reach D1. Every other decision in this brief stays as it is.

- Vercel hosts the app. The P&C launch targets Vercel Hobby ($0) or another $0 host. Hobby is for non-commercial use, so its terms need confirming before listing fees are charged.
- Neon Postgres on the free plan holds the data.
- No paid plan, add-on or usage-based service. Stay inside the free allowances of both providers.
- Logos are stored in Postgres with a size cap, or in R2's free tier.
- Custom domain (owner decision, 2026-11-26 AEDT): `greenwichpnc.org.au` (with `www.greenwichpnc.org.au` redirecting to apex), DNS managed in GoDaddy, hosted on a dedicated P&C Vercel account.
- Email (owner decision, 2026-11-26 AEDT): send magic links via Resend's free tier (100 a day, 3,000 a month) using `RESEND_API_KEY` and `MAGIC_LINK_FROM`. The sender sits behind one interface so Google Workspace (Gmail API) can still be swapped in later if desired. In development without `RESEND_API_KEY`, the app logs links to the console.

## Rejected alternatives

| Alternative | Why not |
| --- | --- |
| Self-declared WWCC number per business | A WWCC belongs to a person, not a business, and nobody can verify one without the holder's surname and date of birth. |
| Admin verifies each worker's WWCC | That is an employer's duty, and a directory operator may not be able to take it on lawfully. |
| Likes per family | It needs matching across form rows, plus merges every year. |
| Expiry 12 months from payment | Staggered renewals add admin work and need automated reminders. |
| Sort by likes, or random order | The owner chose alphabetical order after Featured. |
| Built-in Stripe Checkout with webhooks | It costs more to build than ~$600 a term of fees justifies. |
| No-code tools (Softr, Glide, Airtable) | US$20–60 a month, and the allowlist and like rules would be clumsy to build. |
| Any email can like, or likes by cookie | Too easy to inflate a listing's count. |
| WhatsApp codes sent by the P&C to parents | Meta charges about A$0.015 for each authentication message, and every message needs an approved template. A code the parent sends to the P&C costs nothing (2026-12-01). |
| Allow only members of the P&C's WhatsApp group, read through the API | Meta's API can't read groups made in the WhatsApp app, and groups it manages hold at most 8 people. Tools that log in as a member's phone break WhatsApp's terms. Admins paste the member list instead (2026-12-01). |
| Parents sign in by email or WhatsApp | One parent on both lists could like a listing twice (2026-12-01). |

## Prototype acceptance

- The "Thursday + walking bus" filter returns only listings with a Thursday session that offers the walking bus. A "by appointment" listing still needs a session with the walking bus.
- A pending edit, such as an upgrade from Standard to Premium, leaves the approved Standard listing live.
- Listings of every tier expire at 00:00 Australia/Sydney on the next year's Term 1 Day 1 (updated from 31 December, as above).
- A number removed from the parent list, singly or by a new upload, no longer counts toward like totals. Likes from parents still on the list keep counting across the Term 1 change.
- A listing without an approval and a current-year entitlement (paid or not-for-profit) never appears publicly.
- Featured listings carry the "Featured" label (updated from "Featured (paid)", as above), and the footer carries the disclaimer.

## Sources

- Stripe AU pricing: https://stripe.com/au/pricing
- Stripe nonprofit eligibility: https://support.stripe.com/questions/fee-discount-for-nonprofit-organizations
- Stripe Payment Link URL parameters: https://docs.stripe.com/payment-links/url-parameters
- Vercel plans and Hobby fair use: https://vercel.com/docs/plans/hobby
- Neon pricing: https://neon.com/pricing
- Cloudflare Workers pricing (earlier stack): https://developers.cloudflare.com/workers/platform/pricing/
- Cloudflare D1 pricing (earlier stack): https://developers.cloudflare.com/d1/platform/pricing/
- Cloudflare Email Service pricing: https://developers.cloudflare.com/email-service/platform/pricing/
- Resend pricing: https://resend.com/pricing
- Google Workspace Gmail sending limits: https://knowledge.workspace.google.com/admin/gmail/gmail-sending-limits-in-google-workspace
- NSW OCG, who needs a check: https://ocg.nsw.gov.au/working-children-check/who-needs-check
- NSW OCG, parent guidance: https://ocg.nsw.gov.au/parents-and-carers/what-parents-need-know-about-working-children-check
- OAIC, privacy for not-for-profits: https://www.oaic.gov.au/privacy/privacy-guidance-for-organisations-and-government-agencies/organisations/privacy-for-not-for-profits%2C-including-charities
- ACCC, paid ranking (trivago): https://www.accc.gov.au/media-release/trivago-misled-consumers-about-hotel-room-rates
- WhatsApp Business Platform pricing: https://developers.facebook.com/docs/whatsapp/pricing
- ACMA phone numbers for use in fiction: https://www.acma.gov.au/phone-numbers-use-tv-shows-films-and-creative-works
