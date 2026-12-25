// Reading and saving the color theme (issue #196, migration 052). The rules live in themes.ts.
import { getDb } from './db';
import { tx } from './drafts';
import { audit } from './auth/audit';
import { invalidateStories } from './public-cache';
import { defaultAppearance, normalizeTheme, readableTheme, type Appearance } from './themes';

const storedRow = () => getDb().prepare('SELECT version,theme,section_accents FROM site_appearance WHERE id=1').get() as { version: number; theme: string; section_accents: number } | undefined;

let lastReadFailure = 0;
/** The saved appearance, or Current when none is saved or it cannot be read. Never throws: a page never fails for this. */
export function readAppearance(): Appearance {
  try {
    const r = storedRow();
    return r ? { version: r.version, theme: readableTheme(r.theme), sectionAccents: r.section_accents === 1 } : defaultAppearance();
  } catch {
    const at = Date.now(); // one line, no data, at most once a minute
    if (at - lastReadFailure > 60_000) { lastReadFailure = at; console.error('[appearance] the saved theme could not be read; showing the Current theme'); }
    return defaultAppearance();
  }
}

/** 'conflict' on a stale version, 'unchanged' when nothing differs (no version bump, no audit entry), else 'saved'. Throws for an unknown theme. */
export function saveAppearance(theme: unknown, sectionAccents: boolean, expected: number, userId: number, ip: string): 'saved' | 'unchanged' | 'conflict' {
  const next = normalizeTheme(theme);
  if (!Number.isSafeInteger(expected) || expected < 0) throw new Error('Reload the page before saving.');
  const result = tx((): 'saved' | 'unchanged' | 'conflict' => {
    const r = storedRow();
    if ((r?.version ?? 0) !== expected) return 'conflict';
    const accents = sectionAccents ? 1 : 0;
    if (r ? r.theme === next && r.section_accents === accents : next === 'current' && !accents) return 'unchanged';
    getDb().prepare('INSERT INTO site_appearance(id,version,theme,section_accents,updated_at) VALUES(1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,theme=excluded.theme,section_accents=excluded.section_accents,updated_at=excluded.updated_at').run(expected + 1, next, accents, Date.now());
    audit('appearance.update', { userId, target: 'site:appearance', detail: { version: expected + 1, theme: next, sectionAccents: !!accents }, ip });
    return 'saved';
  });
  if (result === 'saved') invalidateStories();
  return result;
}
