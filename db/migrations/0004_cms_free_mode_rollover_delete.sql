-- Self-serve CMS Slice 1: school-year Term 1 rollover, free-to-list entitlements
-- with non-destructive revocation, admin-only pending Featured selection, and
-- immediate business soft-delete.

CREATE TABLE school_years (
  year        smallint PRIMARY KEY CHECK (year BETWEEN 2000 AND 2200),
  term1_start date NOT NULL,
  source      text NOT NULL DEFAULT 'seed' CHECK (source IN ('seed', 'nsw_doe', 'admin')),
  synced_at   timestamptz NOT NULL DEFAULT now()
);

-- Seeded from NSW Department of Education Eastern Division student term dates.
INSERT INTO school_years (year, term1_start, source) VALUES
  (2026, '2026-02-02', 'seed'),
  (2027, '2027-02-03', 'seed')
ON CONFLICT (year) DO NOTHING;

-- Immediate business soft-delete preserves audit and entitlement history while
-- removing the listing from public browse, detail, sitemap, OG and media routes.
ALTER TABLE listings
  ADD COLUMN deleted_at timestamptz,
  ADD COLUMN deleted_by text;
CREATE INDEX listings_active_idx ON listings (id) WHERE deleted_at IS NULL;

-- Admin-only pending Featured choice (NULL = unset / inherit current-year Featured;
-- true = explicitly grant; false = explicitly clear) and optimistic-locking edit
-- version for in-place admin pending edits.
ALTER TABLE listing_revisions
  ADD COLUMN grant_featured boolean,
  ADD COLUMN edit_version integer NOT NULL DEFAULT 1;

-- Support free-to-list entitlements and non-destructive revocation.
ALTER TABLE entitlements
  DROP CONSTRAINT entitlements_basis_check;
ALTER TABLE entitlements
  ADD CONSTRAINT entitlements_basis_check CHECK (basis IN ('paid', 'waiver', 'nfp', 'free'));

ALTER TABLE entitlements
  ADD COLUMN revoked_at timestamptz,
  ADD COLUMN revoked_by text;

ALTER TABLE entitlements
  DROP CONSTRAINT entitlements_listing_id_tier_year_key;

CREATE UNIQUE INDEX entitlements_active_listing_tier_year_key
  ON entitlements (listing_id, tier, year)
  WHERE revoked_at IS NULL;
