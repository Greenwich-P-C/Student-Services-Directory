CREATE TABLE IF NOT EXISTS site_artwork (
  path text PRIMARY KEY,
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 1048576)
);
