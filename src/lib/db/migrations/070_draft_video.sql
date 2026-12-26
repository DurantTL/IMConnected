-- Video clips and captions files uploaded for a draft (issue #258). The file itself is DATA_DIR/uploads/video/<file>, named
-- by the hash of its cleaned content. A row is what allows that draft to use the file in a clip module, and is what the daily
-- and total limits count. Releases before this never read the table.
CREATE TABLE draft_video (
  draft_id INTEGER NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  file TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  seconds INTEGER NOT NULL DEFAULT 0,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (draft_id, file)
);
CREATE INDEX draft_video_user ON draft_video(user_id, created_at);

-- The administrator's new permission, Media storage, is seeded as the others are.
INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES ('admin', 'storage.view', 'all');
