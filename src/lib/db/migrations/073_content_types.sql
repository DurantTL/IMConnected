-- Content types (issue #259): video, audio, photo gallery and live stream. '' is a story, or an announcement or event
-- through `announcement` as before. `content_details` is JSON with only what a type needs beyond a story (a live
-- stream's start, end and watch link). No CHECK: a later type needs no table rebuild, and releases before this one
-- ignore both columns and show an ordinary story.
ALTER TABLE drafts ADD COLUMN content_type TEXT NOT NULL DEFAULT '';
ALTER TABLE drafts ADD COLUMN content_details TEXT;
ALTER TABLE stories ADD COLUMN content_type TEXT NOT NULL DEFAULT '';
ALTER TABLE stories ADD COLUMN content_details TEXT;
