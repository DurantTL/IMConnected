-- Issue #255: the organization's own details.
-- One version-checked row (no row = the fixed words and time zone of earlier releases; src/lib/organization.ts is the
-- only reader and writer) and the administrator's new permission. Additive: an earlier release ignores both
-- (docs/STORAGE.md "Rolling back").
CREATE TABLE organization_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  config TEXT NOT NULL CHECK (json_valid(config) AND json_type(config) = 'object' AND length(config) <= 16384),
  version INTEGER NOT NULL CHECK (version > 0),
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) STRICT;

INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES ('admin', 'organization.manage', 'all');
