-- Issue #268: whether section pages offer the conference or group filter. Off until an administrator turns it on. An older
-- image ignores it, and its writes to group_settings leave it alone (the upsert lists its columns).
ALTER TABLE group_settings ADD COLUMN section_filter INTEGER NOT NULL DEFAULT 0;
