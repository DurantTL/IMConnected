// Stories in more than one language (issue #271): the settings, what language a draft or story is in, which versions belong
// together, and the check of a machine translation. Raw SQL only, so drafts.ts and story-store.ts can both use it.
// A story or draft stores '' for the site's main language. A version set is named by translation_set; a story that stores
// '' is its own set, "s:<id>", so linking a translation to a live story never writes to that story.
import { randomBytes } from 'node:crypto';
import { getDb } from './db';
import { audit } from './auth/audit';
import { invalidateStories } from './public-cache';
import { featureOn } from './features';
import { DEFAULT_MAIN, isLanguageCode, LANGUAGES } from './languages';

export const languagesOn = (): boolean => featureOn('languages');

export interface LanguageSettings { main: string; offered: string[]; version: number }

/** Lenient: with nothing saved or nothing readable, English and nothing else. */
export function languageSettings(): LanguageSettings {
  try {
    const r = getDb().prepare('SELECT main, offered, version FROM language_settings WHERE id = 1').get() as { main: string; offered: string; version: number } | undefined;
    if (!r) return { main: DEFAULT_MAIN, offered: [], version: 0 };
    const main = isLanguageCode(r.main) ? r.main : DEFAULT_MAIN;
    let list: unknown = [];
    try { list = JSON.parse(r.offered); } catch { /* nothing offered */ }
    const set = new Set(Array.isArray(list) ? list : []);
    return { main, offered: LANGUAGES.map((l) => l.code).filter((c) => c !== main && set.has(c)), version: Number(r.version) };
  } catch {
    return { main: DEFAULT_MAIN, offered: [], version: 0 };
  }
}

export const mainLanguage = (): string => languageSettings().main;
/** The language a stored value means. */
export const effective = (stored: string | null | undefined, main = mainLanguage()): string => stored || main;
/** The stored form of a code: '' for the main language. */
export const storedCode = (code: string, main = mainLanguage()): string => (code === main ? '' : code);

/** May this be chosen? The main language, an offered one, or the one already held (a retired language stays valid). */
export function languageAllowed(code: string, held: string): boolean {
  const s = languageSettings();
  return code === s.main || s.offered.includes(code) || code === effective(held, s.main);
}

/** The choices for a menu, main language first; `held` (stored form) stays listed. */
export function languageChoices(held = ''): string[] {
  const s = languageSettings();
  const list = [s.main, ...s.offered];
  const now = effective(held, s.main);
  if (!list.includes(now)) list.push(now);
  return list;
}

/** A language the form asked for that the draft does not hold (the save kept it out). */
export function languageLost(draftId: number, posted: unknown): boolean {
  return typeof posted === 'string' && posted !== '' && draftTranslation(draftId).language !== storedCode(posted);
}

export const newSetKey = (): string => `t:${randomBytes(9).toString('base64url')}`;
/** The set of a row of `stories` given as the alias. */
export const storySetSql = (a: string): string => `COALESCE(NULLIF(${a}.translation_set, ''), 's:' || ${a}.id)`;
const DRAFT_STORY = 'LEFT JOIN stories s ON s.slug = d.slug';
const DRAFT_LANG_SQL = "COALESCE(d.language, s.language, '')";
const DRAFT_SET_SQL = `COALESCE(d.translation_set, CASE WHEN s.id IS NOT NULL THEN ${storySetSql('s')} END, '')`;

export interface DraftTranslation {
  /** Stored form: '' = main. */
  language: string;
  /** '' = linked to nothing. */
  set: string;
  machine: boolean;
  /** A machine translation whose current version a person has checked. */
  checked: boolean;
  checkedBy: number | null;
  checkedAt: number | null;
}

/** `was`: count a check of that earlier version too (takeVersion() leaves it in place when it ends it). */
export function draftTranslation(id: number, was?: number): DraftTranslation {
  const r = getDb().prepare(`SELECT ${DRAFT_LANG_SQL} AS language, ${DRAFT_SET_SQL} AS tset, d.machine_translated AS machine, d.translation_checked_by AS by_user,
    d.translation_checked_at AS at, (d.translation_checked_version IS d.updated_at OR d.translation_checked_version = ?) AS checked FROM drafts d ${DRAFT_STORY} WHERE d.id = ?`).get(was ?? null, id) as
    { language: string; tset: string; machine: number; by_user: number | null; at: number | null; checked: number } | undefined;
  if (!r) return { language: '', set: '', machine: false, checked: false, checkedBy: null, checkedAt: null };
  const machine = Number(r.machine) === 1, checked = machine && Number(r.checked) === 1;
  return { language: r.language, set: r.tset, machine, checked, checkedBy: checked && r.by_user != null ? Number(r.by_user) : null, checkedAt: checked && r.at != null ? Number(r.at) : null };
}

/** Would publishing this draft be refused because it is an unchecked machine translation? Read inside the publish transaction. */
export function translationBlocked(id: number): boolean {
  const t = draftTranslation(id);
  return t.machine && !t.checked;
}

export function writeDraftLanguage(id: number, language: string | null): void {
  getDb().prepare('UPDATE drafts SET language = ? WHERE id = ?').run(language, id);
}
export function writeDraftSet(id: number, set: string | null): void {
  getDb().prepare('UPDATE drafts SET translation_set = ? WHERE id = ?').run(set, id);
}
const isMarked = (id: number): boolean => Number((getDb().prepare('SELECT machine_translated AS m FROM drafts WHERE id = ?').get(id) as { m: number } | undefined)?.m) === 1;

/**
 * The flag is only ever raised here; dropMachine() is for a person with translation.check. The words were often saved
 * before anyone said a machine wrote them, so the draft's earlier versions then count as unchecked too, or restoring one
 * would bring them back as a person's. `restoring` a version says nothing about the others.
 */
export function markMachine(id: number, restoring = false): void {
  if (!restoring && !isMarked(id)) getDb().prepare("UPDATE draft_revisions SET payload = json_set(payload, '$.machine', 'unchecked') WHERE draft_id = ? AND COALESCE(json_extract(payload, '$.machine'), 0) = 0").run(id);
  getDb().prepare('UPDATE drafts SET machine_translated = 1 WHERE id = ?').run(id);
}
export function dropMachine(id: number): void {
  // A version an earlier release saved of a marked draft doesn't say so.
  if (isMarked(id)) getDb().prepare("UPDATE draft_revisions SET payload = json_set(payload, '$.machine', 'unchecked') WHERE draft_id = ? AND json_type(payload, '$.machine') IS NULL").run(id);
  getDb().prepare('UPDATE drafts SET machine_translated = 0, translation_checked_by = NULL, translation_checked_at = NULL, translation_checked_version = NULL WHERE id = ?').run(id);
}
/** Record that the person checked the version the draft is at. False when it is not an open machine draft at `version`. */
export function markChecked(id: number, version: number, userId: number): boolean {
  return Number(getDb().prepare("UPDATE drafts SET translation_checked_by = ?, translation_checked_at = ?, translation_checked_version = updated_at WHERE id = ? AND updated_at = ? AND machine_translated = 1 AND status IN ('new', 'in_review')")
    .run(userId, Date.now(), id, version).changes) === 1;
}

/** Carry a check of these same words to the version the draft is at now, or end it. */
export function carryCheck(id: number, checked: boolean): void {
  getDb().prepare('UPDATE drafts SET translation_checked_version = CASE WHEN ? THEN updated_at END WHERE id = ? AND machine_translated = 1').run(checked ? 1 : 0, id);
}

/** A live story in `set` written in this language, other than the story at `exceptSlug`. */
export function liveClash(set: string, language: string, exceptSlug: string): boolean {
  if (!set) return false;
  const main = mainLanguage();
  return (getDb().prepare(`SELECT s.language FROM stories s WHERE s.status = 'live' AND s.draft = 0 AND s.slug <> ? AND ${storySetSql('s')} = ?`).all(exceptSlug, set) as { language: string }[])
    .some((r) => effective(r.language, main) === effective(language, main));
}

export interface Version {
  /** The draft to open, when there is one. */
  draftId: number | null;
  /** The story at this address, when there is one. */
  slug: string | null;
  /** For a live version, what readers see. A draft open on it may say something else, and that is not public. */
  language: string;
  title: string;
  /** The title in the draft open on a live version: only for people who may open that draft. */
  draftTitle?: string;
  state: 'live' | 'draft' | 'rejected' | 'offline';
  /** For permission decisions about a version with no draft. */
  section: string;
}

/**
 * Every version in `set`: the live stories, as readers see them, then the drafts and stories off the site. A live story is
 * in the set its own row names, whatever a draft open on it says. Not filtered by permission: versionsFor() does that.
 */
export function versionsOf(set: string): Version[] {
  if (!set) return [];
  const main = mainLanguage();
  const db = getDb();
  const out: Version[] = (db.prepare(`SELECT s.slug, s.title, s.section, s.language, d.id AS draft_id, d.title AS draft_title, d.status AS draft_status
    FROM stories s LEFT JOIN drafts d ON d.slug = s.slug WHERE s.status = 'live' AND s.draft = 0 AND ${storySetSql('s')} = ? ORDER BY s.id`).all(set) as
    { slug: string; title: string; section: string; language: string; draft_id: number | null; draft_title: string | null; draft_status: string | null }[]).map((r) => ({
    draftId: r.draft_id == null ? null : Number(r.draft_id), slug: r.slug, title: r.title, section: r.section, language: effective(r.language, main), state: 'live',
    ...(r.draft_status === 'new' || r.draft_status === 'in_review' ? { draftTitle: r.draft_title ?? '' } : {}),
  }));
  const live = new Set(out.map((v) => v.slug));
  const drafts = db.prepare(`SELECT d.id, d.slug, d.title, d.status, d.section, ${DRAFT_LANG_SQL} AS language
    FROM drafts d ${DRAFT_STORY} WHERE ${DRAFT_SET_SQL} = ? ORDER BY d.id`).all(set) as
    { id: number; slug: string | null; title: string; status: string; section: string; language: string }[];
  for (const d of drafts) if (d.slug === null || !live.has(d.slug)) out.push({
    draftId: Number(d.id), slug: d.slug, title: d.title, section: d.section, language: effective(d.language, main),
    state: d.status === 'rejected' ? 'rejected' : d.status === 'published' ? 'offline' : 'draft',
  });
  const stories = db.prepare(`SELECT s.slug, s.title, s.section, s.language FROM stories s
    WHERE ${storySetSql('s')} = ? AND NOT (s.status = 'live' AND s.draft = 0) AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.slug = s.slug) ORDER BY s.id`).all(set) as
    { slug: string; title: string; section: string; language: string }[];
  for (const s of stories) out.push({ draftId: null, slug: s.slug, title: s.title, section: s.section, language: effective(s.language, main), state: 'offline' });
  return out;
}

/** A live, public story at this address, with its set and stored language: what the agent's translationOf may name. */
export function liveSource(slug: string): { set: string; language: string } | null {
  const r = getDb().prepare(`SELECT ${storySetSql('s')} AS tset, s.language FROM stories s WHERE s.slug = ? AND s.status = 'live' AND s.draft = 0`).get(slug) as { tset: string; language: string } | undefined;
  return r ? { set: r.tset, language: r.language } : null;
}

export type SettingsResult = { ok: true; version: number; changed: string[] } | { ok: false; code: 'conflict' | 'bad_language' | 'language_main_clash' };

/** Save the settings under the version check, inside one transaction. The caller has checked the permission. */
export function saveLanguageSettings(main: string, offered: readonly string[], expected: number, userId: number): SettingsResult {
  if (!isLanguageCode(main) || offered.some((c) => !isLanguageCode(c))) return { ok: false, code: 'bad_language' };
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const cur = languageSettings();
    if (cur.version !== expected) { db.exec('ROLLBACK'); return { ok: false, code: 'conflict' }; }
    const next = LANGUAGES.map((l) => l.code).filter((c) => c !== main && offered.includes(c));
    const changed = [...(main !== cur.main ? ['main'] : []), ...(next.join() !== cur.offered.join() ? ['offered'] : [])];
    // Stories with no language chosen follow the main one; that must not leave two live versions in one language.
    if (main !== cur.main) {
      const seen = new Set<string>();
      for (const r of db.prepare(`SELECT ${storySetSql('s')} AS tset, s.language FROM stories s WHERE s.status = 'live' AND s.draft = 0`).iterate() as Iterable<{ tset: string; language: string }>) {
        const key = `${r.tset} ${effective(r.language, main)}`;
        if (seen.has(key)) { db.exec('ROLLBACK'); return { ok: false, code: 'language_main_clash' }; }
        seen.add(key);
      }
    }
    const version = changed.length ? cur.version + 1 : cur.version;
    if (changed.length) {
      db.prepare('INSERT INTO language_settings (id, version, main, offered, updated_at, updated_by) VALUES (1, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET version = excluded.version, main = excluded.main, offered = excluded.offered, updated_at = excluded.updated_at, updated_by = excluded.updated_by')
        .run(version, main, JSON.stringify(next), Date.now(), userId);
      audit('language.update', { userId, detail: { changed, version } });
    }
    db.exec('COMMIT');
    if (changed.length) invalidateStories();
    return { ok: true, version, changed };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  }
}
