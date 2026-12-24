-- Author profiles (issue #184). All additive: nothing is rebuilt and no existing row changes, so an older image keeps working.
--
-- A profile is not a login and holds no email. Nothing about it is public unless visible = 1 AND at least one live story is
-- linked to it with a byline that is one of its names. updated_at is the optimistic-lock version. slug is set when the
-- profile is made and does not follow the name; other_names is a JSON array of other names the person signs as.
CREATE TABLE authors (
  id          INTEGER PRIMARY KEY AUTOINCREMENT, -- never reused, so a stale reference can only dangle
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  other_names TEXT NOT NULL DEFAULT '[]',
  title       TEXT NOT NULL DEFAULT '',
  bio         TEXT NOT NULL DEFAULT '',
  photo_file  TEXT NOT NULL DEFAULT '', -- <sha256>.<ext> in DATA_DIR/uploads/authors; never under media/, so /media/* cannot serve it
  photo_alt   TEXT NOT NULL DEFAULT '',
  visible     INTEGER NOT NULL DEFAULT 0 CHECK (visible IN (0, 1)),
  created_by  INTEGER,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
) STRICT;

-- Every profile address ever used, so an address is never given to a second profile. `kind` is 'author' (issue #185 adds others).
CREATE TABLE profile_slugs (
  kind       TEXT NOT NULL,
  slug       TEXT NOT NULL,
  profile_id INTEGER NOT NULL,
  PRIMARY KEY (kind, slug)
) STRICT;

-- "Link existing stories": what one confirmed step linked, so it can be undone.
CREATE TABLE profile_link_batches (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL,
  profile_id INTEGER NOT NULL,
  created_by INTEGER,
  created_at INTEGER NOT NULL,
  undone_at  INTEGER
) STRICT;
CREATE TABLE profile_link_items (
  batch_id INTEGER NOT NULL REFERENCES profile_link_batches(id) ON DELETE CASCADE,
  slug     TEXT NOT NULL,
  rev      INTEGER NOT NULL, -- the story's rev just after linking; undo leaves a story that changed since
  PRIMARY KEY (batch_id, slug)
) STRICT;

-- The link itself: a profile id beside the typed author, which stays what readers see. No foreign key on purpose (a revision
-- or an older image may hold an id that is gone; it is then ignored). NULL on a draft = no choice made (the story keeps what
-- it has); 0 = a person chose "No profile". On a story NULL = not linked.
ALTER TABLE stories ADD COLUMN author_id INTEGER;
ALTER TABLE drafts ADD COLUMN author_id INTEGER;
CREATE INDEX stories_author ON stories(author_id) WHERE author_id IS NOT NULL;
CREATE INDEX drafts_author ON drafts(author_id) WHERE author_id IS NOT NULL;
