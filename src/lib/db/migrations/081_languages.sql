-- Stories in more than one language (issue #271). Additive: an older image ignores all of it, and its writes leave these
-- columns alone (every writer there lists its columns). See docs/STORAGE.md "Rolling back".
-- The site's main language and the other languages offered. No row means English and nothing else.
CREATE TABLE language_settings (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  version    INTEGER NOT NULL,
  main       TEXT NOT NULL,
  offered    TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL
) STRICT;

-- '' on a story = the main language; on a draft NULL = as the story.
ALTER TABLE stories ADD COLUMN language TEXT NOT NULL DEFAULT '';
ALTER TABLE drafts ADD COLUMN language TEXT;
-- Which versions belong together. '' on a story = its own set ('s:<id>'), so linking a translation to a live story writes
-- nothing to that story; on a draft NULL = as the story.
ALTER TABLE stories ADD COLUMN translation_set TEXT NOT NULL DEFAULT '';
ALTER TABLE drafts ADD COLUMN translation_set TEXT;
CREATE INDEX stories_translation_set ON stories (translation_set) WHERE translation_set <> '';

-- A machine draft cannot be published until a person has checked the version it is at (translation_checked_version
-- equals updated_at; any write that does not carry it on ends the check).
ALTER TABLE drafts ADD COLUMN machine_translated INTEGER NOT NULL DEFAULT 0;
ALTER TABLE drafts ADD COLUMN translation_checked_by INTEGER;
ALTER TABLE drafts ADD COLUMN translation_checked_at INTEGER;
ALTER TABLE drafts ADD COLUMN translation_checked_version INTEGER;

-- Also holds for an older image, which knows nothing of the rule: it cannot publish such a draft.
CREATE TRIGGER drafts_machine_unchecked BEFORE UPDATE OF status ON drafts
  WHEN NEW.status = 'published' AND OLD.status <> 'published' AND OLD.machine_translated = 1
    AND OLD.translation_checked_version IS NOT OLD.updated_at
  BEGIN SELECT RAISE(ABORT, 'translation_unchecked'); END;

INSERT INTO role_permissions (role_id, permission, scope) VALUES
  ('admin', 'language.manage', 'all'),
  ('admin', 'translation.check', 'all'),
  ('editor', 'translation.check', 'all');

-- As in 080: people whose custom role runs other people's accounts and held everything the Editor role holds must go on
-- being able to give that role.
INSERT OR IGNORE INTO role_permissions (role_id, permission, scope)
SELECT m.role_id, 'translation.check', 'all'
FROM role_permissions m JOIN roles r ON r.id = m.role_id AND r.builtin = 0
WHERE m.permission = 'people.manage' AND NOT EXISTS (
  SELECT 1 FROM role_permissions e
  WHERE e.role_id = 'editor' AND e.permission <> 'translation.check'
    AND NOT EXISTS (SELECT 1 FROM role_permissions h WHERE h.role_id = m.role_id AND h.permission = e.permission AND h.scope IN ('all', e.scope)));
