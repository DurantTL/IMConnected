-- Issue #262: reader search that forgives mistakes.
-- One version-checked row of search settings (no row = the defaults; src/lib/search-words.ts is the only place for the
-- rules, search-store.ts the only reader and writer) and the searches that found nothing: cleaned words, a count and
-- two days, nothing about who searched. Additive: an earlier release ignores both (docs/STORAGE.md "Rolling back").
CREATE TABLE search_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  config TEXT NOT NULL CHECK (json_valid(config) AND json_type(config) = 'object' AND length(config) <= 262144),
  version INTEGER NOT NULL CHECK (version > 0),
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE search_misses (
  query TEXT PRIMARY KEY CHECK (length(query) BETWEEN 1 AND 60),
  count INTEGER NOT NULL CHECK (count > 0),
  first_day TEXT NOT NULL,
  last_day TEXT NOT NULL
) STRICT;

INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES ('admin', 'search.manage', 'all');
