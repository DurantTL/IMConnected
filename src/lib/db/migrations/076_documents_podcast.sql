-- Documents and the podcast feed (issue #310). Additive only, in columns of their own: releases before this one neither
-- read nor write them, so a document or an episode's numbers survive running an older release for a while.
-- `document` is JSON {file, bytes}: the PDF in DATA_DIR/uploads/documents (content_type 'document' shows it).
-- `episode` is JSON {season, number, seconds}: a podcast item's own numbers.
ALTER TABLE drafts ADD COLUMN document TEXT;
ALTER TABLE drafts ADD COLUMN episode TEXT;
ALTER TABLE stories ADD COLUMN document TEXT;
ALTER TABLE stories ADD COLUMN episode TEXT;

-- A row is what allows a draft to use an uploaded PDF, and is what the daily and total limits count.
CREATE TABLE draft_documents (
  draft_id INTEGER NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  file TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (draft_id, file)
);
CREATE INDEX draft_documents_user ON draft_documents(user_id, created_at);

-- The podcast show's settings: one version-checked row (src/lib/podcast-store.ts is the only reader and writer).
CREATE TABLE podcast_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  data TEXT NOT NULL CHECK (json_valid(data) AND json_type(data) = 'object' AND length(data) <= 32768),
  version INTEGER NOT NULL CHECK (version > 0),
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) STRICT;

INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES ('admin', 'podcast.manage', 'all');
