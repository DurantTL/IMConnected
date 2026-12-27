// Email editions (issue #275): the only reader and writer of `newsletter_editions` and its pictures, and the one answer to
// which editions a person may see. Nothing here writes to a story, a draft or a newsletter issue, and nothing is sent.
// Every write checks the person and the version again inside its transaction and audits ids only.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDb } from './db';
import { audit } from './auth/audit';
import { can, newsletterReach, type Actor } from './permissions';
import { loadActor } from './draft-access';
import { tx } from './drafts';
import { mediaDir, resolveMediaFile } from './media';
import { getStoryBySlug, type Story } from './story-store';
import { featureOn, hiddenKindSql } from './features';
import { mainLanguage } from './translations';
import { languageName } from './languages';
import { currentGroups, groupNames, groupsOn } from './groups';
import { inZone, organization } from './organization';
import { siteUrl } from './draft-http';
import { shownName } from './last-change';
import { getLibraryItem, readLibraryBytes } from './media-library';
import { designPicture, designPictures } from './design-store';
import { intakeImage } from './photo-identity';
import { mustClean } from './photo-clean.mjs';
import { imageSizeOfBytes } from './image-size';
import {
  LIMITS, DEFAULT_SETTINGS, NO_PIC, PICTURE_FILE, PICTURE_WIDTH, checkData, newBlock, nextId, oneLine, readData, serializeData, withBlock,
  type Block, type EditionData, type Pic,
} from './newsletter-data';
import type { EmailContext, StoryInfo } from './newsletter-email';
import type { PictureChoice } from './newsletter-fields';

export type EditionError = 'hidden' | 'invalid' | 'conflict' | 'newer' | 'limit';
export type Result<T> = { ok: true; value: T } | { ok: false; error: EditionError; message: string };
const fail = <T>(error: EditionError, message = ''): Result<T> => ({ ok: false, error, message: message || MESSAGES[error] });
export const MESSAGES: Record<EditionError, string> = {
  hidden: 'That edition was not found.', invalid: 'The edition could not be saved.',
  conflict: 'Someone else saved this edition first. What you have here was not saved.',
  newer: 'This edition was made by a newer version of the site, so it can be looked at but not changed.',
  limit: 'There is no room for another one.',
};

export interface Edition {
  id: number; name: string; subject: string; preview: string; group: string; issue: number | null; status: 'open' | 'done';
  /** The date line in the email. */
  date: string;
  version: number; data: EditionData; newer: boolean; createdAt: number; updatedAt: number; updatedByName: string;
}
type Row = Record<string, unknown>;
const SELECT = 'SELECT e.*, u.name AS by_name FROM newsletter_editions e LEFT JOIN users u ON u.id = e.updated_by';
function fromRow(r: Row): Edition {
  const { newer, ...data } = readData(String(r.data));
  return {
    id: Number(r.id), name: String(r.name), subject: String(r.subject), preview: String(r.preview), group: String(r.group_key),
    issue: r.issue == null ? null : Number(r.issue), status: r.status === 'done' ? 'done' : 'open', date: String(r.date_label), version: Number(r.version),
    data, newer: newer || (r.status !== 'open' && r.status !== 'done'), createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), updatedByName: shownName(r.by_name),
  };
}

const visible = (actor: Actor | null, group: string): boolean => {
  const reach = newsletterReach(actor);
  return reach === null || (group !== '' && reach.includes(group));
};

/** null = no such edition for this person (the page answers 404). */
export function getEdition(actor: Actor | null, id: number): Edition | null {
  const r = getDb().prepare(`${SELECT} WHERE e.id = ?`).get(id) as Row | undefined;
  return r && visible(actor, String(r.group_key)) ? fromRow(r) : null;
}

export const PAGE_SIZE = 30;
export function listEditions(actor: Actor | null, page: number): { items: Edition[]; total: number; page: number; pages: number } {
  const reach = newsletterReach(actor);
  if (reach !== null && !reach.length) return { items: [], total: 0, page: 1, pages: 1 };
  const sql = reach === null ? '' : ` WHERE e.group_key IN (${reach.map(() => '?').join(',')})`;
  const args = reach ?? [];
  const total = Number((getDb().prepare(`SELECT COUNT(*) AS n FROM newsletter_editions e${sql}`).get(...args) as { n: number }).n);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const at = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  const rows = getDb().prepare(`${SELECT}${sql} ORDER BY e.updated_at DESC, e.id DESC LIMIT ? OFFSET ?`).all(...args, PAGE_SIZE, (at - 1) * PAGE_SIZE) as Row[];
  return { items: rows.map(fromRow), total, page: at, pages };
}

/** Every open edition this person may change, the last saved first. */
export function openEditions(actor: Actor | null): { id: number; name: string }[] {
  const reach = newsletterReach(actor);
  if (reach !== null && !reach.length) return [];
  return (getDb().prepare(`SELECT id, name FROM newsletter_editions WHERE status = 'open'${reach === null ? '' : ` AND group_key IN (${reach.map(() => '?').join(',')})`} ORDER BY updated_at DESC, id DESC`).all(...(reach ?? [])) as Row[])
    .map((r) => ({ id: Number(r.id), name: String(r.name) }));
}

/** The newsletter editions that hold a copy of a story's photo: by name where the person may open them, else only counted. */
export interface PhotoCopies { names: string[]; kept: boolean; others: number; off: boolean }
export function editionsWithPhotosOf(actor: Actor | null, slugs: readonly string[]): Map<string, PhotoCopies> {
  const out = new Map<string, PhotoCopies>();
  if (!slugs.length) return out;
  // With newsletters off nobody opens an edition; someone who can turn them on is told that.
  const off = !featureOn('newsletters') && can(actor, 'features.manage');
  const rows = getDb().prepare(`SELECT p.story, e.id, e.name, e.group_key, MAX(p.kept) AS kept FROM newsletter_edition_pictures p JOIN newsletter_editions e ON e.id = p.edition_id
    WHERE p.story IN (${slugs.map(() => '?').join(',')}) GROUP BY p.story, e.id ORDER BY e.updated_at DESC, e.id DESC`).all(...slugs) as Row[];
  for (const r of rows) {
    const copies = out.get(String(r.story)) ?? { names: [], kept: false, others: 0, off };
    if (visible(actor, String(r.group_key))) { copies.names.push(String(r.name)); copies.kept ||= r.kept === 1; } else copies.others++;
    out.set(String(r.story), copies);
  }
  return out;
}
/** What someone about to unpublish a story should know about its photo in newsletters, or ''. */
export function photoCopyNote(copies: PhotoCopies | undefined): string {
  if (!copies) return '';
  const { names, kept, others, off } = copies, more = names.length - 3;
  const mine = !names.length ? '' : `A copy of its photo stays in the newsletter ${names.length === 1 ? 'edition' : 'editions'} ${names.slice(0, 3).map((n) => `“${n}”`).join(', ')}${more > 0 ? ` and ${more} more` : ''}. If the photo should go, remove the story there too${kept ? ', then use “Take down” under Send, because a finished newsletter keeps its photos' : ''}.`;
  const theirs = !others ? '' : `${names.length ? 'So does' : 'A copy of its photo stays in'} ${others === 1 ? 'a newsletter edition' : `${others} newsletter editions`}${off ? '. If the photo should go, turn Email newsletters on under Features and take it down there.' : ' you can’t open here. Ask an administrator if the photo should go.'}`;
  return [mine, theirs].filter(Boolean).join(' ');
}

/** The groups a new or saved edition may have: '' (no group) only for someone who reaches every edition. */
export function groupChoices(actor: Actor | null, stored = ''): { key: string; name: string }[] {
  const reach = newsletterReach(actor);
  const names = groupNames();
  const list = !groupsOn() ? [] : currentGroups().filter((g) => reach === null || reach.includes(g.key)).map((g) => ({ key: g.key, name: g.name }));
  if (stored && !list.some((g) => g.key === stored)) list.push({ key: stored, name: names.get(stored) ?? stored });
  return reach === null ? [{ key: '', name: 'Everyone' }, ...list] : list;
}

// ---------- the live stories ----------
const liveSlug = (slug: string): boolean => !!getDb().prepare(`SELECT 1 FROM stories WHERE slug = ? AND status = 'live' AND draft = 0${hiddenKindSql()}`).get(slug);
const liveStory = (slug: string): Story | null => (slug && liveSlug(slug) ? getStoryBySlug(slug) ?? null : null);

export interface StoryCard extends StoryInfo {
  date: string;
  /** The photos the site holds for it: what a picture can be copied from. */
  photos: PictureChoice[];
  /** The name of its language when that is not the site's own. */
  language: string;
}
function card(story: Story, names: Map<string, string>, main: string): StoryCard {
  const lang = story.language && story.language !== main ? story.language : '';
  const photos = story.photoRows.flatMap((row, i) => (row.path ? [{ from: `story:${story.slug}:${i}`, src: `/media/${row.path}`, label: `${story.title}: photo ${i + 1}`, alt: oneLine(row.alt ?? '').slice(0, LIMITS.alt) }] : []));
  return {
    slug: story.slug, title: story.title, summary: story.dek ?? '', url: `${siteUrl()}/stories/${story.slug}/`, group: story.groupKey ?? '',
    groupName: groupsOn() && story.groupKey ? names.get(story.groupKey) ?? '' : '', eventDate: story.announcement?.kind === 'event' ? story.announcement.eventDate ?? '' : '',
    lang, language: lang ? languageName(lang) : '', date: story.date, photos,
  };
}

/** The stories these slugs name; null for one that is not on the site. */
export function storyCards(slugs: readonly string[]): Record<string, StoryCard | null> {
  const names = groupNames(), main = mainLanguage();
  return Object.fromEntries([...new Set(slugs.filter(Boolean))].map((slug) => { const story = liveStory(slug); return [slug, story ? card(story, names, main) : null]; }));
}

export const TRAY_SIZE = 40;
export interface TrayFilter { q: string; from: string; page: number }
/** The only reader of the story search: words flattened and cut, a group the site has, a clean page number. */
export function trayFilter(get: (name: string) => unknown): TrayFilter {
  const text = (name: string) => { const v = get(name); return typeof v === 'string' ? v : ''; };
  const from = text('from');
  return {
    q: oneLine(text('q')).slice(0, 200).trim(),
    from: groupsOn() && currentGroups().some((g) => g.key === from) ? from : '',
    page: /^[1-9]\d{0,4}$/.test(text('page')) ? Number(text('page')) : 1,
  };
}
/** The live stories that match, a page at a time: the edition's group's own first, then newest. */
export function offeredStories(group: string, f: TrayFilter): { items: StoryCard[]; total: number; page: number; pages: number } {
  const like = `%${f.q.replace(/[\\%_]/g, '\\$&')}%`;
  const where = `WHERE status = 'live' AND draft = 0${hiddenKindSql()}${f.from ? ' AND group_key = ?' : ''}${f.q ? ` AND (${['title', "COALESCE(dek, '')", "COALESCE(church, '')", "COALESCE(author, '')", 'slug'].map((c) => `${c} LIKE ? ESCAPE '\\'`).join(' OR ')})` : ''}`;
  const args = [...(f.from ? [f.from] : []), ...(f.q ? Array<string>(5).fill(like) : [])];
  const total = Number((getDb().prepare(`SELECT COUNT(*) AS n FROM stories ${where}`).get(...args) as { n: number }).n);
  const pages = Math.max(1, Math.ceil(total / TRAY_SIZE)), page = Math.min(f.page, pages);
  const rows = getDb().prepare(`SELECT slug FROM stories ${where} ORDER BY (group_key = ? AND group_key != '') DESC, date DESC, published_at DESC, slug LIMIT ? OFFSET ?`)
    .all(...args, groupsOn() ? group : '', TRAY_SIZE, (page - 1) * TRAY_SIZE) as { slug: string }[];
  const cards = storyCards(rows.map((r) => r.slug));
  return { items: rows.flatMap((r) => cards[r.slug] ?? []), total, page, pages };
}

export const slugsOf = (data: EditionData): string[] => data.blocks.flatMap((b) => (b.type === 'story' && b.slug ? [b.slug] : []));

/** A story address as typed ("/stories/name/", a full address or the name) to its slug. */
export const slugFrom = (typed: string): string => /(?:^|\/stories\/)([a-z0-9][a-z0-9-]{0,199})\/?(?:[?#].*)?$/.exec(typed.trim())?.[1] ?? '';

export function emailContext(edition: { group: string; data: EditionData; date: string }, pictures = `${siteUrl()}/media/newsletters/`): EmailContext {
  const org = organization();
  return {
    site: siteUrl(), pictures, orgName: org.name, publisher: org.publisher, email: org.contactEmail,
    group: edition.group && groupsOn() ? groupNames().get(edition.group) ?? '' : '',
    month: edition.date, lang: mainLanguage(), stories: storyCards(slugsOf(edition.data)),
  };
}

// ---------- pictures ----------
export const pictureDir = () => path.join(mediaDir(), 'newsletters');
export const PICTURE_BYTES = 10 * 1024 * 1024;
const PER_DAY = 300;
/** All copies of one person, and of everyone. Tests may lower them. */
const room = (name: string, usual: number): number => (process.env.STORY_SYNC_TEST === '1' && Number(process.env[name])) || usual;
const PERSON_BYTES = () => room('NEWSLETTER_PERSON_BYTES', 2 * 1024 ** 3);
const TOTAL_BYTES = () => room('NEWSLETTER_TOTAL_BYTES', 10 * 1024 ** 3);
const HEAVY = 1_500_000;
export type Stored = { ok: true; file: string; width: number; height: number; raw: boolean } | { ok: false; message: string };

/** Is it turned by a camera note? The cleaner keeps that one note and nothing else, always in this form; Outlook ignores it. */
function turned(bytes: Buffer): boolean {
  const note = Buffer.from([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0]);
  const at = bytes.subarray(0, 65_536).indexOf(note);
  return at >= 0 && bytes[at + note.length] > 1;
}

/**
 * Keep one copy of a picture for email: JPEG or PNG only, without hidden information, named by its own content.
 * `made`: a browser drew it for email. Otherwise it is kept as it came with its true size, and marked raw when it needs a
 * proper copy (this server can't draw one).
 */
export function storePicture(userId: number, input: Uint8Array, made = false): Stored {
  const no = (message: string) => ({ ok: false as const, message });
  if (input.length > PICTURE_BYTES) return no('That picture is larger than 10 MB.');
  const clean = intakeImage(Buffer.from(input));
  if (!clean.ok) return no('That file is not a picture this site can use.');
  if (clean.ext !== 'jpg' && clean.ext !== 'png') return no('Outlook can’t show WebP or AVIF pictures. Turn on JavaScript so a copy can be made, or choose a JPG or PNG.');
  const bytes = Buffer.from(mustClean(clean.bytes));
  const size = imageSizeOfBytes(bytes);
  if (!size || !size.width || !size.height) return no('That file is not a picture this site can use.');
  if (made && size.width > PICTURE_WIDTH) return no(`A copy for email is at most ${PICTURE_WIDTH} pixels wide.`);
  const { width, height } = size;
  const raw = !made && (width > PICTURE_WIDTH || bytes.length > HEAVY || turned(bytes));
  const file = `${createHash('sha256').update(bytes).digest('hex')}.${clean.ext}`;
  return tx(() => {
    const db = getDb();
    const known = db.prepare('SELECT 1 FROM newsletter_pictures WHERE file = ?').get(file);
    if (!known) {
      const count = (sql: string, ...args: number[]) => Number((db.prepare(`SELECT ${sql} FROM newsletter_pictures`).get(...args) as { n: number }).n);
      if (count('COUNT(CASE WHEN created_by = ? AND created_at > ? THEN 1 END) AS n', userId, Date.now() - 86_400_000) >= PER_DAY) return no('That is enough pictures for one day.');
      if (count('COALESCE(SUM(CASE WHEN created_by = ? THEN bytes END), 0) AS n', userId) + bytes.length > PERSON_BYTES()) return no('You have reached the space for one person’s newsletter pictures. Delete old editions you no longer need; their pictures go a day later.');
      if (count('COALESCE(SUM(bytes), 0) AS n') + bytes.length > TOTAL_BYTES()) return no('The space for newsletter pictures is full. Delete old editions you no longer need; their pictures go a day later.');
    }
    const full = path.join(pictureDir(), file);
    fs.mkdirSync(pictureDir(), { recursive: true });
    if (fs.existsSync(full)) fs.utimesSync(full, new Date(), new Date());
    else {
      const temp = `${full}.${randomBytes(6).toString('hex')}.tmp`;
      try { fs.writeFileSync(temp, bytes); fs.renameSync(temp, full); } finally { fs.rmSync(temp, { force: true }); }
    }
    db.prepare('INSERT INTO newsletter_pictures (file, width, height, bytes, raw, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (file) DO UPDATE SET raw = MIN(raw, excluded.raw)').run(file, width, height, bytes.length, raw ? 1 : 0, userId, Date.now());
    return { ok: true as const, file, width, height, raw };
  });
}

/** A copy straight from a picture the site already holds ('story:<slug>:<n>', 'library:<sha>' or 'design:<id>'), as it is. */
export function copyPicture(userId: number, actor: Actor | null, from: string, mayUseLibrary: boolean): Stored & { alt: string } {
  const story = /^story:([a-z0-9-]+):(\d{1,2})$/.exec(from);
  const library = /^library:([0-9a-f]{64})$/.exec(from);
  let bytes: Buffer | null = null, alt = '';
  if (story && actor) {
    const row = liveStory(story[1])?.photoRows[Number(story[2])];
    const found = row?.path ? resolveMediaFile(row.path.split('/').map(encodeURIComponent).join('/')) : null;
    alt = row?.alt ?? '';
    try { bytes = found ? fs.readFileSync(found.file) : null; } catch { bytes = null; }
  } else if (library && mayUseLibrary) {
    const item = getLibraryItem(library[1]);
    alt = item?.alt ?? '';
    const read = item && readLibraryBytes(library[1]);
    bytes = read && read !== 'missing' ? read.bytes : null;
  } else if (from.startsWith('design:') && actor) {
    const choice = designPictures(actor).find((d) => `design:${d.id}` === from);
    const kept = choice && designPicture(choice.id);
    alt = choice?.words ?? '';
    bytes = kept ? Buffer.from(kept.bytes) : null;
    if (!bytes) return { ok: false, message: 'That design is not available. Open it in Studio and save it, then choose it again.', alt: '' };
  }
  return { ...(bytes ? storePicture(userId, bytes) : { ok: false as const, message: 'That photo is not available.' }), alt: oneLine(alt).slice(0, LIMITS.alt) };
}

export const picOf = (stored: { file: string; width: number; height: number; raw: boolean }, from: string, alt = ''): Pic => ({ full: stored.file, file: stored.file, w: stored.width, h: stored.height, raw: stored.raw, from, alt });
export const pictureMentioned = (file: string): boolean => PICTURE_FILE.test(file) && !!getDb().prepare('SELECT 1 FROM newsletter_edition_pictures WHERE file = ? LIMIT 1').get(file);
export const pictureKnown = (file: string): boolean => PICTURE_FILE.test(file) && !!getDb().prepare('SELECT 1 FROM newsletter_pictures WHERE file = ?').get(file);

const SWEEP_AFTER = 24 * 3_600_000;
/** Remove copies no edition mentions, a day after they were made: a builder left open may still be about to save one. */
export function sweepNewsletterPictures(now = Date.now()): number {
  let names: string[];
  try { names = fs.readdirSync(pictureDir()); } catch { return 0; }
  let removed = 0;
  for (const name of names) {
    if (!PICTURE_FILE.test(name) && !name.endsWith('.tmp')) continue;
    const full = path.join(pictureDir(), name);
    tx(() => {
      let stat: fs.Stats;
      try { stat = fs.lstatSync(full); } catch { return; }
      if (!stat.isFile() || now - stat.mtimeMs < SWEEP_AFTER || pictureMentioned(name)) return;
      fs.rmSync(full, { force: true });
      getDb().prepare('DELETE FROM newsletter_pictures WHERE file = ?').run(name);
      removed++;
    });
  }
  return removed;
}

const picturesOf = (data: EditionData): string[] => [...new Set(data.blocks.flatMap((b) => [b.pic.file, b.pic.full]).filter(Boolean))];
/** Note the pictures an edition uses now. One it was done or exported with stays noted for good (`kept`). */
function mention(id: number, data: EditionData, done: boolean): void {
  getDb().prepare('DELETE FROM newsletter_edition_pictures WHERE edition_id = ? AND kept = 0').run(id);
  note(id, data, done);
}
function note(id: number, data: EditionData, done: boolean): void {
  const add = getDb().prepare('INSERT INTO newsletter_edition_pictures (edition_id, file, story, whole, kept) VALUES (?, ?, ?, ?, ?) ON CONFLICT (edition_id, file, story) DO UPDATE SET kept = MAX(kept, excluded.kept)');
  // A design is noted under its own story, so unpublishing that says so and a photo in it can be taken down with the rest.
  const slugOf = (from: string): string => /^story:([^:]+):/.exec(from)?.[1]
    ?? (from.startsWith('design:') ? String((getDb().prepare('SELECT d.slug FROM designs x JOIN drafts d ON d.id = x.draft_id WHERE x.id = ?').get(Number(from.slice(7))) as Row | undefined)?.slug ?? '') : '');
  for (const { pic } of data.blocks) for (const file of new Set([pic.file, pic.full])) if (file) add.run(id, file, slugOf(pic.from), pic.full || pic.file, done ? 1 : 0);
}
/** The email was taken out to be sent: its pictures must last. */
export function keepPictures(id: number): void {
  tx(() => { getDb().prepare('UPDATE newsletter_edition_pictures SET kept = 1 WHERE edition_id = ? AND kept = 0').run(id); });
}
/** The same for exactly the pictures of `data`, the email a service was given. Inside the caller's transaction. */
export function keepPicturesOf(id: number, data: EditionData): void {
  if (getDb().prepare('SELECT 1 FROM newsletter_editions WHERE id = ?').get(id)) note(id, data, true);
}
export const exportedBefore = (id: number): boolean => !!getDb().prepare('SELECT 1 FROM newsletter_edition_pictures WHERE edition_id = ? AND kept = 1 LIMIT 1').get(id);

/** Photos an edition no longer shows but keeps for an email that may have been sent. One entry is a story's photos, or one photo. */
export interface KeptPhoto { key: string; name: string; story: string; files: string[] }
export function keptPhotos(id: number, data: EditionData): KeptPhoto[] {
  const now = new Set(picturesOf(data)), out = new Map<string, KeptPhoto>();
  for (const r of getDb().prepare('SELECT file, story, whole FROM newsletter_edition_pictures WHERE edition_id = ? AND kept = 1 ORDER BY story, whole, file').all(id) as Row[]) {
    const file = String(r.file), story = String(r.story), key = story ? `story:${story}` : `file:${String(r.whole) || file}`;
    if (now.has(file)) continue;
    const held = out.get(key) ?? { key, story, files: [], name: story ? getStoryBySlug(story, { includeUnpublished: true })?.title || story : 'an uploaded or library photo' };
    held.files.push(file);
    out.set(key, held);
  }
  return [...out.values()];
}
/**
 * On purpose, after a confirmation: the photo's address closes, also for emails already sent. `value`: who still has it, if
 * anyone. The version moves, so a builder left open can't put the photo back by undoing and saving.
 */
export function takeDownPhoto(userId: number, id: number, key: string, ip?: string): Result<'gone' | 'here' | 'elsewhere'> {
  return tx(() => {
    const held = getEdition(loadActor(userId), id);
    if (!held) return fail('hidden');
    if (held.newer) return fail('newer');
    const photo = keptPhotos(id, held.data).find((x) => x.key === key);
    if (!photo) return fail('invalid', 'That photo was taken down already, or is still in the edition. Remove it from the edition first.');
    const db = getDb();
    const drop = db.prepare('DELETE FROM newsletter_edition_pictures WHERE edition_id = ? AND file = ? AND story = ?');
    for (const file of photo.files) drop.run(id, file, photo.story);
    db.prepare('UPDATE newsletter_editions SET version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?').run(userId, Date.now(), id);
    audit('newsletter.photo_down', { userId, target: String(id), detail: { files: photo.files.length }, ip });
    const other = db.prepare('SELECT 1 FROM newsletter_edition_pictures WHERE file = ? AND edition_id <> ? LIMIT 1');
    return { ok: true, value: photo.files.some((file) => other.get(file, id)) ? 'elsewhere' : photo.files.some(pictureMentioned) ? 'here' : 'gone' };
  });
}

// ---------- writes ----------
const monthNow = () => inZone(Date.now(), { month: 'long', year: 'numeric' });
const named = (value: unknown): string => oneLine(value).replace(/\s+/g, ' ');

export function createEdition(userId: number, input: { name: unknown; group: unknown }, ip?: string): Result<number> {
  return tx(() => {
    const actor = loadActor(userId);
    const choices = groupChoices(actor);
    const group = typeof input.group === 'string' ? input.group : '';
    if (!choices.some((c) => c.key === group)) return fail('invalid', 'Choose which edition this is for.');
    const name = named(input.name) || `${monthNow()} newsletter`;
    if (name.length > LIMITS.name) return fail('invalid', `A name can be up to ${LIMITS.name} characters.`);
    const now = Date.now();
    const data: EditionData = { settings: { ...DEFAULT_SETTINGS }, blocks: [], next: 1 };
    const id = Number(getDb().prepare('INSERT INTO newsletter_editions (name, group_key, date_label, data, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(name, group, monthNow(), serializeData(data), userId, now, userId, now).lastInsertRowid);
    audit('newsletter.create', { userId, target: String(id), ip });
    return { ok: true, value: id };
  });
}

export interface EditionInput { name: unknown; subject: unknown; preview: unknown; group: unknown; issue: unknown; status: unknown; date: unknown; data: unknown }

/** An edition's words without the number the next block gets, to tell whether two are the same. */
const withoutNext = (data: EditionData): string => serializeData({ ...data, next: 1 });

export function saveEdition(userId: number, id: number, expected: number, input: EditionInput, ip?: string): Result<number> {
  const checked = checkData(input.data);
  return tx(() => {
    const actor = loadActor(userId);
    const held = getEdition(actor, id);
    if (!held) return fail('hidden');
    if (held.newer) return fail('newer');
    const stale = held.version !== expected;
    if (!checked.ok) return stale ? fail('conflict') : fail('invalid', checked.error);
    const name = named(input.name), subject = named(input.subject), preview = named(input.preview), date = named(input.date);
    const group = typeof input.group === 'string' ? input.group : '';
    const typed = String(input.issue ?? '').trim();
    const status = input.status === 'done' ? 'done' : 'open';
    // A picture's size, and whether it still needs a copy, are this table's to say.
    const sizes = getDb().prepare('SELECT width, height, raw FROM newsletter_pictures WHERE file = ?');
    const data: EditionData = { ...checked.data, next: Math.max(nextId(checked.data), held.data.next), blocks: checked.data.blocks.map((b) => {
      const known = b.pic.file ? sizes.get(b.pic.file) as Row | undefined : undefined;
      return known ? { ...b, pic: { ...b.pic, w: Number(known.width), h: Number(known.height), raw: known.raw === 1 } } : b;
    }) };
    if (stale) {
      // The answer to an earlier save was lost and the same is sent again: it is saved already.
      const same = name === held.name && subject === held.subject && preview === held.preview && date === held.date && group === held.group && typed === String(held.issue ?? '') && status === held.status && withoutNext(data) === withoutNext(held.data);
      return same ? { ok: true, value: held.version } : fail('conflict');
    }
    if (!name || name.length > LIMITS.name) return fail('invalid', `Give the edition a name of up to ${LIMITS.name} characters.`);
    if (subject.length > LIMITS.subject) return fail('invalid', `The subject line can be up to ${LIMITS.subject} characters.`);
    if (preview.length > LIMITS.preview) return fail('invalid', `The preview text can be up to ${LIMITS.preview} characters.`);
    if (date.length > LIMITS.date) return fail('invalid', `The date line can be up to ${LIMITS.date} characters.`);
    if (group !== held.group && !groupChoices(actor).some((c) => c.key === group)) return fail('invalid', 'Choose which edition this is for.');
    if (typed && !/^[1-9]\d{0,3}$/.test(typed)) return fail('invalid', 'The issue number is a number from 1 to 9999, or empty.');
    const before = new Set(slugsOf(held.data));
    const gone = slugsOf(data).find((slug) => !before.has(slug) && !liveSlug(slug));
    if (gone !== undefined) return fail('invalid', 'Only a story that is on the site can be added.');
    if (picturesOf(data).some((file) => !pictureKnown(file))) return fail('invalid', 'A picture in this edition is no longer here. Choose it again.');
    const version = held.version + 1;
    getDb().prepare('UPDATE newsletter_editions SET name = ?, subject = ?, preview = ?, group_key = ?, issue = ?, status = ?, date_label = ?, data = ?, version = ?, updated_by = ?, updated_at = ? WHERE id = ?')
      .run(name, subject, preview, group, typed ? Number(typed) : null, status, date, serializeData(data), version, userId, Date.now(), id);
    mention(id, data, status === 'done');
    audit('newsletter.save', { userId, target: String(id), ip });
    return { ok: true, value: version };
  });
}

export function deleteEdition(userId: number, id: number, expected: number, ip?: string): Result<null> {
  return tx(() => {
    const held = getEdition(loadActor(userId), id);
    if (!held) return fail('hidden');
    if (held.version !== expected) return fail('conflict', 'Someone else saved this edition since you looked. It was not deleted.');
    getDb().prepare('DELETE FROM newsletter_editions WHERE id = ?').run(id);
    audit('newsletter.delete', { userId, target: String(id), ip });
    return { ok: true, value: null };
  });
}

export function duplicateEdition(userId: number, id: number, ip?: string): Result<number> {
  return tx(() => {
    const held = getDb().prepare('SELECT * FROM newsletter_editions WHERE id = ?').get(id) as Row | undefined;
    if (!held || !visible(loadActor(userId), String(held.group_key))) return fail('hidden');
    const now = Date.now();
    const name = `Copy of ${String(held.name)}`.slice(0, LIMITS.name);
    // A date line that is a month becomes this month's.
    const date = /^(January|February|March|April|May|June|July|August|September|October|November|December) \d{4}$/.test(String(held.date_label)) ? monthNow() : String(held.date_label);
    // The stored words are copied as they are, so an edition from a newer version keeps everything.
    const copy = Number(getDb().prepare('INSERT INTO newsletter_editions (name, subject, preview, group_key, issue, date_label, data, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(name, String(held.subject), String(held.preview), String(held.group_key), held.issue == null ? null : Number(held.issue), date, String(held.data), userId, now, userId, now).lastInsertRowid);
    const { newer, ...data } = readData(String(held.data));
    // Only what the copy itself shows; everything noted when this version can't read all of it.
    if (newer) getDb().prepare('INSERT INTO newsletter_edition_pictures (edition_id, file, story, whole) SELECT ?, file, story, whole FROM newsletter_edition_pictures WHERE edition_id = ?').run(copy, id);
    else mention(copy, data, false);
    audit('newsletter.duplicate', { userId, target: String(copy), detail: { from: id }, ip });
    return { ok: true, value: copy };
  });
}

/** A new story block with its lead photo copied where the file is a JPEG or PNG (the builder makes the others). */
export function storyBlock(userId: number, actor: Actor | null, slug: string, id: number): { block: Block; problem: string } {
  const first = liveStory(slug)?.photoRows.findIndex((row) => row.path) ?? -1;
  const from = first >= 0 ? `story:${slug}:${first}` : '';
  const copy = from ? copyPicture(userId, actor, from, false) : null;
  const pic = copy?.ok ? picOf(copy, from, copy.alt) : { ...NO_PIC, from, alt: copy?.alt ?? '' };
  return { block: { ...newBlock('story', id), slug, pic }, problem: copy && !copy.ok ? copy.message : '' };
}

const breathe = () => new Promise<void>((done) => setImmediate(done));
/** "Copy to newsletter": the live stories among `slugs` are added at the end of an edition. */
export async function addStories(userId: number, id: number, slugs: readonly string[], ip?: string): Promise<Result<{ added: number; problems: string[] }>> {
  const actor = loadActor(userId);
  const wanted = (held: Edition) => [...new Set(slugs)].filter((slug) => !slugsOf(held.data).includes(slug) && liveSlug(slug));
  const refused = (held: Edition | null): Result<never> | null => {
    if (!held) return fail('hidden');
    if (held.newer) return fail('newer');
    const n = wanted(held).length;
    if (!n) return fail('invalid', 'There is nothing to add: each of these is already in the edition or is not on the site.');
    return held.data.blocks.length + n > LIMITS.blocks ? fail('limit', `An edition can have ${LIMITS.blocks} blocks.`) : null;
  };
  const first = getEdition(actor, id);
  const no = refused(first);
  if (no) return no;
  // One picture at a time, with other requests let through in between; each copy is its own transaction. The edition is then
  // read again and saved in one step, so what someone saved meanwhile is kept.
  const made = new Map<string, ReturnType<typeof storyBlock>>();
  for (const slug of wanted(first!)) { made.set(slug, storyBlock(userId, actor, slug, 1)); await breathe(); }
  const held = getEdition(loadActor(userId), id);
  const late = refused(held);
  if (late) return late;
  let data = held!.data, added = 0;
  const problems: string[] = [];
  for (const slug of wanted(held!)) { const it = made.get(slug); if (it) { data = withBlock(data, { ...it.block, id: nextId(data) }); added++; if (it.problem) problems.push(it.problem); } }
  const saved = saveEdition(userId, id, held!.version, { ...held!, data }, ip);
  return saved.ok ? { ok: true, value: { added, problems } } : saved;
}
