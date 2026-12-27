-- Social posts (issue #277): picture sets and words made from a live story or a newsletter edition. Nothing here touches a
-- story, a draft or an edition, and the site posts nothing. `data` is JSON checked by src/lib/social-sets.ts (slides as
-- Studio designs, the words per network and the photos they use, by name). Photos are never copied.
CREATE TABLE social_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  group_key TEXT NOT NULL DEFAULT '',
  set_kind TEXT NOT NULL,
  data TEXT NOT NULL,
  -- When the person plans to post it, or NULL.
  plan_at INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX social_posts_updated ON social_posts (updated_at);
CREATE INDEX social_posts_plan ON social_posts (plan_at) WHERE plan_at IS NOT NULL;

-- "I posted it": a person's note that they posted by hand, per network. It can be undone.
CREATE TABLE social_marks (
  post_id INTEGER NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
  network TEXT NOT NULL,
  posted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  posted_at INTEGER NOT NULL,
  link TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (post_id, network)
) STRICT;

INSERT INTO role_permissions (role_id, permission, scope) VALUES
  ('admin', 'social.edit', 'all'),
  ('editor', 'social.edit', 'all'),
  ('communicator', 'social.edit', 'group');

-- As in 084 and 086: people whose custom role runs other people's accounts and held everything a built-in role holds must
-- go on being able to give that role. First a Conference communicator's (with the reach of its newsletter.edit), then an
-- Editor's (for all).
INSERT OR IGNORE INTO role_permissions (role_id, permission, scope)
SELECT m.role_id, 'social.edit', (SELECT CASE h.scope WHEN 'all' THEN 'all' ELSE 'group' END FROM role_permissions h WHERE h.role_id = m.role_id AND h.permission = 'newsletter.edit')
FROM role_permissions m JOIN roles r ON r.id = m.role_id AND r.builtin = 0
WHERE m.permission = 'people.manage' AND NOT EXISTS (
  SELECT 1 FROM role_permissions e
  WHERE e.role_id = 'communicator' AND e.permission <> 'social.edit'
    AND NOT EXISTS (SELECT 1 FROM role_permissions h WHERE h.role_id = m.role_id AND h.permission = e.permission AND h.scope IN ('all', e.scope)));

INSERT OR REPLACE INTO role_permissions (role_id, permission, scope)
SELECT m.role_id, 'social.edit', 'all'
FROM role_permissions m JOIN roles r ON r.id = m.role_id AND r.builtin = 0
WHERE m.permission = 'people.manage' AND NOT EXISTS (
  SELECT 1 FROM role_permissions e
  WHERE e.role_id = 'editor' AND e.permission <> 'social.edit'
    AND NOT EXISTS (SELECT 1 FROM role_permissions h WHERE h.role_id = m.role_id AND h.permission = e.permission AND h.scope IN ('all', e.scope)));
