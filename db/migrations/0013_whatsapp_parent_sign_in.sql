-- Parents sign in with WhatsApp instead of email (owner decisions,
-- 2026-12-01 AEDT). A parent sends a one-time code from WhatsApp to the P&C's
-- business number; the message tells us their number. The list of current
-- parents becomes a list of phone numbers, stored only as
-- HMAC-SHA256(EMAIL_HASH_KEY, 'phone:' || E.164 number). Businesses and
-- admins keep signing in by email.
--
-- Likes now belong to a parent's phone hash. Existing likes and the parent
-- email list hold email hashes, which can't be turned into phone hashes, so
-- both are emptied (owner decision: likes reset). Business and admin sessions
-- carry on; parents signed in by email stay signed in but can no longer like.
--
-- The production build runs migrations before the new code serves, so the
-- previous build keeps serving on this schema until promotion, and again
-- after a failed build or an Instant Rollback. It still reads and writes
-- allowlist_emails and likes.email_hash, so this migration only adds: no
-- column, key or table is dropped or renamed. The email list is kept but
-- empty, likes keeps its email_hash key, and likes.phone_hash is added beside
-- it. The new build writes a like's phone hash into both columns, so the old
-- key stays unique and never matches an email hash (phone hashes are keyed
-- with a "phone:" prefix). The old build shows zero likes, and its like insert
-- re-checks the email list, so it inserts nothing; if an old admin page adds
-- an email during the cutover, the old build's like for it is stored without
-- a phone hash, and this build never counts it. A later contract migration
-- removes those leftovers once the cutover is verified.

-- Take the locks in the order the old app's like queries open these tables
-- (likes, then allowlist_emails), so a running old deployment can't deadlock
-- with this migration. See 0010.
LOCK TABLE likes, allowlist_emails, auth_sessions IN ACCESS EXCLUSIVE MODE;

CREATE TABLE allowlist_phones (
  phone_hash bytea PRIMARY KEY CHECK (octet_length(phone_hash) = 32)
);

-- Kept for the previous build only (see above). Nothing in this build reads it.
TRUNCATE allowlist_emails;

TRUNCATE likes;
-- A like now belongs to a phone hash. The new build also writes it into
-- email_hash, which keeps likes_pkey (listing_id, email_hash) valid (see above).
ALTER TABLE likes ADD COLUMN phone_hash bytea CHECK (octet_length(phone_hash) = 32);
CREATE UNIQUE INDEX likes_listing_phone_idx ON likes (listing_id, phone_hash);
CREATE INDEX likes_phone_hash_idx ON likes (phone_hash);

-- A session belongs to an email (business or admin) or a phone (parent).
ALTER TABLE auth_sessions ALTER COLUMN email_hash DROP NOT NULL;
ALTER TABLE auth_sessions ADD COLUMN phone_hash bytea CHECK (octet_length(phone_hash) = 32);
ALTER TABLE auth_sessions ADD CONSTRAINT auth_sessions_one_identity CHECK (num_nonnulls(email_hash, phone_hash) = 1);
CREATE INDEX auth_sessions_phone_hash_idx ON auth_sessions (phone_hash) WHERE phone_hash IS NOT NULL;

-- A WhatsApp sign-in waiting for its message. The browser holds a secret
-- (in a cookie) and is shown a short code. Only hashes of both are stored.
-- When the code arrives from WhatsApp, the sender's phone hash is recorded
-- and the browser collects a session. caller_hash is a keyed hash of the
-- requesting IP address, used only to limit how many codes one caller can
-- start. Rows expire after a few minutes and are deleted a day later.
CREATE TABLE whatsapp_sign_ins (
  browser_hash bytea PRIMARY KEY CHECK (octet_length(browser_hash) = 32),
  code_hash bytea NOT NULL UNIQUE CHECK (octet_length(code_hash) = 32),
  caller_hash bytea NOT NULL CHECK (octet_length(caller_hash) = 32),
  phone_hash bytea CHECK (octet_length(phone_hash) = 32),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  matched_at timestamptz
);
CREATE INDEX whatsapp_sign_ins_created_idx ON whatsapp_sign_ins (created_at);
CREATE INDEX whatsapp_sign_ins_caller_idx ON whatsapp_sign_ins (caller_hash, created_at);

-- The optional "You're signed in" reply is a WhatsApp service message. Meta
-- charges for service messages past a monthly free allowance per business
-- number, and its month follows the WhatsApp account's time zone. Replies
-- are counted per UTC day and capped over any 32 consecutive UTC days, which
-- covers a calendar month in every time zone, so no Meta month can pass the
-- cap. Rows older than that are deleted as replies are sent.
CREATE TABLE whatsapp_reply_quota (
  utc_day date PRIMARY KEY,
  replies_sent integer NOT NULL DEFAULT 0 CHECK (replies_sent >= 0)
);
