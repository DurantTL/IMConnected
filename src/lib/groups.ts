// Conferences, regions or whatever an organization calls the groups that share its site (issue #267, migration 077).
// This module reads and writes the list; src/lib/permissions.ts alone decides what a group lets a person do.
// Everything here is kept while the feature is off: callers ask groupsOn() before showing or taking a choice.
import { getDb } from './db';
import { audit } from './auth/audit';
import { featureOn, hiddenKindSql } from './features';
import { invalidateStories } from './public-cache';
import { addressFree } from './sections';
import { loadActor } from './draft-access';
import { holdsAll } from './permissions';

export const GROUP_LIMITS = { count: 60, name: 80, shortName: 30, word: 30 } as const;
export const DEFAULT_WORDS = { word: 'Conference', plural: 'Conferences' } as const;

export interface Group { key: string; name: string; shortName: string; retired: boolean }

export const groupsOn = (): boolean => featureOn('groups');

export function groupSettings(): { word: string; plural: string; version: number; sectionFilter: boolean } {
  const row = getDb().prepare('SELECT version, word, plural, section_filter FROM group_settings WHERE id = 1').get() as { version: number; word: string; plural: string; section_filter: number } | undefined;
  return row ? { word: row.word, plural: row.plural, version: row.version, sectionFilter: row.section_filter === 1 } : { ...DEFAULT_WORDS, version: 0, sectionFilter: false };
}
/** The organization's word for one group ("Conference"). */
export const groupWord = (): string => groupSettings().word;

/** Every group that has not been removed, retired ones included, in the order shown. */
export const listGroups = (): Group[] =>
  (getDb().prepare('SELECT key, name, short_name, retired_at FROM site_groups WHERE removed_at IS NULL ORDER BY position, key').all() as { key: string; name: string; short_name: string; retired_at: number | null }[])
    .map((g) => ({ key: g.key, name: g.name, shortName: g.short_name, retired: g.retired_at !== null }));
/** The groups that can be chosen now. */
export const currentGroups = (): Group[] => listGroups().filter((g) => !g.retired);
export const groupNames = (): Map<string, string> => new Map(listGroups().map((g) => [g.key, g.name]));
/** The names readers and feeds may see: none while the feature is off. A list reads them once and passes them on. */
export const publicGroupNames = (): Map<string, string> => (groupsOn() ? groupNames() : new Map());
/** A story's group as readers and feeds see it: only while the feature is on and the group is still listed. */
export function publicGroup(key: string | undefined, names = publicGroupNames()): { key: string; name: string } | undefined {
  const name = key && names.get(key);
  return key && name ? { key, name } : undefined;
}
// ---------- public pages (issue #268) ----------
/** Every group page is under this address, whatever the organization calls its groups. */
export const GROUPS_SLUG = 'groups';
/** Are there group pages at all? A section added earlier with the address /groups/ keeps it, retired too (it leads on). */
export const groupPagesOn = (): boolean => groupsOn() && addressFree(GROUPS_SLUG);
/** Is the filter on section pages on? Unreadable counts as on, so nothing doubtful is kept in the page cache. */
export function groupFilterOn(): boolean {
  try { return groupsOn() && groupSettings().sectionFilter; } catch { return true; }
}
export const groupHref = (key: string): string => `/${GROUPS_SLUG}/${key}/`;
/** The listed groups, retired ones too, that have a live story: the ones with a page. */
export function liveGroupKeys(): Set<string> {
  if (!groupPagesOn()) return new Set();
  const rows = getDb().prepare(`SELECT DISTINCT s.group_key AS k FROM stories s JOIN site_groups g ON g.key = s.group_key AND g.removed_at IS NULL
    WHERE s.status = 'live' AND s.draft = 0${hiddenKindSql('s.')}`).all() as { k: string }[];
  return new Set(rows.map((r) => r.k));
}

/** What a list row shows before its other words: "Name · ", or nothing (none set, or the feature off). */
export function groupPrefixes(): (key: string) => string {
  const names = publicGroupNames();
  return (key) => (names.has(key) ? `${names.get(key)} · ` : '');
}
/** The words on a filter chip ("Conference: Name"). */
export const groupChip = (key: string): string => `${groupWord()}: ${key === 'none' ? 'None' : groupNames().get(key) ?? key}`;

/** May `key` be stored where `stored` is now? None and no change always; otherwise only a group in use, while the feature is on. */
export const groupAllowed = (key: string, stored = ''): boolean => key === stored || (groupsOn() && (key === '' || currentGroups().some((g) => g.key === key)));

/** The choices of a menu that now holds `stored`: the groups in use, plus the stored one even when it was retired. */
export const groupOptions = (stored = ''): Group[] => listGroups().filter((g) => !g.retired || g.key === stored);

/** A list's group filter: a listed key (retired ones too), `none`, else '' (any), and always '' while the feature is off. */
export const groupFilter = (v: unknown): string =>
  typeof v === 'string' && v && groupsOn() && (v === 'none' || listGroups().some((g) => g.key === v)) ? v : '';

/** How many items and people name each group: a group in use is retired, never removed. */
export function groupUse(): Map<string, { items: number; people: number }> {
  const out = new Map<string, { items: number; people: number }>();
  const at = (key: string) => out.get(key) ?? out.set(key, { items: 0, people: 0 }).get(key)!;
  const db = getDb();
  for (const r of db.prepare(`SELECT k, COUNT(*) AS n FROM (SELECT group_key AS k FROM stories WHERE group_key <> ''
      UNION ALL SELECT d.group_key FROM drafts d WHERE d.group_key <> '' AND NOT EXISTS (SELECT 1 FROM stories s WHERE s.slug = d.slug AND s.group_key = d.group_key)) GROUP BY k`).all() as { k: string; n: number }[]) at(r.k).items = Number(r.n);
  for (const r of db.prepare('SELECT group_key AS k, COUNT(*) AS n FROM user_groups GROUP BY group_key').all() as { k: string; n: number }[]) at(r.k).people = Number(r.n);
  return out;
}

const oneLine = (v: unknown): string => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();

export type GroupsSave = { status: 'saved' | 'unchanged' | 'conflict' } | { status: 'invalid'; error: string };

export interface GroupsChange {
  word: string;
  plural: string;
  /** Typed names, by key. A group without an entry keeps its own. */
  names: Map<string, { name: string; shortName: string }>;
  /** The filter on section pages (issue #268); left out, it stays as it is. */
  sectionFilter?: boolean;
  /** One button beside the list; 'add' carries the new name. */
  action: { do: 'save' } | { do: 'add'; name: string; shortName: string } | { do: 'up' | 'down' | 'retire' | 'restore' | 'remove'; key: string };
}

/** One write transaction (as drafts.tx(), which would make a circle of imports here). */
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

class Refused extends Error {}
const refuse = (text: string): never => { throw new Refused(text); };

function checkName(name: string, shortName: string, word: string): void {
  if (!/[\p{L}\p{N}]/u.test(name)) refuse(`Give every ${word.toLowerCase()} a name.`);
  if (name.length > GROUP_LIMITS.name) refuse(`A name is longer than ${GROUP_LIMITS.name} characters.`);
  if (shortName.length > GROUP_LIMITS.shortName) refuse(`A short name is longer than ${GROUP_LIMITS.shortName} characters.`);
}

/** A key made once from the name. Removed groups keep theirs, so none is ever used twice. */
function newKey(name: string): string {
  const base = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'group';
  const taken = getDb().prepare('SELECT 1 FROM site_groups WHERE key = ?');
  // "none" is what the menus and filters call having no group.
  let key = base === 'none' ? 'none-group' : base;
  for (let n = 2; taken.get(key); n++) key = `${base}-${n}`;
  return key;
}

/** One save of the screen: the words, the names as typed, then the button pressed. Version-checked, one transaction. */
export function saveGroups(change: GroupsChange, expected: number, userId: number, ip: string): GroupsSave {
  let result: GroupsSave;
  try {
    result = tx((): GroupsSave => {
      const db = getDb(), now = groupSettings();
      if (now.version !== expected) return { status: 'conflict' };
      const word = oneLine(change.word), plural = oneLine(change.plural);
      if (!word || !plural) refuse('Say what you call one, and more than one.');
      if (word.length > GROUP_LIMITS.word || plural.length > GROUP_LIMITS.word) refuse(`The word is longer than ${GROUP_LIMITS.word} characters.`);
      const fields = new Set<string>(), ids = new Set<string>();
      if (word !== now.word) fields.add('word');
      if (plural !== now.plural) fields.add('plural');
      const sectionFilter = change.sectionFilter ?? now.sectionFilter;
      if (sectionFilter !== now.sectionFilter) fields.add('sectionFilter');
      const list = listGroups();
      for (const g of list) {
        const typed = change.names.get(g.key);
        if (!typed) continue;
        const name = oneLine(typed.name), shortName = oneLine(typed.shortName);
        if (name === g.name && shortName === g.shortName) continue;
        checkName(name, shortName, word);
        if (name !== g.name) fields.add('name');
        if (shortName !== g.shortName) fields.add('shortName');
        ids.add(g.key);
        Object.assign(g, { name, shortName });
        db.prepare('UPDATE site_groups SET name = ?, short_name = ? WHERE key = ?').run(name, shortName, g.key);
      }
      const a = change.action;
      if (a.do === 'add') {
        const name = oneLine(a.name), shortName = oneLine(a.shortName);
        checkName(name, shortName, word);
        if (list.length >= GROUP_LIMITS.count) refuse(`A site can have at most ${GROUP_LIMITS.count}.`);
        const key = newKey(name);
        db.prepare('INSERT INTO site_groups (key, name, short_name, position) VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM site_groups))').run(key, name, shortName);
        list.push({ key, name, shortName, retired: false });
        ids.add(key);
        fields.add('added');
      } else if (a.do !== 'save') {
        const at = list.findIndex((g) => g.key === a.key);
        if (at < 0) refuse('That one is no longer in the list.');
        const g = list[at];
        if (a.do === 'up' || a.do === 'down') {
          const other = at + (a.do === 'up' ? -1 : 1);
          if (other >= 0 && other < list.length) {
            [list[at], list[other]] = [list[other], g];
            list.forEach((x, i) => db.prepare('UPDATE site_groups SET position = ? WHERE key = ?').run(i + 1, x.key));
            fields.add('order');
            ids.add(g.key);
          }
        } else if (a.do === 'remove') {
          if (groupUse().has(g.key)) refuse(`${g.name} is in use, so it can be retired but not removed.`);
          db.prepare('UPDATE site_groups SET removed_at = ? WHERE key = ?').run(Date.now(), g.key);
          list.splice(at, 1);
          fields.add('removed');
          ids.add(g.key);
        } else if (g.retired !== (a.do === 'retire')) {
          // Retiring takes rights from everyone in the group and using it again gives them back, so it is a change of their
          // rights: nobody makes it for themselves, or for someone who holds more (administrators may).
          const actor = loadActor(userId);
          if (actor?.role !== 'admin') {
            const people = (db.prepare('SELECT user_id FROM user_groups WHERE group_key = ?').all(g.key) as { user_id: number }[]).map((r) => Number(r.user_id));
            if (people.includes(userId)) refuse(`You are in ${g.name}, so this would change your own rights. Ask an administrator.`);
            if (!people.every((id) => { const p = loadActor(id); return !p || holdsAll(actor, p); })) refuse(`Someone in ${g.name} holds more than you do. Ask an administrator.`);
          }
          db.prepare('UPDATE site_groups SET retired_at = ? WHERE key = ?').run(a.do === 'retire' ? Date.now() : null, g.key);
          fields.add(a.do === 'retire' ? 'retired' : 'restored');
          ids.add(g.key);
        }
      }
      if (new Set(list.map((g) => g.name.toLowerCase())).size !== list.length) refuse('You already have that one.');
      if (!fields.size) return { status: 'unchanged' };
      db.prepare(`INSERT INTO group_settings (id, version, word, plural, section_filter, updated_at, updated_by) VALUES (1, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET version = excluded.version, word = excluded.word, plural = excluded.plural, section_filter = excluded.section_filter, updated_at = excluded.updated_at, updated_by = excluded.updated_by`).run(expected + 1, word, plural, sectionFilter ? 1 : 0, Date.now(), userId);
      // The built-in role is named with the organization's word, unless another role already has that name.
      db.prepare("UPDATE roles SET name = ?1 WHERE id = 'communicator' AND NOT EXISTS (SELECT 1 FROM roles WHERE lower(name) = lower(?1) AND id <> 'communicator')").run(`${word} communicator`);
      audit('groups.update', { userId, target: 'site:groups', detail: { version: expected + 1, fields: [...fields], ids: [...ids] }, ip });
      return { status: 'saved' };
    });
  } catch (err) {
    if (err instanceof Refused) return { status: 'invalid', error: err.message };
    throw err;
  }
  if (result.status === 'saved') invalidateStories();
  return result;
}
