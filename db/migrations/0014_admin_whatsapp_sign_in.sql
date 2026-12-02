-- P&C admins sign in with WhatsApp too (owner decision, 2026-12-02 AEDT).
-- An admin keeps their email row: the app emails admins about new listings
-- and records the admin's email against approvals and payments. The admin
-- list gains an optional WhatsApp number, stored like a parent's: only
-- HMAC-SHA256(EMAIL_HASH_KEY, 'phone:' || E.164 number). A WhatsApp session
-- whose phone hash matches an admin row opens the admin console as that
-- admin. The emailed link stays as a backup sign-in for admins.
--
-- Expand-only: one nullable column. The previous build never reads it.

ALTER TABLE admins ADD COLUMN phone_hash bytea UNIQUE CHECK (octet_length(phone_hash) = 32);
