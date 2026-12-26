-- Recordings uploaded for a draft (issue #257). The file itself is DATA_DIR/uploads/audio/<file>, named by the hash of its
-- cleaned content. A row is what allows that draft to use the file in an audio module, and is what the daily and total
-- limits count. Releases before this never read the table.
CREATE TABLE draft_audio (
  draft_id INTEGER NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  file TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  seconds INTEGER NOT NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (draft_id, file)
);
CREATE INDEX draft_audio_user ON draft_audio(user_id, created_at);
