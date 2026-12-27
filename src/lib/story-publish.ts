import { typeProblem } from './content-types';
import { openingForPublish } from './opening-store';
import { translationBlocked, writeDraftLanguage, writeDraftSet } from './translations';
import { kindOn } from './features';
import { contentProblems, draftRuleCodes, publishingRules } from './publishing';
import { walkStoryBlocks, mapStoryBlocks, AUDIO_KEY, VIDEO_KEY, CAPTIONS_KEY, storyBlockPhotos, mapStoryPhotos } from './story-blocks';
// Publishing to the database (epic #25, step 4). Server-side only. There is no git and no GitHub call anywhere here.
//
// A publish is: (1) check and build everything in memory, (2) copy the photos into DATA_DIR/media/stories/<slug>/
// <sha256>.<ext> (content-addressed, so a retry or an identical photo is a no-op), (3) ONE transaction that changes
// the draft row and the stories / story_photos / search rows together, (4) clear the page cache. If anything fails
// before the commit, the transaction is rolled back and the files this attempt created are deleted: nothing is left
// half-written, and the draft is still editable. Step 3 has no `await`, so the slug check and the writes cannot
// interleave with another publish in this process; a second process is stopped by the UNIQUE indexes on
// stories.slug and drafts.slug.
import { audioFile, usesAllowedAudio } from './audio-files';
import { documentStore } from './document-files';
import { DOCUMENT_KEY } from './content-types';
import { videoStore, usesAllowedVideo } from './video-files';
import fs from 'node:fs';
import { checkStoryBlockLength, normalizeStoryBlocks, unescapeStoryBlockPlainText, storyBlocksToMarkdown, type PhotoFit, type PhotoFitFill, type StoryBlock } from './story-blocks';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { LIMITS } from './limits';
import { PUBLISH_LIMITS, PublishError, type PreparedStudioStory } from './publish';
import { EditorError, ERRORS, type ErrorCode } from './messages';
import { getSection, isValidArea, requiresArea } from './sections';
import { slugify } from './submission';
import { clean, escapeHtmlInMarkdown, validDate } from './storyfile';
import { renderMarkdownSafe } from './markdown';
import { getDb } from './db';
import { loadActor, loadDraftItem, userMay, storyCreator, storyGroup, storyItem, storyKindOff } from './draft-access';
import { groupAllowed } from './groups';
import { can, mayMoveStory, mergeAdditional, withoutSection } from './permissions';
import { invalidateStories } from './public-cache';
import { recordNote, type PublicNote } from './story-notes';
import { conferenceDay } from './event-spotlight';
import { mediaDir, resolveMediaFile } from './media';
import { cleanImage, mustClean } from './photo-clean.mjs';
import { canonicalSha, learnTwin, noteSent } from './photo-identity';
import { getDraftBySlug, markUnpublished, syncPublishedDraftFields, publishDraftRow, recordStudioPublish, writeDraftAuthor, writeDraftChurch, writeDraftGroup, writeDraftTopics, writeDraftSeries, isEditable, tx, uploadFile, removeUploadFiles, type Draft, type DraftFields, type DraftPhoto } from './drafts';
import { photoLayoutOrDefault } from './photo-layouts';
import { normalizeKeyPoints } from './key-points';
import { getStoryBySlug, setStoryFeatured, storyExists, unpublishStory as hideStory, writeStory, type Story, type StoryInput, type StoryPhoto } from './story-store';

const SLUG = /^[a-z0-9][a-z0-9-]{0,159}$/;
export const validSlug = (slug: unknown): slug is string => typeof slug === 'string' && SLUG.test(slug);

const oneLine = (v: string) => clean(v).replace(/\s+/g, ' ').trim();
/** A photo caption as stored: one line of plain text, at most PUBLISH_LIMITS.caption characters (rendering escapes it). */
export const captionText = (v: unknown): string => oneLine(typeof v === 'string' ? v : '').slice(0, PUBLISH_LIMITS.caption);
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

// ---- photos ----

export type PhotoInput =
  | { kind: 'file'; bytes: Uint8Array; ext: string; alt: string; draftPhotoId?: number }
  | { kind: 'keep'; url: string; alt: string };

export interface StoredPhotos {
  rows: StoryPhoto[];
  /** The photo addresses in order, lead first (what `image` and `photos` hold). */
  sources: string[];
  /** Absolute paths of the files this attempt created (deleted if the publish fails). */
  created: string[];
  /** Absolute paths of every uploaded file this publish relies on, created now or already there. */
  files: string[];
  /** Public address of every uploaded photo by draft photo id. */
  uploaded: Map<number, string>;
}

/** Write one photo under the media folder; returns its relative path and whether this call created the file. */
async function storeFile(slug: string, bytes: Uint8Array, ext: string, sha: string): Promise<{ rel: string; created: string | null }> {
  const rel = `stories/${slug}/${sha}.${ext}`;
  const dest = path.join(mediaDir(), rel);
  if (fs.existsSync(dest)) return { rel, created: null };
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  const tmp = path.join(path.dirname(dest), `.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await fs.promises.writeFile(tmp, bytes, { flag: 'wx' });
    await fs.promises.rename(tmp, dest);
  } catch (err) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  return { rel, created: dest };
}

/**
 * Turn a draft's / Studio's photo list into story_photos rows. `existing` is the story already in the database (for a
 * republish): a kept photo that is one of its photos reuses that row. Anything else is refused (photo_link_bad).
 */
export async function storePhotos(slug: string, items: PhotoInput[], existing: Story | undefined, fail: (code: 'photo_link_bad') => Error = (c) => new EditorError(c)): Promise<StoredPhotos> {
  const rows: StoryPhoto[] = [];
  const sources: string[] = [];
  const created: string[] = [];
  const files: string[] = [];
  const uploaded = new Map<number, string>();
  const oldSources = existing ? [...(existing.image ? [existing.image] : []), ...existing.photos] : [];
  try {
    for (const [i, item] of items.entries()) {
      const kind = i === 0 ? 'lead' : 'gallery';
      if (item.kind === 'file') {
        // Nothing reaches the public media folder with its hidden information.
        const bytes = mustClean(item.bytes);
        const sha = sha256(bytes);
        // A draft upload stored before cleaning still holds the file as sent: if the library knows that hash, note the pair.
        if (bytes !== item.bytes) noteSent(item.bytes);
        // The same picture as one the story already has, whose stored file still carries what is now removed as it is
        // sent: keep that row (its address, caption and crop) instead of adding a near-identical file.
        const held = existing ? samePicture(existing, sha, rows) : undefined;
        if (held) {
          rows.push({ ...held, position: i, kind, alt: item.alt });
          files.push(path.join(mediaDir(), held.path!));
          sources.push(`/media/${held.path}`);
          if (item.draftPhotoId !== undefined) uploaded.set(item.draftPhotoId, `/media/${held.path}`);
          continue;
        }
        const { rel, created: made } = await storeFile(slug, bytes, item.ext, sha);
        if (made) created.push(made);
        files.push(path.join(mediaDir(), rel));
        const src = `/media/${rel}`;
        rows.push({ position: i, kind, path: rel, url: null, alt: item.alt, sha256: sha, bytes: bytes.length });
        sources.push(src);
        if (item.draftPhotoId !== undefined) uploaded.set(item.draftPhotoId, src);
        continue;
      }
      const at = oldSources.indexOf(item.url);
      const old = at >= 0 ? existing!.photoRows.find((r) => r.position === at) : undefined;
      if (old) {
        rows.push({ ...old, position: i, kind, alt: item.alt });
        sources.push(item.url);
        continue;
      }
      if (/^https:\/\//i.test(item.url)) {
        let href: string;
        try { href = new URL(item.url).href; } catch { throw fail('photo_link_bad'); }
        if (item.url.length > PUBLISH_LIMITS.url) throw fail('photo_link_bad');
        rows.push({ position: i, kind, path: null, url: href, alt: item.alt, sha256: null, bytes: null });
        sources.push(href);
        continue;
      }
      // A photo already in this story's media folder (for example an uploaded photo the draft now points at).
      const m = /^\/media\/(stories\/([A-Za-z0-9][A-Za-z0-9._-]{0,150})\/[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.(?:jpg|png|webp|avif))$/.exec(item.url);
      const found = m && m[2] === slug ? resolveMediaFile(m[1]) : null;
      if (!found) throw fail('photo_link_bad');
      const bytes = await fs.promises.readFile(found.file);
      rows.push({ position: i, kind, path: m![1], url: null, alt: item.alt, sha256: sha256(bytes), bytes: bytes.length });
      sources.push(item.url);
    }
  } catch (err) {
    removeFiles(created);
    throw err;
  }
  return { rows, sources, created, files, uploaded };
}

/**
 * Delete files a failed attempt created, but only those no story_photos row references (checked now, after the rollback):
 * the same content-addressed file may belong to a story that was published meanwhile, and it must survive.
 */
/**
 * Inside the transaction, just before COMMIT: every uploaded photo this publish relies on must still be on disk. A file that
 * was already there when we looked may have been deleted since by another publish's rollback (it created and then removed
 * the same content-addressed file). Throws a retryable error so nothing is written and the editor sees "try again".
 */
export function assertFilesExist(files: string[]): void {
  const hook = process.env.STORY_SYNC_TEST === '1' ? process.env.PUBLISH_TEST_DELETE_FILE : undefined;
  if (hook && fs.existsSync(hook)) for (const f of files) fs.rmSync(f, { force: true }); // test only: a concurrent rollback
  if (files.some((f) => !fs.existsSync(f))) throw new EditorError('publish_retry');
}

export function removeFiles(files: string[]): void {
  const root = mediaDir() + path.sep;
  for (const f of files) {
    try {
      const rel = f.startsWith(root) ? f.slice(root.length).split(path.sep).join('/') : null;
      if (rel && getDb().prepare('SELECT 1 FROM story_photos WHERE path = ?').get(rel)) continue;
      // A recording or clip (issues #257, #258) is named by its story's modules, not by a row of its own.
      const [, slug, name] = rel?.split('/') ?? [];
      if (name && [AUDIO_KEY, VIDEO_KEY, CAPTIONS_KEY].some((k) => k.test(name)) && getDb().prepare('SELECT 1 FROM stories WHERE slug = ? AND instr(story_blocks, ?)').get(slug, name)) continue;
      if (name && DOCUMENT_KEY.test(name) && getDb().prepare('SELECT 1 FROM stories WHERE slug = ? AND instr(document, ?)').get(slug, name)) continue;
      fs.rmSync(f, { force: true });
    } catch { /* best effort */ }
  }
}

/**
 * Copy the recordings, clips and captions files the modules use into the story's media folder, before anything is written
 * (issues #257, #258). Each comes from the draft uploads, or is already in the folder (published before). Files made here
 * join `stored`, so a publish that fails later removes them with its photos. Returns the blocks with each file's real facts.
 */
async function storeMedia(draft: Draft, slug: string, blocks: StoryBlock[], stored: StoredPhotos): Promise<StoryBlock[]> {
  if (!usesAllowedAudio(blocks, draft.id, draft.slug)) throw new EditorError('audio_gone');
  if (!usesAllowedVideo(blocks, draft.id, draft.slug)) throw new EditorError('video_gone');
  const all = walkStoryBlocks(blocks);
  const pdf = draft.contentType === 'document' ? draft.document?.file : undefined; // issue #310
  if (pdf && !documentStore.allowed(draft.id, draft.slug).has(pdf)) throw new EditorError('document_gone');
  const wanted = new Map<string, 'audio' | 'video' | 'document'>(all.flatMap((b): [string, 'audio' | 'video'][] => b.type === 'audio' && b.file ? [[b.file, 'audio']]
    : b.type === 'clip' ? [b.file, b.captions].flatMap((f): [string, 'video'][] => (f ? [[f, 'video']] : [])) : []));
  if (pdf) wanted.set(pdf, 'document');
  for (const [file, kind] of wanted) {
    const dest = path.join(mediaDir(), 'stories', slug, file);
    if (!fs.existsSync(dest)) {
      const from = kind === 'audio' ? audioFile(file) : kind === 'video' ? videoStore.file(file) : documentStore.file(file);
      if (!from) throw new EditorError(`${kind}_missing`);
      await fs.promises.mkdir(path.dirname(dest), { recursive: true });
      const tmp = path.join(path.dirname(dest), `.${randomBytes(6).toString('hex')}.tmp`);
      try {
        await fs.promises.copyFile(from, tmp, fs.constants.COPYFILE_EXCL);
        await fs.promises.rename(tmp, dest);
      } catch (err) {
        await fs.promises.rm(tmp, { force: true }).catch(() => {});
        throw err;
      }
      stored.created.push(dest);
    }
    stored.files.push(dest);
  }
  const facts = (table: string, file?: string) => file ? getDb().prepare(`SELECT ${table === 'draft_audio' ? 'bytes, seconds' : 'bytes, seconds, width AS vw, height AS vh'} FROM ${table} WHERE draft_id = ? AND file = ?`).get(draft.id, file) as object | undefined : undefined;
  return mapStoryBlocks(blocks, (b) => (b.type === 'audio' ? { ...b, ...facts('draft_audio', b.file) } : b.type === 'clip' ? { ...b, ...facts('draft_video', b.file) } : b));
}

/** The photo fields of a story row from stored photos. */
function photoFields(p: StoredPhotos, alts: string[], title: string) {
  return {
    image: p.sources[0],
    imageAlt: p.sources.length ? alts[0] || title : undefined,
    photos: p.sources.slice(1),
    photoAlts: alts.slice(1),
  };
}

/** A photo of this story that is the same picture once cleaned, though its stored file differs. Not one already taken. */
function samePicture(story: Story, sha: string, taken: StoryPhoto[]): StoryPhoto | undefined {
  const free = story.photoRows.filter((r) => r.path && !taken.some((t) => t.path === r.path));
  if (free.some((r) => r.sha256 === sha)) return undefined; // the file itself is there: the ordinary content address
  return free.find((r) => {
    learnTwin(r.sha256!); // a no-op once the background pass has seen it
    return canonicalSha(r.sha256!) === sha;
  });
}

// ---- dashboard publish ----

/** `<date>-<title>` and, if that address is taken (a story or another draft), `-2`, `-3` ... Synchronous: see the file header. */
function freshSlug(date: string, title: string): string {
  const base = `${date}-${slugify(title)}`;
  for (let n = 1; n <= 30; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    if (!getDraftBySlug(slug) && !storyExists(slug)) return slug;
  }
  throw new EditorError('slug_none');
}

export interface DraftPublished {
  slug: string;
  title: string;
  uploaded: Map<number, string>;
  /** True when this publish was the draft's first (issue #121: the only one that may email the submitter). */
  firstPublish: boolean;
  /** The draft's Featured setting differs from the story's and this person may not set it, so the story's was kept (issue #178). */
  featuredKept: boolean;
  /** The id of the correction this publish added (issue #191). */
  correctionId?: number;
}

/**
 * Everything that would stop this draft from being published for its content, as error codes in the order publishing
 * reports them. Submitting for review (issue #179) uses the same list, so the two cannot drift apart.
 */
export async function draftProblems(draft: Draft, photos: readonly DraftPhoto[]): Promise<ErrorCode[]> {
  if (draft.modulesUnreadable) return ['modules_newer'];
  if (!kindOn(draft.announcement?.kind) || !kindOn(draft.contentType)) return ['feature_off']; // issues #296 and #259
  let blocks: StoryBlock[];
  try { blocks = normalizeStoryBlocks(draft.storyBlocks ?? []); } catch { return ['blocks_bad']; }
  const out: ErrorCode[] = [];
  const title = oneLine(draft.title), author = oneLine(draft.author), dek = oneLine(draft.dek);
  const body = clean(blocks.length ? storyBlocksToMarkdown(blocks) : draft.body).trim();
  if (walkStoryBlocks(blocks).some((b) => b.type === 'gallery' && (b.photos?.length ?? 0) < 2)) out.push('blocks_bad');
  if (walkStoryBlocks(blocks).some((b) => ['button', 'video'].includes(b.type) && !b.url)) out.push('link_unsafe');
  if (walkStoryBlocks(blocks).some((b) => b.type === 'audio' && !b.file && !b.url)) out.push('audio_empty');
  if (walkStoryBlocks(blocks).some((b) => b.type === 'clip' && !b.file)) out.push('video_empty');
  // Issue #259: a type is not published without its own media.
  const missing = typeProblem(draft.contentType ?? '', { blocks: walkStoryBlocks(blocks), photos: photos.length, live: draft.liveDetails ?? null, document: draft.document });
  if (missing) out.push(missing);
  if (!title) out.push('title_required');
  if (title.length > LIMITS.title) out.push('title_long');
  if (!author) out.push('author_required');
  if (author.length > PUBLISH_LIMITS.author) out.push('author_long');
  if (dek.length > LIMITS.dek) out.push('dek_long');
  if (!body && draft.contentType !== 'document') out.push('body_required'); // a document may be its title, summary and PDF
  let long = body.replace(/&lt;/g, '<').length > LIMITS.bodyMax || body.length > 4 * LIMITS.bodyMax;
  try { checkStoryBlockLength(blocks); } catch { long = true; } // same rule as saving
  if (long) out.push('body_long');
  if (!getSection(draft.section)) out.push(draft.section ? 'section_unknown' : 'section_required');
  else if (!isValidArea(draft.section, draft.area || undefined)) out.push('area_bad');
  if (!validDate(draft.date)) out.push('date_required');
  if (photos.length > LIMITS.maxPhotos) out.push('photos_many');
  if (body && !long && (await renderMarkdownSafe(body)).unsafeLinks) out.push('link_unsafe');
  out.push(...draftRuleCodes({ ...draft, storyBlocks: blocks }, photos)); // issue #304
  if (translationBlocked(draft.id)) out.push('translation_unchecked'); // issue #271
  return [...new Set(out)];
}

/**
 * Check the draft against the content rules and publish it, all or nothing. `version` is the draft version the editor
 * is looking at: if the draft changed since, nothing is published (EditorError 'conflict'). Throws EditorError with a
 * code an editor can act on; anything else is an unexpected failure (the caller shows "could not publish").
 */
export async function publishDraft(draft: Draft, photos: DraftPhoto[], version: number, userId: number, scheduled?: { now: number }, note?: PublicNote): Promise<DraftPublished> {
  const [problem] = await draftProblems(draft, photos);
  if (problem) throw new EditorError(problem);
  const title = oneLine(draft.title);
  const author = oneLine(draft.author);
  const dek = oneLine(draft.dek);
  const draftBlocks: StoryBlock[] = normalizeStoryBlocks(draft.storyBlocks ?? []);
  // The Markdown is built and measured as typed (the same rule as saving); every "<" becomes &lt; only when it is written
  // (here for the body, in writeStory for the modules), so escaping can never push a field over its limit.
  const body = clean(draftBlocks.length ? storyBlocksToMarkdown(draftBlocks) : draft.body).trim();
  const section = draft.section;
  const area = draft.area || undefined;
  const column = ''; // issue #136: column names are retired
  const authorTitle = oneLine(draft.authorTitle).slice(0, PUBLISH_LIMITS.author);
  const church = oneLine(draft.church).slice(0, 160);
  const photoCredit = oneLine(draft.photoCredit).slice(0, 120);

  const slug = draft.slug ?? freshSlug(draft.date, title);
  if (!validSlug(slug)) throw new EditorError('slug_bad');

  // Read the photo bytes now (nothing is written yet).
  const items: PhotoInput[] = [];
  for (const p of photos) {
    if (p.url) { items.push({ kind: 'keep', url: p.url, alt: '' }); continue; }
    const full = p.path ? uploadFile(p.path) : null;
    let bytes: Buffer;
    try {
      bytes = await fs.promises.readFile(full!);
    } catch {
      throw new EditorError('photo_missing');
    }
    const clean = cleanImage(bytes);
    // A draft photo stored before cleaning existed is cleaned on its way to the site; one that cannot be is not published.
    if (!clean.ok) throw new EditorError(clean.reason === 'type' ? 'photo_not_image' : 'photo_unclean');
    items.push({ kind: 'file', bytes, ext: clean.ext, alt: '', draftPhotoId: p.id });
  }
  const alts = photos.map((p) => clean(p.alt).replace(/\s+/g, ' ').trim().slice(0, PUBLISH_LIMITS.alt));
  items.forEach((it, i) => { it.alt = alts[i]; });

  const existing = getStoryBySlug(slug, { includeUnpublished: true });
  const stored = await storePhotos(slug, items, existing);
  await holdForTest();
  let withAudio: StoryBlock[];
  try { withAudio = await storeMedia(draft, slug, draftBlocks, stored); } catch (err) { removeFiles(stored.created); throw err; }
  const storyBlocks: StoryBlock[] = mapStoryPhotos(withAudio, (block) => {
    const index = photos.findIndex((p) => p.id === block.photoId);
    if (index < 0) { removeFiles(stored.created); throw new EditorError('photo_missing'); }
    const photo = photos[index];
    return { ...block, photoId: undefined, photoIndex: index, url: stored.sources[index], alt: block.alt || photo.alt, focalX: photo.focalX ?? 50, focalY: photo.focalY ?? 50, zoom: photo.zoom ?? 1, fit: photo.fit ?? 'cover', fitFill: photo.fitFill ?? 'blur' };
  });
  stored.rows.forEach((row, i) => { row.focalX = photos[i].focalX ?? 50; row.focalY = photos[i].focalY ?? 50; row.zoom = photos[i].zoom ?? 1; row.fit = photos[i].fit ?? 'cover'; row.fitFill = photos[i].fitFill ?? 'blur'; row.caption = captionText(photos[i].caption); });
  const now = Date.now();
  const story: StoryInput = {
    slug, title, dek: dek || undefined, section, additionalSections: draft.additionalSections, newsletterIssue: draft.newsletterIssue ?? null, keyPoints: normalizeKeyPoints(draft.keyPoints), searchTitle: draft.searchTitle, searchDescription: draft.searchDescription, focusWords: draft.focusWords, area, column: column || undefined, author, authorTitle: authorTitle || undefined, church: church || undefined,
    date: draft.date, photoCredit: stored.sources.length && photoCredit ? photoCredit : undefined,
    authorId: draft.authorId, // issue #184: no choice on the draft keeps the story's link
    churchId: draft.churchId, // issue #185: the same
    ...(draft.groupKey === undefined ? {} : { groupKey: draft.groupKey }), // issue #267: the same
    ...(draft.language === undefined ? {} : { language: draft.language }), // issue #271: the same
    ...(draft.translationSet === undefined ? {} : { translationSet: draft.translationSet }),
    topics: draft.topics, seriesId: draft.seriesId, seriesPart: draft.seriesPart, // issue #190: the same
    ...photoFields(stored, alts, title),
    announcement: draft.announcement, ...(draft.contentType === undefined ? {} : { contentType: draft.contentType, liveDetails: draft.liveDetails ?? null }), photoLayout: draft.photoLayout, storyDesign: draft.storyDesign,
    // The PDF goes with the type: another type takes it off the story. Numbers no one has set stay as the story has them.
    ...(draft.contentType === 'document' ? (draft.document ? { document: draft.document } : {}) : draft.contentType === undefined ? {} : { document: null }),
    ...(draft.episode === undefined ? {} : { episode: draft.episode }), dropCap: draft.dropCap, featured: draft.featured, draft: false, body: escapeHtmlInMarkdown(body), storyBlocks,
    status: 'live', source: draft.source, draftId: draft.id, publishedAt: now, publishedBy: userId, editedAt: now, photoRows: stored.rows,
  };

  // One transaction, no await inside: draft row (version check + slug) and the story rows change together.
  const db = getDb();
  let firstPublish = false;
  let featuredKept = false;
  let correctionId: number | undefined;
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      // A new address may have been taken since freshSlug looked (another process); never take another story's.
      if (!draft.slug && (storyExists(slug) || getDraftBySlug(slug))) throw new EditorError('slug_taken');
      if (scheduled) requireLastChangeAllowed(draft.id);
      // Issue #271: asked again under the write lock, whatever was true when the problems were listed.
      if (translationBlocked(draft.id)) throw new EditorError('translation_unchecked');
      // Making a version names this draft's set without moving its version, so the set is read again here too.
      const { translation_set: set } = db.prepare('SELECT translation_set FROM drafts WHERE id = ?').get(draft.id) as { translation_set: string | null };
      if (set !== null) story.translationSet = set;
      // Issue #304: the publishing rules as they are at this moment, before publishing starts the count of authors again.
      const [held] = draftRuleCodes(draft, photos, userId, !!scheduled);
      if (held) throw new EditorError(held);
      const r = publishDraftRow(draft.id, version, { slug, userId }, scheduled);
      if (!r.ok) throw new EditorError(r.code);
      firstPublish = r.firstPublish;
      // Issue #178: "Publish changes" over a story (live or not) also needs rights over the section it is stored in now. And
      // once a story exists, its Featured value is the only one someone who may not set Featured ever publishes with. The
      // draft keeps its own value, so an Editor's choice that was not applied stays visible.
      const row = db.prepare('SELECT section, featured, status, draft, published_at FROM stories WHERE slug = ?').get(slug) as { section: string; featured: number; status: string; draft: number; published_at: number } | undefined;
      // Issue #191: a public note only says something changed on a story readers can see now, never on a first publish or
      // after an unpublish, and needs rights over the story it is about. Adding one keeps the story's place in lists.
      if (note) {
        if (scheduled || !row || row.status !== 'live' || row.draft === 1) throw new EditorError('note_not_live');
        if (!can(loadActor(userId), 'story.note', storyItem(slug, row.section))) throw new EditorError('not_allowed');
        story.publishedAt = Number(row.published_at);
      }
      if (row) {
        const actor = loadActor(userId);
        if (storyKindOff(slug)) throw new EditorError('feature_off'); // the live story it would replace is hidden, not theirs to lack
        if (!can(actor, 'story.edit', storyItem(slug, row.section))) throw new EditorError(scheduled ? 'schedule_owner_not_allowed' : 'not_allowed');
        if (!can(actor, 'story.feature', storyItem(slug, row.section)) || !can(actor, 'story.feature', { ...storyItem(slug, story.section), group: story.groupKey ?? storyGroup(slug) })) {
          featuredKept = story.featured !== (row.featured === 1);
          story.featured = row.featured === 1;
        }
      }
      // Issue #274: the design as it is now, with each photo's published address.
      story.opening = openingForPublish(draft.id, !!(story.announcement || story.contentType), new Map(photos.map((p, i) => [p.id, stored.sources[i]])), { title: story.title, dek: story.dek ?? '' });
      writeStory(story, now, draft.slug ? 'upsert' : 'insert');
      // A type a later release added can't be said here; a story that is already stored keeps its own, a new one gets the draft's.
      if (draft.contentType === undefined && !row) db.prepare('UPDATE stories SET (content_type, content_details) = (SELECT d.content_type, d.content_details FROM drafts d WHERE d.id = ?), rev = rev + 1 WHERE slug = ?').run(draft.id, slug);
      if (note) correctionId = recordNote(slug, note, conferenceDay(new Date(now)), now, userId); // the same transaction: both or neither
      writeDraftAuthor(draft.id, null); // the story now holds the choice; the draft follows it
      writeDraftChurch(draft.id, null);
      writeDraftGroup(draft.id, null);
      writeDraftLanguage(draft.id, null);
      writeDraftSet(draft.id, null);
      writeDraftTopics(draft.id, null);
      writeDraftSeries(draft.id, null, null);
      db.prepare('UPDATE drafts SET search_title = NULL, search_description = NULL, focus_words = NULL WHERE id = ?').run(draft.id);
      assertFilesExist(stored.files);
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw err;
    }
  } catch (err) {
    removeFiles(stored.created);
    if (err instanceof Error && /UNIQUE/i.test(err.message)) throw new EditorError('slug_taken');
    throw err;
  }
  invalidateStories();
  return { slug, title, uploaded: stored.uploaded, firstPublish, featuredKept, ...(correctionId === undefined ? {} : { correctionId }) };
}

/**
 * A second guard for a scheduled publish (issue #178), inside its transaction. Scheduling records the scheduler as the last
 * person to change the draft, and every later change by a person records theirs, so a different last changer means it was
 * edited after scheduling: they must be allowed to publish it where it is now (and over the live story it would replace).
 * Only the last change is known; the write rules (mayMoveDraft) are what stop the change in the first place.
 * The last changer is judged by their role and sections as they are now, not by whether their account is still active
 * (their edit does not become suspect when they leave; the scheduler must still be active). A missing user passes.
 */
function requireLastChangeAllowed(draftId: number): void {
  if (lastChangeBlocks(draftId)) throw new EditorError('schedule_changed_not_allowed');
}

/**
 * The rule above as a question, also asked by the retirement preview (issue #188): `after` is the world once a section is
 * retired (the person has lost it, and the draft and its story are filed where they will be).
 */
export function lastChangeBlocks(draftId: number, after?: { retired: string; section: string; live?: string }): boolean {
  const d = getDb().prepare('SELECT updated_by, publish_at_by, slug FROM drafts WHERE id = ?').get(draftId) as { updated_by: number | null; publish_at_by: number | null; slug: string | null } | undefined;
  if (!d || d.updated_by === null || d.publish_at_by === null || d.updated_by === d.publish_at_by) return false;
  const found = loadActor(d.updated_by);
  if (!found) return false;
  const editor = { ...(after ? withoutSection(found, after.retired) : found), status: undefined };
  const live = d.slug ? (getDb().prepare('SELECT section FROM stories WHERE slug = ?').get(d.slug) as { section: string } | undefined) : undefined;
  const item = loadDraftItem(draftId);
  const liveSection = after?.live ?? live?.section;
  return !can(editor, 'draft.publish', after && item ? { ...item, section: after.section } : item) || (liveSection !== undefined && !can(editor, 'story.edit', storyItem(d.slug, liveSection)));
}

// ---- unpublish and edit ----

/** Take a story off the site and return its draft (if any) to review, in one transaction. Null when there is no such story. */
export function unpublishLive(slug: string, userId: number): { title: string } | null {
  if (!validSlug(slug)) throw new EditorError('slug_bad');
  const title = tx(() => {
    const row = getStoryBySlug(slug, { includeUnpublished: true });
    if (!row) return null;
    if (!userMay(userId, 'story.unpublish', storyItem(slug, row.section))) throw new EditorError('not_allowed');
    // Read before markUnpublished, which records this person as the draft's last changer.
    const pending = getDb().prepare("SELECT id, featured, updated_by FROM drafts WHERE slug = ? AND status <> 'rejected'").get(slug) as { id: number; featured: number; updated_by: number | null } | undefined;
    markUnpublished(slug, userId);
    hideStory(slug, Date.now(), true);
    // Issue #178: a Featured choice still pending on the linked draft (made while the story was live) is applied now, by
    // someone who may set Featured, and only when the draft was last changed by someone who may too: never the AI agent's
    // (no user) or anyone else's. Otherwise it stays pending. A rejected draft's is not pending.
    if (pending && row.status === 'live' && userMay(userId, 'story.feature', storyItem(slug, row.section))) {
      const changer = pending.updated_by === null ? null : loadActor(pending.updated_by);
      if (changer && can({ ...changer, status: undefined }, 'draft.feature', loadDraftItem(pending.id))) setStoryFeatured(slug, pending.featured === 1);
    }
    return row.title;
  });
  if (title === null) return null;
  invalidateStories();
  return { title };
}

/**
 * Change a few fields of one live story through the story writer (bulk edit, issue #89): one transaction, `rev` bumped,
 * `edited_at` set (a person's edit), search entry rewritten, caches invalidated. `compute` sees the stored story inside the
 * transaction and returns only the fields to change (or null for "nothing to change"); it may throw an EditorError to refuse.
 * Returns null when there is no such story.
 */
export function editLiveStory(slug: string, userId: number, compute: (story: Story) => Partial<StoryInput> | null): { title: string; changed: boolean } | null {
  if (!validSlug(slug)) throw new EditorError('slug_bad');
  let out: { title: string; changed: boolean } | null = null;
  tx(() => {
    const row = getStoryBySlug(slug, { includeUnpublished: true });
    if (!row) return;
    if (!kindOn(row.announcement?.kind) || !kindOn(row.contentType)) throw new EditorError('feature_off');
    if (!userMay(userId, 'story.edit', storyItem(slug, row.section))) throw new EditorError('not_allowed');
    const patch = compute(row);
    out = { title: row.title, changed: !!patch };
    if (!patch) return;
    // Issue #178: a new primary section needs both; Featured only for those who may set it; other people's additional sections stay.
    const actor = loadActor(userId);
    // Issue #267: and so does a new conference or group, which must be one in use.
    const from = { section: row.section, group: row.groupKey ?? '' };
    const to = { section: patch.section ?? from.section, group: patch.groupKey ?? from.group };
    if (!groupAllowed(to.group, from.group)) throw new EditorError('bad_group');
    if (to.section !== from.section && !mayMoveStory(actor, from.section, to.section, storyCreator(slug), { from: from.group })) throw new EditorError('section_not_yours');
    if (to.group !== from.group && !mayMoveStory(actor, from.section, to.section, storyCreator(slug), { from: from.group, to: to.group })) throw new EditorError('group_not_yours');
    if (patch.featured !== undefined && patch.featured !== row.featured && (!can(actor, 'story.feature', storyItem(slug, row.section)) || !can(actor, 'story.feature', { ...storyItem(slug, to.section), group: to.group }))) throw new EditorError('not_allowed');
    if (patch.additionalSections) patch.additionalSections = mergeAdditional(actor, row.additionalSections ?? [], patch.additionalSections);
    const now = Date.now();
    // contentHash is cleared like every dashboard write; editedAt makes the one-time import leave the story alone.
    const next = { ...row, ...patch, contentHash: undefined, editedAt: now };
    // The closed draft's Featured follows only a real change, so a pending choice on it survives other people's edits.
    const featured = next.featured !== row.featured ? next.featured : undefined;
    writeStory(next, now);
    // The closed draft linked to this story keeps the same metadata, so unpublishing and publishing again cannot revert the edit.
    syncPublishedDraftFields(slug, row.draftId, { section: next.section, area: next.area ?? '', column: '', additionalSections: next.additionalSections ?? [], featured, date: next.date, announcement: 'announcement' in patch ? next.announcement ?? null : undefined, clearsType: patch.contentType === '', ...(to.group === from.group ? {} : { group: to.group }) });
  });
  const result = out as { title: string; changed: boolean } | null;
  if (result?.changed) invalidateStories();
  return result;
}

export interface LoadedStory {
  fields: DraftFields;
  photos: { url: string; alt: string; caption: string; focalX?: number; focalY?: number; zoom?: number; fit?: PhotoFit; fitFill?: PhotoFitFill }[];
}

/** A live story from the database as editor fields and photos. Null when there is no live story with that address. */
export function loadStory(slug: string): LoadedStory | null {
  if (!validSlug(slug)) throw new EditorError('slug_bad');
  const s = getStoryBySlug(slug);
  if (!s) return null;
  if (s.modulesUnreadable) throw new EditorError('modules_newer'); // the editor would show no modules and publishing would drop them
  // A section this version does not know is loaded as it is stored, so a person can move it; publishing still refuses it.
  const sources = [...(s.image ? [s.image] : []), ...s.photos];
  // Image modules can only show the story's own photos (writes refuse anything else); drop one that does not, never add a source.
  const storyBlocks = s.storyBlocks && mapStoryPhotos(unescapeStoryBlockPlainText(s.storyBlocks), (p) => p.url && sources.includes(p.url) ? p : null);
  const alts = [s.imageAlt ?? '', ...s.photoAlts];
  return {
    fields: {
      title: s.title, dek: s.dek ?? '', section: s.section, authorId: s.authorId, churchId: s.churchId, groupKey: s.groupKey, additionalSections: s.additionalSections, newsletterIssue: s.newsletterIssue ?? null, keyPoints: normalizeKeyPoints(s.keyPoints), area: s.area ?? '', column: s.column ?? '', author: s.author, authorTitle: s.authorTitle ?? '',
      church: s.church ?? '', date: s.date, photoCredit: s.photoCredit ?? '', announcement: s.announcement, contentType: s.contentType, liveDetails: s.liveDetails ?? null, document: s.document ?? null, episode: s.episode ?? null, photoLayout: photoLayoutOrDefault(s.photoLayout), storyDesign: s.storyDesign, dropCap: s.dropCap, featured: s.featured, body: s.body, storyBlocks,
    },
    photos: sources.map((url, i) => {
      const inline = storyBlockPhotos(storyBlocks ?? []).find((b) => b.url === url);
      // The title standing in for a missing description is not a description (issue #265); nor is anything else that
      // stands in where descriptions are required (issue #304).
      const none = s.photoRows.find((p) => p.position === i)?.alt === '' && (publishingRules().photoAlt || (i === 0 && alts[0].trim() === s.title.trim()));
      return { url, alt: none ? '' : alts[i] ?? inline?.alt ?? '', caption: s.photoRows.find((p) => p.position === i)?.caption ?? '', focalX: s.photoRows.find((p) => p.position === i)?.focalX ?? inline?.focalX ?? 50, focalY: s.photoRows.find((p) => p.position === i)?.focalY ?? inline?.focalY ?? 50, zoom: s.photoRows.find((p) => p.position === i)?.zoom ?? inline?.zoom ?? 1, fit: s.photoRows.find((p) => p.position === i)?.fit ?? inline?.fit ?? 'cover', fitFill: s.photoRows.find((p) => p.position === i)?.fitFill ?? inline?.fitFill ?? 'blur' };
    }),
  };
}

// ---- Studio ----

export interface StudioPublished {
  ref: string;
  slug: string;
  status: 'created' | 'updated';
}

/** Tests only: wait while this file exists, between preparing a publish and writing it, so that something can change. */
async function holdForTest(): Promise<void> {
  const hold = process.env.STORY_SYNC_TEST === '1' ? process.env.PUBLISH_TEST_HOLD_FILE : undefined;
  for (let i = 0; hold && i < 200 && fs.existsSync(hold); i++) await new Promise((r) => setTimeout(r, 50));
}

function photoIdentity(photo: StoryPhoto): string {
  if (photo.path) return `file:${photo.path}:${photo.sha256}`;
  try { return photo.url && new URL(photo.url).protocol === 'https:' ? `url:${new URL(photo.url).href}` : ''; }
  catch { return ''; }
}

/**
 * Publish the stories of one Studio request in ONE transaction, with the dashboard records. The photos' bytes are
 * written first; if the transaction fails they are deleted again and nothing else has changed.
 */
export async function publishStudioStories(prepared: PreparedStudioStory[]): Promise<{ stories: StudioPublished[]; ids: number[]; overwrote: number[] }> {
  const created: string[] = [];
  const planned: { p: PreparedStudioStory; stored: StoredPhotos; existed: boolean }[] = [];
  try {
    for (const p of prepared) {
      const existing = getStoryBySlug(p.slug, { includeUnpublished: true });
      const items: PhotoInput[] = p.photos.map((ph) => (ph.data ? { kind: 'file', bytes: ph.data.bytes, ext: ph.data.ext, alt: ph.alt } : { kind: 'keep', url: ph.url, alt: ph.alt }));
      const stored = await storePhotos(p.slug, items, existing);
      created.push(...stored.created);
      planned.push({ p, stored, existed: !!existing });
    }
    await holdForTest();
    const now = Date.now();
    let ids: number[] = [];
    let overwrote: number[] = [];
    let oldUploads: string[] = [];
    tx(() => {
      assertFilesExist(planned.flatMap(({ stored }) => stored.files));
      for (const { p } of planned) {
        // Say which story, and change nothing, before writeStory or the dashboard record would refuse without a name.
        const linked = getDraftBySlug(p.slug);
        const stored = getStoryBySlug(p.slug, { includeUnpublished: true });
        if (stored?.modulesUnreadable || (linked && !isEditable(linked) && linked.modulesUnreadable)) throw new PublishError(ERRORS.modules_newer, p.ref);
        // Issue #296: Studio never changes, or puts back on the site, an announcement or event whose type is off.
        if (!kindOn(stored?.announcement?.kind) || !kindOn(linked?.announcement?.kind) || !kindOn(stored?.contentType) || !kindOn(linked?.contentType)) throw new PublishError(ERRORS.feature_off, p.ref);
        // Issue #259: Studio's text takes the place of the modules, so it would leave a video or recording without its media.
        const missing = typeProblem(stored?.contentType ?? '', { blocks: [], photos: p.photos.length, live: stored?.liveDetails ?? null, document: stored?.document });
        if (missing) throw new PublishError(`${ERRORS[missing]} IMConnected Studio can’t send it, so change this item in the dashboard.`, p.ref);
        // Issue #304: the publishing rules, and nothing is written for any story when one is refused. Studio is one
        // token, not a person, so it can never show that a second one looked.
        if (publishingRules().secondPerson) throw new PublishError('A second person has to approve stories on this site, so IMConnected Studio can’t publish them directly. Publish from the dashboard, or ask an administrator to turn the rule off under Settings, Publishing.', p.ref);
        const [held] = contentProblems({ kind: (stored ?? linked)?.announcement?.kind, dek: p.dek, photoAlts: p.photos.map((ph) => ph.alt), blocks: [], body: p.body });
        if (held) throw new PublishError(ERRORS[held], p.ref);
      }
      for (const { p, stored } of planned) {
        // Resolve inheritance now, after all asynchronous file preparation, so an
        // older client cannot overwrite a more recent crop with a stale snapshot.
        const latest = getStoryBySlug(p.slug, { includeUnpublished: true });
        // Issue #187: Studio sends no category for a section where one is optional, so an editor's is kept.
        if (!p.area && !requiresArea(p.section) && latest?.section === p.section) p.area = latest.area;
        const used = new Set<number>();
        stored.rows.forEach((row, i) => {
          const identity = photoIdentity(row);
          const same = latest?.photoRows.filter((old) => !!identity && !used.has(old.position) && photoIdentity(old) === identity) ?? [];
          const previous = same.find((old) => old.position === i) ?? same[0];
          if (previous) used.add(previous.position);
          row.focalX = p.photos[i].focalX ?? previous?.focalX ?? 50;
          row.focalY = p.photos[i].focalY ?? previous?.focalY ?? 50;
          row.zoom = p.photos[i].zoom ?? previous?.zoom ?? 1;
          row.fit = p.photos[i].fit ?? previous?.fit ?? 'cover';
          row.fitFill = p.photos[i].fitFill ?? previous?.fitFill ?? 'blur';
          row.caption = p.photos[i].shownCaption ?? previous?.caption ?? '';
        });
        // Issue #271: a story put back on the site beside a live version in its language is refused by name, like the rest.
        const named = (err: unknown) => (err instanceof EditorError && err.code === 'translation_live' ? new PublishError(`“${p.title}” was not published. ${ERRORS.translation_live}`, p.ref) : err);
        try { writeStory({
          slug: p.slug, title: p.title, dek: p.dek || undefined, section: p.section, additionalSections: p.additionalSections, area: p.area, author: p.author, date: p.date,
          photoCredit: stored.sources.length && p.photoCredit ? p.photoCredit : undefined,
          ...photoFields(stored, [p.leadAlt, ...p.photos.slice(1).map((ph) => ph.alt)], p.title),
          photoLayout: p.photoLayout, featured: false, draft: false, body: p.body, status: 'live', source: 'studio', publishedAt: now, editedAt: now, photoRows: stored.rows,
        }, now); } catch (err) { throw named(err); }
      }
      const rec = recordStudioPublish(planned.map(({ p, stored }) => ({
        slug: p.slug, title: p.title, dek: p.dek, section: p.section, additionalSections: getStoryBySlug(p.slug, { includeUnpublished: true })?.additionalSections, area: p.area, author: p.author, date: p.date, photoCredit: p.photoCredit, photoLayout: p.photoLayout, body: p.body, announcement: getStoryBySlug(p.slug, { includeUnpublished: true })?.announcement ?? null, newsletterIssue: getStoryBySlug(p.slug, { includeUnpublished: true })?.newsletterIssue ?? null,
        photos: stored.sources.map((url, i) => ({ url, alt: p.photos[i].alt, caption: stored.rows[i].caption ?? '', focalX: stored.rows[i].focalX, focalY: stored.rows[i].focalY, zoom: stored.rows[i].zoom, fit: stored.rows[i].fit, fitFill: stored.rows[i].fitFill })),
      })));
      ids = rec.ids; overwrote = rec.overwrote; oldUploads = rec.oldUploads;
    });
    invalidateStories();
    removeUploadFiles(oldUploads);
    return { stories: planned.map(({ p, existed }) => ({ ref: p.ref, slug: p.slug, status: existed ? 'updated' as const : 'created' as const })), ids, overwrote };
  } catch (err) {
    removeFiles(created);
    throw err;
  }
}
