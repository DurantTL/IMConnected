-- Roles as data (issue #244). users.role and users.access stay and are what an OLDER image reads; this release decides by
-- the role (role_id, or when it is NULL the built-in one that role and access name), its permissions and the person's
-- extras (src/lib/permissions.ts). Every existing account keeps exactly what it could do: role_id stays NULL and the four
-- built-in roles are seeded to the rights of the fixed levels. See docs/STORAGE.md "Rolling back".
CREATE TABLE roles (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  builtin    INTEGER NOT NULL DEFAULT 0 CHECK (builtin IN (0, 1)),
  version    INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX roles_name ON roles(lower(name));

-- Permission keys and scopes are those of src/lib/permission-catalogue.ts; anything else grants nothing.
CREATE TABLE role_permissions (
  role_id    TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission TEXT NOT NULL,
  scope      TEXT NOT NULL,
  PRIMARY KEY (role_id, permission)
) STRICT;

-- One person's permission given or removed on top of their role, until ends_at (NULL = until changed).
CREATE TABLE user_permissions (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission TEXT NOT NULL,
  effect     TEXT NOT NULL CHECK (effect IN ('grant', 'remove')),
  scope      TEXT NOT NULL DEFAULT 'all',
  ends_at    INTEGER,
  created_at INTEGER NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (user_id, permission)
) STRICT;

ALTER TABLE users ADD COLUMN role_id TEXT REFERENCES roles(id);
ALTER TABLE users ADD COLUMN role_stamp INTEGER NOT NULL DEFAULT 0;

-- Every write of role or access by this release also raises role_stamp. One that does not is from an older image (or a
-- script) that changed the person's level: that choice wins, so the stored role and the extra permissions given to them
-- are dropped (removed permissions stay).
CREATE TRIGGER users_level_changed_elsewhere AFTER UPDATE OF role, access ON users
WHEN (OLD.role IS NOT NEW.role OR OLD.access IS NOT NEW.access) AND OLD.role_stamp IS NEW.role_stamp
BEGIN
  UPDATE users SET role_id = NULL WHERE id = NEW.id;
  DELETE FROM user_permissions WHERE user_id = NEW.id AND effect = 'grant';
END;

INSERT INTO roles (id, name, builtin, created_at, updated_at) VALUES
  ('admin', 'Administrator', 1, 0, 0),
  ('editor', 'Editor', 1, 0, 0),
  ('section', 'Section editor', 1, 0, 0),
  ('contributor', 'Contributor', 1, 0, 0);

INSERT INTO role_permissions (role_id, permission, scope) VALUES
  ('admin', 'stories.write', 'all'),
  ('admin', 'stories.edit', 'all'),
  ('admin', 'stories.publish', 'all'),
  ('admin', 'stories.reject', 'all'),
  ('admin', 'stories.feature', 'all'),
  ('admin', 'correction.remove', 'all'),
  ('admin', 'notes.moderate', 'all'),
  ('admin', 'calendar.view', 'all'),
  ('admin', 'media.use', 'all'),
  ('admin', 'media.manage', 'all'),
  ('admin', 'author.manage', 'all'),
  ('admin', 'author.link', 'all'),
  ('admin', 'church.manage', 'all'),
  ('admin', 'church.link', 'all'),
  ('admin', 'topic.manage', 'all'),
  ('admin', 'stories.issue', 'all'),
  ('admin', 'issue.manage', 'all'),
  ('admin', 'page.manage', 'all'),
  ('admin', 'navigation.manage', 'all'),
  ('admin', 'sections.manage', 'all'),
  ('admin', 'homepage.manage', 'all'),
  ('admin', 'chrome.manage', 'all'),
  ('admin', 'appearance.manage', 'all'),
  ('admin', 'backups.manage', 'all'),
  ('admin', 'editors.view', 'all'),
  ('admin', 'people.manage', 'all'),
  ('admin', 'roles.manage', 'all'),
  ('admin', 'contact.view', 'all'),
  ('admin', 'activity.view', 'all'),
  ('admin', 'services.manage', 'all'),
  ('editor', 'stories.write', 'all'),
  ('editor', 'calendar.view', 'all'),
  ('editor', 'media.use', 'all'),
  ('editor', 'stories.edit', 'all'),
  ('editor', 'stories.publish', 'all'),
  ('editor', 'stories.reject', 'all'),
  ('editor', 'stories.issue', 'all'),
  ('editor', 'contact.view', 'all'),
  ('editor', 'stories.feature', 'all'),
  ('editor', 'media.manage', 'all'),
  ('editor', 'author.manage', 'all'),
  ('editor', 'church.manage', 'all'),
  ('editor', 'topic.manage', 'all'),
  ('editor', 'page.manage', 'all'),
  ('editor', 'editors.view', 'all'),
  ('section', 'stories.write', 'all'),
  ('section', 'calendar.view', 'all'),
  ('section', 'media.use', 'all'),
  ('section', 'stories.edit', 'sections'),
  ('section', 'stories.publish', 'sections'),
  ('section', 'stories.reject', 'sections'),
  ('section', 'stories.issue', 'sections'),
  ('section', 'contact.view', 'sections'),
  ('contributor', 'stories.write', 'all'),
  ('contributor', 'calendar.view', 'all'),
  ('contributor', 'media.use', 'all');
