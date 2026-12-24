-- Newsletter issue covers and contents (issue #194). All additive with defaults, so an older image keeps working: it names its
-- columns when it inserts an issue and ignores the new ones. cover_file is a path under DATA_DIR/media
-- (issues/<number>/<sha256>.<ext>, served by /media/*); '' means none. cover_story is a story slug ('' means none) and is only
-- shown while that story is live in the same issue.
ALTER TABLE newsletter_issues ADD COLUMN cover_file TEXT NOT NULL DEFAULT '';
ALTER TABLE newsletter_issues ADD COLUMN cover_alt TEXT NOT NULL DEFAULT '';
ALTER TABLE newsletter_issues ADD COLUMN cover_credit TEXT NOT NULL DEFAULT '';
ALTER TABLE newsletter_issues ADD COLUMN headline TEXT NOT NULL DEFAULT '';
ALTER TABLE newsletter_issues ADD COLUMN editor_note TEXT NOT NULL DEFAULT '';
ALTER TABLE newsletter_issues ADD COLUMN cover_story TEXT NOT NULL DEFAULT '';
