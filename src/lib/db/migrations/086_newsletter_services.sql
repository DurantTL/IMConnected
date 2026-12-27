-- Newsletter services (issue #276): which service, audience and sender an edition's draft is made with, and the one draft
-- record of each edition. Names are kept as the service gave them so they can be shown; no subscriber is ever stored.

-- group_key '' is the default, used by every edition whose group has no choice of its own. `account` is the service's own
-- id of the account the ids belong to (or a keyed hash of the key, for a service that gives none): the same number means
-- something else in another account. `again` = 1: the connection, or a name there, changed since, so someone must choose
-- again before a draft is made.
CREATE TABLE newsletter_targets (
  group_key TEXT PRIMARY KEY,
  service TEXT NOT NULL,
  audience_id TEXT NOT NULL,
  audience_name TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  account TEXT NOT NULL DEFAULT '',
  again INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) STRICT;

-- state: 'sending' (being made now), 'made', 'partial' (the service has it, a later step did not finish), 'unknown' (it
-- may or may not exist), 'closed' (no longer a draft there), 'left' (the service was disconnected or another account was
-- connected since: kept as history). `ref` is part of its name at the service. `attempt` counts the times it was asked
-- for, so a slow answer never writes over a newer attempt.
CREATE TABLE newsletter_drafts (
  edition_id INTEGER PRIMARY KEY REFERENCES newsletter_editions(id) ON DELETE CASCADE,
  service TEXT NOT NULL,
  remote_id TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  ref TEXT NOT NULL,
  account TEXT NOT NULL DEFAULT '',
  attempt INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL,
  edition_version INTEGER NOT NULL,
  audience_name TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  made_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  made_at INTEGER,
  updated_at INTEGER NOT NULL
) STRICT;

INSERT INTO role_permissions (role_id, permission, scope) VALUES
  ('admin', 'newsletter.connect', 'all'),
  ('admin', 'newsletter.draft', 'all'),
  ('editor', 'newsletter.draft', 'all'),
  ('communicator', 'newsletter.draft', 'group');

-- As in 080, 083 and 084: people whose custom role runs other people's accounts and held everything a built-in role holds
-- must go on being able to give that role. First a Conference communicator's (with the reach of its newsletter.edit), then an Editor's (for all).
-- newsletter.connect is for administrators only and is never given.
-- A role that holds a communicator's other rights everywhere, not for its own groups, needs these everywhere too: its people
-- may be in no group at all. 084 gave such a role newsletter.edit for its groups only, so that is put right first, unless
-- someone has changed the role since.
UPDATE role_permissions SET scope = 'all'
WHERE permission = 'newsletter.edit' AND scope = 'group'
  AND role_id IN (SELECT r.id FROM roles r JOIN role_permissions m ON m.role_id = r.id AND m.permission = 'people.manage'
    WHERE r.builtin = 0 AND r.updated_at < (SELECT applied_at FROM schema_migrations WHERE name = '084_newsletters.sql'))
  AND NOT EXISTS (
    SELECT 1 FROM role_permissions e
    WHERE e.role_id = 'communicator' AND e.permission NOT IN ('newsletter.edit', 'newsletter.draft')
      AND NOT EXISTS (SELECT 1 FROM role_permissions h WHERE h.role_id = role_permissions.role_id AND h.permission = e.permission AND h.scope = CASE e.scope WHEN 'group' THEN 'all' ELSE e.scope END));

INSERT OR IGNORE INTO role_permissions (role_id, permission, scope)
SELECT m.role_id, 'newsletter.draft', (SELECT CASE h.scope WHEN 'all' THEN 'all' ELSE 'group' END FROM role_permissions h WHERE h.role_id = m.role_id AND h.permission = 'newsletter.edit')
FROM role_permissions m JOIN roles r ON r.id = m.role_id AND r.builtin = 0
WHERE m.permission = 'people.manage' AND NOT EXISTS (
  SELECT 1 FROM role_permissions e
  WHERE e.role_id = 'communicator' AND e.permission <> 'newsletter.draft'
    AND NOT EXISTS (SELECT 1 FROM role_permissions h WHERE h.role_id = m.role_id AND h.permission = e.permission AND h.scope IN ('all', e.scope)));

INSERT OR REPLACE INTO role_permissions (role_id, permission, scope)
SELECT m.role_id, 'newsletter.draft', 'all'
FROM role_permissions m JOIN roles r ON r.id = m.role_id AND r.builtin = 0
WHERE m.permission = 'people.manage' AND NOT EXISTS (
  SELECT 1 FROM role_permissions e
  WHERE e.role_id = 'editor' AND e.permission <> 'newsletter.draft'
    AND NOT EXISTS (SELECT 1 FROM role_permissions h WHERE h.role_id = m.role_id AND h.permission = e.permission AND h.scope IN ('all', e.scope)));
