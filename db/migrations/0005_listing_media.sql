-- Slice 2: Optimised listing media (logo, banner, tile) stored as WebP in Neon Postgres.

CREATE TABLE listing_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  slot text NOT NULL CHECK (slot IN ('logo', 'banner', 'tile')),
  content_type text NOT NULL CHECK (content_type = 'image/webp'),
  width integer NOT NULL CHECK (width > 0),
  height integer NOT NULL CHECK (height > 0),
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 307200),
  sha256 text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX listing_media_business_idx ON listing_media (business_id);

ALTER TABLE listing_revisions
  ADD COLUMN logo_media_id uuid REFERENCES listing_media(id) ON DELETE RESTRICT,
  ADD COLUMN banner_media_id uuid REFERENCES listing_media(id) ON DELETE RESTRICT,
  ADD COLUMN tile_media_id uuid REFERENCES listing_media(id) ON DELETE RESTRICT;
