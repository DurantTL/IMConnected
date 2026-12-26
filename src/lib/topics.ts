// Topics and story series (issue #190). The list starts empty and is only what Editors and administrators type. A story
// holds ids (stories.topics, series_id, series_part); a draft holds its own choice, or NULL for "whatever the story has".
// Nothing about an entry is public unless it is not hidden AND a live story uses it. Topics can be merged: an id that was
// merged away keeps meaning the target (topic_merges), and the old address redirects (profile_slugs).
import { featureOn, hiddenKindSql } from './features';
import { createHash } from 'node:crypto';
import { getDb } from './db';
import { audit } from './auth/audit';
import { invalidateStories } from './public-cache';
import { userMay } from './draft-access';
import { can, type Actor } from './permissions';
import { bylineKey, validProfileSlug } from './byline';
import { freshSlug, inTransaction, oneLine, rememberSlug } from './profile-store';
import { byRank } from './public-languages';
import { effective, languagesOn, mainLanguage, storySetSql } from './translations';
import { TAG_LIMITS, TOPICS_MAX, tagIds, tagNameKey } from './topic-rules';

export type TagKind = 'topic' | 'series';
/** Fixed table names, never input. */
const TABLE = { topic: 'topics', series: 'series' } as const;
const WORD = { topic: 'topic', series: 'series' } as const;

export interface Tag {
  id: number;
  slug: string;
  name: string;
  description: string;
  hidden: boolean;
  updatedAt: number;
}

type Row = Record<string, unknown>;
const toTag = (r: Row): Tag => ({ id: Number(r.id), slug: String(r.slug), name: String(r.name), description: String(r.description), hidden: Number(r.hidden) === 1, updatedAt: Number(r.updated_at) });

export function getTag(kind: TagKind, id: number): Tag | null {
  const r = getDb().prepare(`SELECT * FROM ${TABLE[kind]} WHERE id = ?`).get(id) as Row | undefined;
  return r ? toTag(r) : null;
}
export const listTags = (kind: TagKind): Tag[] =>
  (getDb().prepare(`SELECT * FROM ${TABLE[kind]}`).all() as Row[]).map(toTag).sort((a, b) => a.name.localeCompare(b.name, 'en') || a.id - b.id);

/** Who may newly choose this for a story (and so also see that a draft has it). */
export const mayChooseTag = (actor: Actor | null | undefined, tag: Tag): boolean => !tag.hidden || can(actor, 'topic.manage');
export const choosableTags = (actor: Actor | null | undefined, kind: TagKind): Tag[] => listTags(kind).filter((t) => mayChooseTag(actor, t));

/** Stored or posted topic ids as they read now: merged ones become their target, and ids of nothing are dropped. */
export function resolveTopics(value: unknown): number[] {
  const ids = tagIds(value);
  if (!ids.length) return [];
  const db = getDb();
  const merged = db.prepare('SELECT into_id FROM topic_merges WHERE from_id = ?');
  const exists = db.prepare('SELECT 1 FROM topics WHERE id = ?');
  return tagIds(ids.map((id) => Number((merged.get(id) as { into_id: number } | undefined)?.into_id ?? id)).filter((id) => exists.get(id)));
}

// ---- public ----

export interface PublicTag { slug: string; name: string }
export interface SeriesPlace extends PublicTag {
  /** The story's place among the live parts, 1 based, and how many live parts there are. */
  part: number;
  total: number;
  prev?: { slug: string; title: string };
  next?: { slug: string; title: string };
}

interface PartRow { id: number; slug: string; title: string; series_id: number; part: number; date: string; language: string; tset: string; first: number }
/** One place in a series: the version that stands for the story (the main-language one, else the oldest), and all of them. */
interface Place { shown: PartRow; versions: PartRow[] }

/**
 * The live parts of every series (or of one) in their public order. Issue #271: versions of one story in the same series
 * are one part, at the place of the version that stands for it.
 */
function seriesRuns(only?: number): Map<number, Place[]> {
  const versions = languagesOn(), main = versions ? mainLanguage() : '';
  const rows = getDb().prepare(`SELECT s.id, s.slug, s.title, s.series_id, s.series_part AS part, s.date, s.language, ${storySetSql('s')} AS tset, COALESCE(s.first_live_at, s.published_at) AS first
    FROM stories s WHERE ${only === undefined ? 's.series_id > 0' : 's.series_id = ?'} AND s.status = 'live' AND s.draft = 0${hiddenKindSql('s.')} ORDER BY s.series_id, s.series_part, s.date, s.published_at, s.slug`)
    .all(...(only === undefined ? [] : [only])) as unknown as PartRow[];
  const code = (r: PartRow) => ({ ...r, code: effective(r.language, main) });
  const sets = new Map<string, PartRow[]>();
  const key = (r: PartRow) => `${r.series_id} ${versions ? r.tset : r.id}`;
  for (const r of rows) { const list = sets.get(key(r)); if (list) list.push(r); else sets.set(key(r), [r]); }
  for (const list of sets.values()) if (list.length > 1) list.sort((a, b) => byRank(code(a), code(b), main));
  const runs = new Map<number, Place[]>();
  for (const r of rows) {
    const list = sets.get(key(r))!;
    if (list[0] !== r) continue;
    const run = runs.get(Number(r.series_id));
    if (run) run.push({ shown: r, versions: list }); else runs.set(Number(r.series_id), [{ shown: r, versions: list }]);
  }
  return runs;
}

/**
 * What public stories are marked with. Parts of a series are ordered by part number, then date (earlier first), then when
 * published; "Part 2 of 4" is the place in that order among live parts, never the typed number.
 */
export function publicTagLinks(): { topics: Map<number, PublicTag>; series: Map<string, SeriesPlace> } {
  if (!featureOn('topics')) return { topics: new Map(), series: new Map() }; // issue #296
  const topics = new Map(listTags('topic').filter((t) => !t.hidden).map((t) => [t.id, { slug: t.slug, name: t.name }]));
  const runs = seriesRuns();
  const series = new Map<string, SeriesPlace>();
  const link = (p: Place | undefined) => p && { slug: p.shown.slug, title: p.shown.title };
  for (const t of listTags('series')) {
    const run = t.hidden ? [] : runs.get(t.id) ?? [];
    run.forEach((place, i) => { for (const v of place.versions) series.set(v.slug, { slug: t.slug, name: t.name, part: i + 1, total: run.length, prev: link(run[i - 1]), next: link(run[i + 1]) }); });
  }
  return { topics, series };
}

/** A not-hidden entry by address. Whether it has a live story is the caller's question (getPublicTag()). */
export function visibleTag(kind: TagKind, slug: string | undefined): Tag | null {
  if (!validProfileSlug(slug)) return null;
  const r = getDb().prepare(`SELECT * FROM ${TABLE[kind]} WHERE slug = ? AND hidden = 0`).get(slug) as Row | undefined;
  return r ? toTag(r) : null;
}

/** The address of the topic an old, merged-away address now means, or null. */
export function mergedInto(slug: string | undefined): Tag | null {
  if (!validProfileSlug(slug)) return null;
  const r = getDb().prepare("SELECT t.* FROM profile_slugs p JOIN topics t ON t.id = p.profile_id WHERE p.kind = 'topic' AND p.slug = ? AND t.slug <> p.slug AND t.hidden = 0").get(slug) as Row | undefined;
  return r ? toTag(r) : null;
}

// ---- the dashboard lists ----

/** Every story that holds a topic or a series: live ones counted for the lists. */
export function liveCounts(kind: TagKind): Map<number, number> {
  const out = new Map<number, number>();
  const rows = getDb().prepare(`SELECT topics, series_id FROM stories WHERE status = 'live' AND draft = 0${hiddenKindSql()}`).all() as { topics: string; series_id: number | null }[];
  for (const r of rows) for (const id of kind === 'topic' ? tagIds(r.topics) : r.series_id ? [Number(r.series_id)] : []) out.set(id, (out.get(id) ?? 0) + 1);
  return out;
}

/** Live parts of one series in their public order, with the typed part number; versions of one story are one part. */
export const seriesParts = (id: number): { slug: string; title: string; part: number; date: string }[] =>
  (seriesRuns(id).get(id) ?? []).map(({ shown: { slug, title, part, date } }) => ({ slug, title, part, date }));

/**
 * Another live story already numbered `part` in this series? (Public information, so anyone editing may be warned.) A
 * version of the same story (`set`) shares its part, so it is not another one.
 */
export const partTaken = (seriesId: number, part: number, slug: string | null, set = ''): boolean =>
  !!getDb().prepare(`SELECT 1 FROM stories s WHERE s.series_id = ? AND s.series_part = ? AND s.status = 'live' AND s.draft = 0 AND s.slug <> ? AND ${storySetSql('s')} <> ?`).get(seriesId, part, slug ?? '', languagesOn() ? set : '');

/** The number after the highest one any story or draft uses in this series (at most 99). */
export function nextPart(seriesId: number): number {
  const r = getDb().prepare('SELECT MAX(p) AS p FROM (SELECT series_part AS p FROM stories WHERE series_id = ? UNION ALL SELECT series_part FROM drafts WHERE series_id = ?)').get(seriesId, seriesId) as { p: number | null };
  return Math.min(99, Number(r.p ?? 0) + 1);
}

/**
 * Any story (live or not) or draft that uses it, and for a topic an earlier merge into it (its old address leads here):
 * it can be hidden or merged, not deleted.
 */
export function tagInUse(kind: TagKind, id: number): boolean {
  const db = getDb();
  if (kind === 'series') return !!(db.prepare('SELECT 1 FROM stories WHERE series_id = ?').get(id) || db.prepare('SELECT 1 FROM drafts WHERE series_id = ?').get(id));
  if (db.prepare('SELECT 1 FROM topic_merges WHERE into_id = ?').get(id)) return true;
  return (db.prepare("SELECT topics FROM stories WHERE topics <> '[]' UNION ALL SELECT topics FROM drafts WHERE topics IS NOT NULL AND topics <> '[]'").all() as { topics: string }[]).some((r) => tagIds(r.topics).includes(id));
}

// ---- changes (Editors and administrators) ----

export interface TagInput { name: string; description: string; hidden: boolean }

export type TagResult =
  | { ok: true; id: number }
  | { ok: false; reason: 'invalid' | 'conflict' | 'gone' | 'in_use' | 'forbidden'; message: string };

const invalid = (message: string): TagResult => ({ ok: false, reason: 'invalid', message });
const FORBIDDEN: TagResult = { ok: false, reason: 'forbidden', message: 'You don’t have permission to do that.' };
const CONFLICT: TagResult = { ok: false, reason: 'conflict', message: 'Someone else changed this entry, so nothing was saved. Check what is shown now, then try again.' };
const GONE: TagResult = { ok: false, reason: 'gone', message: 'That entry no longer exists.' };

/** Text checked, never cut. */
function clean(kind: TagKind, input: TagInput) {
  const name = oneLine(input.name), description = oneLine(input.description);
  if (!name || !bylineKey(name)) return `Enter the name of the ${WORD[kind]}.`;
  if (name.length > TAG_LIMITS.name) return `The name can be up to ${TAG_LIMITS.name} characters.`;
  if (description.length > TAG_LIMITS.description) return `The description can be up to ${TAG_LIMITS.description} characters.`;
  return { name, description, key: tagNameKey(name) };
}

const taken = (kind: TagKind, key: string, except = 0): boolean => !!getDb().prepare(`SELECT 1 FROM ${TABLE[kind]} WHERE name_key = ? AND id <> ?`).get(key, except);
const duplicate = (kind: TagKind) => invalid(`There is already a ${WORD[kind]} with that name (capital letters and spaces don’t make it a different one).`);

export function createTag(userId: number, kind: TagKind, name: string, description: string, ip?: string): TagResult {
  if (!userMay(userId, 'topic.manage')) return FORBIDDEN;
  const v = clean(kind, { name, description, hidden: false });
  if (typeof v === 'string') return invalid(v);
  const out = inTransaction((): TagResult => {
    if (taken(kind, v.key)) return duplicate(kind);
    const now = Date.now();
    const slug = freshSlug(kind, v.name);
    const id = Number(getDb().prepare(`INSERT INTO ${TABLE[kind]} (slug, name, name_key, description, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(slug, v.name, v.key, v.description, userId, now, now).lastInsertRowid);
    rememberSlug(kind, slug, id);
    audit(`${kind}.create`, { userId, target: `${kind}:${id}`, ip });
    return { ok: true, id };
  });
  if (out.ok) invalidateStories();
  return out;
}

/** The address never changes. */
export function updateTag(userId: number, kind: TagKind, id: number, expected: number, input: TagInput, ip?: string): TagResult {
  if (!userMay(userId, 'topic.manage')) return FORBIDDEN;
  const v = clean(kind, input);
  if (typeof v === 'string') return invalid(v);
  const out = inTransaction((): TagResult => {
    const cur = getTag(kind, id);
    if (!cur) return GONE;
    if (cur.updatedAt !== expected) return CONFLICT;
    if (taken(kind, v.key, id)) return duplicate(kind);
    const changed = [cur.name !== v.name && 'name', cur.description !== v.description && 'description', cur.hidden !== input.hidden && 'hidden'].filter(Boolean);
    if (!changed.length) return { ok: true, id };
    getDb().prepare(`UPDATE ${TABLE[kind]} SET name = ?, name_key = ?, description = ?, hidden = ?, updated_at = ? WHERE id = ?`)
      .run(v.name, v.key, v.description, input.hidden ? 1 : 0, Math.max(Date.now(), cur.updatedAt + 1), id);
    audit(`${kind}.update`, { userId, target: `${kind}:${id}`, ip, detail: { changed } });
    return { ok: true, id };
  });
  if (out.ok) invalidateStories();
  return out;
}

export function deleteTag(userId: number, kind: TagKind, id: number, expected: number, ip?: string): TagResult {
  if (!userMay(userId, 'topic.manage')) return FORBIDDEN;
  const out = inTransaction((): TagResult => {
    const cur = getTag(kind, id);
    if (!cur) return GONE;
    if (cur.updatedAt !== expected) return CONFLICT;
    if (tagInUse(kind, id)) return { ok: false, reason: 'in_use', message: kind === 'topic' ? 'Stories or drafts use this topic, or another was merged into it, so it can’t be deleted. Hide it or merge it instead.' : 'Stories or drafts are part of this series, so it can’t be deleted. Hide it instead.' };
    getDb().prepare(`DELETE FROM ${TABLE[kind]} WHERE id = ?`).run(id);
    audit(`${kind}.delete`, { userId, target: `${kind}:${id}`, ip });
    return { ok: true, id };
  });
  if (out.ok) invalidateStories();
  return out;
}

// ---- merging topics ----

export interface MergePreview {
  from: Tag;
  into: Tag;
  live: number;
  offline: number;
  drafts: number;
  openDrafts: number;
  /** What the person saw: both entries and which stories and drafts hold the one being merged. */
  fingerprint: string;
}

type Holder = { slug: string; topics: string; status: string; draft: number; rev: number };
type DraftHolder = { id: number; topics: string; status: string };
const storiesWith = (id: number): Holder[] => (getDb().prepare("SELECT slug, topics, status, draft, rev FROM stories WHERE topics <> '[]' ORDER BY slug").all() as Holder[]).filter((r) => tagIds(r.topics).includes(id));
const draftsWith = (id: number): DraftHolder[] => (getDb().prepare("SELECT id, topics, status FROM drafts WHERE topics IS NOT NULL AND topics <> '[]' ORDER BY id").all() as DraftHolder[]).filter((r) => tagIds(r.topics).includes(id));

function preview(fromId: number, intoId: number): MergePreview | null {
  const from = getTag('topic', fromId), into = getTag('topic', intoId);
  if (!from || !into || from.id === into.id) return null;
  const stories = storiesWith(from.id), drafts = draftsWith(from.id);
  const live = stories.filter((s) => s.status === 'live' && Number(s.draft) === 0);
  const seen = JSON.stringify([from.id, from.updatedAt, into.id, into.updatedAt, stories.map((s) => [s.slug, s.status]), drafts.map((d) => d.id)]);
  return {
    from, into, live: live.length, offline: stories.length - live.length, drafts: drafts.length,
    openDrafts: drafts.filter((d) => d.status === 'new' || d.status === 'in_review').length,
    fingerprint: createHash('sha256').update(seen).digest('hex'),
  };
}
export const mergePreview = preview;

/**
 * Put every story and draft of `from` under `into`, in one transaction, only if nothing changed since the preview. Only the
 * topic list (and each story's `rev`) changes: never a draft's version, a story's dates or edited_at, so an editor with the
 * draft open gets no conflict, and their tab's old id still means the target.
 */
export function mergeTopics(userId: number, fromId: number, intoId: number, fingerprint: string, ip?: string): TagResult {
  if (!userMay(userId, 'topic.manage')) return FORBIDDEN;
  const out = inTransaction((): TagResult => {
    const now = preview(fromId, intoId);
    if (!now) return GONE;
    if (now.fingerprint !== fingerprint) return { ok: false, reason: 'conflict', message: 'Something changed since you looked, so nothing was merged. Check the numbers below, then merge again.' };
    const db = getDb();
    const swap = (stored: string) => JSON.stringify(tagIds(tagIds(stored).map((id) => (id === fromId ? intoId : id))));
    const stories = storiesWith(fromId), drafts = draftsWith(fromId);
    for (const s of stories) {
      db.prepare('UPDATE stories SET topics = ?, rev = rev + 1 WHERE slug = ?').run(swap(s.topics), s.slug);
      // Undoing "link existing stories" compares rev: a step that was current stays current.
      db.prepare('UPDATE profile_link_items SET rev = rev + 1 WHERE slug = ? AND rev = ? AND batch_id IN (SELECT id FROM profile_link_batches WHERE undone_at IS NULL)').run(s.slug, s.rev);
    }
    for (const d of drafts) db.prepare('UPDATE drafts SET topics = ? WHERE id = ?').run(swap(d.topics), d.id);
    db.prepare('UPDATE topic_merges SET into_id = ? WHERE into_id = ?').run(intoId, fromId);
    db.prepare('INSERT INTO topic_merges (from_id, into_id) VALUES (?, ?)').run(fromId, intoId);
    db.prepare("UPDATE profile_slugs SET profile_id = ? WHERE kind = 'topic' AND profile_id = ?").run(intoId, fromId);
    db.prepare('DELETE FROM topics WHERE id = ?').run(fromId);
    audit('topic.merge', { userId, target: `topic:${intoId}`, ip, detail: { from: fromId, into: intoId, stories: stories.length, drafts: drafts.length } });
    return { ok: true, id: intoId };
  });
  if (out.ok) invalidateStories();
  return out;
}

export { TOPICS_MAX };
