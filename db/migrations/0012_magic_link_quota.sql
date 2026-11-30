-- Sign-in link email budget (pentest F2, 2026-11-30).
--
-- Each magic link is one Resend email. Directory notifications already reserve
-- from notification_quota; sign-in links now reserve from their own daily
-- counter so a flood of requests for made-up addresses can't spend the
-- provider's whole daily allowance.
CREATE TABLE magic_link_quota (
  utc_day date PRIMARY KEY,
  links_sent integer NOT NULL DEFAULT 0 CHECK (links_sent >= 0)
);

-- A keyed hash (HMAC with EMAIL_HASH_KEY) of the requesting IP address, so one
-- client can be throttled across many addresses. Like the email hash, the raw
-- value is never stored, and the row is deleted with the token a day after it
-- expires.
ALTER TABLE auth_tokens ADD COLUMN requester_hash bytea CHECK (octet_length(requester_hash) = 32);
CREATE INDEX auth_tokens_requester_created_idx ON auth_tokens (requester_hash, created_at)
  WHERE requester_hash IS NOT NULL;
