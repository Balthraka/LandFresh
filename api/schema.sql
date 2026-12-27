-- LandFresh D1 schema.
-- Part 1 is core/schema.sql, copied exactly (users, identities, sessions): do not edit it here. If the core needs a
-- change, the SplitTrip chat makes it and every app copies it again.
-- Part 2 is this app's own tables. Every table that holds user data is keyed by user_id first, so every filter is an
-- index search, never a table scan.

-- ===== Part 1: core/schema.sql =====
-- Tables the core reads and writes. Copy these into the app's first migration; the app adds its own tables after them.
-- Timestamps are ISO-8601 UTC text with 6 fractional digits (the core writes them with nowIso()).
-- The display-name column of `users` can be called anything (createApp's `naming.column`); it is `name` here.

CREATE TABLE users (
  id          TEXT PRIMARY KEY,
  email       TEXT NOT NULL UNIQUE,          -- stored lowercase
  name        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL
);

CREATE TABLE identities (
  provider    TEXT NOT NULL,                 -- 'google' | 'microsoft'
  subject     TEXT NOT NULL,                 -- the provider's stable `sub`
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (provider, subject)
);
CREATE INDEX idx_identities_user ON identities(user_id);

CREATE TABLE sessions (
  token_hash     TEXT PRIMARY KEY,           -- SHA-256 hex of the bearer token; the token itself is never stored
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  verified_email INTEGER NOT NULL DEFAULT 0, -- 1 only when the provider reported the email as verified (Google)
  created_at     TEXT NOT NULL,
  expires_at     TEXT NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

-- ===== Part 2: LandFresh's own tables =====

-- One row per user: usual sleep and wake times, morning or night person, daily light, caffeine, routine, melatonin
-- switch (JSON in `data`, checked by the Worker). `version` rejects stale edits.
CREATE TABLE profiles (
  user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data       TEXT NOT NULL,
  version    INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;

-- One row per trip. The flights, the plan's day-by-day choices and the done / missed steps live in `data` (JSON).
-- start_utc and end_utc (milliseconds) are copied out of the flights so the trip list is sorted by an index. Ids are
-- chosen by the browser, so the key is (user_id, id): two users can hold the same id.
CREATE TABLE trips (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id         TEXT NOT NULL,
  name       TEXT NOT NULL,
  start_utc  INTEGER NOT NULL,
  end_utc    INTEGER NOT NULL,
  data       TEXT NOT NULL,
  version    INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
) WITHOUT ROWID;  -- the row lives in the key index: one read per row, not two
CREATE INDEX idx_trips_user_start ON trips(user_id, start_utc);
