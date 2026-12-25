import type { DatabaseSync } from 'node:sqlite';
import { openDatabase, runMigrations, MIGRATION_NAME } from './db-core.mjs';
import { ensureAdoption } from '../story-adopt';
import { ensureBackupScheduler } from '../backup';
import { forgetOldText } from '../search-index';
import { tidySections } from '../section-tidy';

// Migrations are bundled into the server build as raw strings.
const files = import.meta.glob('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const migrations = Object.entries(files).map(([file, sql]) => ({ name: file.split('/').pop()!, sql }))
  .filter((m) => MIGRATION_NAME.test(m.name));

let db: DatabaseSync | undefined;

/**
 * The one shared connection. Opened lazily on first use (never while prerendering public pages),
 * with pending migrations applied before it is returned.
 */
export function getDb(): DatabaseSync {
  if (!db) {
    const conn = openDatabase();
    let applied: string[];
    try {
      applied = runMigrations(conn, migrations);
    } catch (err) {
      conn.close();
      throw err;
    }
    if (applied.length) console.log(`[db] applied migrations: ${applied.join(', ')}`);
    // Story search rows made under earlier text rules are renewed; never a reason not to open the database.
    try { forgetOldText(conn, true); } catch (err) { console.error('[search] could not renew the index:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error'); }
    db = conn;
    // Issue #188: rows an earlier release left under a retired section, or in the wrong column, after a rollback.
    try {
      const tidied = tidySections(conn);
      if (tidied) console.log(`[db] tidied sections on ${tidied} rows`);
    } catch (err) {
      console.error('[db] could not tidy sections; the next start tries again:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
    }
  }
  // One-time import of the built stories into a database that has not adopted them yet (epic #25, step 4).
  // A boolean check once finished; never throws and never blocks the caller.
  ensureAdoption();
  // Nightly backups (epic #25, issue #30): starts one unref'd timer when Google Drive is configured; never throws.
  ensureBackupScheduler();
  return db;
}
