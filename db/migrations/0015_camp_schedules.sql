CREATE TABLE listing_camp_schedules (
  listing_id uuid PRIMARY KEY REFERENCES listings (id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('camp', 'care')),
  href       text CHECK (href IS NULL OR (length(href) <= 2048 AND href ~* '^https?://')),
  link_label text CHECK (link_label IS NULL OR length(btrim(link_label)) BETWEEN 1 AND 80),
  hours      text CHECK (hours IS NULL OR length(btrim(hours)) BETWEEN 1 AND 80),
  ranges     jsonb NOT NULL CHECK (jsonb_typeof(ranges) = 'array' AND jsonb_array_length(ranges) <= 60),
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  CHECK (href IS NOT NULL OR link_label IS NULL)
);

-- The seed entry points use this same data after creating listings in a clean database.
CREATE FUNCTION seed_camp_schedules() RETURNS void LANGUAGE sql AS $$
  WITH defaults(owner_email, listing_name, kind, href, link_label, ranges) AS (
    VALUES
      ('sports-camps@owners.example.test', 'Australian Sports Camps (ASC)', 'camp',
       'https://australiansportscamps.com.au/pages/sydney', 'All Sydney camp dates', '[
         {"start":"2026-12-21","end":"2026-12-23","kind":"dates","venue":"Ryde netball"},
         {"start":"2027-01-12","end":"2027-01-14","kind":"dates","venue":"Ryde netball"}
       ]'::jsonb),
      ('galuwa@owners.example.test', 'Galuwa Recreation Centre', 'camp',
       'https://galuwarecreation.com.au/summer-holiday-camps-lane-cove-tennis-courts-galuwa/', 'Galuwa camp dates', '[
         {"start":"2026-12-07","end":"2026-12-11","kind":"dates"},
         {"start":"2026-12-14","end":"2026-12-18","kind":"dates"},
         {"start":"2026-12-21","end":"2026-12-24","kind":"dates"},
         {"start":"2027-01-04","end":"2027-01-08","kind":"dates"},
         {"start":"2027-01-11","end":"2027-01-15","kind":"dates"},
         {"start":"2027-01-18","end":"2027-01-22","kind":"dates"},
         {"start":"2027-01-25","end":"2027-01-25","kind":"dates"},
         {"start":"2027-01-26","end":"2027-01-26","kind":"closed","detail":"Australia Day"},
         {"start":"2027-01-27","end":"2027-01-29","kind":"dates"},
         {"start":"2027-02-01","end":"2027-02-02","kind":"dates"}
       ]'::jsonb),
      ('jba-north-sydney@owners.example.test', 'Junior Basketball Academy (The Y)', 'camp',
       'https://www.ymcansw.org.au/junior-basketball-academy/school-holiday-camps/', 'Basketball camp dates', '[
         {"start":"2027-01-04","end":"2027-01-29","kind":"window","detail":"Check individual dates and closures with The Y."}
       ]'::jsonb),
      ('state-soccer@owners.example.test', 'State Soccer Holiday Camps', 'camp',
       'https://statesoccer.classforkids.io/camps', 'Soccer camp dates', '[
         {"start":"2027-01-05","end":"2027-01-07","kind":"dates","venue":"Gore Hill Oval, St Leonards"},
         {"start":"2027-01-12","end":"2027-01-14","kind":"window","venue":"Pottery Green Oval, Lane Cove"},
         {"start":"2027-01-27","end":"2027-01-29","kind":"window","venue":"Pottery Green Oval, Lane Cove"}
       ]'::jsonb)
  ), matched AS (
    SELECT (array_agg(l.id))[1] AS listing_id, d.kind, d.href, d.link_label, d.ranges
      FROM defaults d JOIN businesses b ON b.email = d.owner_email
      JOIN listings l ON l.business_id = b.id AND l.deleted_at IS NULL
     WHERE EXISTS (
       SELECT 1 FROM listing_revisions r
        WHERE r.listing_id = l.id AND r.name = d.listing_name AND r.status IN ('approved', 'superseded')
     )
     GROUP BY d.owner_email, d.listing_name, d.kind, d.href, d.link_label, d.ranges
    HAVING count(*) = 1
  ), goosh AS (
    -- Bind the legacy program to the unique GOOSH listing identified by name
    -- and the provider host used by the previous calendar.
    SELECT (array_agg(l.id))[1] AS listing_id
      FROM listings l
     WHERE l.deleted_at IS NULL AND l.live_revision_id IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM listing_revisions r
          WHERE r.listing_id = l.id AND r.name = 'GOOSH Vacation Care'
            AND r.status IN ('approved', 'superseded') AND r.website ~* '^https?://(www\.)?greenwichoshc\.com\.au([/?#]|$)'
       )
    HAVING count(*) = 1
  )
  INSERT INTO listing_camp_schedules (listing_id, kind, href, link_label, hours, ranges)
  SELECT listing_id, kind, href, link_label, NULL, ranges FROM matched
  UNION ALL
  SELECT listing_id, 'care', 'https://greenwichoshc.com.au/', 'GOOSH vacation care', '7am–6pm', '[
    {"start":"2027-01-11","end":"2027-01-11","kind":"dates","detail":"Wheels Day"},
    {"start":"2027-01-12","end":"2027-01-12","kind":"dates","detail":"Feature Creatures Reptiles"},
    {"start":"2027-01-13","end":"2027-01-13","kind":"dates","detail":"Laser Tag"},
    {"start":"2027-01-14","end":"2027-01-14","kind":"dates","detail":"Become a Scientist"},
    {"start":"2027-01-15","end":"2027-01-15","kind":"dates","detail":"Science of Drumming"},
    {"start":"2027-01-18","end":"2027-01-18","kind":"dates","detail":"Stufflers & Board Games"},
    {"start":"2027-01-19","end":"2027-01-19","kind":"dates","detail":"Gem Mining"},
    {"start":"2027-01-20","end":"2027-01-20","kind":"dates","detail":"Wheelchair Sports"},
    {"start":"2027-01-21","end":"2027-01-21","kind":"dates","detail":"9D Cinema"},
    {"start":"2027-01-22","end":"2027-01-22","kind":"dates","detail":"Waterslide Madness"},
    {"start":"2027-01-25","end":"2027-01-25","kind":"dates","detail":"Art Lab"},
    {"start":"2027-01-26","end":"2027-01-26","kind":"closed","detail":"Australia Day"},
    {"start":"2027-01-27","end":"2027-01-27","kind":"dates","detail":"Roller Races"},
    {"start":"2027-01-28","end":"2027-01-28","kind":"dates","detail":"Explosions & Playdough"},
    {"start":"2027-01-29","end":"2027-01-29","kind":"dates","detail":"Pizza & Cupcakes"},
    {"start":"2027-02-01","end":"2027-02-01","kind":"dates","detail":"Gaming Trailer"},
    {"start":"2027-02-02","end":"2027-02-02","kind":"dates","detail":"Remote Control Cars"}
  ]'::jsonb FROM goosh
  ON CONFLICT (listing_id) DO NOTHING;
$$;

SELECT seed_camp_schedules();
