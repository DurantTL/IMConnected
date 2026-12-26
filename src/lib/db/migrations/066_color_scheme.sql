-- Dark mode for the new dashboard (issue #298): each person's own choice, stored with the account. 'device' follows the
-- device and is the default. Additive: an earlier release ignores the column (docs/STORAGE.md "Rolling back").
ALTER TABLE users ADD COLUMN color_scheme TEXT NOT NULL DEFAULT 'device' CHECK (color_scheme IN ('device', 'light', 'dark'));
