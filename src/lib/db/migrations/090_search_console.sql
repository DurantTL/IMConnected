-- Google Search Console (issue #281): the chosen property, and the last figures Google gave. The sign-in itself is kept
-- encrypted with the other service keys. Nothing here is about a reader: these are Google's daily totals. Written by
-- src/lib/search-console.ts.
CREATE TABLE searchconsole_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  property TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 0,
  -- Goes up whenever the sign-in or the property changes: kept figures belong to one.
  generation INTEGER NOT NULL DEFAULT 0,
  -- 1: Google ended the sign-in.
  ended INTEGER NOT NULL DEFAULT 0,
  wait_until INTEGER NOT NULL DEFAULT 0,
  -- What went wrong last: the kind for the code, the words for people.
  problem_kind TEXT NOT NULL DEFAULT '',
  problem TEXT NOT NULL DEFAULT '',
  asked_at INTEGER NOT NULL DEFAULT 0,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) STRICT;

-- One kept answer for each period, as JSON with a size limit (the store's).
CREATE TABLE searchconsole_reports (
  period TEXT PRIMARY KEY,
  generation INTEGER NOT NULL,
  data TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
) STRICT;

INSERT INTO role_permissions (role_id, permission, scope) VALUES
  ('admin', 'searchconsole.view', 'all'),
  ('admin', 'searchconsole.connect', 'all'),
  ('editor', 'searchconsole.view', 'all');

-- As at the end of 086 and 087: people whose custom role runs other people's accounts and held everything an Editor holds
-- must go on being able to give that role. searchconsole.connect is for administrators only and is never given.
INSERT OR REPLACE INTO role_permissions (role_id, permission, scope)
SELECT m.role_id, 'searchconsole.view', 'all'
FROM role_permissions m JOIN roles r ON r.id = m.role_id AND r.builtin = 0
WHERE m.permission = 'people.manage' AND NOT EXISTS (
  SELECT 1 FROM role_permissions e
  WHERE e.role_id = 'editor' AND e.permission <> 'searchconsole.view'
    AND NOT EXISTS (SELECT 1 FROM role_permissions h WHERE h.role_id = m.role_id AND h.permission = e.permission AND h.scope IN ('all', e.scope)));
