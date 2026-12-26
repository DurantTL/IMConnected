-- Issue #247: keys for outside services (email today, newsletter and social services later), one row per service.
-- `secrets` maps a field to AES-256-GCM text (service-secrets.ts is the only reader and writer; never a plain key);
-- `config` maps a field to a non-secret value. A removed service keeps its row, empty, so its version never goes back.
-- Additive: a release without this table ignores it.
CREATE TABLE service_secrets (
  service TEXT PRIMARY KEY,
  config TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(config) AND json_type(config) = 'object' AND length(config) <= 16384),
  secrets TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(secrets) AND json_type(secrets) = 'object' AND length(secrets) <= 65536),
  version INTEGER NOT NULL CHECK (version > 0),
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) STRICT;
