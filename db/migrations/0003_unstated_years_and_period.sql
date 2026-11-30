-- Real flyers don't always state year levels or whether a session runs in
-- term or the holidays. Storing a default would make filters match facts the
-- provider never gave, so NULL now means "not stated": the year-level and
-- term/holidays filters skip such rows. The editor still asks providers to
-- state both (src/lib/listings/input.ts).
ALTER TABLE listing_revisions ALTER COLUMN year_min DROP NOT NULL;
ALTER TABLE listing_revisions ALTER COLUMN year_max DROP NOT NULL;
ALTER TABLE listing_revisions
  ADD CONSTRAINT listing_revisions_years_both_or_neither CHECK ((year_min IS NULL) = (year_max IS NULL));
ALTER TABLE sessions ALTER COLUMN period DROP NOT NULL;
