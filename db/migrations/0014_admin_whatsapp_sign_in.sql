-- P&C admins sign in with WhatsApp too (owner decision, 2026-12-02 AEDT).
-- An admin keeps their email row: the app emails admins about new listings
-- and records the admin's email against approvals and payments. The admin
-- list gains an optional WhatsApp number, stored like a parent's: only
-- HMAC-SHA256(EMAIL_HASH_KEY, 'phone:' || E.164 number). A WhatsApp session
-- for that number opens the admin console as that admin, but only if the
-- code that proved the number was issued after the number was set
-- (phone_set_at). A WhatsApp session records when its code was issued
-- (phone_proved_at), so a parent session that already existed for the
-- number, a code sent before the number was set but collected later, or a
-- session from before a number was cleared and set again, never gains admin
-- rights. The emailed link stays as a backup sign-in for admins.
--
-- Expand-only: three nullable columns. The previous build never reads them,
-- and phone sessions it creates have no phone_proved_at, so never count as
-- an admin's.

ALTER TABLE admins
  ADD COLUMN phone_hash bytea UNIQUE CHECK (octet_length(phone_hash) = 32),
  ADD COLUMN phone_set_at timestamptz,
  ADD CONSTRAINT admins_phone_set_together CHECK ((phone_hash IS NULL) = (phone_set_at IS NULL));

ALTER TABLE auth_sessions ADD COLUMN phone_proved_at timestamptz;
