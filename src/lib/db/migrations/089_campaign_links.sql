-- Campaign links (issue #280): a name, a page of this site and the three campaign words of a plain link. No redirect
-- and nothing about visitors: arrivals are the daily totals of 087 with the same three words.
CREATE TABLE audience_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- For the people who use the dashboard. It may name a person: never logged or audited.
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  place TEXT NOT NULL,
  source TEXT NOT NULL,
  medium TEXT NOT NULL,
  campaign TEXT NOT NULL,
  -- The organization's day it was made: arrivals are counted from then on.
  since TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  archived_at INTEGER,
  -- A deleted link keeps only its three words, so no later link takes the arrivals of a code that is still printed.
  deleted_at INTEGER,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX audience_links_words ON audience_links (source, medium, campaign);

INSERT INTO role_permissions (role_id, permission, scope) VALUES
  ('admin', 'audience.links', 'all'),
  ('editor', 'audience.links', 'all'),
  ('section', 'audience.links', 'sections'),
  ('communicator', 'audience.links', 'group');

-- As in 087: people whose custom role runs other people's accounts and held everything a built-in role holds must go on
-- being able to give that role. A Conference communicator's (their group), a Section editor's (their sections), then an
-- Editor's (all). The narrower scope is enough only for a role that held some right at that scope; one that held those
-- rights for all could give it for any, so it gets 'all', as does one that would need both narrower scopes.
INSERT OR IGNORE INTO role_permissions (role_id, permission, scope)
SELECT m.role_id, 'audience.links', CASE WHEN EXISTS (
    SELECT 1 FROM role_permissions e JOIN role_permissions h ON h.role_id = m.role_id AND h.permission = e.permission AND h.scope = 'group'
    WHERE e.role_id = 'communicator' AND e.scope = 'group') THEN 'group' ELSE 'all' END
FROM role_permissions m JOIN roles r ON r.id = m.role_id AND r.builtin = 0
WHERE m.permission = 'people.manage' AND NOT EXISTS (
  SELECT 1 FROM role_permissions e
  WHERE e.role_id = 'communicator' AND e.permission <> 'audience.links'
    AND NOT EXISTS (SELECT 1 FROM role_permissions h WHERE h.role_id = m.role_id AND h.permission = e.permission AND h.scope IN ('all', e.scope)));

INSERT INTO role_permissions (role_id, permission, scope)
SELECT m.role_id, 'audience.links', CASE WHEN EXISTS (
    SELECT 1 FROM role_permissions e JOIN role_permissions h ON h.role_id = m.role_id AND h.permission = e.permission AND h.scope = 'sections'
    WHERE e.role_id = 'section' AND e.scope = 'sections') THEN 'sections' ELSE 'all' END
FROM role_permissions m JOIN roles r ON r.id = m.role_id AND r.builtin = 0
WHERE m.permission = 'people.manage' AND NOT EXISTS (
  SELECT 1 FROM role_permissions e
  WHERE e.role_id = 'section' AND e.permission <> 'audience.links'
    AND NOT EXISTS (SELECT 1 FROM role_permissions h WHERE h.role_id = m.role_id AND h.permission = e.permission AND h.scope IN ('all', e.scope)))
ON CONFLICT (role_id, permission) DO UPDATE SET scope = 'all';

INSERT OR REPLACE INTO role_permissions (role_id, permission, scope)
SELECT m.role_id, 'audience.links', 'all'
FROM role_permissions m JOIN roles r ON r.id = m.role_id AND r.builtin = 0
WHERE m.permission = 'people.manage' AND NOT EXISTS (
  SELECT 1 FROM role_permissions e
  WHERE e.role_id = 'editor' AND e.permission <> 'audience.links'
    AND NOT EXISTS (SELECT 1 FROM role_permissions h WHERE h.role_id = m.role_id AND h.permission = e.permission AND h.scope IN ('all', e.scope)));
