ALTER TABLE listing_revisions
  DROP CONSTRAINT listing_registration_window,
  ADD CONSTRAINT listing_registration_window CHECK (
    (registration_url IS NULL AND registration_opens_on IS NULL AND registration_closes_on IS NULL)
    OR (registration_url IS NOT NULL
      AND (registration_opens_on IS NULL OR registration_closes_on IS NULL OR registration_opens_on <= registration_closes_on))
  );
