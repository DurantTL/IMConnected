-- Issue #282 (part one): fonts and styles of the public site, a JSON object of only the choices that differ from today's
-- look ('' = none). Read and written by appearance-store.ts; rules in site-design.ts. A release before this one reads
-- and writes only the other columns, so the choices stay as they are under it.
ALTER TABLE site_appearance ADD COLUMN design TEXT NOT NULL DEFAULT '';
