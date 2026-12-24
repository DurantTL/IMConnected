-- Story page designs (issue #193): Standard, Feature and Photo essay. (046 belongs to another change.)
-- `story_design` is the editor's choice; `drop_cap` is the optional drop cap of the Feature design. Both are additive with
-- defaults, so every existing row is Standard, and an older image (which names its own columns when it writes) keeps the
-- stored values. No CHECK: the values are checked in code (src/lib/story-design.ts) and anything unknown reads as
-- 'standard', so a later design needs no table rebuild.
ALTER TABLE drafts ADD COLUMN story_design TEXT NOT NULL DEFAULT 'standard';
ALTER TABLE drafts ADD COLUMN drop_cap INTEGER NOT NULL DEFAULT 0;
ALTER TABLE stories ADD COLUMN story_design TEXT NOT NULL DEFAULT 'standard';
ALTER TABLE stories ADD COLUMN drop_cap INTEGER NOT NULL DEFAULT 0;
