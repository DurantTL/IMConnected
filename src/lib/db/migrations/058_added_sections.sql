-- Issue #188, part 2: administrators add and retire sections. All additive.
--
-- stories.additional_sections and drafts.additional_sections keep holding only the four original sections; added ones go
-- in the new extra_sections columns. A release from before unknown keys were tolerated answers 503 for the whole public
-- site when additional_sections holds a key it does not know, and it never reads these columns.
ALTER TABLE stories ADD COLUMN extra_sections TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(extra_sections) AND json_type(extra_sections) = 'array' AND length(extra_sections) <= 1024);
-- NULL means "not said" (a draft made by a release that does not know the column): the linked story's own list stands.
-- It never means "none"; this release writes '[]' for that.
ALTER TABLE drafts ADD COLUMN extra_sections TEXT
  CHECK (extra_sections IS NULL OR (json_valid(extra_sections) AND json_type(extra_sections) = 'array' AND length(extra_sections) <= 1024));

-- The definitions of added sections, apart from section_settings, so that a save on an older release cannot delete them.
-- Every key ever used stays here, so none is ever used twice.
CREATE TABLE added_sections (
  key TEXT PRIMARY KEY,
  data TEXT NOT NULL,          -- label, short, blurb, submittable, areaRequired, areas
  position INTEGER NOT NULL,   -- place in the whole list of sections
  created_at INTEGER NOT NULL,
  retired_at INTEGER,          -- set once, never cleared
  replaced_by TEXT,            -- always a section that is in use (a later retirement moves it on)
  area_map TEXT                -- old category key ('' for none) -> category of replaced_by
) STRICT;

-- An older release that publishes a new story from a draft does not copy the draft's added sections; this does.
CREATE TRIGGER stories_extra_from_draft AFTER INSERT ON stories
WHEN NEW.draft_id IS NOT NULL AND NEW.extra_sections = '[]'
BEGIN
  UPDATE stories SET extra_sections = COALESCE((SELECT d.extra_sections FROM drafts d WHERE d.id = NEW.draft_id), '[]'), rev = rev + 1
   WHERE id = NEW.id AND EXISTS (SELECT 1 FROM drafts d WHERE d.id = NEW.draft_id AND d.extra_sections IS NOT NULL AND d.extra_sections <> '[]');
END;
