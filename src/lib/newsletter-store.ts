// Email editions (issue #275): the only reader and writer of `newsletter_editions` and its pictures, and the one answer to
// which editions a person may see. Nothing here writes to a story, a draft or a newsletter issue, and nothing is sent.
// Every write checks the person and the version again inside its transaction and audits ids only.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDb } from './db';
import { audit } from './auth/audit';
import { newsletterReach, type Actor } from './permissions';
import { loadActor } from './draft-access';
import { tx } from './drafts';
import { mediaDir, resolveMediaFile } from './media';
import { getStoryBySlug, type Story } from './story-store';
import { hiddenKindSql } from './features';
import { currentGroups, groupNames, groupsOn } from './groups';
import { inZone, organization } from './organization';
import { siteUrl } from './draft-http';
import { shownName } from './last-change';
import { getLibraryItem, readLibraryBytes } from './media-library';
import { intakeImage } from './photo-identity';
import { mustClean } from './photo-clean.mjs';
import { imageSizeOfBytes } from './image-size';
import {
  LIMITS, DEFAULT_SETTINGS, PICTURE_FILE, checkData, newBlock, nextId, oneLine, readData, serializeData,
  type Block, type EditionData, type Pic,
} from './newsletter-data';
import type { EmailContext, StoryInfo } from './newsletter-email';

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
  version: number; data: EditionData; newer: boolean; createdAt: number; updatedAt: number; updatedByName: string;
}
type Row = Record<string, unknown>;
const SELECT = 'SELECT e.*, u.name AS by_name FROM newsletter_editions e LEFT JOIN users u ON u.id = e.updated_by';
function fromRow(r: Row): Edition {
  const { newer, ...data } = readData(String(r.data));
  return {
    id: Number(r.id), name: String(r.name), subject: String(r.subject), preview: String(r.preview), group: String(r.group_key),
    issue: r.issue == null ? null : Number(r.issue), status: r.status === 'done' ? 'done' : 'open', version: Number(r.version),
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
export function listEditions(actor: Actor | null, page: number, only: 'open' | 'all' = 'all'): { items: Edition[]; total: number; page: number; pages: number } {
  const reach = newsletterReach(actor);
  if (reach !== null && !reach.length) return { items: [], total: 0, page: 1, pages: 1 };
  const where = [reach === null ? '' : `e.group_key IN (${reach.map(() => '?').join(',')})`, only === 'open' ? "e.status = 'open'" : ''].filter(Boolean).join(' AND ');
  const sql = where ? ` WHERE ${where}` : '';
  const args = reach ?? [];
  const total = Number((getDb().prepare(`SELECT COUNT(*) AS n FROM newsletter_editions e${sql}`).get(...args) as { n: number }).n);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const at = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  const rows = getDb().prepare(`${SELECT}${sql} ORDER BY e.updated_at DESC, e.id DESC LIMIT ? OFFSET ?`).all(...args, PAGE_SIZE, (at - 1) * PAGE_SIZE) as Row[];
  return { items: rows.map(fromRow), total, page: at, pages };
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
  photos: { from: string; src: string; label: string }[];
}
function card(story: Story, names: Map<string, string>): StoryCard {
  const photos = story.photoRows.flatMap((row, i) => (row.path ? [{ from: `story:${story.slug}:${i}`, src: `/media/${row.path}`, label: `${story.title}: photo ${i + 1}` }] : []));
  return {
    slug: story.slug, title: story.title, summary: story.dek ?? '', url: `${siteUrl()}/stories/${story.slug}/`, group: story.groupKey ?? '',
    groupName: groupsOn() && story.groupKey ? names.get(story.groupKey) ?? '' : '', eventDate: story.announcement?.kind === 'event' ? story.announcement.eventDate ?? '' : '',
    alt: story.photoRows[0]?.alt ?? '', date: story.date, photos,
  };
}

/** The stories these slugs name; null for one that is not on the site. */
export function storyCards(slugs: readonly string[]): Record<string, StoryCard | null> {
  const names = groupNames();
  return Object.fromEntries([...new Set(slugs.filter(Boolean))].map((slug) => { const story = liveStory(slug); return [slug, story ? card(story, names) : null]; }));
}

export const TRAY_SIZE = 40;
/** The live stories offered in the builder, the edition's group's own first, then newest. */
export function offeredStories(group: string): StoryCard[] {
  const rows = getDb().prepare(`SELECT slug FROM stories WHERE status = 'live' AND draft = 0${hiddenKindSql()} ORDER BY (group_key = ? AND group_key != '') DESC, date DESC, published_at DESC, slug LIMIT ?`)
    .all(groupsOn() ? group : '', TRAY_SIZE) as { slug: string }[];
  const cards = storyCards(rows.map((r) => r.slug));
  return rows.flatMap((r) => cards[r.slug] ?? []);
}

export const slugsOf = (data: EditionData): string[] => data.blocks.flatMap((b) => (b.type === 'story' && b.slug ? [b.slug] : []));

/** A story address as typed ("/stories/name/", a full address or the name) to its slug. */
export const slugFrom = (typed: string): string => /(?:^|\/stories\/)([a-z0-9][a-z0-9-]{0,199})\/?(?:[?#].*)?$/.exec(typed.trim())?.[1] ?? '';

export function emailContext(edition: { group: string; data: EditionData; updatedAt?: number }, pictures = `${siteUrl()}/media/newsletters/`, now = Date.now()): EmailContext {
  const org = organization();
  return {
    site: siteUrl(), pictures, orgName: org.name, publisher: org.publisher, email: org.contactEmail,
    group: edition.group && groupsOn() ? groupNames().get(edition.group) ?? '' : '',
    month: inZone(edition.updatedAt ?? now, { month: 'long', year: 'numeric' }), stories: storyCards(slugsOf(edition.data)),
  };
}

// ---------- pictures ----------
export const pictureDir = () => path.join(mediaDir(), 'newsletters');
export const PICTURE_BYTES = 10 * 1024 * 1024;
const PER_DAY = 300;
export type Stored = { ok: true; file: string; width: number; height: number } | { ok: false; message: string };

/** Keep one copy of a picture for email: JPEG or PNG only, without hidden information, named by its own content. */
export function storePicture(userId: number, input: Uint8Array, maxWidth = 0): Stored {
  const no = (message: string) => ({ ok: false as const, message });
  if (input.length > PICTURE_BYTES) return no('That picture is larger than 10 MB.');
  const clean = intakeImage(Buffer.from(input));
  if (!clean.ok) return no('That file is not a picture this site can use.');
  if (clean.ext !== 'jpg' && clean.ext !== 'png') return no('Outlook can’t show WebP or AVIF pictures. Turn on JavaScript so a copy can be made, or choose a JPG or PNG.');
  const size = imageSizeOfBytes(Buffer.from(clean.bytes));
  if (!size || !size.width || !size.height) return no('That file is not a picture this site can use.');
  if (maxWidth && size.width > maxWidth) return no(`A copy for email is at most ${maxWidth} pixels wide.`);
  const bytes = mustClean(clean.bytes);
  const file = `${createHash('sha256').update(bytes).digest('hex')}.${clean.ext}`;
  const width = Math.min(size.width, 1200);
  const height = Math.max(1, Math.round((size.height * width) / size.width));
  return tx(() => {
    const db = getDb();
    const known = db.prepare('SELECT 1 FROM newsletter_pictures WHERE file = ?').get(file);
    if (!known && Number((db.prepare('SELECT COUNT(*) AS n FROM newsletter_pictures WHERE created_by = ? AND created_at > ?').get(userId, Date.now() - 86_400_000) as { n: number }).n) >= PER_DAY) return no('That is enough pictures for one day.');
    const full = path.join(pictureDir(), file);
    fs.mkdirSync(pictureDir(), { recursive: true });
    if (fs.existsSync(full)) fs.utimesSync(full, new Date(), new Date());
    else {
      const temp = `${full}.${randomBytes(6).toString('hex')}.tmp`;
      try { fs.writeFileSync(temp, bytes); fs.renameSync(temp, full); } finally { fs.rmSync(temp, { force: true }); }
    }
    db.prepare('INSERT OR IGNORE INTO newsletter_pictures (file, width, height, created_by, created_at) VALUES (?, ?, ?, ?, ?)').run(file, width, height, userId, Date.now());
    return { ok: true as const, file, width, height };
  });
}

/** A copy straight from a photo the site already holds ('story:<slug>:<n>' or 'library:<sha>'), as it is. */
export function copyPicture(userId: number, actor: Actor | null, from: string, mayUseLibrary: boolean): Stored {
  const story = /^story:([a-z0-9-]+):(\d{1,2})$/.exec(from);
  const library = /^library:([0-9a-f]{64})$/.exec(from);
  let bytes: Buffer | null = null;
  if (story && actor) {
    const row = liveStory(story[1])?.photoRows[Number(story[2])];
    const found = row?.path ? resolveMediaFile(row.path.split('/').map(encodeURIComponent).join('/')) : null;
    try { bytes = found ? fs.readFileSync(found.file) : null; } catch { bytes = null; }
  } else if (library && mayUseLibrary && getLibraryItem(library[1])) {
    const read = readLibraryBytes(library[1]);
    bytes = read && read !== 'missing' ? read.bytes : null;
  }
  return bytes ? storePicture(userId, bytes) : { ok: false, message: 'That photo is not available.' };
}

export const picOf = (stored: { file: string; width: number; height: number }, from: string): Pic => ({ full: stored.file, file: stored.file, w: stored.width, h: stored.height, from });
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
function mention(id: number, data: EditionData): void {
  getDb().prepare('DELETE FROM newsletter_edition_pictures WHERE edition_id = ?').run(id);
  const add = getDb().prepare('INSERT INTO newsletter_edition_pictures (edition_id, file) VALUES (?, ?)');
  for (const file of picturesOf(data)) add.run(id, file);
}

// ---------- writes ----------
const named = (value: unknown): string => oneLine(value).replace(/\s+/g, ' ');

export function createEdition(userId: number, input: { name: unknown; group: unknown }, ip?: string): Result<number> {
  return tx(() => {
    const actor = loadActor(userId);
    const choices = groupChoices(actor);
    const group = typeof input.group === 'string' ? input.group : '';
    if (!choices.some((c) => c.key === group)) return fail('invalid', 'Choose which edition this is for.');
    const name = named(input.name) || `${inZone(Date.now(), { month: 'long', year: 'numeric' })} newsletter`;
    if (name.length > LIMITS.name) return fail('invalid', `A name can be up to ${LIMITS.name} characters.`);
    const now = Date.now();
    const data: EditionData = { settings: { ...DEFAULT_SETTINGS }, blocks: [] };
    const id = Number(getDb().prepare('INSERT INTO newsletter_editions (name, group_key, data, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(name, group, serializeData(data), userId, now, userId, now).lastInsertRowid);
    audit('newsletter.create', { userId, target: String(id), ip });
    return { ok: true, value: id };
  });
}

export interface EditionInput { name: unknown; subject: unknown; preview: unknown; group: unknown; issue: unknown; status: unknown; data: unknown }

export function saveEdition(userId: number, id: number, expected: number, input: EditionInput, ip?: string): Result<number> {
  const checked = checkData(input.data);
  return tx(() => {
    const actor = loadActor(userId);
    const held = getEdition(actor, id);
    if (!held) return fail('hidden');
    if (held.newer) return fail('newer');
    if (held.version !== expected) return fail('conflict');
    if (!checked.ok) return fail('invalid', checked.error);
    const name = named(input.name), subject = named(input.subject), preview = named(input.preview);
    if (!name || name.length > LIMITS.name) return fail('invalid', `Give the edition a name of up to ${LIMITS.name} characters.`);
    if (subject.length > LIMITS.subject) return fail('invalid', `The subject line can be up to ${LIMITS.subject} characters.`);
    if (preview.length > LIMITS.preview) return fail('invalid', `The preview text can be up to ${LIMITS.preview} characters.`);
    const group = typeof input.group === 'string' ? input.group : '';
    if (group !== held.group && !groupChoices(actor).some((c) => c.key === group)) return fail('invalid', 'Choose which edition this is for.');
    const typed = String(input.issue ?? '').trim();
    if (typed && !/^[1-9]\d{0,3}$/.test(typed)) return fail('invalid', 'The issue number is a number from 1 to 9999, or empty.');
    const status = input.status === 'done' ? 'done' : 'open';
    const data = checked.data;
    const before = new Set(slugsOf(held.data));
    const gone = slugsOf(data).find((slug) => !before.has(slug) && !liveSlug(slug));
    if (gone !== undefined) return fail('invalid', 'Only a story that is on the site can be added.');
    if (picturesOf(data).some((file) => !pictureKnown(file))) return fail('invalid', 'A picture in this edition is no longer here. Choose it again.');
    const version = held.version + 1;
    getDb().prepare('UPDATE newsletter_editions SET name = ?, subject = ?, preview = ?, group_key = ?, issue = ?, status = ?, data = ?, version = ?, updated_by = ?, updated_at = ? WHERE id = ?')
      .run(name, subject, preview, group, typed ? Number(typed) : null, status, serializeData(data), version, userId, Date.now(), id);
    mention(id, data);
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
    // The stored words are copied as they are, so an edition from a newer version keeps everything.
    const copy = Number(getDb().prepare('INSERT INTO newsletter_editions (name, subject, preview, group_key, issue, data, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(name, String(held.subject), String(held.preview), String(held.group_key), held.issue == null ? null : Number(held.issue), String(held.data), userId, now, userId, now).lastInsertRowid);
    getDb().prepare('INSERT INTO newsletter_edition_pictures (edition_id, file) SELECT ?, file FROM newsletter_edition_pictures WHERE edition_id = ?').run(copy, id);
    audit('newsletter.duplicate', { userId, target: String(copy), detail: { from: id }, ip });
    return { ok: true, value: copy };
  });
}

/** A new story block with its lead photo copied where the file is a JPEG or PNG (the builder makes the others). */
export function storyBlock(userId: number, actor: Actor | null, slug: string, id: number): { block: Block; problem: string } {
  const from = `story:${slug}:0`;
  const block: Block = { ...newBlock('story', id), slug };
  const copy = copyPicture(userId, actor, from, false);
  block.pic = copy.ok ? picOf(copy, from) : { ...block.pic, from: liveStory(slug)?.photoRows[0]?.path ? from : '' };
  return { block, problem: !copy.ok && block.pic.from ? copy.message : '' };
}

/** "Copy to newsletter": the live stories among `slugs` are added at the end of an edition. */
export function addStories(userId: number, id: number, slugs: readonly string[], ip?: string): Result<number> {
  const actor = loadActor(userId);
  const held = getEdition(actor, id);
  if (!held) return fail('hidden');
  if (held.newer) return fail('newer');
  const wanted = [...new Set(slugs)].filter((slug) => liveSlug(slug) && !slugsOf(held.data).includes(slug));
  if (!wanted.length) return fail('invalid', 'There is nothing to add: each of these is already in the edition or is not on the site.');
  if (held.data.blocks.length + wanted.length > LIMITS.blocks) return fail('limit', `An edition can have ${LIMITS.blocks} blocks.`);
  const blocks = [...held.data.blocks];
  for (const slug of wanted) blocks.push(storyBlock(userId, actor, slug, nextId(blocks)).block);
  const saved = saveEdition(userId, id, held.version, { ...held, data: { settings: held.data.settings, blocks } }, ip);
  return saved.ok ? { ok: true, value: wanted.length } : saved;
}
