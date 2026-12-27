// The photo library (issue #183): /admin/media. A "photo" here is a picture identified by the SHA-256 of its bytes.
//
// What is listed, and nothing else: photos of live, non-draft stories (story_photos, which hold the sha256 recorded when
// the file was published) and photos uploaded straight to the library (library_photos.uploaded = 1). Draft uploads, public
// submissions, unpublished stories and newsletter covers are never read, so they cannot appear, be searched or be counted.
// Every read asks the database again, so an unpublished story's photos drop out on the next request.
// A picture somebody stopped offering (hidden = 1, "Stop offering this photo") is gone for everyone except people who may
// manage the library, answers like an unknown id, and cannot be added again.
//
// Library uploads live in DATA_DIR/uploads/library/<sha256>.<ext>: in the nightly media archive, but outside media/, so the
// public /media/* route cannot reach them. Signed-in people see them through /api/admin/media/<sha256> (no-store, nosniff).
// Copies in drafts and stories are separate files; deleting a library upload never touches them.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { getDb } from './db';
import { resolveMediaFile } from './media';
import { sniffImage } from './image-formats.mjs';
import { cleanImage } from './photo-clean.mjs';
import { canonicalSha, isHiddenPicture, learnTwin, twinsComplete, twinsOf } from './photo-identity';
import { imageSizeOfBytes } from './image-size';
import { LIMITS } from './limits';
import { audit } from './auth/audit';
import { userMay } from './draft-access';
import { invalidateStories } from './public-cache';
import { tx, uploadsRoot, writeUpload, addLibraryPhoto, removeUploadFiles, type OpResult } from './drafts';
import type { ErrorCode } from './messages';
import { itemsSql, LIVE, ORDER, LIBRARY_PER_PAGE, SHA, flat, libraryQuery, type LibraryFilter } from './media-library-query';

export { LIBRARY_PER_PAGE, SHA, parseLibraryFilter, libraryHref, type LibraryFilter } from './media-library-query';

/** Per person, so the disk cannot be filled: new library photos in 24 hours, and the total size of the ones they added. */
export const LIBRARY_DAILY_MAX = 50;
export const LIBRARY_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
/** All library uploads together, so the disk and the nightly backup stay bounded. */
export const LIBRARY_SITE_BYTES = 10 * 1024 * 1024 * 1024;
/** No camera or scan reaches these (the largest sensors are about 200 megapixels); a small file claiming more is refused. */
export const LIBRARY_MAX_SIDE = 30_000;
export const LIBRARY_MAX_PIXELS = 400_000_000;
export const DETAIL_MAX = { alt: 300, credit: 120, caption: 300 } as const;
const EXT = /^(jpg|png|webp|avif)$/;

export interface LibraryItem {
  sha: string;
  uploaded: boolean;
  /** Live stories using it. */
  uses: number;
  alt: string;
  credit: string;
  caption: string;
  /** The newest live story using it, or ''. */
  storyTitle: string;
  /** The address to show it: the public copy when a live story has one, else the signed-in library route. '' = the file is missing. */
  src: string;
  /** Somebody stopped offering it; only ever true for a manager's view. */
  hidden: boolean;
  /** The details' version for a save (0 = no details stored yet). */
  version: number;
}

interface Row { sha256: string; alt: string; credit: string; caption: string; uploaded: number; ext: string; curated: number; hidden: number; updated_at: number }
const marks = (list: string[]) => list.map(() => '?').join();
const libraryRow = (sha: string) => getDb().prepare('SELECT sha256, alt, credit, caption, uploaded, ext, curated, hidden, updated_at FROM library_photos WHERE sha256 = ?').get(sha) as unknown as Row | undefined;

/**
 * The library's rows for one picture, under every hash it is stored by (photo-identity.ts), read as one: it is uploaded,
 * or hidden, when any of them is; saved words win, the newest first; the version moves when any of them changes.
 */
function pictureRow(shas: string[]) {
  const rows = shas.flatMap((s) => libraryRow(s) ?? []);
  if (!rows.length) return undefined;
  const newest = [...rows].sort((a, b) => b.updated_at - a.updated_at);
  const words = newest.find((r) => r.curated) ?? newest.find((r) => r.alt) ?? newest[0];
  return {
    rows,
    uploads: rows.filter((r) => r.uploaded),
    uploaded: rows.some((r) => r.uploaded) ? 1 : 0,
    hidden: rows.some((r) => r.hidden) ? 1 : 0,
    curated: words.curated,
    alt: words.alt,
    credit: words.credit,
    caption: words.caption,
    updated_at: newest[0].updated_at,
  };
}
type Picture = NonNullable<ReturnType<typeof pictureRow>>;

/** Live usages of a picture, the one whose words are used by default first. */
const liveUsages = (shas: string[]) =>
  getDb().prepare(`SELECT sp.sha256, sp.path, sp.alt, sp.caption, s.photo_credit AS credit, s.title, s.slug, s.date FROM story_photos sp JOIN stories s ON s.id = sp.story_id
    WHERE sp.sha256 IN (${marks(shas)}) AND sp.path IS NOT NULL AND ${LIVE} ORDER BY (sp.alt <> '') DESC, s.published_at DESC, s.id DESC, sp.position`)
    .all(...shas) as unknown as { sha256: string; path: string; alt: string; caption: string; credit: string | null; title: string; slug: string; date: string }[];

/** Tests only: wait while the file named by the variable exists, so a second server process can act in between. */
function holdForTest(name: string): void {
  const file = process.env.STORY_SYNC_TEST === '1' ? process.env[name] : undefined;
  for (let i = 0; file && i < 200 && fs.existsSync(file); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
}

/** A real folder of ours (never a link), or null. */
const libraryDir = () => path.join(uploadsRoot(), 'library');
function uploadPath(sha: string, ext: string): string | null {
  return SHA.test(sha) && EXT.test(ext) ? path.join(libraryDir(), `${sha}.${ext}`) : null;
}
/** A regular file, reached without following a link. */
function plainFile(file: string | null): boolean {
  if (!file) return false;
  try {
    return fs.lstatSync(path.dirname(file)).isDirectory() && fs.lstatSync(file).isFile();
  } catch {
    return false;
  }
}

/** Where a visible picture's bytes are: the library's own file first, then a live story's copy. `sha` = the file's own hash. */
function candidates(row: Picture | undefined, usages: { sha256: string; path: string }[]): { sha: string; file: string; publicUrl: string }[] {
  const out: { sha: string; file: string; publicUrl: string }[] = [];
  for (const u of row?.uploads ?? []) {
    const own = uploadPath(u.sha256, u.ext);
    if (own && plainFile(own)) out.push({ sha: u.sha256, file: own, publicUrl: '' });
  }
  for (const u of usages) {
    const found = resolveMediaFile(u.path);
    if (found) out.push({ sha: u.sha256, file: found.file, publicUrl: `/media/${u.path}` });
  }
  return out;
}

/** `manage` = the person may manage the library, so a photo nobody is offered is shown to them. */
function describe(asked: string, manage = false): (LibraryItem & { files: { sha: string; file: string; publicUrl: string }[] }) | null {
  const shas = twinsOf(asked);
  const sha = shas[0];
  const row = pictureRow(shas);
  if (row?.hidden && !manage) return null;
  const usages = liveUsages(shas);
  if (!row?.hidden && !row?.uploaded && !usages.length) return null;
  const first = usages[0];
  const files = candidates(row, usages);
  const shown = files.find((f) => f.publicUrl) ?? files[0];
  // Words saved in the library win; otherwise a live story's; with no live story, only what a person typed here.
  const words = row?.curated ? row : first ?? row;
  return {
    sha,
    uploaded: !!row?.uploaded,
    uses: new Set(usages.map((u) => u.slug)).size,
    alt: words?.alt ?? '',
    credit: words?.credit ?? '',
    caption: words?.caption ?? '',
    storyTitle: first?.title ?? '',
    src: shown ? shown.publicUrl || `/api/admin/media/${sha}` : '',
    version: row ? row.updated_at : 0,
    hidden: !!row?.hidden,
    files,
  };
}

/** A picture the library shows, or null. Unknown, hidden and malformed ids are the same answer. */
export function getLibraryItem(sha: string, manage = false): LibraryItem | null {
  if (!SHA.test(sha)) return null;
  const d = describe(sha, manage);
  if (!d) return null;
  const { files: _files, ...item } = d;
  return item;
}

/** The file to stream for the picture route. Nothing is read or hashed here: the hash is checked when a copy is made. */
export function libraryFile(sha: string, manage = false): { file: string; ext: string } | null {
  if (!SHA.test(sha)) return null;
  const file = describe(sha, manage)?.files[0]?.file;
  return file ? { file, ext: path.extname(file).slice(1) } : null;
}

export function listLibrary(asked: LibraryFilter, manage = false): { items: LibraryItem[]; total: number; page: number; pages: number; all: number } {
  const db = getDb();
  const f: LibraryFilter = asked.source === 'hidden' && !manage ? { ...asked, source: 'all' } : asked;
  const own = f.source === 'hidden';
  const query = libraryQuery(f);
  const total = Number((db.prepare(`${query.with} SELECT COUNT(*) AS n FROM items i ${query.where}`).get(...query.args) as { n: number }).n);
  const all = Number((db.prepare(`WITH ${itemsSql(own)} SELECT COUNT(*) AS n FROM items`).get() as { n: number }).n);
  const pages = Math.max(1, Math.ceil(total / LIBRARY_PER_PAGE));
  const page = Math.min(f.page, pages);
  const rows = db.prepare(`${query.with} SELECT i.sha FROM items i ${query.where} ORDER BY ${ORDER[f.sort]} LIMIT ? OFFSET ?`)
    .all(...query.args, LIBRARY_PER_PAGE, (page - 1) * LIBRARY_PER_PAGE) as { sha: string }[];
  // Only these rows' files are looked at, never every file.
  return { items: rows.flatMap((r) => getLibraryItem(r.sha, own) ?? []), total, page, pages, all };
}

/** The live stories that use a picture (public information). */
export function liveUses(sha: string): { slug: string; title: string; date: string }[] {
  const seen = new Map<string, { slug: string; title: string; date: string }>();
  for (const u of liveUsages(twinsOf(sha))) if (!seen.has(u.slug)) seen.set(u.slug, { slug: u.slug, title: u.title, date: u.date });
  return [...seen.values()].sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
}

/**
 * Everything that "uses" a picture, for deleting its library upload: any story holding it, on the site or not, and any
 * draft that still holds a copy taken from the library (whatever the draft's state). Names them, so only for people who may
 * manage the library (who may open every draft).
 */
export function photoUses(sha: string): { /** A home page part holds it (issue #282). */ home: boolean; live: number; offSite: { slug: string; title: string; draftId: number | null }[]; drafts: { id: number; title: string; status: string }[] } {
  const db = getDb();
  const shas = twinsOf(sha);
  const live = db.prepare(`SELECT COUNT(DISTINCT s.id) AS n FROM story_photos sp JOIN stories s ON s.id = sp.story_id WHERE sp.sha256 IN (${marks(shas)}) AND ${LIVE}`).get(...shas) as { n: number };
  const offSite = db.prepare(`SELECT DISTINCT s.slug, s.title, (SELECT d.id FROM drafts d WHERE d.slug = s.slug) AS draftId
    FROM story_photos sp JOIN stories s ON s.id = sp.story_id WHERE sp.sha256 IN (${marks(shas)}) AND NOT (${LIVE}) ORDER BY s.slug`).all(...shas) as unknown as { slug: string; title: string; draftId: number | null }[];
  const drafts = db.prepare(`SELECT DISTINCT d.id, d.title, d.status FROM draft_photos p JOIN drafts d ON d.id = p.draft_id WHERE p.library_sha IN (${marks(shas)}) ORDER BY d.id`).all(...shas) as unknown as { id: number; title: string; status: string }[];
  const layout = (db.prepare('SELECT blocks FROM homepage_layout WHERE id=1').get() as { blocks: string } | undefined)?.blocks ?? '';
  return { home: shas.some((s) => layout.includes(s)), live: Number(live.n), offSite, drafts };
}

/** The bytes of a visible picture, checked against its hash. null = not in the library; 'missing' = no usable file. */
export function readLibraryBytes(sha: string): { bytes: Buffer; ext: string } | 'missing' | null {
  if (!SHA.test(sha)) return null;
  const d = describe(sha);
  if (!d) return null;
  for (const { sha: stored, file } of d.files) {
    try {
      const bytes = fs.readFileSync(file);
      const ext = sniffImage(bytes);
      if (ext && createHash('sha256').update(bytes).digest('hex') === stored) return { bytes, ext };
    } catch { /* gone meanwhile: try the next copy */ }
  }
  return 'missing';
}

// ---- details ----

export interface Details { alt: string; credit: string; caption: string }
/** One line of plain text each; too long is refused, never cut. A description is required. */
export function readDetails(value: (name: string) => unknown): Details | { error: ErrorCode; typed: Details } {
  const get = (name: string) => { const v = value(name); return flat(typeof v === 'string' ? v : ''); };
  const d = { alt: get('alt'), credit: get('credit'), caption: get('caption') };
  if (!d.alt) return { error: 'library_alt', typed: d };
  if (d.alt.length > DETAIL_MAX.alt || d.credit.length > DETAIL_MAX.credit || d.caption.length > DETAIL_MAX.caption) return { error: 'library_long', typed: d };
  return d;
}

/**
 * Change the library's own words for a picture. They are the starting words for later copies; no draft or story is read or
 * written here, so nothing already made changes. Version-checked, audited by hash and field names.
 */
export function saveDetails(userId: number, sha: string, expected: number, d: Details, ip?: string): { ok: true } | { ok: false; error: ErrorCode } {
  return tx(() => {
    if (!userMay(userId, 'media.manage')) return { ok: false as const, error: 'not_allowed' as const };
    const item = getLibraryItem(sha, true);
    if (!item) return { ok: false as const, error: 'library_gone' as const };
    if (item.version !== expected) return { ok: false as const, error: 'library_conflict' as const };
    const fields = (['alt', 'credit', 'caption'] as const).filter((k) => item[k] !== d[k]);
    if (!fields.length) return { ok: true as const };
    const now = Math.max(Date.now(), item.version + 1);
    getDb().prepare(`INSERT INTO library_photos (sha256, alt, credit, caption, curated, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT(sha256) DO UPDATE SET alt = excluded.alt, credit = excluded.credit, caption = excluded.caption, curated = 1, updated_at = excluded.updated_at`)
      .run(sha, d.alt, d.credit, d.caption, now, now);
    audit('media.edit', { userId, target: `media:${sha}`, ip, detail: { fields } });
    return { ok: true as const };
  });
}

// ---- stop offering ----

/**
 * "Stop offering this photo" (hidden = true) and "Offer again". Both act on every hash the picture is stored under, so they
 * wait until every older photo has been matched (the page waits a few seconds for that first). The photo disappears from the library for everyone but
 * managers; stories and drafts that hold it are not touched. Works for a story photo that has no library row yet, and copies
 * no words from the story. Version-checked, audited by id.
 */
export function setHidden(userId: number, sha: string, expected: number, hidden: boolean, ip?: string): { ok: true } | { ok: false; error: ErrorCode } {
  if (userMay(userId, 'media.manage')) {
    if (!twinsComplete()) return { ok: false, error: 'library_matching' };
    if (SHA.test(sha)) learnTwin(sha); // also a file put there since, by an older release
  }
  const done = tx(() => {
    if (!userMay(userId, 'media.manage')) return { ok: false as const, error: 'not_allowed' as const };
    const item = getLibraryItem(sha, true);
    if (!item) return { ok: false as const, error: 'library_gone' as const };
    if (item.version !== expected) return { ok: false as const, error: 'library_conflict' as const };
    if (item.hidden === hidden) return { ok: true as const };
    const now = Math.max(Date.now(), item.version + 1);
    // Every entry that is this picture, so none of them is left offered (or left hidden).
    const shas = twinsOf(sha);
    if (hidden) {
      getDb().prepare(`INSERT INTO library_photos (sha256, hidden, created_at, updated_at) VALUES (?, 1, ?, ?)
        ON CONFLICT(sha256) DO UPDATE SET hidden = 1, updated_at = excluded.updated_at`).run(item.sha, now, now);
    }
    getDb().prepare(`UPDATE library_photos SET hidden = ?, updated_at = ? WHERE sha256 IN (${marks(shas)})`).run(hidden ? 1 : 0, now, ...shas);
    audit(hidden ? 'media.hide' : 'media.unhide', { userId, target: `media:${sha}`, ip });
    return { ok: true as const };
  });
  if (done.ok) invalidateStories(); // the home page may show it (issue #282)
  return done;
}

// ---- upload ----

/** 'added' = new; 'already' = it was uploaded before; 'kept' = it was only on stories, and is now kept in the library too. */
export type UploadResult = { ok: true; sha: string; outcome: 'added' | 'already' | 'kept' } | { ok: false; error: ErrorCode };

/**
 * Add one picture to the library. The file is written inside the same write transaction as its row, so it cannot interleave
 * with a delete (which removes the file under the same lock).
 */
export function uploadToLibrary(userId: number, bytes: Uint8Array, d: Details, ip?: string): UploadResult {
  if (bytes.length === 0) return { ok: false, error: 'upload_none' };
  if (bytes.length > LIMITS.maxPhotoMB * 1024 * 1024) return { ok: false, error: 'photo_big' };
  const clean = cleanImage(bytes);
  if (!clean.ok) return { ok: false, error: clean.reason === 'type' ? 'photo_type' : 'photo_unclean' };
  const ext = clean.ext;
  const sentSha = createHash('sha256').update(bytes).digest('hex');
  const sent = bytes;
  bytes = clean.bytes;
  // A size the header does not tell is let through, as for a draft photo.
  const size = imageSizeOfBytes(Buffer.from(bytes));
  if (size && (size.width > LIBRARY_MAX_SIDE || size.height > LIBRARY_MAX_SIDE || size.width * size.height > LIBRARY_MAX_PIXELS)) return { ok: false, error: 'library_huge' };
  const sha = createHash('sha256').update(bytes).digest('hex');
  // An older upload or story photo is stored under the hash of the file as it was sent: note that the two are one picture
  // (the background pass will have done so already, except just after an update).
  if (sentSha !== sha && (libraryRow(sentSha) || getDb().prepare('SELECT 1 FROM story_photos WHERE sha256 = ? LIMIT 1').get(sentSha))) learnTwin(sentSha, sent);
  let created: string | null = null;
  try {
    return tx((): UploadResult => {
      if (!userMay(userId, 'media.use')) return { ok: false, error: 'not_allowed' };
      const db = getDb();
      const shas = [...new Set([...twinsOf(sha), ...twinsOf(sentSha)])];
      const row = pictureRow(shas);
      // It was offered before, so saying it was removed tells nothing new. Nothing is written.
      if (row?.hidden || isHiddenPicture(sha, sentSha)) return { ok: false, error: 'library_removed' };
      const visible = row?.uploaded ? true : liveUsages(shas).length > 0;
      // A file the library already holds for this picture (under either hash) is enough; else one is written.
      const kept = row?.uploads.some((u) => plainFile(uploadPath(u.sha256, u.ext))) ?? false;
      const file = uploadPath(sha, ext)!;
      if (!row?.uploaded) {
        const used = db.prepare('SELECT COUNT(CASE WHEN uploaded_by = ? AND created_at > ? THEN 1 END) AS today, COALESCE(SUM(CASE WHEN uploaded_by = ? THEN bytes END), 0) AS mine, COALESCE(SUM(bytes), 0) AS everyone FROM library_photos WHERE uploaded = 1')
          .get(userId, Date.now() - 24 * 60 * 60 * 1000, userId) as { today: number; mine: number; everyone: number };
        if (Number(used.today) >= LIBRARY_DAILY_MAX) return { ok: false, error: 'library_daily' };
        if (Number(used.mine) + bytes.length > LIBRARY_TOTAL_BYTES) return { ok: false, error: 'library_full' };
        if (Number(used.everyone) + bytes.length > LIBRARY_SITE_BYTES) return { ok: false, error: 'library_site_full' };
      }
      // Also repairs a file that went missing from an earlier upload.
      if (!kept && !plainFile(file)) {
        fs.mkdirSync(libraryDir(), { recursive: true, mode: 0o700 });
        if (!fs.lstatSync(libraryDir()).isDirectory()) return { ok: false, error: 'generic' };
        const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
        try {
          fs.writeFileSync(temp, bytes, { mode: 0o600, flag: 'wx' });
          fs.renameSync(temp, file);
        } finally {
          fs.rmSync(temp, { force: true });
        }
        created = file;
      }
      if (kept) return { ok: true, sha, outcome: 'already' };
      // Words saved in the library stay while the picture is shown. Otherwise what this person typed is stored: on a picture a
      // live story shows, the story's words are still the ones shown (adding it again is not a way to change them), and
      // theirs are for when no story does. Nothing is copied from a story.
      const words = visible && row?.curated ? row : d;
      const curated = visible ? row?.curated ?? 0 : 1;
      const now = Math.max(Date.now(), (row?.updated_at ?? 0) + 1);
      db.prepare(`INSERT INTO library_photos (sha256, uploaded, ext, bytes, alt, credit, caption, curated, uploaded_by, created_at, updated_at) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(sha256) DO UPDATE SET uploaded = 1, ext = excluded.ext, bytes = excluded.bytes, alt = excluded.alt, credit = excluded.credit, caption = excluded.caption, curated = excluded.curated, uploaded_by = excluded.uploaded_by, created_at = excluded.created_at, updated_at = excluded.updated_at`)
        .run(sha, ext, bytes.length, words.alt, words.credit, words.caption, curated, userId, now, now);
      audit('media.upload', { userId, target: `media:${sha}`, ip });
      return { ok: true, sha, outcome: visible ? 'kept' : 'added' };
    });
  } catch (err) {
    if (created) fs.rmSync(created, { force: true });
    throw err;
  }
}

// ---- delete ----

/**
 * Delete a library upload that nothing uses (see photoUses). The check and the row delete are one transaction; the file is
 * removed only after that commits, under a second write lock that first makes sure no upload brought the row back, and only
 * a regular file named by its hash in uploads/library (never through a link).
 */
export function deleteUpload(userId: number, sha: string, expected: number, ip?: string): { ok: true } | { ok: false; error: ErrorCode } {
  if (!SHA.test(sha)) return { ok: false, error: 'library_gone' };
  // Every file of this picture is deleted, so what goes with what is noted first: it must outlive the files.
  for (const s of twinsOf(sha)) if (libraryRow(s)?.uploaded) learnTwin(s);
  let files: { sha256: string; ext: string }[] = [];
  const out = tx(() => {
    if (!userMay(userId, 'media.manage')) return { ok: false as const, error: 'not_allowed' as const };
    const shas = twinsOf(sha);
    const row = pictureRow(shas);
    if (!row?.uploaded) return { ok: false as const, error: 'library_gone' as const };
    if (row.updated_at !== expected) return { ok: false as const, error: 'library_conflict' as const };
    const u = photoUses(sha);
    if (u.home || u.live + u.offSite.length + u.drafts.length > 0) return { ok: false as const, error: 'library_in_use' as const };
    files = row.uploads.map((r) => ({ sha256: r.sha256, ext: r.ext }));
    // A photo nobody is offered keeps empty rows, so deleting its files does not let it be added again.
    if (row.hidden) getDb().prepare(`UPDATE library_photos SET uploaded = 0, ext = '', bytes = 0, alt = '', credit = '', caption = '', curated = 0, hidden = 1, updated_at = ? WHERE sha256 IN (${marks(shas)})`).run(Math.max(Date.now(), row.updated_at + 1), ...shas);
    else getDb().prepare(`DELETE FROM library_photos WHERE sha256 IN (${marks(shas)})`).run(...shas);
    audit('media.delete', { userId, target: `media:${shas[0]}`, ip });
    return { ok: true as const };
  });
  if (!out.ok) return out;
  invalidateStories();
  holdForTest('MEDIA_TEST_DELETE_HOLD');
  try {
    tx(() => {
      for (const f of files) {
        const file = uploadPath(f.sha256, f.ext);
        if (!pictureRow(twinsOf(f.sha256))?.uploaded && plainFile(file)) fs.rmSync(file!, { force: true });
      }
    });
  } catch (err) {
    // The row is gone; a file left behind is harmless and is replaced by the next upload of it.
    console.error('[media] could not remove a deleted library file:', err instanceof Error ? err.message : err);
  }
  return out;
}

// ---- copying into a draft ----

/**
 * Copy a library picture into a draft as a new photo of its own. The server looks the picture up by hash and reads its own
 * file; nothing from the client is a path. Alt text, caption and (only when the draft has none) credit are copied; crop,
 * focus and fit start at the defaults.
 */
export function copyToDraft(draftId: number, expected: number, userId: number, sha: string, ip?: string): OpResult & { photoId?: number } {
  const failed = (code: ErrorCode, message = ''): OpResult => ({ ok: false, reason: 'invalid', code, message });
  const data = readLibraryBytes(sha);
  if (data === null) return failed('library_gone');
  if (data === 'missing') return failed('library_file');
  if (data.bytes.length > LIMITS.maxPhotoMB * 1024 * 1024) return failed('photo_big');
  // A picture stored before cleaning existed is cleaned on the way into the draft, or not copied.
  const clean = cleanImage(data.bytes);
  if (!clean.ok) return failed('photo_unclean');
  const rel = writeUpload(draftId, clean.bytes, data.ext);
  holdForTest('MEDIA_TEST_COPY_HOLD');
  try {
    // Asked again inside the transaction: it may have been deleted, hidden or unpublished since the bytes were read.
    const r = addLibraryPhoto(draftId, expected, userId, { rel, ext: data.ext, sha: canonicalSha(sha) }, () => getLibraryItem(sha), ip);
    if (!r.ok) removeUploadFiles([rel]);
    return r;
  } catch (err) {
    removeUploadFiles([rel]);
    throw err;
  }
}
