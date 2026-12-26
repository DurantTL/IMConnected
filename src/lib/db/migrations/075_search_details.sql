-- Issue #264: search and sharing details, and the site-wide choice about AI crawlers.
-- Stories hold '' for "use the headline and summary". A draft holds NULL until a person saves a value there, which reads
-- as "what the story has" (as the profile links do), so nothing needs copying when a story is reopened. Focus words are
-- private to the team: no page or feed reads them. Additive: an earlier release ignores all of it (docs/STORAGE.md
-- "Rolling back"). Adding a column changes no row, so stories.rev is not touched.
ALTER TABLE stories ADD COLUMN search_title TEXT NOT NULL DEFAULT '';
ALTER TABLE stories ADD COLUMN search_description TEXT NOT NULL DEFAULT '';
ALTER TABLE stories ADD COLUMN focus_words TEXT NOT NULL DEFAULT '';
ALTER TABLE drafts ADD COLUMN search_title TEXT;
ALTER TABLE drafts ADD COLUMN search_description TEXT;
ALTER TABLE drafts ADD COLUMN focus_words TEXT;

-- One version-checked row (no row = both allowed, which is what the site did before it had a robots.txt).
CREATE TABLE google_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  config TEXT NOT NULL CHECK (json_valid(config) AND json_type(config) = 'object' AND length(config) <= 65536),
  version INTEGER NOT NULL CHECK (version > 0),
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) STRICT;

INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES ('admin', 'google.manage', 'all');
