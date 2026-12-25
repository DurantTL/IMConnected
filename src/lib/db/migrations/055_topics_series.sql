-- Topics and story series (issue #190). All additive: nothing is rebuilt and no existing row changes, so an older image keeps
-- working and keeps these values (no write of its own names them). Nothing is seeded: both lists start empty.
--
-- A topic or series is public only when hidden = 0 AND a live story uses it. slug is set once, remembered in profile_slugs
-- (kind 'topic' or 'series', migration 050) and never given out again. name_key is the name without case, spacing or
-- Unicode-form differences, so those are not two entries. updated_at is the optimistic-lock version.
CREATE TABLE topics (
  id          INTEGER PRIMARY KEY AUTOINCREMENT, -- never reused, so a stale reference can only dangle
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  name_key    TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  hidden      INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  created_by  INTEGER,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
) STRICT;

CREATE TABLE series (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  name_key    TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  hidden      INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  created_by  INTEGER,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
) STRICT;

-- A merged topic. An id that was merged away (in an open editor tab, a saved version or a publish already under way) means
-- into_id. Kept flat: into_id is always a topic that exists, never another merged one, so there are no chains or loops.
CREATE TABLE topic_merges (
  from_id INTEGER PRIMARY KEY,
  into_id INTEGER NOT NULL
) STRICT;

-- On a story: topics is a JSON array of up to five topic ids; series_id with series_part (1 to 99), or both NULL.
ALTER TABLE stories ADD COLUMN topics TEXT NOT NULL DEFAULT '[]';
ALTER TABLE stories ADD COLUMN series_id INTEGER;
ALTER TABLE stories ADD COLUMN series_part INTEGER CHECK (series_part BETWEEN 1 AND 99);
-- On a draft NULL = no choice (a publish keeps what the story has). topics '[]' and series_id 0 = a person chose none.
ALTER TABLE drafts ADD COLUMN topics TEXT;
ALTER TABLE drafts ADD COLUMN series_id INTEGER;
ALTER TABLE drafts ADD COLUMN series_part INTEGER CHECK (series_part BETWEEN 1 AND 99);
CREATE INDEX stories_series ON stories(series_id) WHERE series_id IS NOT NULL;
