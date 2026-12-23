-- What each daily budget has spent (src/index.ts).
CREATE TABLE spent (
  day TEXT NOT NULL,
  what TEXT NOT NULL,
  used INTEGER NOT NULL,
  PRIMARY KEY (day, what)
);
