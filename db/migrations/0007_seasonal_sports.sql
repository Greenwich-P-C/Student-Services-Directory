ALTER TABLE listing_revisions
  ADD COLUMN registration_opens_on date,
  ADD COLUMN registration_closes_on date,
  ADD COLUMN registration_url text,
  ADD CONSTRAINT listing_registration_window CHECK (
    (registration_opens_on IS NULL AND registration_closes_on IS NULL AND registration_url IS NULL)
    OR (registration_opens_on IS NOT NULL AND registration_closes_on IS NOT NULL AND registration_url IS NOT NULL
      AND registration_opens_on <= registration_closes_on)
  );
