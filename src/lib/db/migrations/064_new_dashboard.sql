-- The new dashboard (issue #250): each person's own choice, stored with the account so it follows them to another device.
-- 0 is the current dashboard, the default. Additive: an earlier release ignores the column (docs/STORAGE.md "Rolling back").
ALTER TABLE users ADD COLUMN new_dashboard INTEGER NOT NULL DEFAULT 0 CHECK (new_dashboard IN (0, 1));
