-- Roles and permissions (issue #177). A new column instead of widening users.role: SQLite cannot change a CHECK
-- constraint, and rebuilding `users` would cascade into sessions, passkeys and passwords (see migration 010).
-- The effective role is: role = 'admin' -> Administrator; otherwise access = 'full' -> Editor; anything else ->
-- Contributor (the least access). So the default is 'contributor' and code that creates a user sets it explicitly.
-- Everyone who exists today keeps exactly what they can do: full access.
ALTER TABLE users ADD COLUMN access TEXT NOT NULL DEFAULT 'contributor';
UPDATE users SET access = 'full';
