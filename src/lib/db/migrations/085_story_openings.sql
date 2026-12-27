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
-- A deleted or replaced photo must not live on in a small copy: the copies of that draft that show it go at once.
CREATE TRIGGER design_thumbs_photo_deleted AFTER DELETE ON draft_photos BEGIN
  DELETE FROM design_thumbs WHERE instr(photo_keys, '"' || OLD.media_key || '"') > 0 AND design_id IN (SELECT id FROM designs WHERE draft_id = OLD.draft_id);
END;
CREATE TRIGGER design_thumbs_photo_replaced AFTER UPDATE OF media_key ON draft_photos WHEN NEW.media_key IS NOT OLD.media_key BEGIN
  DELETE FROM design_thumbs WHERE instr(photo_keys, '"' || OLD.media_key || '"') > 0 AND design_id IN (SELECT id FROM designs WHERE draft_id = OLD.draft_id);
END;
