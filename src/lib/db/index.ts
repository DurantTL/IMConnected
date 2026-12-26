import type { DatabaseSync } from 'node:sqlite';
import { openDatabase, runMigrations, MIGRATION_NAME } from './db-core.mjs';
import { ensureAdoption } from '../story-adopt';
import { ensureBackupScheduler } from '../backup';
import { forgetOldText } from '../search-index';
import { tidySections } from '../section-tidy';
import { deviceLabel } from '../security-rules';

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
    // Issue #246: only a short label of a session's browser is kept. Sessions stored by an earlier release hold the whole text.
    try {
      const rows = conn.prepare('SELECT id, user_agent FROM sessions WHERE user_agent IS NOT NULL').all() as { id: string; user_agent: string }[];
      const long = rows.map((r) => ({ id: r.id, from: r.user_agent, to: deviceLabel(r.user_agent) })).filter((r) => r.to !== r.from);
      if (long.length) {
        conn.exec('BEGIN IMMEDIATE');
        try {
          const set = conn.prepare('UPDATE sessions SET user_agent = ? WHERE id = ?');
          for (const r of long) set.run(r.to, r.id);
          conn.exec('COMMIT');
        } catch (err) {
          try { conn.exec('ROLLBACK'); } catch { /* already closed */ }
          throw err;
        }
      }
    } catch (err) {
      console.error('[db] could not shorten stored browser names; the next start tries again:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
    }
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
