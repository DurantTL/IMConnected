// What author profiles (issue #184) and church and school entries (issue #185) store the same way.
import { getDb } from './db';
import { profileSlugBase } from './byline';
import { hasVisibleText, plainLine } from './email';

/** The kinds of public profile (and, issue #190, topics and series, which only share the addresses): the `kind` in profile_slugs and profile_link_batches. */
export type ProfileKind = 'author' | 'church' | 'topic' | 'series';

/** A name or title as stored: no invisible characters, and nothing at all when nothing in it can be seen. */
export const oneLine = (v: string): string => { const t = plainLine(v).normalize('NFC'); return hasVisibleText(t) ? t : ''; };

/** An address nobody of this kind has ever had. Call inside the write transaction, and remember it with rememberSlug(). */
export function freshSlug(kind: ProfileKind, name: string): string {
  const base = profileSlugBase(name, kind);
  const used = getDb().prepare('SELECT 1 FROM profile_slugs WHERE kind = ? AND slug = ?');
  for (let n = 1; ; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    if (!used.get(kind, slug)) return slug;
  }
}
export const rememberSlug = (kind: ProfileKind, slug: string, id: number): void => {
  getDb().prepare('INSERT OR IGNORE INTO profile_slugs (kind, slug, profile_id) VALUES (?, ?, ?)').run(kind, slug, id);
};

/** Free an address again. Only for a row that was never visible, so no reader or link can have had it. */
export const forgetSlug = (kind: ProfileKind, slug: string, id: number): void => {
  getDb().prepare('DELETE FROM profile_slugs WHERE kind = ? AND slug = ? AND profile_id = ?').run(kind, slug, id);
};

export function inTransaction<T>(run: () => T): T {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = run();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  }
}
