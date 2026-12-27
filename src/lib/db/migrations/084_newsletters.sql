-- Email newsletter editions (issue #275). An edition is work of its own: nothing here touches a story, a draft or a
-- newsletter issue. `data` is JSON checked by src/lib/newsletter-data.ts (settings and blocks), never HTML.
CREATE TABLE newsletter_editions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  preview TEXT NOT NULL DEFAULT '',
  group_key TEXT NOT NULL DEFAULT '',
  issue INTEGER,
  -- The date line in the email, as typed ("December 2026").
  date_label TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'open',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX newsletter_editions_updated ON newsletter_editions (updated_at);

-- The copies of pictures made for email, named by the hash of their content (files in DATA_DIR/media/newsletters).
CREATE TABLE newsletter_pictures (
  file TEXT PRIMARY KEY,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  -- 1: kept as it came, too large for email or turned by a camera note, until the builder makes a proper copy.
  raw INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
) STRICT;

-- Which editions mention which picture: a picture has a public address only while a row here names it.
-- `kept` = 1: the edition was done or exported with it, so it may be in an email already sent and stays whatever the edition
-- becomes. `story` is the slug its photo was copied from, or ''. `whole` is the uncut copy a cut one was made from (or the
-- file itself), so both are taken down together.
CREATE TABLE newsletter_edition_pictures (
  edition_id INTEGER NOT NULL REFERENCES newsletter_editions(id) ON DELETE CASCADE,
  file TEXT NOT NULL,
  story TEXT NOT NULL DEFAULT '',
  whole TEXT NOT NULL DEFAULT '',
  kept INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (edition_id, file, story)
) STRICT;
CREATE INDEX newsletter_edition_pictures_file ON newsletter_edition_pictures (file);
CREATE INDEX newsletter_edition_pictures_story ON newsletter_edition_pictures (story) WHERE story <> '';

INSERT INTO role_permissions (role_id, permission, scope) VALUES
  ('admin', 'newsletter.edit', 'all'),
  ('editor', 'newsletter.edit', 'all'),
  ('communicator', 'newsletter.edit', 'group');

-- As in 080 and 083: people whose custom role runs other people's accounts and held everything a built-in role holds must
-- go on being able to give that role. First a Conference communicator's (for their group), then an Editor's (for all).
INSERT OR IGNORE INTO role_permissions (role_id, permission, scope)
SELECT m.role_id, 'newsletter.edit', 'group'
FROM role_permissions m JOIN roles r ON r.id = m.role_id AND r.builtin = 0
WHERE m.permission = 'people.manage' AND NOT EXISTS (
  SELECT 1 FROM role_permissions e
  WHERE e.role_id = 'communicator' AND e.permission <> 'newsletter.edit'
    AND NOT EXISTS (SELECT 1 FROM role_permissions h WHERE h.role_id = m.role_id AND h.permission = e.permission AND h.scope IN ('all', e.scope)));

INSERT OR REPLACE INTO role_permissions (role_id, permission, scope)
SELECT m.role_id, 'newsletter.edit', 'all'
FROM role_permissions m JOIN roles r ON r.id = m.role_id AND r.builtin = 0
WHERE m.permission = 'people.manage' AND NOT EXISTS (
  SELECT 1 FROM role_permissions e
  WHERE e.role_id = 'editor' AND e.permission <> 'newsletter.edit'
    AND NOT EXISTS (SELECT 1 FROM role_permissions h WHERE h.role_id = m.role_id AND h.permission = e.permission AND h.scope IN ('all', e.scope)));
