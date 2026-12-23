-- "Friends see me online" switched off.
ALTER TABLE accounts ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
