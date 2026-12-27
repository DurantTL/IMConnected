// Reading and saving the color theme (issue #196, migration 052). The rules live in themes.ts.
import { getDb } from './db';
import { tx } from './drafts';
import { audit } from './auth/audit';
import { invalidateStories } from './public-cache';
import { appearanceOf, defaultAppearance, normalizeTheme, type Appearance } from './themes';
import { DESIGN_FIELDS, designJson, normalizeDesign, readDesign, type Design } from './site-design';

// SELECT *: a database that has not been upgraded yet has no design column, and reads as today's look.
const storedRow = () => getDb().prepare('SELECT * FROM site_appearance WHERE id=1').get() as { version: number; theme: string; section_accents: number; design?: string } | undefined;

let lastReadFailure = 0;
/** The saved appearance, or Current when none is saved or it cannot be read. Never throws: a page never fails for this. */
export function readAppearance(): Appearance {
  try {
    const r = storedRow();
    return r ? appearanceOf(r) : defaultAppearance();
  } catch {
    const at = Date.now(); // one line, no data, at most once a minute
    if (at - lastReadFailure > 60_000) { lastReadFailure = at; console.error('[appearance] the saved theme could not be read; showing the Current theme'); }
    return defaultAppearance();
  }
}

/** What is stored that this version does not know (issue #282), for the settings screen to name. */
export function unknownDesign(): string[] {
  try {
    return Object.keys(readDesign(storedRow()?.design).unknown).map((k) => DESIGN_FIELDS.find((f) => f.key === k)?.label ?? 'a newer choice');
  } catch {
    return [];
  }
}

/** The choices to save (issue #282). Left out entirely (an older form), the stored design stays as it is. */
export interface DesignInput { design: Design; replaceUnknown?: boolean }

/** 'conflict' on a stale version, 'unchanged' when nothing differs (no version bump, no audit entry), else 'saved'. Throws for an unknown theme or choice. */
export function saveAppearance(theme: unknown, sectionAccents: boolean, expected: number, userId: number, ip: string, input?: DesignInput): 'saved' | 'unchanged' | 'conflict' {
  const next = normalizeTheme(theme);
  const design = input && normalizeDesign(input.design);
  if (!Number.isSafeInteger(expected) || expected < 0) throw new Error('Reload the page before saving.');
  const result = tx((): 'saved' | 'unchanged' | 'conflict' => {
    const r = storedRow();
    if ((r?.version ?? 0) !== expected) return 'conflict';
    const accents = sectionAccents ? 1 : 0;
    const before = readDesign(r?.design);
    const json = design ? designJson(design, before.unknown, input!.replaceUnknown) : (r?.design ?? '');
    const sameDesign = json === (r?.design ?? '');
    if (sameDesign && (r ? r.theme === next && r.section_accents === accents : next === 'current' && !accents)) return 'unchanged';
    getDb().prepare('INSERT INTO site_appearance(id,version,theme,section_accents,updated_at,design) VALUES(1,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,theme=excluded.theme,section_accents=excluded.section_accents,updated_at=excluded.updated_at,design=excluded.design').run(expected + 1, next, accents, Date.now(), json);
    // Names of the choices that changed only, never their values.
    const after = readDesign(json), changed = DESIGN_FIELDS.filter((f) => (before.design[f.key] ?? '') !== (after.design[f.key] ?? '')).map((f) => f.key as string);
    if (!sameDesign && !changed.length) changed.push('unknown');
    audit('appearance.update', { userId, target: 'site:appearance', detail: { version: expected + 1, theme: next, sectionAccents: !!accents, ...(changed.length ? { design: changed } : {}) }, ip });
    return 'saved';
  });
  if (result === 'saved') invalidateStories();
  return result;
}
