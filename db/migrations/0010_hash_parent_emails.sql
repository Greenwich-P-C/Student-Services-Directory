-- Parent emails are no longer stored as text, and the allowlist no longer has
-- years (owner decisions, 2026-11-30). There is one list of current parents:
-- a family form upload replaces it, and admins add or remove single emails.
-- Likes persist across school years and count while the parent is on the list.
--
-- allowlist_emails and likes keep HMAC-SHA256(EMAIL_HASH_KEY, lowercased
-- email). The migration runner passes the key as app.email_hash_key and the
-- current Sydney listing year as app.current_listing_year. pgcrypto's hmac()
-- matches Node's createHmac('sha256', key) byte for byte.
--
-- Both tables are rebuilt rather than altered, so the old text column's bytes
-- leave the table files (DROP COLUMN only hides them). Neon's restore history
-- still holds the old values until its retention window passes.
--
-- Sign-in tokens and sessions keep only the email hash. The email itself
-- travels sealed inside the person's own link or cookie, which existing rows
-- don't have, so they are truncated: everyone signs in again once.
--
-- Admins and businesses keep their plain email: the app emails them and
-- prefills Stripe checkout with it.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Hold every table this rewrites before reading it, so a write from the old
-- app version can't commit between the copy and the drop and be lost. Locks
-- are taken in list order: likes before allowlist_emails, the same order the
-- old app's like-count and like-insert queries open them, so the two can't
-- deadlock.
LOCK TABLE likes, allowlist_emails, auth_sessions, auth_tokens IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM allowlist_emails) OR EXISTS (SELECT 1 FROM likes) THEN
    IF coalesce(current_setting('app.email_hash_key', true), '') = '' THEN
      RAISE EXCEPTION 'Set EMAIL_HASH_KEY to the deployment''s key before running this migration; it hashes existing allowlist and like emails.';
    END IF;
    IF coalesce(current_setting('app.current_listing_year', true), '') !~ '^[0-9]{4}$' THEN
      RAISE EXCEPTION 'Run this migration with npm run db:migrate, which supplies the current listing year.';
    END IF;
  END IF;
END $$;

-- The current year's list becomes the one list.
CREATE TABLE allowlist_emails_v2 (
  email_hash bytea PRIMARY KEY CHECK (octet_length(email_hash) = 32)
);
INSERT INTO allowlist_emails_v2 (email_hash)
SELECT DISTINCT hmac(email, current_setting('app.email_hash_key', true), 'sha256')
  FROM allowlist_emails
 WHERE year = nullif(current_setting('app.current_listing_year', true), '')::smallint;
DROP TABLE allowlist_emails;
ALTER TABLE allowlist_emails_v2 RENAME TO allowlist_emails;
ALTER TABLE allowlist_emails RENAME CONSTRAINT allowlist_emails_v2_pkey TO allowlist_emails_pkey;
ALTER TABLE allowlist_emails RENAME CONSTRAINT allowlist_emails_v2_email_hash_check TO allowlist_emails_email_hash_check;

-- Like rows are kept when an email drops off the list; they count only while
-- the email is on it.
CREATE TABLE likes_v2 (
  listing_id uuid NOT NULL REFERENCES listings (id) ON DELETE CASCADE,
  email_hash bytea NOT NULL CHECK (octet_length(email_hash) = 32),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (listing_id, email_hash)
);
INSERT INTO likes_v2 (listing_id, email_hash, created_at)
SELECT listing_id, hmac(email, current_setting('app.email_hash_key', true), 'sha256'), created_at
  FROM likes;
DROP TABLE likes;
ALTER TABLE likes_v2 RENAME TO likes;
ALTER TABLE likes RENAME CONSTRAINT likes_v2_pkey TO likes_pkey;
ALTER TABLE likes RENAME CONSTRAINT likes_v2_listing_id_fkey TO likes_listing_id_fkey;
ALTER TABLE likes RENAME CONSTRAINT likes_v2_email_hash_check TO likes_email_hash_check;
CREATE INDEX likes_email_hash_idx ON likes (email_hash);

TRUNCATE auth_tokens;
DROP INDEX auth_tokens_email_created_idx;
ALTER TABLE auth_tokens DROP COLUMN email;
ALTER TABLE auth_tokens ADD COLUMN email_hash bytea NOT NULL CHECK (octet_length(email_hash) = 32);
CREATE INDEX auth_tokens_email_hash_created_idx ON auth_tokens (email_hash, created_at);

TRUNCATE auth_sessions;
DROP INDEX auth_sessions_email_idx;
ALTER TABLE auth_sessions DROP COLUMN email;
ALTER TABLE auth_sessions ADD COLUMN email_hash bytea NOT NULL CHECK (octet_length(email_hash) = 32);
CREATE INDEX auth_sessions_email_hash_idx ON auth_sessions (email_hash);
