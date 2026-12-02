-- Refresh the published prototype copy. Exact old values protect more recent
-- edits. Pending and historical revisions retain their own content.
WITH updates(owner_email, name, old_description, new_description, requires_schedule) AS (
  VALUES
    ('sports-camps@owners.example.test', 'Australian Sports Camps (ASC)',
     'Summer school holiday sports camps across Sydney: AFL, basketball, cricket, netball, soccer and more, for ages 5–14 and all skill levels. Early-bird discount for bookings made before 22 November.',
     'The regular price for Ryde netball is $360 for the three-day camp. Check the provider for current offers. Summer sports camps across Sydney are open to ages 5–14 of all skill levels.',
     false),
    ('galuwa@owners.example.test', 'Galuwa Recreation Centre',
     'Multi-sport school holiday camps (tennis, pickleball, soccer and basketball) at one Lane Cove centre for children aged 4–14. Half day $70, full day $90, full week $330, after care $16. Camps run in December 2026 and January–February 2027.',
     '$90 for one full day or $70 for a half day. A five-day week costs $330. Multi-sport camp for ages 4–14 in Lane Cove. Ask Galuwa about optional after-care.',
     true),
    ('galuwa@owners.example.test', 'Galuwa Recreation Centre',
     'Multi-sport school holiday camps (tennis, pickleball, soccer and basketball) at one Lane Cove centre. Half day $70, full day $90, full week $330, after care $16. Camps run in December 2026 and January–February 2027.',
     '$90 for one full day or $70 for a half day. A five-day week costs $330. Multi-sport camp for ages 4–14 in Lane Cove. Ask Galuwa about optional after-care.',
     true),
    ('state-soccer@owners.example.test', 'State Soccer Holiday Camps',
     'School holiday soccer camps at Gore Hill Oval, St Leonards (5–7 Jan, 12–14 Jan, and 27–29 Jan 2027). Full-day (9am–3pm) and half-day (9am–12:30pm) options.',
     'At Gore Hill Oval, a full day (9am–3pm) costs $95 and a half day (9am–12:30pm) costs $70. The three-day block costs $255. Check each camp date for its venue and current booking details.',
     true),
    ('jba-north-sydney@owners.example.test', 'Junior Basketball Academy (The Y)',
     'North Sydney basketball school holiday camp powered by The Y at North Sydney Boys High School, 4–29 January, 9am–3pm. $87.75 per day (book 3 days and get 1 free; 10% refer-a-friend discount).',
     '$117 for one day. Pay for three days and get a fourth free, averaging $87.75 a day. Contact The Y to arrange the free day. The camp runs at North Sydney Boys High School.',
     true),
    ('st-michaels@owners.example.test', 'St Michael''s Parish Lane Cove: Catholic Scripture (SRE)',
     'Catholic Scripture (SRE) classes at Greenwich Public School for Kindergarten to Year 6. Families register through the school.',
     'Catholic Scripture (SRE) classes at Greenwich Public School for Kindergarten to Year 6. Ask the school how to register and which campus and room your child should attend.',
     false)
)
UPDATE listing_revisions r
   SET description = u.new_description
  FROM listings l
  JOIN businesses b ON b.id = l.business_id
  JOIN updates u ON u.owner_email = b.email
 WHERE r.id = l.live_revision_id
   AND l.deleted_at IS NULL AND r.status = 'approved'
   AND r.name = u.name AND r.description = u.old_description
   AND (NOT u.requires_schedule OR EXISTS (
     SELECT 1 FROM listing_camp_schedules cs WHERE cs.listing_id = l.id
   ));

WITH locations(owner_email, name, old_location, new_location, requires_schedule) AS (
  VALUES
    ('keyboard-lessons@owners.example.test', 'Keyboard Lessons (learnmusicatschool.com.au)',
     'Greenwich Public School', 'Greenwich Public School (confirm campus with provider)', false),
    ('jba-north-sydney@owners.example.test', 'Junior Basketball Academy (The Y)',
     'North Sydney Boys High School', 'North Sydney Boys High School, 127 Falcon Street, North Sydney NSW 2060', false),
    ('state-soccer@owners.example.test', 'State Soccer Holiday Camps',
     'Gore Hill Oval, St Leonards', 'Multiple venues. See camp dates for the venue', true)
)
UPDATE sessions s
   SET location = v.new_location
  FROM listings l
  JOIN businesses b ON b.id = l.business_id
  JOIN listing_revisions r ON r.id = l.live_revision_id
  JOIN locations v ON v.owner_email = b.email AND v.name = r.name
 WHERE s.revision_id = r.id AND l.deleted_at IS NULL AND r.status = 'approved'
   AND s.location = v.old_location
   AND (NOT v.requires_schedule OR EXISTS (
     SELECT 1 FROM listing_camp_schedules cs WHERE cs.listing_id = l.id
   ));

UPDATE sessions s
   SET transport_notes = 'Meet at the school gate of the Kingslangley Road campus, 32 Kingslangley Road, Greenwich NSW 2065. The walking bus leaves at 3pm.'
  FROM listings l
  JOIN businesses b ON b.id = l.business_id
  JOIN listing_revisions r ON r.id = l.live_revision_id
 WHERE s.revision_id = r.id AND l.deleted_at IS NULL AND r.status = 'approved'
   AND b.email = 'kids-multisport@owners.example.test' AND r.name = 'Kids! Multi-Sport Academy'
   AND s.transport = 'walking_bus' AND s.weekday = 2 AND s.start_time = TIME '15:00'
   AND s.transport_notes = 'Walking bus from Greenwich Public School.';

UPDATE listing_revisions r
   SET website = 'https://www.multisportgames.com.au/after-school'
  FROM listings l JOIN businesses b ON b.id = l.business_id
 WHERE r.id = l.live_revision_id AND l.deleted_at IS NULL AND r.status = 'approved'
   AND b.email = 'kids-multisport@owners.example.test' AND r.name = 'Kids! Multi-Sport Academy'
   AND r.website = 'https://multisportgames.com.au';

UPDATE sessions s
   SET location = 'GOOSH, Greenwich Road campus, 72A Greenwich Road, Greenwich NSW 2065'
  FROM listings l
  JOIN listing_revisions r ON r.id = l.live_revision_id
 WHERE s.revision_id = r.id AND l.deleted_at IS NULL AND r.status = 'approved'
   AND r.name = 'GOOSH Vacation Care'
   AND r.website ~* '^https?://(www\.)?greenwichoshc\.com\.au([/?#]|$)'
   AND s.location = 'GOOSH, 72A Greenwich Road, Greenwich';

UPDATE listing_revisions r
   SET description = 'Greenwich Out of School Hours Care runs holiday care, visiting programs and excursions. Enter via Chisholm Street. Ask GOOSH about bookings, fees and enrolment.'
  FROM listings l
 WHERE r.id = l.live_revision_id AND l.deleted_at IS NULL AND r.status = 'approved'
   AND r.name = 'GOOSH Vacation Care'
   AND r.website ~* '^https?://(www\.)?greenwichoshc\.com\.au([/?#]|$)'
   AND r.description = 'Greenwich Out of School Hours Care runs holiday care with activities at the centre, visiting programs and excursions. The January 2027 program runs on weekdays from Mon 11 Jan to Tue 2 Feb, including pupil-free days. It is closed on Australia Day. See GOOSH for bookings and enrolment.'
   AND EXISTS (SELECT 1 FROM listing_camp_schedules cs WHERE cs.listing_id = l.id);
