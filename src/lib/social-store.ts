// Social posts (issue #277): the only reader and writer of `social_posts` and `social_marks`, and the one answer to who
// may see a post and which photos it may still show. Nothing here writes to a story, a draft or an edition, no photo is
// copied, and nothing is ever posted or sent. Every write checks the person and the version again inside its transaction
// and audits ids and network keys only (never words or links).
import { getDb } from './db';
import { audit } from './auth/audit';
import { can, maySocialPost, socialReach, type Actor } from './permissions';
import { loadActor } from './draft-access';
import { tx } from './drafts';
import { resolveMediaFile } from './media';
import { getStoryBySlug, type Story } from './story-store';
import { featureOn, hiddenKindSql } from './features';
import { currentGroups, groupNames, groupsOn } from './groups';
import { getSection } from './sections';
import { siteUrl } from './draft-http';
import { shownName } from './last-change';
import { libraryFile, getLibraryItem, listLibrary, parseLibraryFilter } from './media-library';
import { getEdition, listEditions } from './newsletter-store';
import { chicagoLocalToMs, isChicagoGap } from './scheduled-publish';
import { cancelWaiting, hasUnsettled, openState, settlePosted } from './social-queue';
import { effective } from './translations';
import { imageSize } from './image-size';
import { chicagoDay } from './work-sql';
import { FIRST_MONTH, lastMonth } from './calendar-dates';
import { organization, zoneWords } from './organization';
import { NETWORKS, NET_KEYS, SOCIAL_SETS, TONES, WORDS_MAX, cutWhole, eventDay, isColors, isNet, isSet, postLink, startWords, type ColorKey, type NetKey, type SetKey, type ToneKey, type WordsFrom } from './social-rules';
import { ADDABLE, SOCIAL_LIMITS, emptyData, makeSet, makeSlide, photoBoxes, readData, recolor, setPhoto, setWords, slideKeys, wordBoxes, writeData, type Look, type PhotoRef, type PostData, type SetWords, type Slide } from './social-sets';

export type PostError = 'hidden' | 'forbidden' | 'invalid' | 'conflict' | 'newer';
export type Result<T> = { ok: true; value: T } | { ok: false; error: PostError; message: string };
export const MESSAGES: Record<PostError, string> = {
  hidden: 'That post was not found.', forbidden: 'You don’t have permission to do that.', invalid: 'That could not be saved.',
  conflict: 'Someone else saved this post first. What you have here was not saved.',
  newer: 'This post was made by a newer version of the site, so it can be looked at but not changed.',
};
const fail = <T>(error: PostError, message = ''): Result<T> => ({ ok: false, error, message: message || MESSAGES[error] });
type Row = Record<string, unknown>;

export interface Mark { network: NetKey; at: number; by: string; link: string }
export interface Post {
  id: number; title: string; sourceKind: 'story' | 'edition'; sourceRef: string; group: string; set: SetKey;
  data: PostData; newer: boolean; planAt: number | null; version: number; updatedAt: number; updatedByName: string; marks: Mark[];
}

const marksOf = (id: number): Mark[] =>
  (getDb().prepare('SELECT m.network, m.posted_at, m.link, u.name FROM social_marks m LEFT JOIN users u ON u.id = m.posted_by WHERE m.post_id = ?').all(id) as Row[])
    .flatMap((r) => (isNet(r.network) ? [{ network: r.network, at: Number(r.posted_at), by: shownName(r.name), link: String(r.link) }] : []))
    .sort((a, b) => NET_KEYS.indexOf(a.network) - NET_KEYS.indexOf(b.network));

function fromRow(r: Row): Post {
  const read = readData(String(r.data));
  const known = isSet(r.set_kind) && (r.source_kind === 'story' || r.source_kind === 'edition');
  return {
    id: Number(r.id), title: String(r.title), sourceKind: r.source_kind === 'edition' ? 'edition' : 'story', sourceRef: String(r.source_ref), group: String(r.group_key),
    set: isSet(r.set_kind) ? r.set_kind : 'news', data: read.data, newer: read.newer || !known, planAt: r.plan_at == null ? null : Number(r.plan_at), version: Number(r.version),
    updatedAt: Number(r.updated_at), updatedByName: shownName(r.by_name), marks: marksOf(Number(r.id)),
  };
}
const SELECT = 'SELECT p.*, u.name AS by_name FROM social_posts p LEFT JOIN users u ON u.id = p.updated_by';
const visible = (actor: Actor | null, group: string): boolean => {
  const reach = socialReach(actor);
  return reach === null || (group !== '' && reach.includes(group));
};
/** null = no such post for this person (the page answers 404). */
export function getPost(actor: Actor | null, id: number): Post | null {
  const r = getDb().prepare(`${SELECT} WHERE p.id = ?`).get(id) as Row | undefined;
  return r && visible(actor, String(r.group_key)) ? fromRow(r) : null;
}

export const PAGE_SIZE = 30;
export const FILTERS = [{ key: 'all', label: 'All' }, { key: 'planned', label: 'Planned' }, { key: 'posted', label: 'Posted' }, { key: 'unplanned', label: 'Not planned' }] as const;
export type FilterKey = (typeof FILTERS)[number]['key'];
export const readFilter = (v: unknown): FilterKey => FILTERS.find((f) => f.key === v)?.key ?? 'all';
const FILTER_SQL: Record<FilterKey, string> = {
  all: '', planned: 'p.plan_at IS NOT NULL', posted: 'EXISTS (SELECT 1 FROM social_marks m WHERE m.post_id = p.id)', unplanned: 'p.plan_at IS NULL',
};
function scope(actor: Actor | null): { sql: string; args: string[] } | null {
  const reach = socialReach(actor);
  if (reach === null) return { sql: '', args: [] };
  return reach.length ? { sql: `p.group_key IN (${reach.map(() => '?').join(',')})`, args: reach } : null;
}
export function listPosts(actor: Actor | null, filter: FilterKey, page: number): { items: Post[]; total: number; page: number; pages: number } {
  const own = scope(actor);
  if (!own) return { items: [], total: 0, page: 1, pages: 1 };
  const where = [own.sql, FILTER_SQL[filter]].filter(Boolean).join(' AND ');
  const sql = where ? ` WHERE ${where}` : '';
  const total = Number((getDb().prepare(`SELECT COUNT(*) AS n FROM social_posts p${sql}`).get(...own.args) as { n: number }).n);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const at = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  const order = filter === 'planned' ? 'p.plan_at, p.id' : 'p.updated_at DESC, p.id DESC';
  const rows = getDb().prepare(`${SELECT}${sql} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...own.args, PAGE_SIZE, (at - 1) * PAGE_SIZE) as Row[];
  return { items: rows.map(fromRow), total, page: at, pages };
}
/** For the calendar: the planned posts this person may see, from `from` to before `to` (ms). */
export function plannedPosts(actor: Actor | null, from: number, to: number, group: string | null): { id: number; title: string; planAt: number; posted: boolean }[] {
  const own = scope(actor);
  if (!own) return [];
  // A time set for posting (issue #284) shows in place of the reminder.
  const at = "COALESCE((SELECT MIN(s.at) FROM social_sends s WHERE s.post_id = p.id AND s.state = 'waiting' AND s.timed = 1), p.plan_at)";
  const where = [`${at} >= ?`, `${at} < ?`, own.sql, group === null ? '' : 'p.group_key = ?'].filter(Boolean).join(' AND ');
  const rows = getDb().prepare(`SELECT p.id, p.title, ${at} AS plan_at, EXISTS (SELECT 1 FROM social_marks m WHERE m.post_id = p.id) AS posted FROM social_posts p WHERE ${where} ORDER BY plan_at, p.id LIMIT 2000`)
    .all(from, to, ...own.args, ...(group === null ? [] : [group])) as Row[];
  return rows.map((r) => ({ id: Number(r.id), title: String(r.title), planAt: Number(r.plan_at), posted: r.posted === 1 }));
}

/** The groups a new post may be for: '' (everyone) only for someone who reaches every post. */
export function groupChoices(actor: Actor | null): { key: string; name: string }[] {
  const reach = socialReach(actor);
  const list = !groupsOn() ? [] : currentGroups().filter((g) => reach === null || reach.includes(g.key)).map((g) => ({ key: g.key, name: g.name }));
  return reach === null ? [{ key: '', name: 'Everyone' }, ...list] : list;
}

// ---------- the source ----------
const liveStory = (slug: string): Story | null =>
  getDb().prepare(`SELECT 1 FROM stories WHERE slug = ? AND status = 'live' AND draft = 0${hiddenKindSql()}`).get(slug) ? getStoryBySlug(slug) ?? null : null;

/** `place`: its path under DATA_DIR/media. */
export interface SourcePhoto { slug: string; sha: string; alt: string; label: string; place: string; look: Omit<Look, 'r'> }
export interface Source {
  title: string; summary: string; link: string; day: string; place: string; section: string; group: string; isEvent: boolean; inside: string[]; photos: SourcePhoto[]; lang: string;
}
/** A story's photos as it shows them: with its own crop, and a flyer (the first photo of an announcement or event) whole. */
const photosOf = (story: Story): SourcePhoto[] => story.photoRows.flatMap((row, i) => (row.path && row.sha256 ? [{
  slug: story.slug, sha: row.sha256, alt: row.alt, label: `${story.title}: photo ${i + 1}`, place: row.path,
  look: { px: row.focalX ?? 50, py: row.focalY ?? 50, z: row.zoom ?? 1, whole: row.fit === 'contain' || (i === 0 && !!story.announcement) },
}] : []));
const mediaFile = (place: string): string | null => resolveMediaFile(place.split('/').map(encodeURIComponent).join('/'))?.file ?? null;
/** Height over width, 0 when the file can't say (the photo then fills its box). */
function shapeOf(file: string | null): number {
  const size = file ? imageSize(file) : null;
  return size ? Math.min(100, Math.round((size.height / size.width) * 10000) / 10000) : 0;
}

/** The story or edition a post is made from, as this person may open it now; null when they may not or it is gone. */
export function sourceOf(actor: Actor | null, kind: string, ref: string): Source | null {
  if (kind === 'story') {
    const story = /^[a-z0-9][a-z0-9-]{0,199}$/.test(ref) ? liveStory(ref) : null;
    if (!story) return null;
    const a = story.announcement;
    return {
      title: story.title, summary: story.dek ?? '', link: `${siteUrl()}/stories/${story.slug}/`, day: a?.kind === 'event' ? eventDay(a.eventDate ?? '', effective(story.language)) : '', place: a?.kind === 'event' ? a.location ?? '' : '',
      section: getSection(story.section)?.label ?? '', group: story.groupKey ?? '', isEvent: a?.kind === 'event', inside: [], photos: photosOf(story), lang: effective(story.language),
    };
  }
  if (kind !== 'edition' || !/^\d{1,12}$/.test(ref) || !featureOn('newsletters')) return null;
  const edition = getEdition(actor, Number(ref));
  if (!edition) return null;
  const stories = edition.data.blocks.flatMap((b) => (b.type === 'story' && b.slug ? liveStory(b.slug) ?? [] : []));
  return {
    title: edition.subject || edition.name, summary: edition.preview, link: `${siteUrl()}/`, day: '', place: '', section: '', group: edition.group, isEvent: false,
    inside: stories.map((s) => s.title), photos: stories.flatMap((s) => photosOf(s).slice(0, 1)), lang: effective(''),
  };
}
/** This site's own host. */
export const domain = (): string => { try { return new URL(siteUrl()).host; } catch { return ''; } };
export const setWordsOf = (s: Source): SetWords => ({ title: s.title, summary: s.summary, site: organization().name, domain: domain(), section: s.section, day: s.day, place: s.place, inside: s.inside, lang: s.lang });
export const wordsFrom = (s: Source): WordsFrom => ({ title: s.title, summary: s.summary, link: s.link, day: s.day, place: s.place, tags: [s.section, organization().name], lang: s.lang });

/** What may be chosen as a post's source. */
export function sourceChoices(actor: Actor | null, q: string): { value: string; label: string; group: string }[] {
  const out: { value: string; label: string; group: string }[] = [];
  if (featureOn('newsletters')) for (const e of listEditions(actor, 1).items.slice(0, 10)) out.push({ value: `edition:${e.id}`, label: `Newsletter: ${e.name}`, group: e.group });
  const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  const rows = getDb().prepare(`SELECT slug, title, group_key, announcement FROM stories WHERE status = 'live' AND draft = 0${hiddenKindSql()}${q ? " AND (title LIKE ? ESCAPE '\\' OR slug LIKE ? ESCAPE '\\')" : ''} ORDER BY date DESC, published_at DESC, slug LIMIT 60`)
    .all(...(q ? [like, like] : [])) as Row[];
  for (const r of rows) {
    let kind = 'Story';
    try { const k = (JSON.parse(String(r.announcement ?? 'null')) as { kind?: string } | null)?.kind; if (k === 'event') kind = 'Event'; else if (k === 'announcement') kind = 'Announcement'; } catch { /* a story */ }
    out.push({ value: `story:${String(r.slug)}`, label: `${kind}: ${String(r.title)}`, group: String(r.group_key ?? '') });
  }
  return out;
}

// ---------- photos ----------
/** The file behind a post's photo, only while it may still be shown to this person; null otherwise. */
export function photoFile(actor: Actor | null, source: Source | null, ref: PhotoRef): string | null {
  if (ref.from === 'library') return can(actor, 'media.use') ? libraryFile(ref.sha)?.file ?? null : null;
  // A story photo goes with its source: not shown once the story (or edition) is gone, unpublished or closed to them.
  if (!source) return null;
  const row = liveStory(ref.slug)?.photoRows.find((p) => p.sha256 === ref.sha && p.path);
  return row?.path ? mediaFile(row.path) : null;
}
export function photoUrls(actor: Actor | null, post: Post, source: Source | null): Record<string, string | null> {
  return Object.fromEntries(post.data.photos.map((ref) => [ref.key, photoFile(actor, source, ref) ? `/api/admin/social/${post.id}/photo/${ref.key}?v=${ref.sha.slice(0, 12)}` : null]));
}
/** The photos a picture needs that may not be shown now. */
export const goneOn = (slide: Slide, urls: Record<string, string | null>): number => slideKeys(slide).filter((k) => !urls[k]).length;

/** Every photo that may be put on a picture, for its menu. */
export function photoChoices(actor: Actor | null, post: Post, source: Source | null, search: string): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  const have = new Set(post.data.photos.map((p) => p.sha));
  post.data.photos.forEach((p, i) => {
    if (!photoFile(actor, source, p)) return;
    const alt = p.from === 'library' ? getLibraryItem(p.sha)?.alt ?? '' : source?.photos.find((s) => s.sha === p.sha)?.alt ?? '';
    out.push({ value: p.key, label: `Photo ${i + 1}${alt ? `: ${alt.slice(0, 50)}` : ''}` });
  });
  for (const p of source?.photos ?? []) if (!have.has(p.sha)) out.push({ value: `story:${p.slug}:${p.sha}`, label: p.label.slice(0, 80) });
  if (can(actor, 'media.use')) {
    const found = listLibrary(parseLibraryFilter(new URLSearchParams(search ? { q: search } : {}))).items;
    for (const item of found.slice(0, 24)) if (!have.has(item.sha)) out.push({ value: `library:${item.sha}`, label: `Library: ${(item.alt || item.caption || item.sha.slice(0, 8)).slice(0, 60)}` });
  }
  return out;
}

// ---------- writes ----------
export interface NewPost { source: unknown; set: unknown; group: unknown; colors?: unknown }

/** `from`: the first number for the new pictures. */
function newData(source: Source, set: SetKey, colors: ColorKey, from = 1): PostData {
  const data = emptyData();
  data.photos = source.photos.slice(0, 8).map((p, i) => ({ key: `p${i + 1}`, from: 'story', slug: p.slug, sha: p.sha, r: shapeOf(mediaFile(p.place)), ...p.look }));
  data.next = data.photos.length + 1;
  data.slides = makeSet(set, colors, setWordsOf(source), data.photos, from);
  for (const net of NET_KEYS) data.words[net] = startWords(net, 'short', wordsFrom(source), domain());
  data.nets = ['fb', 'ig'];
  return data;
}
const parseSource = (value: unknown): { kind: 'story' | 'edition'; ref: string } | null => {
  const m = /^(story|edition):([a-z0-9-]{1,200})$/.exec(typeof value === 'string' ? value : '');
  return m ? { kind: m[1] as 'story' | 'edition', ref: m[2] } : null;
};
const NO_SOURCE = 'Choose a story or newsletter that you can open.';
/** Never store what this version would then open read only. */
const UNREADABLE = 'These pictures could not be kept as they are, so nothing was saved. Undo the last change and try again.';
const NO_EVENT = 'An event invitation needs an event with a date. Choose an event, or another set.';

export function createPost(userId: number, input: NewPost, ip?: string): Result<number> {
  return tx((): Result<number> => {
    const actor = loadActor(userId);
    if (!can(actor, 'social.edit')) return fail('forbidden');
    const groups = groupChoices(actor);
    const group = typeof input.group === 'string' ? input.group : '';
    if (!groups.some((g) => g.key === group)) return fail('invalid', 'Choose who the post is for.');
    const picked = parseSource(input.source);
    const source = picked && sourceOf(actor, picked.kind, picked.ref);
    if (!picked || !source) return fail('invalid', NO_SOURCE);
    if (!isSet(input.set)) return fail('invalid', 'Choose what to make.');
    if (input.set === 'event' && !source.isEvent) return fail('invalid', NO_EVENT);
    const colors: ColorKey = isColors(input.colors) ? input.colors : 'navy';
    const data = newData(source, input.set, colors);
    const json = writeData(data);
    if (readData(json).newer) return fail('invalid', UNREADABLE);
    const now = Date.now();
    const id = Number(getDb().prepare('INSERT INTO social_posts (title, source_kind, source_ref, group_key, set_kind, data, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(cutWhole(source.title, 120) || 'Untitled post', picked.kind, picked.ref, group, input.set, json, userId, now, userId, now).lastInsertRowid);
    audit('social.create', { userId, target: String(id), ip });
    return { ok: true, value: id };
  });
}

/** Where to go after a change: the picture to show. */
export interface Done { slide: number; note: string }
const text = (form: FormData, name: string): string | null => { const v = form.get(name); return typeof v === 'string' ? v : null; };

/** A posted slider: a number in its range when it was moved from what the page showed, else null. */
function moved(form: FormData, name: string, shown: number, low: number, high: number): number | null {
  const typed = text(form, name);
  const n = typed === null || !typed.trim() ? NaN : Number(typed);
  return Number.isFinite(n) && Math.abs(n - sliderValue(shown)) > 0.001 ? Math.min(high, Math.max(low, n)) : null;
}
/** What a slider shows for a stored number; a slider that was not moved changes nothing. */
export const sliderValue = (n: number): number => Math.round(n * 10) / 10;

/** What the pictures form says for the picture it shows. */
function takeSlide(actor: Actor | null, post: Post, source: Source | null, data: PostData, slide: Slide, form: FormData): string | null {
  for (const box of wordBoxes(slide)) {
    const typed = text(form, `t${box.id}`);
    if (typed !== null && typed.replace(/\r\n?/g, '\n') !== box.text) setWords(slide, box.id, typed, data.photos);
  }
  for (const box of photoBoxes(slide)) {
    const value = text(form, `photo_${box.id}`);
    if (value === null) continue;
    let ref = data.photos.find((p) => p.key === box.key), look: Omit<Look, 'r'> = box;
    if (value !== box.key) {
      ref = value === '' ? undefined : data.photos.find((p) => p.key === value);
      if (value !== '' && !ref) {
        const story = /^story:([a-z0-9-]+):([0-9a-f]{64})$/.exec(value);
        const library = /^library:([0-9a-f]{64})$/.exec(value);
        const own = story && source?.photos.find((p) => p.slug === story[1] && p.sha === story[2]);
        const file = own ? mediaFile(own.place) : library && can(actor, 'media.use') ? libraryFile(library[1])?.file ?? null : null;
        if (!file) return 'That photo is not available. Choose another.';
        const name = own ? { from: 'story' as const, slug: own.slug, sha: own.sha } : { from: 'library' as const, slug: '', sha: library![1] };
        ref = data.photos.find((p) => p.from === name.from && p.sha === name.sha && p.slug === name.slug);
        if (!ref) {
          if (data.photos.length >= SOCIAL_LIMITS.photos) return 'This post has too many photos.';
          ref = { key: `p${data.next++}`, ...name, r: shapeOf(file), ...(own?.look ?? { px: 50, py: 50, z: 1, whole: false }) };
          data.photos.push(ref);
        }
      }
      look = ref ?? { px: 50, py: 50, z: 1, whole: false };
    }
    // The tick: with another photo chosen, only a tick the person changed counts, so a new flyer starts whole.
    const ticked = form.get(`whole_${box.id}`) === '1', asked = form.has(`look_${box.id}`);
    const next = {
      key: ref?.key ?? (value === '' ? '' : box.key), px: moved(form, `px_${box.id}`, box.px, 0, 100) ?? look.px, py: moved(form, `py_${box.id}`, box.py, 0, 100) ?? look.py,
      z: moved(form, `z_${box.id}`, box.z, 1, 4) ?? look.z, whole: asked && ticked !== box.whole ? ticked : look.whole,
    };
    if (next.key !== box.key || next.px !== box.px || next.py !== box.py || next.z !== box.z || next.whole !== box.whole) setPhoto(slide, box.id, next, data.photos);
  }
  const colors = text(form, 'colors');
  if (colors !== null && isColors(colors)) {
    if (form.get('every') === '1') for (const s of data.slides) recolor(s, colors, data.photos);
    else if (colors !== slide.colors) recolor(slide, colors, data.photos);
  }
  return null;
}

/**
 * One change from a form: `action` is the button pressed. The post form of a tab is applied first, so what was typed is
 * never lost by pressing Move, Add or Remove.
 */
export function changePost(userId: number, id: number, expected: number, action: string, form: FormData, ip?: string): Result<Done> {
  return tx((): Result<Done> => {
    const actor = loadActor(userId);
    const post = getPost(actor, id);
    if (!post) return fail('hidden');
    if (post.newer) return fail('newer');
    if (post.version !== expected) return fail('conflict');
    const source = sourceOf(actor, post.sourceKind, post.sourceRef);
    const data = structuredClone(post.data);
    const [verb, arg = '', extra = ''] = action.split(':');
    let at = Math.max(0, data.slides.findIndex((s) => String(s.id) === text(form, 'slide')));
    let title = post.title, planAt = post.planAt, sourceKind = post.sourceKind, sourceRef = post.sourceRef, note = 'saved';
    const typedTitle = text(form, 'title');
    if (typedTitle !== null) {
      title = typedTitle.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
      if (!title || title.length > 120) return fail('invalid', 'Give the post a name of up to 120 characters.');
    }
    const slide = data.slides[at];
    if (form.has('slidefields') && slide) {
      const problem = takeSlide(actor, post, source, data, slide, form);
      if (problem) return fail('invalid', problem);
    }
    if (form.has('wordfields')) {
      for (const net of NET_KEYS) {
        const typed = text(form, `words_${net}`);
        if (typed === null) continue;
        const value = typed.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ');
        if (value.length > WORDS_MAX) return fail('invalid', 'Those words are too long to keep.');
        data.words[net] = value;
      }
      data.nets = NET_KEYS.filter((k) => form.get(`net_${k}`) === '1');
    }
    /** The post's photos, led by the story's own if none is left (a picture may be added after its photos were taken off). */
    const allPhotos = (): PhotoRef[] => {
      const out = data.photos.filter((p) => photoFile(actor, source, p));
      for (const p of source?.photos.slice(0, 4) ?? []) {
        if (data.photos.length >= SOCIAL_LIMITS.photos || data.photos.some((o) => o.sha === p.sha)) continue;
        const ref: PhotoRef = { key: `p${data.next++}`, from: 'story', slug: p.slug, sha: p.sha, r: shapeOf(mediaFile(p.place)), ...p.look };
        data.photos.push(ref); out.push(ref);
      }
      return out;
    };
    if (verb === 'up' || verb === 'down') {
      const to = at + (verb === 'up' ? -1 : 1);
      if (to >= 0 && to < data.slides.length) { [data.slides[at], data.slides[to]] = [data.slides[to], data.slides[at]]; at = to; }
      note = 'moved';
    } else if (verb === 'remove') {
      if (data.slides.length <= 1) return fail('invalid', 'A post keeps at least one picture.');
      data.slides.splice(at, 1);
      at = Math.max(0, at - 1);
      note = 'removed';
    } else if (verb === 'add') {
      if (!(ADDABLE as readonly string[]).includes(arg)) return fail('invalid');
      if (data.slides.length >= SOCIAL_LIMITS.slides) return fail('invalid', `A post can have ${SOCIAL_LIMITS.slides} pictures.`);
      if (!source) return fail('invalid', 'The story is not there any more, so a new picture can’t be made from it.');
      const next = Math.max(0, ...data.slides.map((s) => s.id)) + 1;
      data.slides.splice(at + 1, 0, makeSlide(next, arg, slide?.colors ?? 'navy', setWordsOf(source), allPhotos()));
      at = Math.min(at + 1, data.slides.length - 1);
      note = 'added';
    } else if (verb === 'tone') {
      const net = extra;
      if (!source || !TONES.some((t) => t.key === arg) || !isNet(net)) return fail('invalid', 'The story is not there any more, so the words can’t be started again.');
      data.words[net] = startWords(net, arg as ToneKey, wordsFrom(source), domain());
      note = 'words';
    } else if (verb === 'source') {
      const picked = parseSource(text(form, 'source'));
      const next = picked && sourceOf(actor, picked.kind, picked.ref);
      if (!picked || !next) return fail('invalid', NO_SOURCE);
      if (post.set === 'event' && !next.isEvent) return fail('invalid', NO_EVENT);
      const fresh = newData(next, post.set, data.slides[0]?.colors ?? 'navy', Math.max(0, ...data.slides.map((s) => s.id)) + 1);
      data.slides = fresh.slides; data.photos = fresh.photos; data.words = fresh.words; data.next = fresh.next;
      sourceKind = picked.kind; sourceRef = picked.ref; title = cutWhole(next.title, 120) || title; at = 0; note = 'source';
    } else if (verb === 'plan') {
      const typed = text(form, 'plan') ?? '';
      const ms = chicagoLocalToMs(typed);
      if (isChicagoGap(typed)) return fail('invalid', `That time does not exist: clocks in ${zoneWords()} go forward then. Choose a time an hour later.`);
      if (ms === null) return fail('invalid', 'Choose a date and time.');
      const month = typed.trim().slice(0, 7), last = lastMonth(chicagoDay());
      if (month > last || month < FIRST_MONTH) return fail('invalid', `The calendar goes up to ${last.slice(0, 4)}. Choose an earlier date.`);
      if (ms < Date.now() - 60_000) return fail('invalid', `That time has passed in ${zoneWords()}. Choose a later one, or mark the post as posted.`);
      planAt = ms; note = 'planned';
    } else if (verb === 'unplan') { planAt = null; note = 'unplanned'; }
    else if (verb !== 'save') return fail('invalid');

    // Photos no picture shows are forgotten; the story's own stay in the menus.
    const used = new Set(data.slides.flatMap(slideKeys));
    data.photos = data.photos.filter((p) => used.has(p.key));
    const json = writeData(data);
    if (Buffer.byteLength(json) > SOCIAL_LIMITS.bytes) return fail('invalid', 'This post is too large to save. Remove a picture.');
    if (readData(json).newer) return fail('invalid', UNREADABLE);
    getDb().prepare('UPDATE social_posts SET title = ?, source_kind = ?, source_ref = ?, data = ?, plan_at = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?')
      .run(title, sourceKind, sourceRef, json, planAt, userId, Date.now(), id);
    audit(verb === 'plan' || verb === 'unplan' ? `social.${verb}` : 'social.save', { userId, target: String(id), ip });
    // What was confirmed for posting is no longer what the post says (issue #284).
    if (writeData(post.data) !== json || sourceKind !== post.sourceKind || sourceRef !== post.sourceRef) {
      if (cancelWaiting(id, 'changed')) { audit('social.cancel', { userId, target: String(id), detail: { why: 'changed' }, ip }); note = 'cancelledsend'; }
    }
    return { ok: true, value: { slide: data.slides[at]?.id ?? 0, note } };
  });
}

/**
 * "I posted it" and its undo. A second press leaves the first note as it is. What the site still had to post there is
 * settled in the same step (issue #284), so nothing marked by hand goes out a second time.
 */
export function markPosted(userId: number, id: number, network: string, link: unknown, posted: boolean, ip?: string): Result<null> {
  return tx((): Result<null> => {
    const actor = loadActor(userId), post = getPost(actor, id);
    if (!post) return fail('hidden');
    if (!isNet(network)) return fail('invalid');
    if (posted) {
      const clean = postLink(link);
      if (clean === null) return fail('invalid', 'The link must be a web address that starts with https://, or left empty.');
      const open = openState(id, network);
      if (open === 'sending') return fail('invalid', `The site is posting this to ${netLabel(network)} right now. Wait a moment, then look at how it went.`);
      if (open === 'unknown') {
        if (!maySocialPost(actor, post.group)) return fail('forbidden', 'The site may have posted this. Someone who may post it has to look and say so.');
        settlePosted(id, network, clean);
      }
      if (open === 'waiting' && cancelWaiting(id, 'marked', network)) audit('social.cancel', { userId, target: String(id), detail: { network, why: 'marked' }, ip });
      getDb().prepare('INSERT INTO social_marks (post_id, network, posted_by, posted_at, link) VALUES (?, ?, ?, ?, ?) ON CONFLICT (post_id, network) DO NOTHING').run(id, network, userId, Date.now(), clean);
    } else getDb().prepare('DELETE FROM social_marks WHERE post_id = ? AND network = ?').run(id, network);
    audit(posted ? 'social.posted' : 'social.unposted', { userId, target: String(id), detail: { network }, ip });
    return { ok: true, value: null };
  });
}

export function deletePost(userId: number, id: number, expected: number, ip?: string): Result<null> {
  return tx((): Result<null> => {
    const post = getPost(loadActor(userId), id);
    if (!post) return fail('hidden');
    if (post.version !== expected) return fail('conflict', 'Someone else saved this post since you looked. It was not deleted.');
    if (hasUnsettled(id)) return fail('invalid', 'This post is going out, or waiting for you to say whether it was posted. Settle that on the Post tab first.');
    getDb().prepare('DELETE FROM social_posts WHERE id = ?').run(id);
    audit('social.delete', { userId, target: String(id), ip });
    return { ok: true, value: null };
  });
}

export const setLabel = (key: SetKey): string => SOCIAL_SETS.find((s) => s.key === key)!.label;
export const netLabel = (key: NetKey): string => NETWORKS.find((n) => n.key === key)!.label;
export const groupLabel = (key: string): string => (key ? groupNames().get(key) ?? key : '');
