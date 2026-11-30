-- Slice 4: Atomic directory notification quota (UTC day + UTC month) and per-listing cooldown.

CREATE TABLE notification_quota (
  utc_day date PRIMARY KEY,
  recipients_used integer NOT NULL DEFAULT 0 CHECK (recipients_used >= 0)
);

CREATE TABLE listing_notification_cooldown (
  listing_id uuid PRIMARY KEY REFERENCES listings(id) ON DELETE CASCADE,
  last_notified_at timestamptz NOT NULL
);
