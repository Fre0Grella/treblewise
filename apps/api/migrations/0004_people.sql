-- Other people's accounts (docs/design/accounts-and-sync.md, "Two ways to link a player").
-- The account behind a player of the list; at most one player each.
ALTER TABLE players ADD COLUMN linked TEXT;
-- Whose seat it is, and what they said: waiting, accepted or refused.
ALTER TABLE seats ADD COLUMN account_id TEXT;
ALTER TABLE seats ADD COLUMN state TEXT;
CREATE INDEX seats_account ON seats (account_id) WHERE account_id IS NOT NULL;
-- What account_id does with matches scored by other_id: ask, always or blocked.
CREATE TABLE contacts (
  account_id TEXT NOT NULL,
  other_id   TEXT NOT NULL,
  rule       TEXT NOT NULL,
  PRIMARY KEY (account_id, other_id)
) WITHOUT ROWID;
CREATE TABLE codes (
  code       TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  player_id  TEXT,                          -- set: a claim, for that player's matches
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;
-- Players this account was before, as a JSON list: their names go too when it is deleted.
ALTER TABLE accounts ADD COLUMN was TEXT NOT NULL DEFAULT '[]';
