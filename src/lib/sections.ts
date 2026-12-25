// The CURRENT section definitions (issue #187): the one module that supplies them. The defaults and the keys live in
// site.ts; what an administrator saved at /admin/sections is read here.
//
// The row is read on its own read-only connection (like theme-static.ts), so asking never creates, migrates or adopts a
// database, and the same code serves the server, the import script and tests. It is kept in memory for one second, and
// cleared at once by a save in this process, so a second process sees a change within about a second.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { dataDir } from './db/db-core.mjs';
import { DEFAULT_SECTIONS, canonicalSectionKey, type Area, type Section, type SectionKey } from './site.ts';
import { carriesDefaultName, readableSections, requiresArea, visibleAreas } from './section-settings.ts';

export { requiresArea, visibleAreas };
export type { Area, Section, SectionKey };

const TTL_MS = 1000;
/** `raw` is null when the last read failed and nothing had been read before: the defaults are only standing in. */
let cache: { at: number; raw: string | null; list: readonly Section[] } | undefined;
const listeners = new Set<() => void>();
/** Called when the saved definitions are seen to have changed (the page cache clears itself). */
export const onSectionsChanged = (fn: () => void) => { listeners.add(fn); };
/** Read again on the next request. The save calls this. */
export const forgetSections = () => { if (cache) cache.at = 0; };

/** The stored row's text, '' when nothing is saved. Throws when the database is there but cannot be read just now. */
function peek(): string {
  const file = path.join(dataDir(), 'imconnected.db');
  if (!fs.existsSync(file)) return '';
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 50;'); // this read blocks the whole server, so a locked database is not waited for
    const r = db.prepare('SELECT data FROM section_settings WHERE id=1').get() as { data?: unknown } | undefined;
    return typeof r?.data === 'string' ? r.data : '';
  } catch (err) {
    if (err instanceof Error && /no such table/i.test(err.message)) return '';
    throw err;
  } finally {
    db?.close();
  }
}

/** The current sections, in the order shown. Never throws: with nothing saved or nothing readable, the defaults. */
export function sections(): readonly Section[] {
  const now = Date.now();
  if (cache && now - cache.at < TTL_MS && now >= cache.at) return cache.list;
  let raw: string;
  try {
    raw = peek();
  } catch {
    // Keep what was last read: a moment's lock must not put the old wording back (or forget an added category). With
    // nothing read yet, note that, so the first good read counts as a change and pages made meanwhile are dropped.
    if (!cache) cache = { at: now, raw: null, list: DEFAULT_SECTIONS };
    cache.at = now;
    return cache.list;
  }
  if (cache && cache.raw === raw) { cache.at = now; return cache.list; }
  const changed = !!cache;
  cache = { at: now, raw, list: raw ? readableSections(raw) : DEFAULT_SECTIONS };
  if (changed) for (const fn of listeners) fn();
  return cache.list;
}

/** For pages that are also built ahead of time: the build never opens the database, so they are built with the defaults. */
export const sectionsFor = (prerendered: boolean): readonly Section[] => (prerendered ? DEFAULT_SECTIONS : sections());
/** True once anything has been saved (only then does the public API carry the definitions). */
export const sectionsCustomised = (): boolean => { sections(); return !!cache?.raw; };

export const getSection = (key: string): Section | undefined => sections().find((s) => s.key === key);

export function areaLabel(sectionKey: string, areaKey?: string): string | undefined {
  if (!areaKey) return undefined;
  return getSection(sectionKey)?.areas?.find((a) => a.key === areaKey)?.label;
}

/**
 * Whether a story may be filed under this pair. A hidden category counts: stories that have it keep it and can be saved,
 * restored, imported and sent again. News and Youth need a category; elsewhere it is optional.
 */
export function isValidArea(sectionKey: string, areaKey?: string): boolean {
  const s = getSection(sectionKey);
  if (!s) return false;
  if (!areaKey) return !requiresArea(sectionKey);
  return !!s.areas?.some((a) => a.key === areaKey);
}

/** The category a new story in this section starts with. */
export const defaultArea = (sectionKey: string): string => (requiresArea(sectionKey) ? visibleAreas(getSection(sectionKey))[0]?.key ?? '' : '');

/** True when the section still has the default name (built-in wording that names it is used only then). */
export const hasDefaultName = (sectionKey: string): boolean => {
  const now = getSection(sectionKey);
  return !!now && carriesDefaultName(now);
};

/** What a section key looks like. Stored data may hold keys this version has no definition for (a newer version added them). */
const STORED_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const isStoredSectionKey = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && STORED_KEY.test(v);

/**
 * One primary section retains its area; additional sections only add discovery memberships. In the order shown.
 * STRICT: for what a client sends. Stored lists are read with parseAdditionalSections.
 */
export function normalizeAdditionalSections(value: unknown, primary = ''): SectionKey[] {
  if (value === undefined) return [];
  const keys = sections().map((s) => s.key);
  if (!Array.isArray(value) || value.length > 20 || value.some((key) => typeof key !== 'string' || !keys.includes(canonicalSectionKey(key) as SectionKey))) {
    throw new Error('Additional sections must be a list of valid section keys.');
  }
  const selected = new Set(value.map((key) => canonicalSectionKey(key)));
  const main = canonicalSectionKey(primary);
  return keys.filter((key) => key !== main && selected.has(key));
}

/**
 * A STORED list (a row, a revision, or a value copied from one). Never throws. Known keys come in the order shown;
 * keys this version does not know are kept after them, so that writing the list back never drops them.
 */
export function parseAdditionalSections(value: unknown, primary = ''): SectionKey[] {
  let list = value;
  if (typeof list === 'string') { try { list = JSON.parse(list); } catch { return []; } }
  if (!Array.isArray(list)) return [];
  const held = [...new Set(list.map((k) => canonicalSectionKey(k)).filter(isStoredSectionKey))];
  const keys = sections().map((s) => s.key as string);
  const main = canonicalSectionKey(primary);
  return [...keys.filter((k) => held.includes(k)), ...held.filter((k) => !keys.includes(k))].filter((k) => k !== main) as SectionKey[];
}

/** `next` with the keys from `stored` that this version does not know: no client can name them, so none can remove them. */
export function keepUnknownSections(next: readonly string[], stored: readonly string[] | undefined, primary = ''): SectionKey[] {
  const extra = (stored ?? []).filter((k) => !getSection(k) && k !== primary && !next.includes(k));
  return [...next, ...extra] as SectionKey[];
}

/** Section keys (already valid) put in the order shown. */
export const inSectionOrder = (keys: readonly string[]): string[] => sections().map((s) => s.key as string).filter((k) => keys.includes(k));

/** What the public may know, in order: visible categories only. For GET /api/navigation. */
export const publicSections = () => sections().map((s) => ({ key: s.key, label: s.label, short: s.short, blurb: s.blurb, submittable: s.submittable, areaRequired: requiresArea(s.key), areas: visibleAreas(s).map((a) => ({ key: a.key, label: a.label })) }));
