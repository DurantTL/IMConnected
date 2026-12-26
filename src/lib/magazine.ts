// The monthly print magazine (issue #269, migration 080): months, the organization's sections and which items are in
// which month. This is planning information about an item, never content: it has its own table, so no writer of drafts or
// stories knows about it, and nothing here moves a draft's version, ends an approval, stops a schedule or reaches readers.
// An item is kept under its story's address once it has one, else under its draft; only place() and move() write it.
// What a person may see is permissions.ts's answer (the lists' own scopes), never decided here.
import { getDb } from './db';
import { audit } from './auth/audit';
import { featureOn, hiddenKindSql } from './features';
import { can, decidePlacing, draftScope, storyScope, type Actor } from './permissions';
import { loadActor, loadDraftItem, storyItem } from './draft-access';
import { scopeSql, KIND_SQL, REVIEW_SQL } from './drafts';
import { PUB_KIND_SQL, scopeCond } from './story-store';
import { validDay, validMonth, addMonths, lastMonth, monthName } from './calendar-dates';
import { chicagoDay, DRAFT_GROUP_SQL } from './work-sql';

export const MAGAZINE_PATH = '/admin/magazine';
export const MAGAZINE_LIMITS = { sections: 30, name: 60, theme: 120 } as const;
/** Offered behind a button on an empty list; nothing is seeded. */
export const COMMON_SECTIONS = ['Cover story', 'News', 'Features', 'Events', 'Back page'] as const;
/** The first month anything can be planned for. */
const FIRST_MONTH = '2000-01';

export const magazineOn = (): boolean => featureOn('magazine');

export const thisMonth = (now = Date.now()): string => chicagoDay(now).slice(0, 7);
export const validIssueMonth = (v: unknown, now = Date.now()): v is string =>
  typeof v === 'string' && validMonth(v) && v >= FIRST_MONTH && v <= lastMonth(chicagoDay(now));
/** This month and the `count - 1` after it. */
export const comingMonths = (count: number, now = Date.now()): string[] => Array.from({ length: count }, (_, i) => addMonths(thisMonth(now), i));
/** The month a screen opens on and "Add to … magazine" means: next month, the one being made now. */
export const nextMonth = (now = Date.now()): string => addMonths(thisMonth(now), 1);
export { monthName };

export interface MagazineView { month: string; tab: 'items' | 'dates'; q: string; page: number }
/** The only reader of the screen's address: anything else falls back to next month, the first tab and page 1. */
export function parseMagazineView(params: URLSearchParams, now = Date.now()): MagazineView {
  const month = params.get('month'), page = params.get('page') ?? '';
  return {
    month: validIssueMonth(month, now) ? month : nextMonth(now), tab: params.get('tab') === 'dates' ? 'dates' : 'items',
    q: (params.get('q') ?? '').trim().slice(0, 200), page: /^[1-9]\d{0,5}$/.test(page) ? Number(page) : 1,
  };
}
export function magazineHref(v: Partial<MagazineView> = {}): string {
  const p = new URLSearchParams();
  if (v.month) p.set('month', v.month);
  if (v.tab === 'dates') p.set('tab', 'dates');
  if (v.q) p.set('q', v.q);
  if (v.page && v.page > 1) p.set('page', String(v.page));
  const s = p.toString();
  return MAGAZINE_PATH + (s ? `?${s}` : '');
}

export interface Section { key: string; name: string; hidden: boolean }
export interface Month { month: string; theme: string; textDue: string; adsDue: string }
type Row = Record<string, unknown>;

export const listSections = (): Section[] =>
  (getDb().prepare('SELECT key, name, hidden FROM magazine_sections WHERE removed_at IS NULL ORDER BY position, key').all() as Row[])
    .map((r) => ({ key: String(r.key), name: String(r.name), hidden: Number(r.hidden) === 1 }));
/** The choices of a menu that now holds `stored`: the sections in use, plus the stored one even when hidden. */
export const sectionOptions = (stored = ''): Section[] => listSections().filter((s) => !s.hidden || s.key === stored);
/**
 * The sections that hold a live story or an open draft, whoever may see it: only whether, never how many. A rejected or
 * unpublished item that nobody can take out of its section does not count.
 */
export const usedSections = (): Set<string> => {
  const w = worksIn(EVERY, EVERY);
  return new Set((getDb().prepare(`SELECT DISTINCT COALESCE(ms.section_key, md.section_key) AS k FROM (${w.sql}) w ${PLACED} WHERE COALESCE(ms.section_key, md.section_key, '') <> ''`).all(...w.args) as Row[]).map((r) => String(r.k)));
};

export const listMonths = (): Map<string, Month> =>
  new Map((getDb().prepare('SELECT month, theme, text_due, ads_due FROM magazine_months ORDER BY month').all() as Row[])
    .map((r) => [String(r.month), { month: String(r.month), theme: String(r.theme), textDue: String(r.text_due), adsDue: String(r.ads_due) }]));
export const getMonth = (month: string): Month => listMonths().get(month) ?? { month, theme: '', textDue: '', adsDue: '' };
/** Every month with a theme, a deadline or an item this person may open. */
export const usedMonths = (actor: Actor): string[] => {
  const w = works(actor);
  return (getDb().prepare(`SELECT month FROM magazine_months WHERE theme || text_due || ads_due <> ''
    UNION SELECT COALESCE(ms.month, md.month) FROM (${w.sql}) w ${PLACED} WHERE COALESCE(ms.id, md.id) IS NOT NULL ORDER BY 1`).all(...w.args) as Row[]).map((r) => String(r.month));
};

export const version = (part: 'months' | 'sections'): number =>
  Number((getDb().prepare('SELECT version FROM magazine_versions WHERE part = ?').get(part) as Row | undefined)?.version ?? 0);

/** One write transaction (as groups.ts). */
function tx<T>(fn: () => T): T {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
const bump = (part: 'months' | 'sections', expected: number, userId: number) =>
  getDb().prepare(`INSERT INTO magazine_versions (part, version, updated_at, updated_by) VALUES (?, ?, ?, ?)
    ON CONFLICT (part) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at, updated_by = excluded.updated_by`).run(part, expected + 1, Date.now(), userId);

const oneLine = (v: unknown): string => String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();

export type Save = { status: 'saved' | 'unchanged' | 'conflict' | 'refused' } | { status: 'invalid'; error: string };

/** Themes and deadlines of several months at once, as typed. Version-checked, one transaction. */
export function saveMonths(rows: Month[], expected: number, userId: number, ip: string): Save {
  return tx((): Save => {
    if (!can(loadActor(userId), 'magazine.manage')) return { status: 'refused' };
    if (version('months') !== expected) return { status: 'conflict' };
    const now = listMonths(), months: string[] = [], fields = new Set<string>(), write: Month[] = [];
    for (const r of rows.slice(0, 200)) {
      if (!validIssueMonth(r.month)) return { status: 'invalid', error: 'One of the months isn’t valid.' };
      const theme = oneLine(r.theme), textDue = r.textDue.trim(), adsDue = r.adsDue.trim();
      const name = monthName(r.month);
      if (theme.length > MAGAZINE_LIMITS.theme) return { status: 'invalid', error: `The theme for ${name} is longer than ${MAGAZINE_LIMITS.theme} characters.` };
      if ([textDue, adsDue].some((d) => d && !(validDay(d) && d >= '2000-01-01' && d <= `${lastMonth(chicagoDay())}-31`))) return { status: 'invalid', error: `A date for ${name} isn’t a real date.` };
      const was = now.get(r.month) ?? { month: r.month, theme: '', textDue: '', adsDue: '' };
      const changed = ([['theme', theme, was.theme], ['textDue', textDue, was.textDue], ['adsDue', adsDue, was.adsDue]] as const).filter(([, a, b]) => a !== b).map(([f]) => f);
      if (!changed.length) continue;
      changed.forEach((f) => fields.add(f));
      months.push(r.month);
      write.push({ month: r.month, theme, textDue, adsDue });
    }
    if (!write.length) return { status: 'unchanged' };
    const put = getDb().prepare(`INSERT INTO magazine_months (month, theme, text_due, ads_due) VALUES (?, ?, ?, ?)
      ON CONFLICT (month) DO UPDATE SET theme = excluded.theme, text_due = excluded.text_due, ads_due = excluded.ads_due`);
    for (const m of write) put.run(m.month, m.theme, m.textDue, m.adsDue);
    bump('months', expected, userId);
    audit('magazine.months', { userId, target: 'site:magazine', detail: { version: expected + 1, months, fields: [...fields] }, ip });
    return { status: 'saved' };
  });
}

export interface SectionsChange {
  /** Typed names, by key. */
  names: Map<string, string>;
  action: { do: 'save' | 'common' } | { do: 'add'; name: string } | { do: 'up' | 'down' | 'hide' | 'show' | 'remove'; key: string };
}

/** A key made once from the name. Removed sections keep theirs, so none is ever used twice. */
function newKey(name: string): string {
  const base = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'section';
  const taken = getDb().prepare('SELECT 1 FROM magazine_sections WHERE key = ?');
  let key = base;
  for (let n = 2; taken.get(key); n++) key = `${base}-${n}`;
  return key;
}

class Refused extends Error {}
const refuse = (text: string): never => { throw new Refused(text); };
const checkName = (name: string) => {
  if (!name) refuse('Give every section a name.');
  if (name.length > MAGAZINE_LIMITS.name) refuse(`A name is longer than ${MAGAZINE_LIMITS.name} characters.`);
};

/** One save of the sections screen: the names as typed, then the button pressed. */
export function saveSections(change: SectionsChange, expected: number, userId: number, ip: string): Save {
  try {
    return tx((): Save => {
      const db = getDb();
      if (!can(loadActor(userId), 'magazine.manage')) return { status: 'refused' };
      if (version('sections') !== expected) return { status: 'conflict' };
      const list = listSections(), fields = new Set<string>(), ids = new Set<string>();
      for (const s of list) {
        const typed = change.names.get(s.key);
        if (typed === undefined) continue;
        const name = oneLine(typed);
        if (name === s.name) continue;
        checkName(name);
        s.name = name;
        db.prepare('UPDATE magazine_sections SET name = ? WHERE key = ?').run(name, s.key);
        fields.add('name');
        ids.add(s.key);
      }
      const add = (name: string) => {
        checkName(name);
        if (list.length >= MAGAZINE_LIMITS.sections) refuse(`A magazine can have at most ${MAGAZINE_LIMITS.sections} sections.`);
        const key = newKey(name);
        db.prepare('INSERT INTO magazine_sections (key, name, position) VALUES (?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM magazine_sections))').run(key, name);
        list.push({ key, name, hidden: false });
        fields.add('added');
        ids.add(key);
      };
      const a = change.action;
      if (a.do === 'add') add(oneLine(a.name));
      else if (a.do === 'common') { if (!list.length) COMMON_SECTIONS.forEach(add); }
      else if ('key' in a) {
        const at = list.findIndex((s) => s.key === a.key);
        if (at < 0) refuse('That section is no longer in the list.');
        const s = list[at];
        if (a.do === 'up' || a.do === 'down') {
          const other = at + (a.do === 'up' ? -1 : 1);
          if (other >= 0 && other < list.length) {
            [list[at], list[other]] = [list[other], s];
            list.forEach((x, i) => db.prepare('UPDATE magazine_sections SET position = ? WHERE key = ?').run(i + 1, x.key));
            fields.add('order');
            ids.add(s.key);
          }
        } else if (a.do === 'remove') {
          if (usedSections().has(s.key)) refuse(`${s.name} is used by items, so it can be hidden but not removed.`);
          db.prepare('UPDATE magazine_sections SET removed_at = ? WHERE key = ?').run(Date.now(), s.key);
          list.splice(at, 1);
          fields.add('removed');
          ids.add(s.key);
        } else if (s.hidden !== (a.do === 'hide')) {
          db.prepare('UPDATE magazine_sections SET hidden = ? WHERE key = ?').run(a.do === 'hide' ? 1 : 0, s.key);
          fields.add(a.do === 'hide' ? 'hidden' : 'shown');
          ids.add(s.key);
        }
      }
      if (new Set(list.map((s) => s.name.toLowerCase())).size !== list.length) refuse('You already have that section.');
      if (!fields.size) return { status: 'unchanged' };
      bump('sections', expected, userId);
      audit('magazine.sections', { userId, target: 'site:magazine', detail: { version: expected + 1, fields: [...fields], ids: [...ids] }, ip });
      return { status: 'saved' };
    });
  } catch (err) {
    if (err instanceof Refused) return { status: 'invalid', error: err.message };
    throw err;
  }
}

// ---- Items ----

/** How a form names an item: a draft ("d:12") or a story's address ("s:a-story"). Either finds the same placement. */
export const workKey = (draftId: number | null, slug: string | null): string => (slug ? `s:${slug}` : `d:${draftId}`);

interface Found { draftId: number | null; slug: string | null; draft: ReturnType<typeof loadDraftItem>; story: ReturnType<typeof storyItem> | null }

/** The open draft and the live story behind a form's `work`, or null. */
function findWork(work: string): Found | null {
  const m = /^(?:d:(\d{1,12})|s:([a-z0-9-]{1,200}))$/.exec(work);
  if (!m) return null;
  const db = getDb();
  const row = (m[1] ? db.prepare('SELECT id, slug FROM drafts WHERE id = ?').get(Number(m[1])) : db.prepare('SELECT id, slug FROM drafts WHERE slug = ?').get(m[2])) as Row | undefined;
  const slug = m[2] ?? (typeof row?.slug === 'string' ? row.slug : null);
  const story = slug ? (db.prepare('SELECT section, status, draft FROM stories WHERE slug = ?').get(slug) as Row | undefined) : undefined;
  const draftId = row ? Number(row.id) : null;
  if (draftId === null && !story) return null;
  const item = draftId === null ? null : loadDraftItem(draftId);
  return {
    draftId, slug,
    draft: item && (item.status === 'new' || item.status === 'in_review') ? item : null,
    story: story && story.status === 'live' && Number(story.draft) === 0 ? storyItem(slug!, String(story.section)) : null,
  };
}

export interface Placement { month: string; section: string }
const NOWHERE: Placement = { month: '', section: '' };
/** What a form sends back so a change made meanwhile is noticed. */
export const placementToken = (p: Placement): string => `${p.month}|${p.section}`;

const rowsOf = (f: Found) => getDb().prepare('SELECT id, month, section_key, position FROM magazine_items WHERE slug = ? OR draft_id = ?').all(f.slug, f.draftId) as Row[];
const asPlacement = (r: Row | undefined): Placement => (r ? { month: String(r.month), section: String(r.section_key) } : NOWHERE);

export interface Placing { placement: Placement; mayPlace: boolean }
/** An item's month and section as a person sees them, or null when they may not see the magazine or the item. */
export function placing(actor: Actor, work: string): Placing | null {
  if (!magazineOn() || !can(actor, 'magazine.view')) return null;
  const f = findWork(work);
  const may = f ? decidePlacing(actor, f.draft, f.story) : 'hidden';
  return !f || may === 'hidden' ? null : { placement: asPlacement(rowsOf(f)[0]), mayPlace: may === 'ok' };
}

export type Placed = 'saved' | 'unchanged' | 'conflict' | 'hidden' | 'refused' | 'bad' | 'elsewhere';

/**
 * Put an item in a month (and perhaps a section), move it, or take it out (`month` ''). `was` is what the form showed;
 * without it (an "add" button) the section is kept when none is given. `onlyNew` leaves an item of another month where it is.
 */
export function place(userId: number, work: string, to: { month: string; section?: string }, ip: string, was?: string, onlyNew = false): Placed {
  return tx((): Placed => {
    const actor = loadActor(userId), f = findWork(work);
    if (!actor || !f) return 'hidden';
    const may = decidePlacing(actor, f.draft, f.story);
    if (may !== 'ok') return may;
    const rows = rowsOf(f), now = asPlacement(rows[0]);
    if (was !== undefined && was !== placementToken(now)) return 'conflict';
    if (to.month && !validIssueMonth(to.month)) return 'bad';
    if (onlyNew && now.month && now.month !== to.month) return 'elsewhere';
    const section = to.month ? to.section ?? now.section : '';
    if (section && section !== now.section && !sectionOptions().some((s) => s.key === section)) return 'bad';
    if (to.month === now.month && section === now.section) return 'unchanged';
    const db = getDb();
    for (const r of rows) db.prepare('DELETE FROM magazine_items WHERE id = ?').run(Number(r.id));
    if (to.month) {
      db.prepare(`INSERT INTO magazine_items (draft_id, slug, month, section_key, position)
        VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM magazine_items WHERE month = ?))`).run(f.slug ? null : f.draftId, f.slug, to.month, section, to.month);
    }
    const fields = [...(to.month !== now.month ? ['month'] : []), ...(section !== now.section ? ['section'] : [])];
    audit('magazine.place', { userId, target: f.draft ? `draft:${f.draftId}` : `story:${f.slug}`, detail: { fields }, ip });
    return 'saved';
  });
}

/** One step up or down among the items of its section that the person can see. */
export function move(userId: number, work: string, dir: 'up' | 'down', ip: string, was?: string): Placed {
  return tx((): Placed => {
    const actor = loadActor(userId), f = findWork(work);
    if (!actor || !f || decidePlacing(actor, f.draft, f.story) === 'hidden') return 'hidden';
    if (!can(actor, 'magazine.manage')) return 'refused';
    const mine = rowsOf(f)[0];
    if (!mine || (was !== undefined && was !== placementToken(asPlacement(mine)))) return 'conflict';
    const db = getDb(), section = String(mine.section_key), month = String(mine.month);
    const seen = new Set(monthItems(actor, month).filter((i) => i.section === section).map((i) => i.rowId));
    const all = (db.prepare('SELECT id FROM magazine_items WHERE month = ? AND section_key = ? ORDER BY position, id').all(month, section) as Row[]).map((r) => Number(r.id));
    const at = all.indexOf(Number(mine.id));
    let other = at;
    do other += dir === 'up' ? -1 : 1; while (other >= 0 && other < all.length && !seen.has(all[other]));
    if (at < 0 || other < 0 || other >= all.length) return 'unchanged';
    [all[at], all[other]] = [all[other], all[at]];
    const put = db.prepare('UPDATE magazine_items SET position = ? WHERE id = ?');
    all.forEach((id, i) => put.run(i + 1, id));
    audit('magazine.place', { userId, target: f.draft ? `draft:${f.draftId}` : `story:${f.slug}`, detail: { fields: ['order'] }, ip });
    return 'saved';
  });
}

// ---- What a screen lists ----

/**
 * One row for each work the person may open: a live story they see, or an open draft that is no such story's. The scopes
 * are the Content list's own (drafts.ts, story-store.ts), so nothing else can be listed or counted.
 */
const works = (actor: Actor): Limit => worksIn(scopeCond(can(actor, 'story.list') ? storyScope(actor) : 'none'), scopeSql(draftScope(actor)));
interface Limit { sql: string; args: (string | number)[] }
const EVERY: Limit = { sql: '', args: [] };
function worksIn(stories: Limit, drafts: Limit): Limit {
  const live = `s.status = 'live' AND s.draft = 0${stories.sql ? ` AND ${stories.sql}` : ''}${hiddenKindSql('s.')}`;
  return {
    sql: `SELECT s.id AS sid, d.id AS did, s.slug AS slug, s.title AS title, s.group_key AS grp, ${PUB_KIND_SQL} AS kind, s.updated_at AS changed
        FROM stories s LEFT JOIN drafts d ON d.slug = s.slug WHERE ${live}
      UNION ALL
      SELECT NULL, d.id, d.slug, d.title, ${DRAFT_GROUP_SQL}, ${KIND_SQL}, d.updated_at
        FROM drafts d WHERE d.status IN ('new', 'in_review')${drafts.sql ? ` AND ${drafts.sql}` : ''}${hiddenKindSql('d.')}
          AND NOT EXISTS (SELECT 1 FROM stories s WHERE s.slug = d.slug AND ${live})`,
    args: [...stories.args, ...drafts.args, ...stories.args],
  };
}
const PLACED = 'LEFT JOIN magazine_items ms ON ms.slug = w.slug LEFT JOIN magazine_items md ON md.draft_id = w.did';

export interface Item {
  rowId: number;
  work: string;
  section: string;
  sid: number | null;
  /** Only when the person may open that draft. */
  draftId: number | null;
  title: string;
  group: string;
  kind: string;
  /** In plain words, and whether the text is final. */
  state: 'Text is final' | 'Still to check' | 'Still a draft';
  /** A live story whose open draft the person may see: the text here is the live one. */
  waiting: boolean;
  mayPlace: boolean;
}

/** The month's items the person may open, in section order as listed, each section in its own order. */
export function monthItems(actor: Actor, month: string): Item[] {
  if (!can(actor, 'magazine.view') || !validMonth(month)) return [];
  const w = works(actor);
  const found = getDb().prepare(`SELECT COALESCE(ms.id, md.id) AS row_id, COALESCE(ms.section_key, md.section_key) AS section, COALESCE(ms.position, md.position) AS position,
      w.sid, w.did, w.slug, w.title, w.grp, w.kind, d.status, d.publish_at, ${REVIEW_SQL} AS review
    FROM (${w.sql}) w ${PLACED} LEFT JOIN drafts d ON d.id = w.did
    WHERE COALESCE(ms.month, md.month) = ? ORDER BY position, row_id`).all(...w.args, month) as Row[];
  const manages = can(actor, 'magazine.manage');
  const order = new Map(listSections().map((s, i) => [s.key, i]));
  return found.map((r): Item => {
    const sid = r.sid === null ? null : Number(r.sid), did = r.did === null ? null : Number(r.did);
    const open = r.status === 'new' || r.status === 'in_review';
    // A live story's draft may be outside what this person can open.
    const draft = did !== null && open ? loadDraftItem(did) : null;
    const sees = !!draft && can(actor, 'draft.view', draft);
    const state = sid !== null || r.publish_at !== null || r.review === 'approved' ? 'Text is final' : r.review === 'submitted' ? 'Still to check' : 'Still a draft';
    const work = workKey(did, r.slug === null ? null : String(r.slug));
    return {
      rowId: Number(r.row_id), work, section: String(r.section), sid, draftId: sees ? did : null, title: String(r.title || 'Untitled story'),
      group: String(r.grp ?? ''), kind: String(r.kind ?? ''), state, waiting: sid !== null && sees,
      mayPlace: manages || (() => { const f = findWork(work); return !!f && decidePlacing(actor, f.draft, f.story) === 'ok'; })(),
    };
  }).sort((a, b) => (order.get(a.section) ?? order.size) - (order.get(b.section) ?? order.size));
}

export const UNPLACED_PER_PAGE = 25;
export interface Unplaced { rows: { work: string; title: string; group: string; mayPlace: boolean }[]; total: number; page: number; pages: number }

/** Items the person may open that are in no month, latest changed first. */
export function unplaced(actor: Actor, q: string, page: number): Unplaced {
  const none = { rows: [], total: 0, page: 1, pages: 1 };
  if (!can(actor, 'magazine.view')) return none;
  const w = works(actor);
  const text = q.trim().slice(0, 200);
  const where = `WHERE ms.id IS NULL AND md.id IS NULL${text ? " AND w.title LIKE ? ESCAPE '\\'" : ''}`;
  const args = [...w.args, ...(text ? [`%${text.replace(/[\\%_]/g, '\\$&')}%`] : [])];
  const from = `FROM (${w.sql}) w ${PLACED} ${where}`;
  const total = Number((getDb().prepare(`SELECT COUNT(*) AS n ${from}`).get(...args) as Row).n);
  const pages = Math.max(1, Math.ceil(total / UNPLACED_PER_PAGE));
  const at = Math.min(Math.max(1, Math.trunc(page) || 1), pages);
  const found = getDb().prepare(`SELECT w.did, w.slug, w.title, w.grp ${from} ORDER BY w.changed DESC, w.did, w.sid LIMIT ? OFFSET ?`)
    .all(...args, UNPLACED_PER_PAGE, (at - 1) * UNPLACED_PER_PAGE) as Row[];
  return {
    total, page: at, pages,
    rows: found.map((r) => {
      const work = workKey(r.did === null ? null : Number(r.did), r.slug === null ? null : String(r.slug));
      const f = findWork(work);
      return { work, title: String(r.title || 'Untitled story'), group: String(r.grp ?? ''), mayPlace: !!f && decidePlacing(actor, f.draft, f.story) === 'ok' };
    }),
  };
}

/** A list's month filter: a month, `none`, else '' (any), and always '' while the feature is off. */
export const monthFilter = (v: unknown): string => (magazineOn() && typeof v === 'string' && (v === 'none' || validIssueMonth(v)) ? v : '');

/** The condition of that filter, for a work whose address and draft id are these two SQL expressions. */
export function monthSql(month: string, slug: string, draftId: string): { sql: string; args: string[] } {
  const found = (extra: string) => `EXISTS (SELECT 1 FROM magazine_items mi WHERE mi.slug = ${slug}${extra}) OR EXISTS (SELECT 1 FROM magazine_items mi WHERE mi.draft_id = ${draftId}${extra})`;
  return month === 'none' ? { sql: `NOT (${found('')})`, args: [] } : { sql: `(${found(' AND mi.month = ?')})`, args: [month, month] };
}
