-- Parent deduction catalog and deduction records.
-- Creates tables and indexes only. Does not rewrite families.star_balance,
-- checkins, starburst_awards, activity_log, redemptions, or existing history.
-- No seed rows. Do not apply to production or preview until Willis signs off.
-- Production and preview share D1 UUID 95fe69c2-ef47-4183-a19f-b4fdca3349a7.

CREATE TABLE deduction_items (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL REFERENCES families(id),
  name TEXT NOT NULL,
  cost INTEGER NOT NULL CHECK (cost BETWEEN 1 AND 999),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX deduction_items_family ON deduction_items(family_id, active, sort_order);

CREATE TABLE deductions (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL REFERENCES families(id),
  item_id TEXT REFERENCES deduction_items(id),
  item_name TEXT NOT NULL,
  cost INTEGER NOT NULL CHECK (cost BETWEEN 1 AND 999),
  note TEXT CHECK (note IS NULL OR (length(note) > 0 AND length(note) <= 80)),
  child_id TEXT NOT NULL REFERENCES children(id),
  parent_id TEXT NOT NULL REFERENCES parents(id),
  local_date TEXT NOT NULL,
  created_at TEXT NOT NULL,
  undone_at TEXT,
  undone_by_parent_id TEXT REFERENCES parents(id),
  reversal_of TEXT REFERENCES deductions(id)
);

CREATE INDEX deductions_family_date ON deductions(family_id, local_date, created_at);
CREATE INDEX deductions_family_created ON deductions(family_id, created_at);
CREATE UNIQUE INDEX deductions_one_reversal ON deductions(reversal_of) WHERE reversal_of IS NOT NULL;
