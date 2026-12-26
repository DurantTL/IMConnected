-- Site check (issue #265): the built-in Administrator and Editor roles may open it. Only rows are added; a release
-- before this one ignores a permission it does not know.
INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES ('admin', 'sitecheck.view', 'all'), ('editor', 'sitecheck.view', 'all');
