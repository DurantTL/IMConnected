-- Issue #246: account and security controls.
-- One version-checked row for the settings (no row = the fixed behaviour of earlier releases; src/lib/security-settings.ts
-- is the only reader and writer), a pause date on accounts, and the administrator's new permission.
-- Additive: an earlier release ignores the table, the column and the unknown permission, so it also ignores a pause and
-- every setting (docs/STORAGE.md "Rolling back").
CREATE TABLE security_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  config TEXT NOT NULL CHECK (json_valid(config) AND json_type(config) = 'object' AND length(config) <= 16384),
  version INTEGER NOT NULL CHECK (version > 0),
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) STRICT;

-- The first moment (ms) a paused account may sign in again; NULL or a past time = not paused.
ALTER TABLE users ADD COLUMN paused_until INTEGER;

INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES ('admin', 'security.manage', 'all');

-- My account's recent sign-ins read one person's newest entries.
CREATE INDEX audit_log_user_at ON audit_log(user_id, at);
