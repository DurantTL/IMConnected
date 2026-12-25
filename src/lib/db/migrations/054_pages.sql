-- Simple pages (issue #189): About, Contact and similar, at /pages/<slug>/. All additive: nothing existing is rebuilt or
-- changed, so an older image keeps working and simply ignores these tables (the addresses answer 404 there).
--
-- A page is deliberately NOT a draft or a story: no list, feed, count, search filter, Studio, agent or scheduler reads these
-- tables. `content` is the working copy and `live_content` the public copy (both JSON); only a person's publish copies one
-- into the other. `updated_at` is the optimistic-lock version.
CREATE TABLE pages (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT, -- never reused: it names the photo folder
  slug               TEXT NOT NULL UNIQUE,              -- the working copy's address
  content            TEXT NOT NULL,
  live               INTEGER NOT NULL DEFAULT 0 CHECK (live IN (0, 1)),
  live_slug          TEXT UNIQUE,                       -- the last published address (kept when unpublished)
  live_content       TEXT,                              -- the last published copy (kept when unpublished)
  published_at       INTEGER,
  first_published_at INTEGER,                           -- set once; a page that has one is never deleted
  next_photo_id      INTEGER NOT NULL DEFAULT 1,
  created_by         INTEGER,
  created_at         INTEGER NOT NULL,
  updated_by         INTEGER,
  updated_at         INTEGER NOT NULL
) STRICT;

-- Every address a page has been public at. An old one redirects to the page's current live address and is never given to
-- another page.
CREATE TABLE page_slugs (
  slug    TEXT PRIMARY KEY,
  page_id INTEGER NOT NULL REFERENCES pages(id)
) STRICT;

-- The previous working copies (the latest 20 are kept). The address is not part of a version.
CREATE TABLE page_versions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  page_id    INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  content    TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  user_id    INTEGER
) STRICT;
CREATE INDEX page_versions_page ON page_versions(page_id, id);
