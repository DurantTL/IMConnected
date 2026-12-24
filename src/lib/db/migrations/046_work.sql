-- Assignments, due dates and private notes (issue #180). All of it is work information, not content: nothing here moves
-- drafts.updated_at, the review version, the last changer or the revisions.
--
-- work_version is the compare-on-write counter for the assignee and due date, so two people changing them at once is
-- refused instead of silently overwritten. due_date is a YYYY-MM-DD America/Chicago day.
ALTER TABLE drafts ADD COLUMN assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE drafts ADD COLUMN assigned_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE drafts ADD COLUMN assigned_at INTEGER;
ALTER TABLE drafts ADD COLUMN due_date TEXT;
ALTER TABLE drafts ADD COLUMN work_version INTEGER NOT NULL DEFAULT 0;

CREATE TABLE draft_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  draft_id INTEGER NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX draft_notes_draft ON draft_notes (draft_id, id);
CREATE INDEX drafts_assignee ON drafts (assignee_id);
CREATE INDEX drafts_created_by ON drafts (created_by);
