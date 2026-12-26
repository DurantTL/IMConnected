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
import { DEFAULT_SECTIONS, SECTION_KEYS, canonicalSectionKey, legacySectionPath, type Area, type Section, type SectionKey } from './site.ts';
import { organization } from './organization.ts';
import { carriesDefaultName, readableAdded, readableSections, saidBlurb, requiresArea as builtInRequiresArea, visibleAreas } from './section-settings.ts';

export { visibleAreas };
export type { Area, Section, SectionKey };

const TTL_MS = 1000;
/** A retired section: what took its place, and where each of its categories went ('' is "no category"). */
export interface Retirement { to: string; areas: Record<string, string>; /** The name it had, for someone who chose it on an old page. */ label: string }
/** A row of added_sections. */
export interface AddedRow { key: string; data: string; position: number; retired_at: number | null; replaced_by: string | null; area_map: string | null }
/** `raw` is null when the last read failed and nothing had been read before: the defaults are only standing in. */
let cache: { at: number; raw: string | null; list: readonly Section[]; retired: Map<string, Retirement> } | undefined;
const listeners = new Set<() => void>();
/** Called when the saved definitions are seen to have changed (the page cache clears itself). */
export const onSectionsChanged = (fn: () => void) => { listeners.add(fn); };
/** Read again on the next request. The save calls this. */
export const forgetSections = () => { if (cache) cache.at = 0; };

/** What is stored, as one text ('' when nothing is saved). Throws when the database is there but cannot be read just now. */
function peek(): string {
  const file = path.join(dataDir(), 'imconnected.db');
  if (!fs.existsSync(file)) return '';
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 50;'); // this read blocks the whole server, so a locked database is not waited for
    const read = <T>(sql: string, otherwise: T, run: (sql: string) => T): T => {
      try { return run(sql); } catch (err) { if (err instanceof Error && /no such table/i.test(err.message)) return otherwise; throw err; }
    };
    const settings = read('SELECT data FROM section_settings WHERE id=1', '', (q) => {
      const r = db!.prepare(q).get() as { data?: unknown } | undefined;
      return typeof r?.data === 'string' ? r.data : '';
    });
    const added = read('SELECT key,data,position,retired_at,replaced_by,area_map FROM added_sections ORDER BY position,key', [] as unknown[], (q) => db!.prepare(q).all() as unknown[]);
    return settings || added.length ? JSON.stringify({ settings, added }) : '';
  } finally {
    db?.close();
  }
}

/** What the stored rows mean: the sections in use, in order, and the retired keys. Never throws. */
export function readStored(settings: string, added: readonly AddedRow[]): { list: readonly Section[]; retired: Map<string, Retirement> } {
  const list = [...(settings ? readableSections(settings) : DEFAULT_SECTIONS)];
  const retired = new Map<string, Retirement>();
  for (const row of [...added].sort((a, b) => a.position - b.position)) {
    if (!isStoredSectionKey(row.key) || (SECTION_KEYS as readonly string[]).includes(row.key)) continue;
    if (row.retired_at === null) { list.splice(Math.min(Math.max(row.position, 0), list.length), 0, readableAdded(row.key, row.data)); continue; }
    let areas: Record<string, string> = {};
    try { areas = Object.fromEntries(Object.entries(JSON.parse(row.area_map ?? '{}') as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string')); } catch { /* no map: the category is dropped */ }
    if (row.replaced_by) retired.set(row.key, { to: row.replaced_by, areas, label: readableAdded(row.key, row.data).label });
  }
  return { list, retired };
}

function load(): { list: readonly Section[]; retired: Map<string, Retirement> } {
  const now = Date.now();
  if (cache && now - cache.at < TTL_MS && now >= cache.at) return cache;
  let raw: string;
  try {
    raw = peek();
  } catch {
    // Keep what was last read: a moment's lock must not put the old wording back (or forget an added category). With
    // nothing read yet, note that, so the first good read counts as a change and pages made meanwhile are dropped.
    if (!cache) cache = { at: now, raw: null, list: DEFAULT_SECTIONS, retired: new Map() };
    cache.at = now;
    return cache;
  }
  if (cache && cache.raw === raw) { cache.at = now; return cache; }
  const changed = !!cache;
  const stored = raw ? (JSON.parse(raw) as { settings: string; added: AddedRow[] }) : { settings: '', added: [] };
  cache = { at: now, raw, ...readStored(stored.settings, stored.added) };
  if (changed) for (const fn of listeners) fn();
  return cache;
}

/** The current sections, in the order shown. Never throws: with nothing saved or nothing readable, the defaults. */
export const sections = (): readonly Section[] => load().list;
/** Has no section, current or retired, this address? A retired one still leads to what replaced it. */
export const addressFree = (key: string): boolean => !getSection(key) && !retirements().has(key);
export const retirements = (): ReadonlyMap<string, Retirement> => load().retired;

/** A client's or a story's key: fixed aliases (columns) and retired sections become what replaced them. */
export function currentSectionKey<T>(value: T): T | SectionKey {
  const key = canonicalSectionKey(value);
  return typeof key === 'string' ? load().retired.get(key)?.to ?? key : key;
}
/** A section and category as sent or stored, moved along if the section has been retired. */
export function currentPlace(section: string, area = ''): { section: string; area: string } {
  const key = canonicalSectionKey(section) as string;
  const gone = load().retired.get(key);
  return gone ? { section: gone.to, area: gone.areas[area] ?? '' } : { section: key, area };
}
/**
 * The same question asked of the database itself, on the writer's own connection and inside its transaction. A publish
 * copies photos before it writes, and a retirement does not change a draft's version, so what was read before the
 * transaction may name a section that has been retired since. Every write of a row's sections goes through this.
 */
export function settleSections<T extends { section: string; area?: string; additionalSections?: string[] }>(db: DatabaseSync, fields: T): T {
  const gone = db.prepare('SELECT replaced_by, area_map FROM added_sections WHERE key=? AND retired_at IS NOT NULL');
  const read = (key: string) => gone.get(key) as { replaced_by: string; area_map: string | null } | undefined;
  const out = { ...fields };
  const primary = read(out.section);
  if (primary) {
    let areas: Record<string, string> = {};
    try { areas = JSON.parse(primary.area_map ?? '{}') as Record<string, string>; } catch { /* no map: no category */ }
    out.section = primary.replaced_by;
    // A category this release does not recognize goes where "no category" went: one may be required there.
    out.area = (areas[out.area ?? ''] ?? areas['']) || undefined;
  }
  if (out.additionalSections) out.additionalSections = [...new Set(out.additionalSections.map((k) => read(k)?.replaced_by ?? k))].filter((k) => k !== out.section);
  return out;
}

/** Where an old section address leads now (the same category when it still exists), or null. Built from known keys only. */
export function movedSectionPath(pathname: string): string | null {
  const m = /^\/([^/]+)(?:\/([^/]+))?(\/.*)?$/.exec(pathname);
  if (!m) return null;
  const gone = load().retired.get(m[1]);
  if (!gone) return legacySectionPath(pathname);
  const [, , second, rest = '/'] = m;
  if (second === undefined) return `/${gone.to}/`;
  if (second === 'page') return `/${gone.to}/page${rest}`;
  const area = Object.hasOwn(gone.areas, second) ? gone.areas[second] : '';
  return area ? `/${gone.to}/${area}${rest}` : `/${gone.to}/`;
}

/** For pages that are also built ahead of time: the build never opens the database, so they are built with the defaults. */
export const sectionsFor = (prerendered: boolean): readonly Section[] => (prerendered ? DEFAULT_SECTIONS : sections());
/** True once anything has been saved (only then does the public API carry the definitions). */
export const sectionsCustomised = (): boolean => { load(); return !!cache?.raw; };

export const getSection = (key: string): Section | undefined => sections().find((s) => s.key === key);

/** Whether every story in this section has a category. */
export const requiresArea = (sectionKey: string): boolean => {
  const added = getSection(sectionKey)?.areaRequired;
  return added ?? builtInRequiresArea(sectionKey);
};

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
  if (!Array.isArray(value) || value.length > 20 || value.some((key) => typeof key !== 'string' || !keys.includes(currentSectionKey(key)))) {
    throw new Error('Additional sections must be a list of valid section keys.');
  }
  const selected = new Set(value.map((key) => currentSectionKey(key)));
  const main = currentSectionKey(primary);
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
  const held = [...new Set(list.map((k) => currentSectionKey(k)).filter(isStoredSectionKey))];
  const keys = sections().map((s) => s.key as string);
  const main = currentSectionKey(primary);
  return [...keys.filter((k) => held.includes(k)), ...held.filter((k) => !keys.includes(k))].filter((k) => k !== main) as SectionKey[];
}

/**
 * A list as it is stored (issue #188): the four original sections in additional_sections, every other in extra_sections.
 * Every writer of a story or draft row uses this.
 */
export function splitAdditionalSections(list: readonly string[]): [string, string] {
  const builtIn = (k: string) => (SECTION_KEYS as readonly string[]).includes(k);
  return [JSON.stringify(list.filter(builtIn)), JSON.stringify(list.filter((k) => !builtIn(k)))];
}
/** The two stored columns as one list. Every reader of a story or draft row uses this. Never throws. */
export function readAdditionalSections(builtIn: unknown, extra: unknown, primary = ''): SectionKey[] {
  return parseAdditionalSections([...parseAdditionalSections(builtIn), ...parseAdditionalSections(extra)], primary);
}

/** `next` with the keys from `stored` that this version does not know: no client can name them, so none can remove them. */
export function keepUnknownSections(next: readonly string[], stored: readonly string[] | undefined, primary = ''): SectionKey[] {
  const extra = (stored ?? []).filter((k) => !getSection(k) && k !== primary && !next.includes(k));
  return [...next, ...extra] as SectionKey[];
}

/** Section keys (already valid) put in the order shown. */
export const inSectionOrder = (keys: readonly string[]): string[] => sections().map((s) => s.key as string).filter((k) => keys.includes(k));

/** A section's description for a public page. */
export const sectionBlurb = (s: Section) => saidBlurb(s, organization());
/** What the public may know, in order: visible categories only. For GET /api/navigation. */
export const publicSections = () => sections().map((s) => ({ key: s.key, label: s.label, short: s.short, blurb: sectionBlurb(s), submittable: s.submittable, areaRequired: requiresArea(s.key), areas: visibleAreas(s).map((a) => ({ key: a.key, label: a.label })) }));
