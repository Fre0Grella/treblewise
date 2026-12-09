-- The ledger and the budget that keep R2 inside its free tier, copied from
-- BottleCount's migration 0007 (docs/design/photo-contributions.md).

-- What the bucket holds: SUM(bytes) is the storage in use, with no R2 listing
-- (which R2 bills as a write). A row is written before its object and removed
-- after it, so the ledger may over-count for a moment but never under-counts.
CREATE TABLE contributions (
  id        TEXT PRIMARY KEY,
  bytes     INTEGER NOT NULL,
  stored_at TEXT NOT NULL
);

-- Operations spent per UTC day, by kind: 'write' (R2 Class A) and 'read'
-- (Class B). Daily rather than monthly because Cloudflare bills from the
-- account's billing date: 31 days of a daily limit always fit in one bill.
CREATE TABLE r2_usage (
  day   TEXT NOT NULL,
  kind  TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (day, kind)
);
