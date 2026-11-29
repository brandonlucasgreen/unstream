-- Migration: notification_preferences.features_and_tips
--
-- A fourth opt-out toggle, "New Unstream features and tips": occasional emails from Brandon about
-- what's new in Unstream and how to get more out of it. The first is the Bandcamp Friday email to
-- artists with a verified claim (api/functions/bandcamp-friday-artist-email.ts), which used to sit
-- under the analytics recap's toggle.
--
-- Defaults to enabled, like the other three, and a missing row still means all enabled: rows are
-- created lazily on first toggle (me-notifications.ts), and every sender treats a missing row as
-- all true (filterByPreference in notifications.ts). Existing rows get true from the default.
--
-- The table's RLS policies are per row, so the new column needs none of its own.

ALTER TABLE notification_preferences
  ADD COLUMN IF NOT EXISTS features_and_tips boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN notification_preferences.features_and_tips IS
  'Opt-out for "New Unstream features and tips" emails. Defaults to true; a missing row also means true.';

COMMENT ON TABLE notification_preferences IS
  'Per-user opt-out toggles for saved-artist, analytics-recap and features-and-tips emails. A missing row means all are enabled.';
