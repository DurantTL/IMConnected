-- Issue #248: which service sends the site's email and as whom (one version-checked row), the last messages (never an
-- address, name, subject or text) and the send times of the past hour for the hourly limit.
-- Only src/lib/mail/ reads or writes them. Additive: a release without these tables ignores them.
CREATE TABLE email_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  config TEXT NOT NULL CHECK (json_valid(config) AND json_type(config) = 'object' AND length(config) <= 16384),
  version INTEGER NOT NULL CHECK (version > 0),
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE email_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  purpose TEXT NOT NULL CHECK (length(purpose) <= 20),
  service TEXT NOT NULL CHECK (length(service) <= 20),
  backup INTEGER NOT NULL DEFAULT 0,
  result TEXT NOT NULL CHECK (length(result) <= 20),
  status INTEGER
) STRICT;

CREATE TABLE email_hour (at INTEGER NOT NULL) STRICT;
CREATE INDEX email_hour_at ON email_hour (at);
