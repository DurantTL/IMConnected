// What was sent lately and how many in the past hour. No address, name, subject or text is ever stored here: only the
// time, the purpose, the service, the result and the service's status number. Nothing here throws or stops a message.
import { mailDb } from './settings';
import type { Purpose } from './types';

const KEEP_ROWS = 500;
export const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export type LogResult = 'accepted' | 'refused' | 'unknown' | 'limited';
export interface LogRow { at: number; purpose: string; service: string; backup: number; result: string; status: number | null }

/**
 * How many of `n` messages may go now, and counts them. Invitations and security messages (and an administrator's test,
 * which has its own limit) always go, and are counted.
 */
export function reserve(n: number, purpose: Purpose, limit: number | null, now = Date.now()): number {
  try {
    const db = mailDb();
    if (!db) return n;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM email_hour WHERE at <= ?').run(now - HOUR_MS);
      const used = (db.prepare('SELECT COUNT(*) AS n FROM email_hour').get() as { n: number }).n;
      const allowed = limit === null || purpose === 'security' || purpose === 'test' ? n : Math.max(0, Math.min(n, limit - used));
      const add = db.prepare('INSERT INTO email_hour (at) VALUES (?)');
      for (let i = 0; i < allowed; i++) add.run(now);
      db.exec('COMMIT');
      return allowed;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } catch {
    return n;
  }
}

export function record(purpose: Purpose, service: string, result: LogResult, opts: { backup?: boolean; status?: number; count?: number } = {}, now = Date.now()): void {
  try {
    const db = mailDb();
    if (!db) return;
    const add = db.prepare('INSERT INTO email_log (at, purpose, service, backup, result, status) VALUES (?, ?, ?, ?, ?, ?)');
    const count = Math.min(opts.count ?? 1, KEEP_ROWS);
    const write = () => { for (let i = 0; i < count; i++) add.run(now, purpose, service, opts.backup ? 1 : 0, result, opts.status ?? null); };
    if (count === 1) write();
    else {
      db.exec('BEGIN IMMEDIATE'); // a batch is one commit
      try { write(); db.exec('COMMIT'); } catch (err) { db.exec('ROLLBACK'); throw err; }
    }
    pruneLog(now);
  } catch {
    console.error('[mail] the list of recent messages could not be written');
  }
}

/** Only the last 500 rows, none older than 30 days. */
export function pruneLog(now = Date.now()): void {
  const db = mailDb();
  if (!db) return;
  db.prepare('DELETE FROM email_log WHERE at < ? OR id <= (SELECT MAX(id) FROM email_log) - ?').run(now - KEEP_MS, KEEP_ROWS);
}

/** How many messages the hourly limit stopped since then. */
export function limitedSince(since: number): number {
  const db = mailDb();
  return db ? (db.prepare("SELECT COUNT(*) AS n FROM email_log WHERE result = 'limited' AND at >= ?").get(since) as { n: number }).n : 0;
}

export function recentMail(limit = 50, now = Date.now()): LogRow[] {
  const db = mailDb();
  if (!db) return [];
  return db.prepare('SELECT at, purpose, service, backup, result, status FROM email_log WHERE at >= ? ORDER BY id DESC LIMIT ?').all(now - KEEP_MS, limit) as unknown as LogRow[];
}
