-- Visitor numbers (issue #279). Daily totals only: nothing here is about one visit or one person. No address, browser,
-- cookie or time of day is ever stored. `day` is the organization's day (YYYY-MM-DD). Written by src/lib/audience.ts.
CREATE TABLE audience_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  -- How long totals are kept, in months.
  months INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) STRICT;

-- Page views of one page of this site.
CREATE TABLE audience_pages (
  day TEXT NOT NULL,
  path TEXT NOT NULL,
  views INTEGER NOT NULL,
  PRIMARY KEY (day, path)
) STRICT, WITHOUT ROWID;

-- Where people came from: a host name only. '' is direct or unknown, 'other' is everything past the daily limit.
CREATE TABLE audience_sources (
  day TEXT NOT NULL,
  host TEXT NOT NULL,
  views INTEGER NOT NULL,
  PRIMARY KEY (day, host)
) STRICT, WITHOUT ROWID;

-- Campaign tags on the address people arrived at (utm_source, utm_medium, utm_campaign).
CREATE TABLE audience_campaigns (
  day TEXT NOT NULL,
  source TEXT NOT NULL,
  medium TEXT NOT NULL,
  campaign TEXT NOT NULL,
  views INTEGER NOT NULL,
  PRIMARY KEY (day, source, medium, campaign)
) STRICT, WITHOUT ROWID;

INSERT INTO role_permissions (role_id, permission, scope) VALUES
  ('admin', 'audience.view', 'all'),
  ('admin', 'audience.manage', 'all'),
  ('editor', 'audience.view', 'all'),
  ('section', 'audience.view', 'sections'),
  ('communicator', 'audience.view', 'group');

-- As in 084: people whose custom role runs other people's accounts and held everything a built-in role holds must go on
-- being able to give that role. A Conference communicator's (their group), a Section editor's (their sections), then an
-- Editor's (all). A role has one scope for a permission, so one that held both of the first two is given 'all'.
INSERT OR IGNORE INTO role_permissions (role_id, permission, scope)
SELECT m.role_id, 'audience.view', 'group'
FROM role_permissions m JOIN roles r ON r.id = m.role_id AND r.builtin = 0
WHERE m.permission = 'people.manage' AND NOT EXISTS (
  SELECT 1 FROM role_permissions e
  WHERE e.role_id = 'communicator' AND e.permission <> 'audience.view'
    AND NOT EXISTS (SELECT 1 FROM role_permissions h WHERE h.role_id = m.role_id AND h.permission = e.permission AND h.scope IN ('all', e.scope)));

INSERT INTO role_permissions (role_id, permission, scope)
SELECT m.role_id, 'audience.view', 'sections'
FROM role_permissions m JOIN roles r ON r.id = m.role_id AND r.builtin = 0
WHERE m.permission = 'people.manage' AND NOT EXISTS (
  SELECT 1 FROM role_permissions e
  WHERE e.role_id = 'section' AND e.permission <> 'audience.view'
    AND NOT EXISTS (SELECT 1 FROM role_permissions h WHERE h.role_id = m.role_id AND h.permission = e.permission AND h.scope IN ('all', e.scope)))
ON CONFLICT (role_id, permission) DO UPDATE SET scope = 'all';

INSERT OR REPLACE INTO role_permissions (role_id, permission, scope)
SELECT m.role_id, 'audience.view', 'all'
FROM role_permissions m JOIN roles r ON r.id = m.role_id AND r.builtin = 0
WHERE m.permission = 'people.manage' AND NOT EXISTS (
  SELECT 1 FROM role_permissions e
  WHERE e.role_id = 'editor' AND e.permission <> 'audience.view'
    AND NOT EXISTS (SELECT 1 FROM role_permissions h WHERE h.role_id = m.role_id AND h.permission = e.permission AND h.scope IN ('all', e.scope)));
