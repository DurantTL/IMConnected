-- Media library (issue #183). All additive: nothing is rebuilt and no existing row changes, so an older image keeps working.
--
-- library_photos holds one row per picture (by the SHA-256 of its bytes) that is either uploaded straight to the library
-- (uploaded = 1; the file is DATA_DIR/uploads/library/<sha256>.<ext>, never under media/, so /media/* cannot serve it) or
-- only has library details an editor typed for a photo that stories use (uploaded = 0, no file of its own). updated_at is the
-- optimistic-lock version of the details. hidden = 1 is "Stop offering this photo": only Editors and administrators see it,
-- and it cannot be added again. curated = 1 means the words were saved in the library and are used even while a story shows
-- the photo; otherwise a live story's words are shown and these are kept for when no story does. Words are only ever what a
-- person typed in the library, never copied from a story on their own.
CREATE TABLE library_photos (
  sha256      TEXT PRIMARY KEY CHECK (length(sha256) = 64),
  uploaded    INTEGER NOT NULL DEFAULT 0 CHECK (uploaded IN (0, 1)),
  ext         TEXT NOT NULL DEFAULT '',
  bytes       INTEGER NOT NULL DEFAULT 0,
  alt         TEXT NOT NULL DEFAULT '',
  credit      TEXT NOT NULL DEFAULT '',
  caption     TEXT NOT NULL DEFAULT '',
  curated     INTEGER NOT NULL DEFAULT 0 CHECK (curated IN (0, 1)),
  hidden      INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  uploaded_by INTEGER, -- users.id; a plain column so rebuilding users never touches this table
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
) STRICT;
CREATE INDEX library_photos_uploaded ON library_photos(uploaded_by, created_at) WHERE uploaded = 1;
CREATE INDEX library_photos_hidden ON library_photos(sha256) WHERE hidden = 1;

-- A draft photo copied from the library remembers which picture it was, so the library upload is not deleted while a draft
-- still holds a copy. NULL for every other draft photo (and after "Replace photo").
ALTER TABLE draft_photos ADD COLUMN library_sha TEXT;
CREATE INDEX draft_photos_library ON draft_photos(library_sha) WHERE library_sha IS NOT NULL;

-- The library groups story photos by content.
CREATE INDEX story_photos_sha ON story_photos(sha256) WHERE sha256 IS NOT NULL;
