-- Initial schema. See docs/brief.md for the product rules behind each table.
--
-- Listing content lives in listing_revisions. listings.live_revision_id points
-- at the approved version that the public sees; a business edit creates a new
-- pending revision and leaves the live one untouched until an admin approves.
--
-- Year logic (which listing year "now" is in) is computed in the app in
-- Australia/Sydney time and passed in as a parameter. SQL never derives the
-- listing year from now().

CREATE TABLE admins (
  email      text PRIMARY KEY CHECK (email = lower(email) AND position('@' IN email) > 1),
  added_by   text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- A category that only old (superseded, rejected or withdrawn) revisions still
-- reference can't be deleted because of the foreign key, so it is archived:
-- hidden from the list and refused for new revisions. Its name becomes free.
CREATE TABLE categories (
  id          serial PRIMARY KEY,
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  created_at  timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE UNIQUE INDEX categories_name_lower_key ON categories (lower(name)) WHERE archived_at IS NULL;

-- A business account is identified by the email it signs in with.
CREATE TABLE businesses (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email      text NOT NULL UNIQUE CHECK (email = lower(email) AND position('@' IN email) > 1),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Logos are stored in Postgres with a size cap (brief: Postgres or R2 free tier).
CREATE TABLE logos (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  content_type text NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp')),
  bytes        bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 204800),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE listings (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL REFERENCES businesses (id) ON DELETE RESTRICT,
  live_revision_id uuid,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX listings_business_id_idx ON listings (business_id);

CREATE TABLE listing_revisions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id          uuid NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  -- Submission order; timestamps can tie.
  seq                 bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  status              text NOT NULL CHECK (status IN ('pending', 'approved', 'superseded', 'rejected', 'withdrawn')),
  name                text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  category_id         integer NOT NULL REFERENCES categories (id) ON DELETE RESTRICT,
  description         text NOT NULL CHECK (length(description) <= 4000),
  area                text NOT NULL CHECK (length(area) <= 120),
  contact_email       text CHECK (contact_email IS NULL OR length(contact_email) <= 254),
  contact_phone       text CHECK (contact_phone IS NULL OR length(contact_phone) <= 40),
  website             text CHECK (website IS NULL OR website ~* '^https?://'),
  logo_id             uuid REFERENCES logos (id) ON DELETE SET NULL,
  abn                 text CHECK (abn IS NULL OR abn ~ '^[0-9]{11}$'),
  not_for_profit      boolean NOT NULL DEFAULT false,
  tier                text NOT NULL CHECK (tier IN ('standard', 'premium')),
  year_min            smallint NOT NULL CHECK (year_min BETWEEN 0 AND 12),
  year_max            smallint NOT NULL CHECK (year_max BETWEEN 0 AND 12),
  -- The provider accepts that everyone working with children holds a WWCC
  -- clearance where the law requires one. No WWCC number is ever stored.
  wwcc_condition_accepted boolean NOT NULL CHECK (wwcc_condition_accepted),
  by_appointment      boolean NOT NULL DEFAULT false,
  submitted_by        text NOT NULL,
  submitted_at        timestamptz NOT NULL DEFAULT now(),
  reviewed_by         text,
  reviewed_at         timestamptz,
  review_note         text,
  CHECK (year_min <= year_max),
  -- Businesses show their ABN; not-for-profits may not have one.
  CHECK (not_for_profit OR abn IS NOT NULL)
);
CREATE INDEX listing_revisions_listing_id_idx ON listing_revisions (listing_id);
CREATE INDEX listing_revisions_pending_idx ON listing_revisions (submitted_at) WHERE status = 'pending';
-- At most one pending revision per listing.
CREATE UNIQUE INDEX listing_revisions_one_pending ON listing_revisions (listing_id) WHERE status = 'pending';

ALTER TABLE listings
  ADD CONSTRAINT listings_live_revision_fk
  FOREIGN KEY (live_revision_id) REFERENCES listing_revisions (id) DEFERRABLE INITIALLY DEFERRED;

-- Activity sessions (not login sessions). They belong to a revision so that a
-- pending edit can change them without touching the live version.
CREATE TABLE sessions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  revision_id     uuid NOT NULL REFERENCES listing_revisions (id) ON DELETE CASCADE,
  -- ISO weekday, 1 = Monday ... 7 = Sunday. Null only on by-appointment listings.
  weekday         smallint CHECK (weekday BETWEEN 1 AND 7),
  start_time      time,
  end_time        time,
  location        text NOT NULL CHECK (length(location) <= 200),
  period          text NOT NULL CHECK (period IN ('term', 'holidays', 'both')),
  transport       text NOT NULL CHECK (transport IN ('none', 'walking_bus', 'pickup')),
  transport_notes text CHECK (transport_notes IS NULL OR length(transport_notes) <= 500),
  CHECK ((start_time IS NULL) = (end_time IS NULL)),
  CHECK (start_time IS NULL OR start_time < end_time)
);
CREATE INDEX sessions_revision_id_idx ON sessions (revision_id);

-- One record per (listing, tier, year). Never a "paid" flag on the listing.
-- basis = 'paid'   : matched to a Stripe payment; payment_ref required.
-- basis = 'waiver' : Oct-Dec joiner fee waiver; no payment_ref.
-- basis = 'nfp'    : not-for-profit, free; eligibility_ref holds the ACNC or
--                    incorporated-association number the admin checked.
CREATE TABLE entitlements (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id      uuid NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  tier            text NOT NULL CHECK (tier IN ('standard', 'premium', 'nfp')),
  year            smallint NOT NULL CHECK (year BETWEEN 2000 AND 2200),
  basis           text NOT NULL CHECK (basis IN ('paid', 'waiver', 'nfp')),
  payment_ref     text CHECK (payment_ref IS NULL OR length(btrim(payment_ref)) BETWEEN 1 AND 200),
  eligibility_ref text CHECK (eligibility_ref IS NULL OR length(btrim(eligibility_ref)) BETWEEN 1 AND 100),
  confirmed_by    text NOT NULL,
  confirmed_at    timestamptz NOT NULL,
  UNIQUE (listing_id, tier, year),
  CHECK ((basis = 'paid') = (payment_ref IS NOT NULL)),
  CHECK ((basis = 'nfp') = (tier = 'nfp')),
  CHECK ((basis = 'nfp') = (eligibility_ref IS NOT NULL))
);
CREATE INDEX entitlements_year_listing_idx ON entitlements (year, listing_id);
-- One Stripe payment entitles one listing to one tier for one year, so a
-- payment reference can be recorded only once.
CREATE UNIQUE INDEX entitlements_payment_ref_key ON entitlements (payment_ref) WHERE payment_ref IS NOT NULL;

-- Only the lowercased email and the year. Nothing else from the family form.
CREATE TABLE allowlist_emails (
  year  smallint NOT NULL CHECK (year BETWEEN 2000 AND 2200),
  email text NOT NULL CHECK (email = lower(email) AND position('@' IN email) > 1),
  PRIMARY KEY (year, email)
);

-- Like rows are kept when an email drops off the allowlist; they only count
-- while the email is on the current year's allowlist.
CREATE TABLE likes (
  listing_id uuid NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  email      text NOT NULL CHECK (email = lower(email)),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (listing_id, email)
);
CREATE INDEX likes_email_idx ON likes (email);

-- Magic-link tokens: single use, short expiry, stored only as a SHA-256 hash.
CREATE TABLE auth_tokens (
  token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
  email      text NOT NULL CHECK (email = lower(email)),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz
);
CREATE INDEX auth_tokens_email_created_idx ON auth_tokens (email, created_at);

-- Signed-in browser sessions. The cookie holds a random secret; only its
-- SHA-256 hash is stored.
CREATE TABLE auth_sessions (
  token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
  email      text NOT NULL CHECK (email = lower(email)),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX auth_sessions_email_idx ON auth_sessions (email);
