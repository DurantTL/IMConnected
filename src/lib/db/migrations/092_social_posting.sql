-- Posting straight to Facebook and Instagram (issue #284). Only src/lib/social-send.ts writes these.

-- The pictures a person's browser made for one posting, under DATA_DIR/social-out/<id>/ (never under media/ or uploads/,
-- so never backed up or public). They go after the posting, or within an hour when nothing was confirmed.
CREATE TABLE social_batches (
  id TEXT PRIMARY KEY,
  post_id INTEGER NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL,
  post_version INTEGER NOT NULL,
  fingerprint TEXT NOT NULL,
  size TEXT NOT NULL,
  pictures INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  used_at INTEGER
) STRICT;

-- One network's posting, confirmed by a person. state: waiting, sending, posted, failed, unknown, cancelled.
-- publishing = 1 from just before the one request that puts it online: a stop after that means "it may have been posted".
CREATE TABLE social_sends (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
  batch_id TEXT NOT NULL,
  network TEXT NOT NULL,
  state TEXT NOT NULL,
  at INTEGER NOT NULL,
  timed INTEGER NOT NULL DEFAULT 0,
  confirmed_by INTEGER NOT NULL,
  confirmed_at INTEGER NOT NULL,
  fingerprint TEXT NOT NULL,
  account_id TEXT NOT NULL,
  account_name TEXT NOT NULL,
  words TEXT NOT NULL,
  pictures INTEGER NOT NULL,
  claim TEXT,
  claimed_at INTEGER,
  publishing INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  done_at INTEGER,
  link TEXT NOT NULL DEFAULT '',
  code TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT ''
) STRICT;
-- The one rule that keeps a post from going out twice at once, whatever runs.
CREATE UNIQUE INDEX social_sends_open ON social_sends (post_id, network) WHERE state IN ('waiting', 'sending', 'unknown');
CREATE INDEX social_sends_post ON social_sends (post_id, id);
CREATE INDEX social_sends_due ON social_sends (state, at);

-- The long random address Instagram fetches a picture from, while one posting is under way. Only the hash is kept.
CREATE TABLE social_addresses (
  hash TEXT PRIMARY KEY,
  send_id INTEGER NOT NULL REFERENCES social_sends(id) ON DELETE CASCADE,
  picture INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;

INSERT INTO role_permissions (role_id, permission, scope) VALUES
  ('admin', 'social.post', 'all'),
  ('admin', 'social.connect', 'all'),
  ('editor', 'social.post', 'all');

-- As in 084 to 088: people whose custom role runs other people's accounts and held everything the Editor role holds must
-- go on being able to give that role. A role that only had social.edit never gets posting by this.
INSERT OR REPLACE INTO role_permissions (role_id, permission, scope)
SELECT m.role_id, 'social.post', 'all'
FROM role_permissions m JOIN roles r ON r.id = m.role_id AND r.builtin = 0
WHERE m.permission = 'people.manage' AND NOT EXISTS (
  SELECT 1 FROM role_permissions e
  WHERE e.role_id = 'editor' AND e.permission <> 'social.post'
    AND NOT EXISTS (SELECT 1 FROM role_permissions h WHERE h.role_id = m.role_id AND h.permission = e.permission AND h.scope IN ('all', e.scope)));
