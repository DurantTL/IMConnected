-- Publishing rules (issue #304). Additive: nothing existing changes. No row means every rule is off; turning a rule on or off
-- never touches a draft or a story. A release before this one ignores all of it.
CREATE TABLE publishing_rules (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  config TEXT NOT NULL CHECK (json_valid(config) AND json_type(config) = 'object' AND length(config) <= 4096),
  version INTEGER NOT NULL CHECK (version > 0),
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) STRICT;

INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES ('admin', 'publishing.manage', 'all');

-- "A second person must approve" needs two facts nothing kept: who changed a draft's content since it last went live (or was
-- created), and who approved it. Revisions can't answer: only 20 are kept. Both are kept whether the rule is on or not, so
-- turning it on judges drafts already under way. The rule itself is in src/lib/publishing.ts.
-- user_id has no foreign key on purpose: deleting an account must not make its changes look like nobody's.
CREATE TABLE draft_authors (
  draft_id INTEGER NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL,
  PRIMARY KEY (draft_id, user_id)
) STRICT, WITHOUT ROWID;
CREATE TABLE draft_approvals (
  draft_id INTEGER NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL,
  PRIMARY KEY (draft_id, user_id)
) STRICT, WITHOUT ROWID;

-- Every recorded change of content writes a revision (an older release's too), so this is where authors are noted, and where
-- approvals of the earlier words end.
CREATE TRIGGER publishing_content_changed AFTER INSERT ON draft_revisions BEGIN
  INSERT OR IGNORE INTO draft_authors (draft_id, user_id) SELECT NEW.draft_id, NEW.user_id WHERE NEW.user_id IS NOT NULL;
  DELETE FROM draft_approvals WHERE draft_id = NEW.draft_id;
END;
-- A draft a person starts is theirs from the first word. A copy of a live story opened for changes is not.
CREATE TRIGGER publishing_draft_started AFTER INSERT ON drafts WHEN NEW.source = 'editor' AND NEW.created_by IS NOT NULL AND NEW.slug IS NULL BEGIN
  INSERT OR IGNORE INTO draft_authors (draft_id, user_id) VALUES (NEW.id, NEW.created_by);
END;
-- Publishing puts it on the site: the count starts again. (Studio publishing over an open draft leaves its status, and it.)
CREATE TRIGGER publishing_went_live AFTER UPDATE OF published_at ON drafts WHEN NEW.status = 'published' AND NEW.published_at IS NOT OLD.published_at BEGIN
  DELETE FROM draft_authors WHERE draft_id = NEW.id;
  DELETE FROM draft_approvals WHERE draft_id = NEW.id;
END;

-- Drafts already open: who started them, and whoever their kept revisions name since they were last on the site.
INSERT OR IGNORE INTO draft_authors (draft_id, user_id)
  SELECT id, created_by FROM drafts WHERE status IN ('new', 'in_review') AND source = 'editor' AND created_by IS NOT NULL AND slug IS NULL;
INSERT OR IGNORE INTO draft_authors (draft_id, user_id)
  SELECT r.draft_id, r.user_id FROM draft_revisions r JOIN drafts d ON d.id = r.draft_id
  WHERE d.status IN ('new', 'in_review') AND r.user_id IS NOT NULL AND r.created_at >= COALESCE(d.published_at, 0);
