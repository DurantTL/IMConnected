// Simple pages (issue #189): About, Contact and similar. A page has a working copy and a live copy; saving changes only the
// working copy, publishing copies it to the public one. Pages are their own tables (migration 054): nothing that lists,
// counts, feeds, searches by section, schedules or lets an agent or Studio write stories can see them.
//
// The content uses the story modules and their rules (story-blocks.ts) with the page's own photos, referenced by a stable
// number. Photos are files named by their SHA-256 in DATA_DIR/uploads/pages/<page id>/: in the nightly media archive, but
// not under media/, so only /page-media/* (live pages) and the signed-in editor route can serve them.
//
// Every write is one transaction that re-checks the person's permission and the version (updated_at), and is audited with
// ids and field names only.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { getDb } from './db';
import { tx, uploadsRoot } from './drafts';
import { audit } from './auth/audit';
import { userMay } from './draft-access';
import { invalidateStories } from './public-cache';
import { cleanImage, mustClean } from './photo-clean.mjs';
import { LIMITS } from './limits';
import { readLibraryBytes, getLibraryItem } from './media-library';
import { restoreMediaMarkers } from './revision-media';
import { renderMarkdownSafe } from './markdown';
import { escapeHtmlInMarkdown, clean } from './storyfile';
import { shownName } from './last-change';
import { centralTime } from './central-time';
import {
  checkStoryBlockLength, escapeStoryBlocks, mapStoryPhotos, readStoredStoryBlocks,
  storyBlockPhotos, storyBlocksToMarkdown, walkStoryBlocks, type StoryBlock, type PhotoFit, type PhotoFitFill,
} from './story-blocks';
import { isMediaMarkerLine, parsePhotoMarker, galleryMarker } from './story-media';
import { paragraphLines } from './story-media-render';
import { clearPageSearch } from './page-search-cache';
import { pageSlugFrom, validPageSlug, RESERVED_PAGE_SLUGS } from './page-address';
import type { ErrorCode } from './messages';

export const PAGE_LIMITS = { title: 140, description: 240, body: LIMITS.bodyMax, photos: LIMITS.maxPhotos, alt: 300, caption: 300, credit: 120, versions: 20 };

export interface PagePhoto { id: number; sha: string; ext: string; alt: string; caption: string; credit: string; focalX: number; focalY: number; zoom: number; fit: PhotoFit; fitFill: PhotoFitFill }
export interface PageContent {
  title: string;
  description: string;
  body: string;
  blocks: StoryBlock[];
  photos: PagePhoto[];
  /** Stored modules this version can't read (written by a newer one). Readers show `body`; nothing may rewrite the content. */
  unreadable?: boolean;
}
export interface Page {
  id: number;
  slug: string;
  content: PageContent;
  live: boolean;
  liveSlug: string | null;
  liveContent: PageContent | null;
  publishedAt: number | null;
  firstPublishedAt: number | null;
  updatedAt: number;
  updatedBy: number | null;
  updatedByName: string;
}

type Row = Record<string, unknown>;
export type PageResult = { ok: true; updatedAt: number; noop?: boolean; warning?: 'markers' | 'some_skipped' } | { ok: false; reason: 'conflict' | 'gone' | 'invalid' | 'forbidden'; code: ErrorCode };
const fail = (reason: Exclude<PageResult, { ok: true }>['reason'], code: ErrorCode): PageResult => ({ ok: false, reason, code });
const CONFLICT = () => fail('conflict', 'page_conflict');
const GONE = () => fail('gone', 'page_gone');

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const EXT = /^(jpg|png|webp|avif)$/;
export const PAGE_SHA = /^[0-9a-f]{64}$/;

/** Stored JSON as this version reads it. Lenient: a damaged value reads as empty and marks the content unreadable. */
export function readContent(raw: unknown): PageContent {
  const empty: PageContent = { title: '', description: '', body: '', blocks: [], photos: [] };
  let v: Record<string, unknown>;
  try { v = JSON.parse(str(raw)); } catch { return { ...empty, unreadable: true }; }
  if (!v || typeof v !== 'object') return { ...empty, unreadable: true };
  const blocks = readStoredStoryBlocks(Array.isArray(v.blocks) ? JSON.stringify(v.blocks) : v.blocks);
  const photos = (Array.isArray(v.photos) ? v.photos : []).flatMap((p: Record<string, unknown>): PagePhoto[] => {
    if (!p || !Number.isSafeInteger(p.id) || !PAGE_SHA.test(str(p.sha)) || !EXT.test(str(p.ext))) return [];
    return [{ id: p.id as number, sha: str(p.sha), ext: str(p.ext), alt: str(p.alt), caption: str(p.caption), credit: str(p.credit), focalX: num(p.focalX, 50), focalY: num(p.focalY, 50), zoom: num(p.zoom, 1), fit: p.fit === 'contain' ? 'contain' : 'cover', fitFill: p.fitFill === 'paper' || p.fitFill === 'navy' ? p.fitFill : 'blur' }];
  });
  return { title: str(v.title), description: str(v.description), body: str(v.body), blocks: blocks ?? [], photos, ...(blocks === null ? { unreadable: true } : {}) };
}
const serialize = (c: PageContent): string => JSON.stringify({ title: c.title, description: c.description, body: c.body, blocks: c.blocks, photos: c.photos });

/** The public form of a working copy: every "<" escaped, exactly as a story is written. */
export function liveForm(c: PageContent): PageContent {
  const blocks = escapeStoryBlocks(c.blocks);
  return { title: c.title, description: c.description, body: escapeHtmlInMarkdown(blocks.length ? storyBlocksToMarkdown(blocks) : c.body), blocks, photos: c.photos };
}

/** Is there anything in the working copy (or its address) that visitors don't see yet? */
export function liveIsOlder(page: Page): boolean {
  if (!page.live || !page.liveContent) return false;
  if (page.slug !== page.liveSlug) return true;
  // Content from a newer version can't be compared, so nothing is claimed about it.
  if (page.content.unreadable || page.liveContent.unreadable) return false;
  return serialize(liveForm(page.content)) !== serialize(page.liveContent);
}

function toPage(r: Row): Page {
  return {
    id: Number(r.id), slug: str(r.slug), content: readContent(r.content), live: Number(r.live) === 1,
    liveSlug: r.live_slug === null ? null : str(r.live_slug), liveContent: r.live_content === null ? null : readContent(r.live_content),
    publishedAt: r.published_at === null ? null : Number(r.published_at), firstPublishedAt: r.first_published_at === null ? null : Number(r.first_published_at),
    updatedAt: Number(r.updated_at), updatedBy: r.updated_by === null ? null : Number(r.updated_by), updatedByName: str(r.updated_by_name),
  };
}
const SELECT = 'SELECT p.*, u.name AS updated_by_name FROM pages p LEFT JOIN users u ON u.id = p.updated_by';

export function getPage(id: number): Page | null {
  const r = getDb().prepare(`${SELECT} WHERE p.id = ?`).get(id) as Row | undefined;
  return r ? toPage(r) : null;
}
export function listPages(): Page[] {
  return (getDb().prepare(`${SELECT} ORDER BY p.updated_at DESC, p.id DESC`).all() as Row[]).map(toPage);
}

export type PublicPageHit = { kind: 'page'; page: Page } | { kind: 'redirect'; slug: string } | null;
/** What an address shows: a live page, a permanent redirect to where it moved, or nothing (unknown and unpublished alike). */
export function findPublicPage(slug: string): PublicPageHit {
  if (!validPageSlug(slug)) return null;
  const db = getDb();
  const here = db.prepare(`${SELECT} WHERE p.live_slug = ? AND p.live = 1`).get(slug) as Row | undefined;
  if (here) return { kind: 'page', page: toPage(here) };
  const moved = db.prepare('SELECT p.live_slug AS slug FROM page_slugs s JOIN pages p ON p.id = s.page_id WHERE s.slug = ? AND p.live = 1').get(slug) as { slug: string } | undefined;
  return moved && moved.slug !== slug ? { kind: 'redirect', slug: moved.slug } : null;
}
/** May page `id` (0 = a new one) use this address? Taken = another page's working or live address, or one it was ever public at. */
function slugProblem(slug: string, id: number): ErrorCode | null {
  if (!validPageSlug(slug)) return 'page_address_bad';
  if (RESERVED_PAGE_SLUGS.includes(slug)) return 'page_address_reserved';
  const db = getDb();
  const taken = db.prepare('SELECT 1 FROM pages WHERE (slug = ? OR live_slug = ?) AND id <> ? UNION SELECT 1 FROM page_slugs WHERE slug = ? AND page_id <> ?').get(slug, slug, id, slug, id);
  return taken ? 'page_address_taken' : null;
}
/** A free address from a title, with -2, -3, ... when needed. */
function freeSlug(title: string): string {
  const base = pageSlugFrom(title) || 'page';
  for (let i = 1; i < 1000; i++) {
    const slug = i === 1 ? base : `${base.slice(0, 56).replace(/-+$/, '')}-${i}`;
    if (!slugProblem(slug, 0)) return slug;
  }
  return `page-${randomBytes(4).toString('hex')}`;
}

/** The version-checked frame of every write: permission, existence, version. */
function guard(id: number, expected: number, userId: number): Page | PageResult {
  if (!userMay(userId, 'page.manage')) return fail('forbidden', 'not_allowed');
  const page = getPage(id);
  if (!page) return GONE();
  if (page.updatedAt !== expected) return CONFLICT();
  return page;
}
const isResult = (v: Page | PageResult): v is PageResult => 'ok' in v;
/** Move the version forward (always strictly). */
function bump(page: Page, userId: number): number {
  const next = Math.max(Date.now(), page.updatedAt + 1);
  getDb().prepare('UPDATE pages SET updated_at = ?, updated_by = ? WHERE id = ?').run(next, userId, page.id);
  return next;
}
/** Store a new working copy, keeping the previous one as a version. */
function writeContent(page: Page, next: PageContent, userId: number): void {
  const db = getDb();
  db.prepare('INSERT INTO page_versions (page_id, content, created_at, user_id) VALUES (?, ?, ?, ?)').run(page.id, serialize(page.content), Date.now(), userId);
  db.prepare('DELETE FROM page_versions WHERE page_id = ? AND id NOT IN (SELECT id FROM page_versions WHERE page_id = ? ORDER BY id DESC LIMIT ?)').run(page.id, page.id, PAGE_LIMITS.versions);
  db.prepare('UPDATE pages SET content = ? WHERE id = ?').run(serialize(next), page.id);
}
/** Field names that differ, for the audit log (never values). */
function changedFields(a: PageContent, b: PageContent): string[] {
  const out: string[] = [];
  if (a.title !== b.title) out.push('title');
  if (a.description !== b.description) out.push('description');
  if (JSON.stringify(a.blocks) !== JSON.stringify(b.blocks)) out.push('modules');
  if (a.body !== b.body) out.push('text');
  if (JSON.stringify(a.photos) !== JSON.stringify(b.photos)) out.push('photos');
  return out;
}
const log = (action: string, page: number, userId: number, detail?: Record<string, unknown>, ip?: string) => audit(action, { userId, target: `page:${page}`, ip, detail });

export function createPage(userId: number, title: string, ip?: string): { ok: true; id: number } | { ok: false; code: ErrorCode } {
  const name = clean(title).replace(/\s+/g, ' ').trim();
  if (!name) return { ok: false, code: 'title_required' };
  if (name.length > PAGE_LIMITS.title) return { ok: false, code: 'title_long' };
  return tx(() => {
    if (!userMay(userId, 'page.manage')) return { ok: false as const, code: 'not_allowed' as const };
    const now = Date.now();
    const r = getDb().prepare('INSERT INTO pages (slug, content, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(freeSlug(name), serialize({ title: name, description: '', body: '', blocks: [], photos: [] }), userId, now, userId, now);
    const id = Number(r.lastInsertRowid);
    log('page.create', id, userId, undefined, ip);
    return { ok: true as const, id };
  });
}

/** What the editor form carries (page-form.ts). `address` undefined = the field was not sent. */
export interface PageFields {
  title: string;
  description: string;
  address?: string;
  body?: string;
  blocks?: StoryBlock[];
  photos: Map<number, Partial<Omit<PagePhoto, 'id' | 'sha' | 'ext'>>>;
}

/** The working copy the form describes. Modules own the text; a page's image modules use its own photos only. */
export function applyFields(current: PageContent, f: PageFields): PageContent {
  const blocks = f.blocks ?? current.blocks;
  const ids = new Set(current.photos.map((p) => p.id));
  // Recordings (issue #257) are stories only: a page has no place to keep or serve one.
  if (walkStoryBlocks(blocks).some((b) => b.type === 'audio' || b.type === 'clip')) throw new PageError('page_blocks_bad');
  if (storyBlockPhotos(blocks).some((p) => p.url || p.photoIndex !== undefined)) throw new PageError('page_block_image');
  if (storyBlockPhotos(blocks).some((p) => p.photoId !== undefined && !ids.has(p.photoId))) throw new PageError('page_photo_gone');
  const photos = current.photos.map((p) => ({ ...p, ...f.photos.get(p.id) }));
  return { title: f.title, description: f.description, blocks, body: blocks.length ? storyBlocksToMarkdown(blocks) : f.body ?? current.body, photos };
}
export class PageError extends Error {
  constructor(readonly code: ErrorCode) { super(code); }
}

/** Save the working copy (never the public one). Nothing changed = no new version, no audit entry. */
export function savePage(id: number, expected: number, userId: number, f: PageFields, ip?: string): PageResult {
  return tx((): PageResult => {
    const page = guard(id, expected, userId);
    if (isResult(page)) return page;
    if (page.content.unreadable) return fail('invalid', 'page_modules_newer');
    let next: PageContent;
    try { next = applyFields(page.content, f); } catch (e) { if (e instanceof PageError) return fail('invalid', e.code); throw e; }
    if (!next.title) return fail('invalid', 'title_required');
    let slug = page.slug;
    if (f.address !== undefined) {
      // An emptied address: the one the page is live at, or a new one from the title.
      const typed = f.address.trim();
      slug = typed ? pageSlugFrom(typed) : page.liveSlug ?? freeSlug(next.title);
      if (slug !== page.slug) {
        const problem = slugProblem(slug, id);
        if (problem) return fail('invalid', problem);
      }
    }
    const fields = changedFields(page.content, next);
    if (!fields.length && slug === page.slug) return { ok: true, updatedAt: page.updatedAt, noop: true };
    if (fields.length) writeContent(page, next, userId);
    if (slug !== page.slug) getDb().prepare('UPDATE pages SET slug = ? WHERE id = ?').run(slug, id);
    log('page.save', id, userId, { fields: [...fields, ...(slug !== page.slug ? ['address'] : [])] }, ip);
    return { ok: true, updatedAt: bump(page, userId) };
  });
}

/** Everything that stops the working copy from being published, in the order it is reported. */
export async function pageProblems(page: Page): Promise<ErrorCode[]> {
  const c = page.content;
  if (c.unreadable) return ['page_modules_newer'];
  const out: ErrorCode[] = [];
  const body = clean(c.blocks.length ? storyBlocksToMarkdown(c.blocks) : c.body).trim();
  if (!c.title) out.push('title_required');
  if (c.title.length > PAGE_LIMITS.title) out.push('title_long');
  if (c.description.length > PAGE_LIMITS.description) out.push('page_desc_long');
  const address = slugProblem(page.slug, page.id);
  if (address) out.push(address);
  // A page of pictures alone (a flyer, a gallery) still has content.
  if (!body && !storyBlockPhotos(c.blocks).some((p) => p.photoId !== undefined)) out.push('page_empty');
  if (walkStoryBlocks(c.blocks).some((b) => b.type === 'gallery' && (b.photos?.length ?? 0) < 2)) out.push('page_blocks_bad');
  if (walkStoryBlocks(c.blocks).some((b) => ['button', 'video'].includes(b.type) && !b.url)) out.push('page_link_unsafe');
  if (c.photos.some((p) => !p.alt.trim())) out.push('page_alt');
  if (!c.blocks.length && [...paragraphLines(c.body).values()].some((line) => isMediaMarkerLine(line) && !parsePhotoMarker(line.trim(), c.photos.length) && !galleryMarker(line.trim(), c.photos.length))) out.push('page_marker');
  let long = body.length > 4 * PAGE_LIMITS.body || body.replace(/&lt;/g, '<').length > PAGE_LIMITS.body;
  try { checkStoryBlockLength(c.blocks); } catch { long = true; }
  if (long) out.push('page_body_long');
  else if (body && (await renderMarkdownSafe(body)).unsafeLinks) out.push('page_link_unsafe');
  return [...new Set(out)];
}

/** A person's confirmed publish: the working copy becomes the public one, and an old live address starts redirecting. */
export async function publishPage(id: number, expected: number, userId: number, ip?: string): Promise<PageResult> {
  if (!userMay(userId, 'page.manage')) return fail('forbidden', 'not_allowed');
  const before = getPage(id);
  if (!before) return GONE();
  if (before.updatedAt !== expected) return CONFLICT();
  const [problem] = await pageProblems(before);
  if (problem) return fail('invalid', problem);
  const result = tx((): PageResult => {
    const page = guard(id, expected, userId); // asked again: anything may have changed while the links were checked
    if (isResult(page)) return page;
    const address = slugProblem(page.slug, id);
    if (address) return fail('invalid', address);
    const next = liveForm(page.content);
    const fields = changedFields(page.liveContent ?? { title: '', description: '', body: '', blocks: [], photos: [] }, next);
    const moved = !!page.liveSlug && page.liveSlug !== page.slug;
    const now = Date.now();
    getDb().prepare('UPDATE pages SET live = 1, live_slug = slug, live_content = ?, published_at = ?, first_published_at = COALESCE(first_published_at, ?) WHERE id = ?').run(serialize(next), now, now, id);
    getDb().prepare('INSERT OR IGNORE INTO page_slugs (slug, page_id) VALUES (?, ?)').run(page.slug, id);
    log('page.publish', id, userId, { fields: [...fields, ...(moved ? ['address'] : [])] }, ip);
    return { ok: true, updatedAt: bump(page, userId) };
  });
  if (result.ok) { invalidateStories(); clearPageSearch(); } // the public page cache (menus included) and search
  return result;
}

/** Take the page off the site. The working copy, the last published copy, the versions, photos and addresses all stay. */
export function unpublishPage(id: number, expected: number, userId: number, ip?: string): PageResult {
  const result = tx((): PageResult => {
    const page = guard(id, expected, userId);
    if (isResult(page)) return page;
    if (!page.live) return { ok: true, updatedAt: page.updatedAt, noop: true };
    getDb().prepare('UPDATE pages SET live = 0 WHERE id = ?').run(id);
    log('page.unpublish', id, userId, undefined, ip);
    return { ok: true, updatedAt: bump(page, userId) };
  });
  if (result.ok) { invalidateStories(); clearPageSearch(); }
  return result;
}

/** Delete a page that was never on the site, with its versions and its own copies of its photos. */
export function deletePage(id: number, expected: number, userId: number, ip?: string): PageResult {
  return tx((): PageResult => {
    const page = guard(id, expected, userId);
    if (isResult(page)) return page;
    if (page.firstPublishedAt !== null) return fail('invalid', 'page_was_live');
    const db = getDb();
    db.prepare('DELETE FROM page_versions WHERE page_id = ?').run(id);
    db.prepare('DELETE FROM pages WHERE id = ?').run(id);
    log('page.delete', id, userId, undefined, ip);
    // Still under the write lock, so no upload can be adding a file to this folder. Never public: the page was never live.
    removeFolder(id);
    return { ok: true, updatedAt: expected };
  });
}

// ---- versions ----

export function listPageVersions(id: number): { id: number; createdAt: number; editor: string }[] {
  return (getDb().prepare('SELECT v.id, v.created_at, u.name FROM page_versions v LEFT JOIN users u ON u.id = v.user_id WHERE v.page_id = ? ORDER BY v.id DESC').all(id) as Row[])
    .map((r) => ({ id: Number(r.id), createdAt: Number(r.created_at), editor: shownName(r.name) }));
}

/** Put a previous working copy back (the current one becomes a version). Never publishes; the address stays. */
export function restorePageVersion(id: number, expected: number, userId: number, versionId: number, ip?: string): PageResult {
  return tx((): PageResult => {
    const page = guard(id, expected, userId);
    if (isResult(page)) return page;
    if (page.content.unreadable) return fail('invalid', 'page_modules_newer');
    const row = getDb().prepare('SELECT content FROM page_versions WHERE id = ? AND page_id = ?').get(versionId, id) as { content: string } | undefined;
    if (!row) return fail('invalid', 'revision_gone');
    const next = readContent(row.content);
    if (next.unreadable) return fail('invalid', 'page_modules_newer');
    if (serialize(next) === serialize(page.content)) return { ok: true, updatedAt: page.updatedAt, noop: true };
    writeContent(page, next, userId);
    log('page.restore', id, userId, { version: versionId, fields: changedFields(page.content, next) }, ip);
    return { ok: true, updatedAt: bump(page, userId) };
  });
}

// ---- photos ----

export const pagesUploadDir = () => path.join(uploadsRoot(), 'pages');
const folderOf = (id: number) => path.join(pagesUploadDir(), String(Math.trunc(id)));

/** A photo's file, or null when it is missing or not a plain file reached without links. */
export function pagePhotoFile(pageId: number, sha: string, ext: string): string | null {
  if (!Number.isSafeInteger(pageId) || pageId < 1 || !PAGE_SHA.test(sha) || !EXT.test(ext)) return null;
  const file = path.join(folderOf(pageId), `${sha}.${ext}`);
  try {
    return fs.lstatSync(folderOf(pageId)).isDirectory() && fs.lstatSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

/** Write the bytes under their hash. Call inside tx(), so the sweep can't run between the file and its reference. */
function writePhoto(pageId: number, sha: string, ext: string, bytes: Uint8Array): void {
  if (pagePhotoFile(pageId, sha, ext)) return;
  bytes = mustClean(bytes); // the backstop: nothing is stored with its hidden information
  const folder = folderOf(pageId);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(folder).isDirectory()) throw new Error('The page photo folder is not a folder.');
  const file = path.join(folder, `${sha}.${ext}`);
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temp, bytes, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

type Incoming = { bytes: Uint8Array; alt?: string; caption?: string; credit?: string };
function addPhotos(id: number, expected: number, userId: number, incoming: Incoming[], ip?: string, still: () => boolean = () => true): PageResult {
  if (!incoming.length) return fail('invalid', 'upload_none');
  const files: (Incoming & { ext: string; sha: string; sentSha: string })[] = [];
  for (const p of incoming) {
    if (p.bytes.length > LIMITS.maxPhotoMB * 1024 * 1024) return fail('invalid', 'photo_big');
    const clean = cleanImage(p.bytes); // the file's signature, never its name or type; hidden information removed
    if (!clean.ok) return fail('invalid', clean.reason === 'type' ? 'photo_type' : 'photo_unclean');
    files.push({ ...p, bytes: clean.bytes, ext: clean.ext, sha: createHash('sha256').update(clean.bytes).digest('hex'), sentSha: createHash('sha256').update(p.bytes).digest('hex') });
  }
  return tx((): PageResult => {
    const page = guard(id, expected, userId);
    if (isResult(page)) return page;
    if (page.content.unreadable) return fail('invalid', 'page_modules_newer');
    if (!still()) return fail('invalid', 'library_gone'); // asked again inside the transaction: it may have been removed meanwhile
    const have = new Set(page.content.photos.map((p) => p.sha));
    // Also the same picture as one stored before cleaning existed: its file keeps its old bytes and hash.
    for (const p of page.content.photos) {
      const file = pagePhotoFile(id, p.sha, p.ext);
      const stored = file ? cleanImage(fs.readFileSync(file)) : null;
      if (stored?.ok && stored.changed) have.add(createHash('sha256').update(stored.bytes).digest('hex'));
    }
    const fresh = files.filter((f, i) => !have.has(f.sha) && !have.has(f.sentSha) && files.findIndex((o) => o.sha === f.sha) === i);
    if (!fresh.length) return { ok: true, updatedAt: page.updatedAt, noop: true, warning: 'some_skipped' };
    if (page.content.photos.length + fresh.length > PAGE_LIMITS.photos) return fail('invalid', 'page_photo_limit');
    let next = Number((getDb().prepare('SELECT next_photo_id AS n FROM pages WHERE id = ?').get(id) as { n: number }).n);
    const added = fresh.map((f): PagePhoto => {
      writePhoto(id, f.sha, f.ext, f.bytes);
      return { id: next++, sha: f.sha, ext: f.ext, alt: f.alt ?? '', caption: f.caption ?? '', credit: f.credit ?? '', focalX: 50, focalY: 50, zoom: 1, fit: 'cover', fitFill: 'blur' };
    });
    writeContent(page, { ...page.content, photos: [...page.content.photos, ...added] }, userId);
    getDb().prepare('UPDATE pages SET next_photo_id = ? WHERE id = ?').run(next, id);
    log('page.photo_add', id, userId, { photos: added.map((p) => p.id) }, ip);
    return { ok: true, updatedAt: bump(page, userId), ...(fresh.length < files.length ? { warning: 'some_skipped' as const } : {}) };
  });
}
export const uploadPagePhotos = (id: number, expected: number, userId: number, files: Uint8Array[], ip?: string) => addPhotos(id, expected, userId, files.map((bytes) => ({ bytes })), ip);

/** Copy a library picture into the page as its own file (the same lookup a draft uses; nothing from the client is a path). */
export function copyLibraryToPage(id: number, expected: number, userId: number, sha: string, ip?: string): PageResult {
  if (!userMay(userId, 'page.manage') || !userMay(userId, 'media.use')) return fail('forbidden', 'not_allowed');
  const data = readLibraryBytes(sha);
  if (data === null) return fail('invalid', 'library_gone');
  if (data === 'missing') return fail('invalid', 'library_file');
  const item = getLibraryItem(sha);
  if (!item) return fail('invalid', 'library_gone');
  return addPhotos(id, expected, userId, [{ bytes: data.bytes, alt: item.alt.slice(0, PAGE_LIMITS.alt), caption: item.caption.slice(0, PAGE_LIMITS.caption), credit: item.credit.slice(0, PAGE_LIMITS.credit) }], ip, () => getLibraryItem(sha) !== null);
}

/** Up, down or delete. Inline {{photo N}} markers follow their photos; modules of a deleted photo are removed. */
export function changePagePhoto(id: number, expected: number, userId: number, op: 'up' | 'down' | 'delete', photoId: number, ip?: string): PageResult {
  return tx((): PageResult => {
    const page = guard(id, expected, userId);
    if (isResult(page)) return page;
    if (page.content.unreadable) return fail('invalid', 'page_modules_newer');
    const photos = [...page.content.photos];
    const i = photos.findIndex((p) => p.id === photoId);
    if (i === -1) return fail('invalid', 'page_photo_gone');
    if (op === 'delete') photos.splice(i, 1);
    else {
      const j = op === 'up' ? i - 1 : i + 1;
      if (j < 0 || j >= photos.length) return { ok: true, updatedAt: page.updatedAt, noop: true };
      [photos[i], photos[j]] = [photos[j], photos[i]];
    }
    let { blocks, body } = page.content;
    let missing = false;
    if (blocks.length) {
      if (op === 'delete') blocks = mapStoryPhotos(blocks, (p) => (p.photoId === photoId ? null : p));
      body = storyBlocksToMarkdown(blocks);
    } else {
      const mapped = restoreMediaMarkers(body, page.content.photos.map((p) => String(p.id)), photos.map((p) => String(p.id)), { reorder: true });
      body = mapped.body;
      missing = mapped.missing;
    }
    writeContent(page, { ...page.content, blocks, body, photos }, userId);
    log(op === 'delete' ? 'page.photo_delete' : 'page.photo_move', id, userId, { photo: photoId }, ip);
    return { ok: true, updatedAt: bump(page, userId), ...(missing ? { warning: 'markers' as const } : {}) };
  });
}

// ---- cleanup ----

function removeFolder(id: number): void {
  try {
    const folder = folderOf(id);
    if (fs.existsSync(folder) && fs.lstatSync(folder).isDirectory()) fs.rmSync(folder, { recursive: true, force: true });
  } catch (err) {
    console.error('[pages] could not remove a deleted page’s photos:', err instanceof Error ? err.message : err);
  }
}

export const PAGE_PHOTO_GRACE_MS = 60 * 60 * 1000;
const PHOTO_FILE = /^([0-9a-f]{64})\.(jpg|png|webp|avif)(\.[0-9a-f]{12}\.tmp)?$/;
/**
 * Delete photo files nothing points at: not the working copy, not the live (or last published) copy, not any version that can
 * still be restored. Only regular hash-named files at least an hour old; links are never followed; a page whose stored JSON
 * can't be read keeps everything. Never throws; returns how many were deleted.
 */
export function sweepPagePhotos(now = Date.now()): number {
  let removed = 0;
  try {
    const root = pagesUploadDir();
    if (!fs.existsSync(root) || !fs.lstatSync(root).isDirectory()) return 0;
    const db = getDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const dir of fs.readdirSync(root, { withFileTypes: true })) {
        if (!dir.isDirectory() || !/^\d{1,12}$/.test(dir.name)) continue;
        const row = db.prepare('SELECT content, live_content FROM pages WHERE id = ?').get(Number(dir.name)) as { content: string; live_content: string | null } | undefined;
        const used = new Set<string>();
        let unsure = false;
        const copies = row ? [row.content, row.live_content, ...(db.prepare('SELECT content FROM page_versions WHERE page_id = ?').all(Number(dir.name)) as { content: string }[]).map((v) => v.content)] : [];
        for (const raw of copies) {
          if (raw === null) continue;
          // Every hash mentioned anywhere counts, whether or not this version can read the rest.
          try { JSON.parse(raw); } catch { unsure = true; }
          for (const m of raw.matchAll(/[0-9a-f]{64}/g)) used.add(m[0]);
        }
        if (unsure) continue;
        for (const entry of fs.readdirSync(path.join(root, dir.name), { withFileTypes: true })) {
          const m = PHOTO_FILE.exec(entry.name);
          if (!entry.isFile() || !m || (!m[3] && used.has(m[1]))) continue;
          const full = path.join(root, dir.name, entry.name);
          if (now - fs.lstatSync(full).mtimeMs < PAGE_PHOTO_GRACE_MS) continue;
          fs.rmSync(full, { force: true });
          removed++;
        }
      }
    } finally {
      db.exec('COMMIT');
    }
  } catch (err) {
    console.error('[pages] could not clean up unused photos:', err instanceof Error ? err.message : err);
  }
  return removed;
}

/** "Name saved this on <time>." for the editor's "not saved" message. */
export function pageLastChange(page: Page, viewerId: number): string {
  if (page.updatedBy === viewerId) return 'You saved this in another tab, or your last save did go through. Open the latest version to check.';
  return `${shownName(page.updatedByName)} changed this on ${centralTime(page.updatedAt)}.`;
}

/** Every address this page answers on while it is live: its current one and the ones that redirect to it. */
export function pageAddresses(page: Page): string[] {
  const old = (getDb().prepare('SELECT slug FROM page_slugs WHERE page_id = ?').all(page.id) as { slug: string }[]).map((r) => r.slug);
  return [...new Set([...(page.liveSlug ? [page.liveSlug] : []), page.slug, ...old])];
}
