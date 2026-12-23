-- Accounts and their matches (docs/design/accounts-and-sync.md).
-- seq counts the changes in one account; a device asks for what came after the last it saw.
CREATE TABLE accounts (
  id         TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL UNIQUE,
  email      TEXT NOT NULL,
  name       TEXT,
  player_id  TEXT,                          -- which player of the list is them
  seq        INTEGER NOT NULL DEFAULT 0,
  bytes      INTEGER NOT NULL DEFAULT 0,    -- of the matches they scored
  created_at INTEGER NOT NULL
);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX sessions_account ON sessions (account_id);
CREATE TABLE players (
  account_id TEXT NOT NULL,
  id         TEXT NOT NULL,
  name       TEXT NOT NULL,
  deleted    INTEGER NOT NULL DEFAULT 0,
  seq        INTEGER NOT NULL,
  PRIMARY KEY (account_id, id)
) WITHOUT ROWID;
CREATE TABLE matches (
  id         TEXT PRIMARY KEY,
  scored_by  TEXT,                          -- null once that account is deleted
  updated_at INTEGER NOT NULL,
  size       INTEGER NOT NULL,
  body       TEXT NOT NULL                  -- gzip in base64, no names; never opened here
);
CREATE INDEX matches_scored_by ON matches (scored_by);
-- The names in a match: its players and its teams.
CREATE TABLE seats (
  match_id TEXT NOT NULL,
  id       TEXT NOT NULL,
  name     TEXT NOT NULL,
  PRIMARY KEY (match_id, id)
) WITHOUT ROWID;
-- What each account sees.
CREATE TABLE history (
  account_id TEXT NOT NULL,
  match_id   TEXT NOT NULL,
  seq        INTEGER NOT NULL,
  deleted    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, match_id)
) WITHOUT ROWID;
CREATE INDEX history_seq ON history (account_id, seq);
CREATE INDEX history_match ON history (match_id);
