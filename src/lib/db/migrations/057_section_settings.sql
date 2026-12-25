-- Issue #187: administrators edit section names, descriptions, order and categories. One version-checked row of JSON
-- (rules in src/lib/section-settings.ts). No row means the defaults in src/lib/site.ts. Stories and drafts are not
-- touched: they store section and category keys, which never change.
CREATE TABLE section_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
