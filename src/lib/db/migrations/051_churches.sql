-- Church and school pages (issue #185). All additive: nothing is rebuilt and no existing row changes, so an older image keeps
-- working. No church is seeded: the list starts empty and editors type every detail.
--
-- Nothing about an entry is public unless visible = 1 AND at least one live story is linked to it with a typed `church` that
-- is one of its names. updated_at is the optimistic-lock version. other_names is a JSON array. `type` has no CHECK, so a later
-- type needs no table rebuild. Addresses are remembered in profile_slugs (kind 'church') and "link existing stories" uses
-- profile_link_batches / profile_link_items (kind 'church'), both from migration 050.
CREATE TABLE churches (
  id          INTEGER PRIMARY KEY AUTOINCREMENT, -- never reused, so a stale reference can only dangle
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  other_names TEXT NOT NULL DEFAULT '[]',
  type        TEXT NOT NULL DEFAULT 'church',
  city        TEXT NOT NULL DEFAULT '',
  state       TEXT NOT NULL DEFAULT '', -- two-letter US code, or ''
  website     TEXT NOT NULL DEFAULT '', -- https only
  visible     INTEGER NOT NULL DEFAULT 0 CHECK (visible IN (0, 1)),
  created_by  INTEGER,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
) STRICT;

-- The link itself: an entry id beside the typed church, which stays what readers see. No foreign key on purpose (a revision or
-- an older image may hold an id that is gone; it is then ignored). NULL on a draft = no choice made (the story keeps what it
-- has); 0 = a person chose "No church page". On a story NULL = not linked.
ALTER TABLE stories ADD COLUMN church_id INTEGER;
ALTER TABLE drafts ADD COLUMN church_id INTEGER;
CREATE INDEX stories_church ON stories(church_id) WHERE church_id IS NOT NULL;
CREATE INDEX drafts_church ON drafts(church_id) WHERE church_id IS NOT NULL;
