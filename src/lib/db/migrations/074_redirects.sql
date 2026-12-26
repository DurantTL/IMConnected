-- Forward old addresses (issue #263). Additive: nothing existing changes, and with no rows no page or 404 changes.
-- A release before this one ignores all of it. Only src/lib/redirect-store.ts writes these tables.
CREATE TABLE redirects (
  id INTEGER PRIMARY KEY,
  -- What was typed, decoded once; a folder rule ends in /*.
  source TEXT NOT NULL CHECK (length(source) <= 502),
  -- What is compared: ASCII lower case, no trailing slash, without the /*. '' is never used.
  source_key TEXT NOT NULL CHECK (length(source_key) <= 500),
  folder INTEGER NOT NULL CHECK (folder IN (0, 1)),
  target TEXT NOT NULL CHECK (length(target) <= 2050),
  permanent INTEGER NOT NULL CHECK (permanent IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL,
  -- A coarse count and the last day it was used; nothing about who.
  hits INTEGER NOT NULL DEFAULT 0 CHECK (hits >= 0),
  last_day TEXT,
  UNIQUE (source_key, folder)
) STRICT;

-- Addresses that were not found. Kept only while switched on, and only the path.
CREATE TABLE redirect_missed (
  path_key TEXT PRIMARY KEY CHECK (length(path_key) <= 200),
  path TEXT NOT NULL CHECK (length(path) <= 200),
  hits INTEGER NOT NULL CHECK (hits > 0),
  first_day TEXT NOT NULL,
  last_day TEXT NOT NULL
) STRICT, WITHOUT ROWID;

-- No row means: missed addresses are not kept. `revision` moves with every change of the forwards, so an import preview
-- can tell that they changed; `version` is the switch's own.
CREATE TABLE redirect_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  missed_on INTEGER NOT NULL DEFAULT 0 CHECK (missed_on IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0)
) STRICT;

INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES ('admin', 'redirects.manage', 'all');
