// Emptying the write-ahead log after something was removed that should not stay in the database files: a published correction
// (issue #191), a service's key (issue #247), who sent a family notice (issue #270) or
// deleted visitor numbers (issue #279). A truncating checkpoint does it, not VACUUM (that writes the whole database
// again). Another reader, such as the nightly backup, can be in the way: SQLite then answers `busy` without an error, so a
// flag stays in app_state and the server keeps trying, also after a restart (retention.ts).
import { getDb } from './db';

export type ScrubKey = 'corrections_scrub_pending' | 'service_keys_scrub_pending' | 'family_scrub_pending' | 'audience_scrub_pending';
const KEYS: readonly ScrubKey[] = ['corrections_scrub_pending', 'service_keys_scrub_pending', 'family_scrub_pending', 'audience_scrub_pending'];
/** How long one try waits for another connection. The server does nothing else meanwhile, so it is short. */
const SCRUB_WAIT_MS = 100;
const SCRUB_RETRY_MS = [2000, 5000, 15_000, 30_000, 60_000];
let retry: ReturnType<typeof setTimeout> | undefined;

/** Is something still waiting to be cleared out of the database files? */
export const scrubPending = (keys: readonly ScrubKey[] = KEYS): boolean =>
  !!getDb().prepare(`SELECT 1 FROM app_state WHERE key IN (${keys.map(() => '?').join(', ')})`).get(...keys);

/** Call in the transaction that removes the data. */
export const markScrub = (key: ScrubKey, now = Date.now()): void => {
  getDb().prepare("INSERT INTO app_state (key, value, updated_at) VALUES (?, '1', ?) ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at").run(key, now);
};

/** One try at whatever is left to clear. True when nothing is. Never throws. */
export function scrubDatabase(): boolean {
  const db = getDb();
  try {
    if (!scrubPending()) return true;
    db.exec(`PRAGMA busy_timeout = ${SCRUB_WAIT_MS}`);
    try {
      // The answer's `busy` is 1 when a reader kept the log from being emptied.
      const done = (db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy: number }).busy === 0;
      if (done) for (const key of KEYS) db.prepare('DELETE FROM app_state WHERE key = ?').run(key);
      return done;
    } finally {
      db.exec('PRAGMA busy_timeout = 5000');
    }
  } catch (err) {
    console.error('[database] removed data could not be cleared yet:', err instanceof Error ? err.message.slice(0, 120) : 'unknown error');
    return false;
  }
}

/** Clear now, and if something is in the way try again later until it is done. */
export function scrubWithRetry(attempt = 0): boolean {
  if (retry) clearTimeout(retry);
  retry = undefined;
  if (scrubDatabase()) return true;
  retry = setTimeout(() => scrubWithRetry(attempt + 1), SCRUB_RETRY_MS[Math.min(attempt, SCRUB_RETRY_MS.length - 1)]);
  retry.unref?.();
  return false;
}
