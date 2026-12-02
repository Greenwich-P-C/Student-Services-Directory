-- P&C admins sign in with WhatsApp too (owner decision, 2026-12-02 AEDT).
-- An admin keeps their email row: the app emails admins about new listings
-- and records the admin's email against approvals and payments. The admin
-- list gains an optional WhatsApp number, stored like a parent's: only
-- HMAC-SHA256(EMAIL_HASH_KEY, 'phone:' || E.164 number).
--
-- A WhatsApp session for that number opens the admin console as that admin,
-- but only if the code that proved the number was issued after the number
-- was set. Clocks can't order that exactly (two app servers, equal
-- milliseconds, a write waiting on a lock), so both events draw from one
-- database sequence instead: a sign-in code takes the next value when it is
-- issued, and so does setting an admin's number. A session keeps its code's
-- value. A parent session that already existed for the number, a code issued
-- before the number was set but collected later, or a session from before the
-- number was changed, moved, or cleared and set again, never gains admin
-- rights. The emailed link stays as a backup sign-in for admins.
--
-- Expand-only. The previous build never reads the new columns; its sign-in
-- rows take a sequence value from the default, and the phone sessions it
-- creates have none, so they never count as an admin's.

CREATE SEQUENCE whatsapp_proof_seq;

ALTER TABLE whatsapp_sign_ins ADD COLUMN proof_seq bigint NOT NULL DEFAULT nextval('whatsapp_proof_seq');

ALTER TABLE admins
  ADD COLUMN phone_hash bytea UNIQUE CHECK (octet_length(phone_hash) = 32),
  ADD COLUMN phone_set_seq bigint,
  ADD CONSTRAINT admins_phone_set_together CHECK ((phone_hash IS NULL) = (phone_set_seq IS NULL));

ALTER TABLE auth_sessions ADD COLUMN phone_proof_seq bigint;
