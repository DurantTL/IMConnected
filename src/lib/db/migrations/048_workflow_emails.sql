-- Workflow emails (issue #181): one on/off setting per kind, on by default. The existing notify_submissions choice is
-- untouched. Nothing is queued or backfilled: an email is only ever sent by an action taken after this version is running.
ALTER TABLE users ADD COLUMN notify_review INTEGER NOT NULL DEFAULT 1;
ALTER TABLE users ADD COLUMN notify_changes INTEGER NOT NULL DEFAULT 1;
ALTER TABLE users ADD COLUMN notify_approved INTEGER NOT NULL DEFAULT 1;
ALTER TABLE users ADD COLUMN notify_assigned INTEGER NOT NULL DEFAULT 1;
