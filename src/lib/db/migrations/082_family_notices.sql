-- Family notices (issue #270): obituaries, weddings, anniversaries, birthdays, new members and births. Their own tables,
-- never drafts or stories, so nothing that lists, feeds, searches, schedules or lets the AI agent write stories sees them.
-- AUTOINCREMENT: an id names a photo folder and a public photo address, so it is never used again. Kinds are checked by
-- the code (family-rules.ts), so a later kind needs no rebuild. An older release ignores all of these tables.
CREATE TABLE family_notices (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'approved', 'rejected', 'removed')),
  names       TEXT NOT NULL,
  -- Years married (anniversary) or age (birthday). NULL for the others. A living person's birth date is never stored.
  years       INTEGER,
  born_on     TEXT NOT NULL DEFAULT '', -- obituaries only
  date_on     TEXT NOT NULL DEFAULT '', -- date of death, wedding date or the day a member joined
  place       TEXT NOT NULL DEFAULT '',
  body        TEXT NOT NULL DEFAULT '',
  group_key   TEXT NOT NULL DEFAULT '',
  church      TEXT NOT NULL DEFAULT '',
  photo_file  TEXT NOT NULL DEFAULT '', -- <sha256>.<ext> in DATA_DIR/uploads/family/<id>/
  photo_alt   TEXT NOT NULL DEFAULT '',
  month       TEXT NOT NULL DEFAULT '', -- the print magazine issue (YYYY-MM); '' = website only
  source      TEXT NOT NULL CHECK (source IN ('form', 'office')),
  -- The people who added or changed the words since it was last approved (the publishing rules' second person).
  authors     TEXT NOT NULL DEFAULT '[]',
  version     INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  approved_at INTEGER,
  decided_at  INTEGER, -- when it was approved, rejected or taken down
  first_decided_at INTEGER, -- the first of those, kept when it goes back to waiting: the sender's details go by it
  decided_by  INTEGER REFERENCES users(id) ON DELETE SET NULL
) STRICT;
CREATE INDEX family_notices_public ON family_notices (status, approved_at DESC, id DESC);
CREATE INDEX family_notices_list ON family_notices (status, kind, id);
CREATE INDEX family_notices_month ON family_notices (month) WHERE month <> '';

-- Who sent it, kept apart from the notice and read only on the notice's own screen. Deleted after a set time.
CREATE TABLE family_notice_contacts (
  notice_id    INTEGER PRIMARY KEY REFERENCES family_notices(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  email        TEXT NOT NULL,
  phone        TEXT NOT NULL DEFAULT '',
  relation     TEXT NOT NULL DEFAULT '',
  permission   TEXT NOT NULL CHECK (permission IN ('family', 'guardian')),
  permitted_at INTEGER NOT NULL
) STRICT;

-- One version-checked row; no row means the defaults (family-rules.ts).
CREATE TABLE family_settings (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  version    INTEGER NOT NULL,
  config     TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) STRICT;

-- family.settings is for administrators only (they hold everything), so no role is given it.
INSERT INTO role_permissions (role_id, permission, scope) VALUES
  ('admin', 'family.manage', 'all'),
  ('admin', 'family.settings', 'all'),
  ('editor', 'family.manage', 'all');

-- As in 080: a custom role that runs other people's accounts and held everything the Editor role does must go on being able
-- to give that role, so it gets what the Editor role gained here. Rights the Editor role was given in 078 to 082 are left out
-- of the comparison (080 dealt with the first three; 081 adds 'translation.check').
INSERT OR IGNORE INTO role_permissions (role_id, permission, scope)
SELECT m.role_id, g.permission, g.scope
FROM role_permissions m JOIN roles r ON r.id = m.role_id AND r.builtin = 0
  JOIN role_permissions g ON g.role_id = 'editor' AND g.permission = 'family.manage'
WHERE m.permission = 'people.manage' AND NOT EXISTS (
  SELECT 1 FROM role_permissions e
  WHERE e.role_id = 'editor' AND e.permission NOT IN ('magazine.view', 'magazine.manage', 'sitecheck.view', 'family.manage', 'translation.check')
    AND NOT EXISTS (SELECT 1 FROM role_permissions h WHERE h.role_id = m.role_id AND h.permission = e.permission AND h.scope IN ('all', e.scope)));
