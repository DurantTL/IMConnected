// What the public pages need to know about versions of a story (issue #271). Server-side only, and only used while the
// feature is on. A "set" is the versions of one story; `rank` 0 is the one lists show: the main-language version if it is
// live, else the oldest live one.
import { getDb } from './db';
import { kindOn } from './features';
import { effective, mainLanguage, storySetSql } from './translations';

export interface VersionLink { slug: string; code: string }
/** The order of versions: the main language first, then the one live longest. */
export const byRank = (a: { code: string; first: number; id: number }, b: { code: string; first: number; id: number }, main: string): number =>
  Number(b.code === main) - Number(a.code === main) || a.first - b.first || a.id - b.id;

export interface LanguageLinks {
  main: string;
  /** Only stories with another live version. */
  bySlug: ReadonlyMap<string, { set: string; rank: number; translations: VersionLink[] }>;
}

interface Row { id: number; slug: string; language: string; tset: string; first: number; announcement: string | null; content_type: string | null }

const shown = (r: Row): boolean => {
  let kind: unknown;
  try { kind = r.announcement ? JSON.parse(r.announcement)?.kind : undefined; } catch { kind = undefined; }
  return kindOn(typeof kind === 'string' ? kind : undefined) && kindOn(r.content_type || undefined);
};

// Asked for when used: these modules import each other in a circle, so nothing may be read from another while loading.
const columns = (): string => `s.id, s.slug, s.language, ${storySetSql('s')} AS tset, COALESCE(s.first_live_at, s.published_at) AS first, s.announcement, s.content_type`;
const LIVE = "s.status = 'live' AND s.draft = 0";

/** Every live set with more than one version, or (with `only`) the sets named. */
export function languageLinks(only?: readonly string[]): LanguageLinks {
  const db = getDb(), main = mainLanguage();
  // A set has at least one member that names it, unless it is a story's own set ('s:<id>') that others name.
  const keys = only ?? (db.prepare(`SELECT DISTINCT s.translation_set AS k FROM stories s WHERE s.translation_set <> '' AND ${LIVE}`).all() as { k: string }[]).map((r) => r.k);
  const rows: Row[] = [];
  if (keys.length) {
    const json = JSON.stringify(keys);
    rows.push(...db.prepare(`SELECT ${columns()} FROM stories s WHERE s.translation_set IN (SELECT value FROM json_each(?)) AND ${LIVE}`).all(json) as unknown as Row[]);
    // The story that lends its own set (translation_set still '').
    const own = JSON.stringify(keys.filter((k) => /^s:\d+$/.test(k)).map((k) => Number(k.slice(2))));
    rows.push(...db.prepare(`SELECT ${columns()} FROM stories s WHERE s.id IN (SELECT value FROM json_each(?)) AND s.translation_set = '' AND ${LIVE}`).all(own) as unknown as Row[]);
  }
  const sets = new Map<string, Row[]>();
  for (const r of rows) if (shown(r)) { const list = sets.get(r.tset); if (list) list.push(r); else sets.set(r.tset, [r]); }
  const bySlug = new Map<string, { set: string; rank: number; translations: VersionLink[] }>();
  for (const [set, members] of sets) {
    if (members.length < 2) continue;
    const code = (r: Row) => effective(r.language, main);
    members.sort((a, b) => byRank({ ...a, code: code(a) }, { ...b, code: code(b) }, main));
    const translations = members.map((r) => ({ slug: r.slug, code: code(r) }));
    members.forEach((r, rank) => bySlug.set(r.slug, { set, rank, translations }));
  }
  return { main, bySlug };
}
