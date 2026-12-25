-- My profile (issue #219): a login may be connected to one author profile, and one change per person can wait for an
-- Editor or administrator. All additive: no existing row changes, and an older image ignores both and keeps working.
--
-- The link is the only new thing on a profile. It is never public. Deleting the login (only an invite nobody accepted is
-- ever deleted) clears it; disabling one leaves it.
ALTER TABLE authors ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX authors_user ON authors(user_id) WHERE user_id IS NOT NULL;

-- The one change a person has waiting (or sent back). The live authors row is not touched until someone who manages
-- profiles approves it. author_id is NULL while no profile is connected yet (the name they gave is already in use, so an
-- editor has to say which it is). `base` is JSON of the values the person started from (name, title, bio, photoFile,
-- photoAlt): approval applies only what they changed from it, so it never undoes a change an editor made meanwhile.
-- `token` is new on every write: a reviewer's page and the person's page act only on exactly what they showed.
CREATE TABLE profile_changes (
  user_id      INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  author_id    INTEGER UNIQUE REFERENCES authors(id) ON DELETE CASCADE,
  new_profile  INTEGER NOT NULL DEFAULT 0 CHECK (new_profile IN (0, 1)), -- the person is asking for a profile they did not have
  name         TEXT NOT NULL,
  title        TEXT NOT NULL DEFAULT '',
  bio          TEXT NOT NULL DEFAULT '',
  photo_action TEXT NOT NULL DEFAULT 'keep' CHECK (photo_action IN ('keep', 'new', 'remove')),
  photo_file   TEXT NOT NULL DEFAULT '', -- only for 'new': <sha256>.<ext> in DATA_DIR/uploads/authors/waiting
  photo_alt    TEXT NOT NULL DEFAULT '',
  -- The waiting photo of a sent-back change was removed: by the editor, or by the cleanup 30 days after it was sent back.
  photo_dropped TEXT NOT NULL DEFAULT '' CHECK (photo_dropped IN ('', 'editor', 'expired')),
  dropped_alt  TEXT NOT NULL DEFAULT '', -- the removed photo's description
  base         TEXT NOT NULL,
  base_version INTEGER NOT NULL DEFAULT 0, -- the profile's updated_at they started from (0: no profile)
  state        TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'returned')),
  note         TEXT NOT NULL DEFAULT '', -- why it was sent back; plain text, at most 500 characters
  token        TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
) STRICT;
