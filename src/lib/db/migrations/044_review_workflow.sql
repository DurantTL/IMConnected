-- Review workflow (issue #179). `status` keeps its values; the review step is its own column, checked in code and read
-- leniently (anything unknown is 'submitted'): 'draft', 'submitted', 'changes', 'approved'.
--
-- The default is 'submitted' for rows inserted by an older image after a rollback, which does not know the column: such a
-- submission from the form or the agent still shows up as waiting for review, and a writer whose new draft lands there is
-- not stuck (they can withdraw it). The default is never 'approved' and never hides anything from reviewers.
--
-- review_version is the draft version (updated_at) an approval was given to. The approval counts only while it equals
-- updated_at, so a change made by anything that does not carry it forward (an older image included) ends it.
ALTER TABLE drafts ADD COLUMN review_state TEXT NOT NULL DEFAULT 'submitted';
ALTER TABLE drafts ADD COLUMN review_version INTEGER;
ALTER TABLE drafts ADD COLUMN review_note TEXT;
ALTER TABLE drafts ADD COLUMN review_note_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE drafts ADD COLUMN review_note_at INTEGER;

-- Closed drafts: a value that means nothing until they are opened again (restore, unpublish and reopen set their own).
UPDATE drafts SET review_state = 'draft' WHERE status IN ('published', 'rejected');

-- Open drafts are waiting for review, except one that a current Contributor or section editor started in the dashboard,
-- that has never been published, and that they can still edit today: it stays theirs to work on. (A Contributor's
-- scheduled draft is read only for them today; a section editor still edits a scheduled one in their own section.)
UPDATE drafts SET review_state = 'draft'
 WHERE status IN ('new', 'in_review') AND source = 'editor' AND slug IS NULL AND published_commit IS NULL AND published_at IS NULL
   AND unpublished_at IS NULL AND submitter_notified_at IS NULL
   AND EXISTS (SELECT 1 FROM users u WHERE u.id = drafts.created_by AND u.status = 'active' AND u.role = 'editor' AND u.access <> 'full'
     AND (drafts.publish_at IS NULL OR drafts.publish_fail_count >= 3
       OR (u.access = 'section' AND EXISTS (SELECT 1 FROM user_sections s WHERE s.user_id = u.id
             AND (s.section = drafts.section OR (s.section = 'columns' AND drafts.section = 'features'))))));
