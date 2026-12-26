-- Designs on the website (issue #274). All additive; the release before ignores every column and table here.
-- drafts.opening_design: which design opens the story page. NULL = not said (the story keeps what it has), 0 = none.
ALTER TABLE drafts ADD COLUMN opening_design INTEGER;
-- stories.opening: the published snapshot (JSON, src/lib/opening.ts), or NULL for the ordinary opening.
ALTER TABLE stories ADD COLUMN opening TEXT;
-- A small picture of a design for the dashboard's lists, made in the browser. It goes with its design.
CREATE TABLE design_thumbs (
  design_id INTEGER PRIMARY KEY REFERENCES designs(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  photo_keys TEXT NOT NULL,
  type TEXT NOT NULL,
  bytes BLOB NOT NULL
) STRICT;
