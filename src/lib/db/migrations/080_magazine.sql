-- The monthly print magazine (issue #269). Planning information about items, never content: nothing here touches a draft
-- or a story, so publishing, review, schedules and versions don't see it, and an older image ignores all of it.
-- An item is kept under its story's address once it has one, else under its draft (magazine.ts, the only writer).
CREATE TABLE magazine_items (
  id          INTEGER PRIMARY KEY,
  draft_id    INTEGER UNIQUE,
  slug        TEXT UNIQUE,
  month       TEXT NOT NULL,
  section_key TEXT NOT NULL DEFAULT '',
  position    INTEGER NOT NULL,
  CHECK ((draft_id IS NULL) <> (slug IS NULL))
) STRICT;
CREATE INDEX magazine_items_month ON magazine_items (month, section_key, position);

-- A month's theme and deadlines ('' = none). A month needs no row until something is said about it.
CREATE TABLE magazine_months (
  month    TEXT PRIMARY KEY,
  theme    TEXT NOT NULL DEFAULT '',
  text_due TEXT NOT NULL DEFAULT '',
  ads_due  TEXT NOT NULL DEFAULT ''
) STRICT;

-- The organization's own sections of the magazine. A key is fixed once made and never used again.
CREATE TABLE magazine_sections (
  key        TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  position   INTEGER NOT NULL,
  hidden     INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  removed_at INTEGER
) STRICT;

-- The version each of the two screens is checked against ('months', 'sections').
CREATE TABLE magazine_versions (
  part       TEXT PRIMARY KEY CHECK (part IN ('months', 'sections')),
  version    INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL
) STRICT;

INSERT INTO role_permissions (role_id, permission, scope) VALUES
  ('admin', 'magazine.view', 'all'),
  ('admin', 'magazine.manage', 'all'),
  ('editor', 'magazine.view', 'all'),
  ('editor', 'magazine.manage', 'all');
-- Section editors and Communicators see the magazine because they edit other people's items (permissions.ts).

-- Nobody can give or take away a role that holds more than they do. People whose custom role runs other people's accounts
-- and until now held everything the Editor role holds must go on being able to give it, so such a role gets what the
-- Editor role has gained here and in 078, as far as the Editor role holds it now. No other custom role gains anything.
INSERT OR IGNORE INTO role_permissions (role_id, permission, scope)
SELECT m.role_id, g.permission, g.scope
FROM role_permissions m JOIN roles r ON r.id = m.role_id AND r.builtin = 0
  JOIN role_permissions g ON g.role_id = 'editor' AND g.permission IN ('magazine.view', 'magazine.manage', 'sitecheck.view')
WHERE m.permission = 'people.manage' AND NOT EXISTS (
  SELECT 1 FROM role_permissions e
  WHERE e.role_id = 'editor' AND e.permission NOT IN ('magazine.view', 'magazine.manage', 'sitecheck.view')
    AND NOT EXISTS (SELECT 1 FROM role_permissions h WHERE h.role_id = m.role_id AND h.permission = e.permission AND h.scope IN ('all', e.scope)));
