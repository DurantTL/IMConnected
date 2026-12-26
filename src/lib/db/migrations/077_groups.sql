-- Conferences or other groups that share one site (issue #267). Additive: an older image ignores all of it, and its writes
-- leave group_key alone (every writer there lists its columns). See docs/STORAGE.md "Rolling back".
-- The word for a group and the version every change of the list is checked against. No row means "Conference".
CREATE TABLE group_settings (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  version    INTEGER NOT NULL,
  word       TEXT NOT NULL,
  plural     TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL
) STRICT;

-- A key is fixed once made and never used again: a removed group keeps its row.
CREATE TABLE site_groups (
  key        TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  short_name TEXT NOT NULL DEFAULT '',
  position   INTEGER NOT NULL,
  retired_at INTEGER,
  removed_at INTEGER
) STRICT;

CREATE TABLE user_groups (
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  group_key TEXT NOT NULL,
  PRIMARY KEY (user_id, group_key)
);

-- On a draft NULL means no choice (the linked story's group stands) and '' means none.
ALTER TABLE drafts ADD COLUMN group_key TEXT;
ALTER TABLE stories ADD COLUMN group_key TEXT NOT NULL DEFAULT '';

-- A custom role may already have the name; the built-in one then gets a longer one.
INSERT INTO roles (id, name, builtin, created_at, updated_at)
  SELECT 'communicator', CASE WHEN EXISTS (SELECT 1 FROM roles WHERE lower(name) = 'conference communicator') THEN 'Conference communicator (built in)' ELSE 'Conference communicator' END, 1, 0, 0;

INSERT INTO role_permissions (role_id, permission, scope) VALUES
  ('admin', 'groups.manage', 'all'),
  ('communicator', 'stories.write', 'all'),
  ('communicator', 'calendar.view', 'all'),
  ('communicator', 'media.use', 'all'),
  ('communicator', 'stories.edit', 'group'),
  ('communicator', 'stories.publish', 'group'),
  ('communicator', 'stories.reject', 'group'),
  ('communicator', 'stories.issue', 'group'),
  ('communicator', 'contact.view', 'group');
