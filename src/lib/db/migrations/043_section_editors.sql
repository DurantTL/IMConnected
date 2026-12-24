-- Section editors (issue #178). users.access gains the value 'section' (no constraint to change; see migration 042) and
-- their sections live in a new table, so `users` is not rebuilt. Keys are section keys from src/lib/site.ts, checked when
-- saved; reading maps retired keys and ignores unknown ones. A section editor with no valid row has Contributor rights.
CREATE TABLE user_sections (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  section TEXT NOT NULL,
  PRIMARY KEY (user_id, section)
);
