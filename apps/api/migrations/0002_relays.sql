-- Relay access given and still valid, to take back if it is abused (src/relay.ts).
CREATE TABLE relays (
  username TEXT PRIMARY KEY,
  until    INTEGER NOT NULL
);
