-- The prototype seed lists real businesses from the school newsletter, and
-- their flyers print no ABN. We must not invent one, so storage allows a
-- business without an ABN; the public view shows "ABN not supplied".
-- Listings submitted through the editor still must give an ABN unless they
-- are a not-for-profit (enforced in src/lib/listings/input.ts).
ALTER TABLE listing_revisions DROP CONSTRAINT listing_revisions_check1;
