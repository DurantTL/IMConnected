-- Studio designs (issue #273): a design is work beside one draft. Saving one never touches the draft (no version, review
-- state or revision changes). `data` is JSON checked by src/lib/design-data.ts, never HTML. A draft row that is deleted
-- takes its designs with it; publishing, rejecting and unpublishing keep them.
CREATE TABLE designs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  draft_id INTEGER NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  data TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX designs_draft ON designs (draft_id, id);
CREATE INDEX designs_updated ON designs (updated_at);

-- Saved layouts: no story words and no photo is ever stored in one.
CREATE TABLE design_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  data TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) STRICT;

INSERT INTO role_permissions (role_id, permission, scope) VALUES
  ('admin', 'design.use', 'all'),
  ('admin', 'design.manage', 'all'),
  ('editor', 'design.use', 'all'),
  ('editor', 'design.manage', 'all'),
  ('section', 'design.use', 'all'),
  ('contributor', 'design.use', 'all'),
  ('communicator', 'design.use', 'all');

-- As in 080 and 081: people whose custom role runs other people's accounts and held everything a built-in role holds must
-- go on being able to give that role. First everything a Contributor holds, then everything an Editor holds.
INSERT OR IGNORE INTO role_permissions (role_id, permission, scope)
SELECT m.role_id, 'design.use', 'all'
FROM role_permissions m JOIN roles r ON r.id = m.role_id AND r.builtin = 0
WHERE m.permission = 'people.manage' AND NOT EXISTS (
  SELECT 1 FROM role_permissions e
  WHERE e.role_id = 'contributor' AND e.permission <> 'design.use'
    AND NOT EXISTS (SELECT 1 FROM role_permissions h WHERE h.role_id = m.role_id AND h.permission = e.permission AND h.scope IN ('all', e.scope)));

INSERT OR IGNORE INTO role_permissions (role_id, permission, scope)
SELECT m.role_id, g.permission, 'all'
FROM role_permissions m JOIN roles r ON r.id = m.role_id AND r.builtin = 0
  JOIN role_permissions g ON g.role_id = 'editor' AND g.permission IN ('design.use', 'design.manage')
WHERE m.permission = 'people.manage' AND NOT EXISTS (
  SELECT 1 FROM role_permissions e
  WHERE e.role_id = 'editor' AND e.permission NOT IN ('design.use', 'design.manage')
    AND NOT EXISTS (SELECT 1 FROM role_permissions h WHERE h.role_id = m.role_id AND h.permission = e.permission AND h.scope IN ('all', e.scope)));
