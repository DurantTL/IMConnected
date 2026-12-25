// Public "Updated" and "Correction" notes (issue #191). A note belongs to one publish of a change to a live story: it is
// chosen on the publish screen, written in the publish transaction, and never kept on the draft, so Save, autosave,
// revisions, reopen, schedules, bulk publish, bulk edit, Studio, the agent, import and adoption have no way to add one.
// The text is stored as typed (after cleaning) and escaped on output, never HTML or Markdown. It is not indexed for
// search (it can repeat the very name or fact that was wrong) and never written to the audit log or a server log.
import { getDb } from './db';
import { audit } from './auth/audit';
import { userMay } from './draft-access';
import { invalidateStories } from './public-cache';
import { oneLine, inTransaction } from './profile-store';

export const CORRECTION_MAX = 500;

export type NoteKind = 'none' | 'update' | 'correction';
export type PublicNote = { kind: 'update' } | { kind: 'correction'; text: string };

/** The choice posted with a publish: absent means no public note; anything unknown is null (refused). */
export function readNoteKind(value: FormDataEntryValue | null): NoteKind | null {
  if (value === null || value === '' || value === 'none') return 'none';
  return value === 'update' || value === 'correction' ? value : null;
}

/**
 * A correction as stored: each line cleaned by the shared one-line cleaner (no control, direction or other invisible
 * characters), at most one blank line between paragraphs, nothing at the ends. '' when nothing in it can be seen.
 */
export function cleanCorrection(raw: string): string {
  return raw.split(/\r\n|[\n\r\u000B\u000C\u0085\u2028\u2029]/).map(oneLine).join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
}

/** Why a cleaned correction can't be used, or null. Characters are counted as readers count them (code points). */
export function correctionProblem(text: string): 'correction_empty' | 'correction_long' | null {
  if (!text) return 'correction_empty';
  return [...text].length > CORRECTION_MAX ? 'correction_long' : null;
}

export interface Correction {
  id: number;
  /** YYYY-MM-DD (America/Chicago). */
  date: string;
  text: string;
}

/** A story's corrections, oldest first (the order they were made; a new one goes at the end). */
export function listCorrections(storyId: number): Correction[] {
  return (getDb().prepare('SELECT id, date, text FROM story_corrections WHERE story_id = ? ORDER BY id').all(storyId) as Record<string, unknown>[])
    .map((r) => ({ id: Number(r.id), date: String(r.date), text: String(r.text) }));
}

/** Every story's corrections by story id, for lists that read many stories at once. */
export function allCorrections(): Map<number, Correction[]> {
  const out = new Map<number, Correction[]>();
  for (const r of getDb().prepare('SELECT id, story_id, date, text FROM story_corrections ORDER BY id').all() as Record<string, unknown>[]) {
    const id = Number(r.story_id);
    if (!out.has(id)) out.set(id, []);
    out.get(id)!.push({ id: Number(r.id), date: String(r.date), text: String(r.text) });
  }
  return out;
}

/** How many corrections each of these stories has, by slug (only those with at least one). */
export function correctionCounts(slugs: string[]): Map<string, { storyId: number; n: number }> {
  if (!slugs.length) return new Map();
  const rows = getDb().prepare(`SELECT s.slug, s.id, COUNT(c.id) AS n FROM stories s JOIN story_corrections c ON c.story_id = s.id WHERE s.slug IN (${slugs.map(() => '?').join(',')}) GROUP BY s.id`).all(...slugs) as { slug: string; id: number; n: number }[];
  return new Map(rows.map((r) => [r.slug, { storyId: Number(r.id), n: Number(r.n) }]));
}

/**
 * Write the note of one publish. Call ONLY inside the publish transaction, after the story was written and after the
 * permission check. Returns the new correction's id, if there is one.
 */
export function recordNote(slug: string, note: PublicNote, day: string, now: number, userId: number): number | undefined {
  const db = getDb();
  db.prepare('UPDATE stories SET public_updated_on = ?, rev = rev + 1 WHERE slug = ?').run(day, slug);
  if (note.kind !== 'correction') return undefined;
  const r = db.prepare('INSERT INTO story_corrections (story_id, date, text, created_at, created_by) SELECT id, ?, ?, ?, ? FROM stories WHERE slug = ?').run(day, note.text, now, userId, slug);
  return Number(r.lastInsertRowid);
}

// ---- removal ----
// Deleting a row does not take its text out of the database file: SQLite leaves old copies in unused space, including
// copies it made earlier when rows moved as the table grew. `secure_delete` during the DELETE alone does not reach those.
// So a removal is followed by VACUUM (the file is rebuilt from the live rows only, however old the leftover) and a
// checkpoint that empties the write-ahead log. Both can be held up by another reader or writer (the nightly backup): then
// a flag stays in app_state, the server keeps trying, and the corrections screen says so. Only removals pay this cost.

const SCRUB_KEY = 'corrections_scrub_pending';
/** How long one try waits for another connection. The server does nothing else meanwhile, so it is short. */
const SCRUB_WAIT_MS = 100;
const SCRUB_RETRY_MS = [2000, 5000, 15_000, 30_000, 60_000];
let retry: ReturnType<typeof setTimeout> | undefined;

/** Is a removed correction's text still waiting to be cleared out of the database files? */
export const scrubPending = (): boolean => !!getDb().prepare('SELECT 1 FROM app_state WHERE key = ?').get(SCRUB_KEY);

const markScrub = (value: 'vacuum' | 'checkpoint', now = Date.now()): void => {
  getDb().prepare('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(SCRUB_KEY, value, now);
};

/** One try at whatever is left to clear. True when nothing is. Never throws. */
export function scrubDatabase(): boolean {
  const db = getDb();
  try {
    const left = db.prepare('SELECT value FROM app_state WHERE key = ?').get(SCRUB_KEY) as { value: string } | undefined;
    if (!left) return true;
    db.exec(`PRAGMA busy_timeout = ${SCRUB_WAIT_MS}`);
    try {
      if (left.value === 'vacuum') {
        db.exec('VACUUM');
        markScrub('checkpoint');
      }
      // The answer's `busy` is 1 when a reader kept the log from being emptied.
      const done = (db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy: number }).busy === 0;
      if (done) db.prepare('DELETE FROM app_state WHERE key = ?').run(SCRUB_KEY);
      return done;
    } finally {
      db.exec('PRAGMA busy_timeout = 5000');
    }
  } catch (err) {
    console.error('[corrections] the database could not be cleared yet:', err instanceof Error ? err.message.slice(0, 120) : 'unknown error');
    return false;
  }
}

/** Clear now, and if something is in the way try again later until it is done (also after a restart: retention.ts). */
export function scrubWithRetry(attempt = 0): boolean {
  if (retry) clearTimeout(retry);
  retry = undefined;
  if (scrubDatabase()) return true;
  retry = setTimeout(() => scrubWithRetry(attempt + 1), SCRUB_RETRY_MS[Math.min(attempt, SCRUB_RETRY_MS.length - 1)]);
  retry.unref?.();
  return false;
}

/**
 * Remove one correction (administrators only): the row is deleted with an audit entry holding ids only, then the database
 * is cleared of its text ('removed'), or will be shortly ('pending'). The story's "Updated" date stays, because the story
 * did change that day. Backups already made keep the text until they are rotated out.
 */
export function removeCorrection(storyId: number, correctionId: number, userId: number, ip: string): 'removed' | 'pending' | 'gone' | 'not_allowed' {
  if (!userMay(userId, 'correction.remove')) return 'not_allowed';
  const removed = inTransaction(() => {
    const r = getDb().prepare('DELETE FROM story_corrections WHERE id = ? AND story_id = ?').run(correctionId, storyId);
    if (Number(r.changes) !== 1) return false;
    markScrub('vacuum');
    audit('story.correction_remove', { userId, target: `story:${storyId}`, detail: { correctionId }, ip });
    return true;
  });
  if (!removed) return 'gone';
  invalidateStories();
  return scrubWithRetry() ? 'removed' : 'pending';
}
