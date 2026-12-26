-- Issue #249: what the organization and each person chose about emails, and the notices waiting for a daily summary or
-- the end of quiet hours. All additive: a release without these tables ignores them and sends as before.
INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES ('admin', 'notices.manage', 'all');

-- One version-checked row: which kinds send, which roles may get each, and the opening and closing words.
CREATE TABLE notice_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  config TEXT NOT NULL CHECK (json_valid(config) AND json_type(config) = 'object' AND length(config) <= 65536),
  version INTEGER NOT NULL CHECK (version > 0),
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) STRICT;

-- One person's timing choices. On and off stay in users.notify_*, which an older release reads.
CREATE TABLE notice_prefs (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  daily TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(daily) AND length(daily) <= 400),
  quiet_start INTEGER CHECK (quiet_start BETWEEN 0 AND 1439),
  quiet_end INTEGER CHECK (quiet_end BETWEEN 0 AND 1439),
  -- The sections they want new-submission and review emails about ("only my sections"); [] = every one.
  sections TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(sections) AND length(sections) <= 800),
  summary_day TEXT,
  version INTEGER NOT NULL DEFAULT 1
) STRICT;

-- Ids only: never a title, name, address or text. claimed_at is set by the one process that is sending a row; a row
-- left claimed (the server stopped mid-send) is never sent again and is deleted with age.
CREATE TABLE notice_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (length(kind) <= 20),
  draft_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  claimed_at INTEGER
) STRICT;
CREATE UNIQUE INDEX notice_queue_waiting ON notice_queue (user_id, kind, draft_id) WHERE claimed_at IS NULL;
