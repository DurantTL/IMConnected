-- Issue #296: features on or off.
-- One version-checked row naming what is turned off (no row = everything on; src/lib/features.ts is the only reader).
-- Additive: an earlier release ignores it and shows everything again (docs/STORAGE.md "Rolling back"). The
-- administrator's new permission is seeded as the others are.
CREATE TABLE feature_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  config TEXT NOT NULL CHECK (json_valid(config) AND json_type(config) = 'object' AND length(config) <= 4096),
  version INTEGER NOT NULL CHECK (version > 0),
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) STRICT;

INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES ('admin', 'features.manage', 'all');
