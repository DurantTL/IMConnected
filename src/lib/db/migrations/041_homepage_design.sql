-- Issue #192: the front page design (classic, newspaper, cover) is saved with the home page layout, under the same
-- version check. Plain TEXT with no CHECK on purpose: homepage-layout.ts validates it, so a later design needs no table rebuild.
ALTER TABLE homepage_layout ADD COLUMN design TEXT NOT NULL DEFAULT 'classic';
