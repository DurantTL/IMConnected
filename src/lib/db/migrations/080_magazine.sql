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
