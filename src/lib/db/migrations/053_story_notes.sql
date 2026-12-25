-- Public "Updated" and "Correction" notes on a story (issue #191). Additive: nothing existing changes, so every story
-- starts with no note. public_updated_on is the America/Chicago day of the latest publish that carried a public note
-- (NULL = none). Corrections are one row each. Only publishing a change from the dashboard writes either
-- (src/lib/story-publish.ts), and only an administrator deletes a correction. An older image ignores both and keeps them,
-- because no write of its own names them.
ALTER TABLE stories ADD COLUMN public_updated_on TEXT;

CREATE TABLE story_corrections (
  -- AUTOINCREMENT: the id of a removed correction is never used again (the audit log refers to it).
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  -- The America/Chicago day of the publish, YYYY-MM-DD.
  date TEXT NOT NULL,
  -- Plain text; escaped on output, never HTML or Markdown.
  text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 500),
  created_at INTEGER NOT NULL,
  created_by INTEGER
);
CREATE INDEX story_corrections_story ON story_corrections(story_id, id);
