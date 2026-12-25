-- Issue #196: the site's color theme and the optional section accents (one row, version-checked). No row means the
-- Current theme with no section accents. The theme has no CHECK on purpose: themes.ts validates it and reads an
-- unknown value as Current, so a later theme needs no table rebuild.
CREATE TABLE site_appearance (
  id INTEGER PRIMARY KEY CHECK(id=1),
  version INTEGER NOT NULL CHECK(version>0),
  theme TEXT NOT NULL,
  section_accents INTEGER NOT NULL DEFAULT 0 CHECK(section_accents IN (0,1)),
  updated_at INTEGER NOT NULL
) STRICT;
