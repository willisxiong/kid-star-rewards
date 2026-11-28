-- Daily star-reset cursor, and who resolved a redemption.
-- Adds columns only. Does not rewrite families.star_balance, checkins,
-- starburst_awards, activity_log, or existing redemption statuses.
-- Do not apply to production or preview until Willis signs off.

ALTER TABLE families
  ADD COLUMN star_reset_local_date TEXT;

ALTER TABLE redemptions
  ADD COLUMN resolution_source TEXT
    CHECK (resolution_source IN ('parent', 'day_roll'));
