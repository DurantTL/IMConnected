import { CONTENT_TYPES, NOTICE_SQL, isContentType, readLiveDetails, readDocument, readEpisode, type DocumentFile, type Episode, type ContentTypeValue, type LiveDetails } from './content-types';
import { liveClash } from './translations';
import { groupFilter } from './groups';
import { featureOn, kindOn } from './features';
import { EditorError } from './messages';
import { dayStartMs, zoneDay } from './organization';
import type { StoryScope } from './permissions';
import { sectionMembershipSql } from './site';
import { sections, getSection, keepUnknownSections, parseAdditionalSections, readAdditionalSections, splitAdditionalSections, currentSectionKey, settleSections } from './sections';
import { parseAnnouncement, announcementJson, type Announcement } from './announcement';
import { refFromRow, type NewsletterRef } from './newsletter-issues';
// Stories and their photos in the database. Since epic #25 step 4 this is the source of truth: publishing, editing and
// unpublishing write here (src/lib/story-publish.ts) and nothing reads the build for content after the one-time
// adoption (src/lib/story-adopt.ts). Every function is synchronous like the rest of the db code and every query is
// parameterized. Public pages read the rows through public-stories.ts; every write below clears the page cache
// (invalidateStories) so the change shows on the next request.
import { assertOwnStoryImages, escapeStoryBlocks, readStoredStoryBlocks, normalizeStoryBlocks, type PhotoFit, type PhotoFitFill, type StoryBlock } from './story-blocks';
import { getDb } from './db';
import { invalidateStories } from './public-cache';
import { indexStory } from './search-index';
import { photoLayoutOrDefault, type PhotoLayout } from './photo-layouts';
import { storyDesignOrDefault, type StoryDesign } from './story-design';
import { normalizeKeyPoints } from './key-points';
import { tagIds } from './topic-rules';
import { resolveTopics } from './topics';

export type StoryStatus = 'live' | 'unpublished';
export type StorySource = 'git' | 'form' | 'studio' | 'editor' | 'agent';

export interface StoryPhoto {
  position: number;
  kind: 'lead' | 'gallery';
  /** Relative to DATA_DIR/media; served at /media/<path>. Null for a photo we do not hold. */
  path: string | null;
  /** The photo's own address when we do not hold the file (a remote https:// photo or an uncopied file). */
  url: string | null;
  alt: string;
  sha256: string | null;
  /** Size of the stored file; lets the sync skip re-hashing an unchanged photo. */
  bytes: number | null;
  focalX?: number;
  focalY?: number;
  zoom?: number;
  fit?: PhotoFit;
  fitFill?: PhotoFitFill;
  /** Visible caption (migration 029, up to 300 characters); plain text, '' when none. Undefined is treated as ''. */
  caption?: string;
}

/** The content schema's fields (src/content.config.ts) plus what the database adds. Optional fields are undefined when absent. */
export interface StoryInput {
  announcement?: Announcement | null;
  /** The content type (migration 073, issue #259). undefined keeps the stored one on a rewrite ('' on insert); '' is none. */
  contentType?: ContentTypeValue;
  /** A live stream's details. undefined keeps the stored ones; null clears. Any other known type has none. */
  liveDetails?: LiveDetails | null;
  /** A document item's PDF and a podcast item's numbers (migration 076, issue #310). undefined keeps; null clears. */
  document?: DocumentFile | null;
  episode?: Episode | null;
  slug: string;
  title: string;
  dek?: string;
  section: string;
  additionalSections?: string[];
  /** Newsletter issue (migration 028). undefined keeps the stored one on a rewrite (null on insert); null clears. Reads carry the issue's date and title. */
  newsletterIssue?: NewsletterRef | null;
  /** Key points (migration 033, issue #117): up to three plain-text lines. undefined keeps the stored list on a rewrite ([] on insert); [] clears. */
  keyPoints?: string[];
  /** Search and sharing details (issue #264). undefined keeps the stored value on a rewrite ('' on insert); '' clears. */
  searchTitle?: string;
  searchDescription?: string;
  /** Private to the team: never on a page or in a feed. */
  focusWords?: string;
  area?: string;
  column?: string;
  author: string;
  authorTitle?: string;
  /** The linked author profile (issue #184). undefined keeps the stored one on a rewrite (null on insert); 0 or null clears. */
  authorId?: number | null;
  church?: string;
  /** The linked church or school entry (issue #185), kept the same way as authorId. */
  churchId?: number | null;
  /** The conference or group (migration 077, issue #267). undefined keeps the stored one on a rewrite ('' on insert); '' is none. */
  groupKey?: string;
  /** Issue #271: '' = the site's main language; undefined keeps the stored one. */
  language?: string;
  translationSet?: string;
  /** Topic ids (migration 055, issue #190). undefined keeps the stored ones on a rewrite ([] on insert); [] clears. */
  topics?: number[];
  /** Story series and part number. undefined keeps both on a rewrite; 0 or null clears both. */
  seriesId?: number | null;
  seriesPart?: number | null;
  /** YYYY-MM-DD */
  date: string;
  image?: string;
  imageAlt?: string;
  photoCredit?: string;
  photos: string[];
  photoAlts: string[];
  /** How the photos are arranged on the story page (migration 016); 'one' is the original look. */
  photoLayout?: PhotoLayout;
  /** The page design and its drop cap (migration 047). undefined keeps the stored value (Studio, adoption and the import script never send one). */
  storyDesign?: StoryDesign;
  /** Issue #274: the published opening design (JSON, src/lib/opening.ts). undefined keeps the stored one, null takes it off. */
  opening?: string | null;
  dropCap?: boolean;
  featured: boolean;
  draft: boolean;
  body: string;
  storyBlocks?: StoryBlock[];
  /** The stored modules can't be read by this version: pages use `body`, and writeStory refuses to replace the row. */
  modulesUnreadable?: boolean;
  status: StoryStatus;
  source: StorySource;
  draftId?: number;
  publishedAt: number;
  publishedBy?: number;
  contentHash?: string;
  /** Set by dashboard/Studio changes; left alone when undefined. */
  editedAt?: number;
  photoRows: StoryPhoto[];
}

export interface Story extends StoryInput {
  id: number;
  updatedAt: number;
  /** The day, in the organization's time zone, of the latest publish with a public note (issue #191). Read only: writeStory never changes it. */
  publicUpdatedOn?: string;
}

type Row = Record<string, unknown>;

const opt = (v: unknown): string | undefined => (v === null || v === undefined ? undefined : String(v));
const optNum = (v: unknown): number | undefined => (v === null || v === undefined ? undefined : Number(v));

/** One log line per story and hour, the id only. */
const reported = new Map<number, number>();
function reportUnreadable(id: number, now = Date.now()): void {
  if (now - (reported.get(id) ?? 0) < 3_600_000) return;
  reported.set(id, now);
  console.warn(`[stories] story ${id}: modules can't be read by this version; showing its Markdown text`);
}

function fromRow(r: Row, photoRows: StoryPhoto[]): Story {
  const blocks = readStoredStoryBlocks(r.story_blocks);
  if (blocks === null) reportUnreadable(Number(r.id));
  return {
    id: Number(r.id),
    slug: String(r.slug),
    title: String(r.title),
    dek: opt(r.dek),
    section: String(r.section),
    additionalSections: readAdditionalSections(r.additional_sections, r.extra_sections, String(r.section)),
    newsletterIssue: refFromRow(r.newsletter_issue === null || r.newsletter_issue === undefined ? r : { ...r, ...(getDb().prepare('SELECT date AS issue_date, title AS issue_title FROM newsletter_issues WHERE number = ?').get(Number(r.newsletter_issue)) as Row | undefined) }),
    keyPoints: normalizeKeyPoints(r.key_points),
    ...(r.search_title ? { searchTitle: String(r.search_title) } : {}),
    ...(r.search_description ? { searchDescription: String(r.search_description) } : {}),
    ...(r.focus_words ? { focusWords: String(r.focus_words) } : {}),
    area: opt(r.area),
    column: undefined, // issue #136: column names are retired
    author: String(r.author),
    authorTitle: opt(r.author_title),
    authorId: optNum(r.author_id),
    churchId: optNum(r.church_id),
    groupKey: String(r.group_key ?? ''),
    language: String(r.language ?? ''),
    translationSet: String(r.translation_set ?? ''),
    topics: tagIds(r.topics),
    seriesId: optNum(r.series_id),
    seriesPart: optNum(r.series_part),
    church: opt(r.church),
    date: String(r.date),
    image: opt(r.image),
    imageAlt: opt(r.image_alt),
    photoCredit: opt(r.photo_credit),
    photos: JSON.parse(String(r.photos)) as string[],
    photoAlts: JSON.parse(String(r.photo_alts)) as string[],
    photoLayout: photoLayoutOrDefault(r.photo_layout),
    storyDesign: storyDesignOrDefault(r.story_design),
    opening: r.opening == null ? null : String(r.opening),
    dropCap: Number(r.drop_cap) === 1,
    featured: Number(r.featured) === 1,
    draft: Number(r.draft) === 1,
    body: String(r.body),
    storyBlocks: blocks === null ? undefined : escapeStoryBlocks(blocks),
    ...(blocks === null ? { modulesUnreadable: true } : {}),
    announcement: parseAnnouncement(r.announcement),
    // A type a later release added reads as "not said" (undefined), so a rewrite through this release keeps it.
    // An announcement beside a type is an earlier release's later choice, so it wins (TYPE_SQL says the same).
    ...(r.content_type === '' || r.content_type === undefined || parseAnnouncement(r.announcement) ? { contentType: '' as const } : isContentType(r.content_type) ? { contentType: r.content_type } : {}),
    ...(r.content_type === 'live' && !parseAnnouncement(r.announcement) ? { liveDetails: readLiveDetails(r.content_details) } : {}),
    ...(readDocument(r.document) ? { document: readDocument(r.document) } : {}),
    ...(readEpisode(r.episode) ? { episode: readEpisode(r.episode) } : {}),
    status: r.status as StoryStatus,
    source: r.source as StorySource,
    draftId: optNum(r.draft_id),
    publishedAt: Number(r.published_at),
    updatedAt: Number(r.updated_at),
    publishedBy: optNum(r.published_by),
    contentHash: opt(r.content_hash),
    editedAt: optNum(r.edited_at),
    ...(r.public_updated_on ? { publicUpdatedOn: String(r.public_updated_on) } : {}),
    photoRows,
  };
}

function photosOf(storyId: number): StoryPhoto[] {
  const rows = getDb().prepare('SELECT position, kind, path, url, alt, sha256, bytes, focal_x, focal_y, zoom, fit, fit_fill, caption FROM story_photos WHERE story_id = ? ORDER BY position').all(storyId) as Row[];
  return rows.map((p) => ({
    position: Number(p.position),
    kind: p.kind as 'lead' | 'gallery',
    path: opt(p.path) ?? null,
    url: opt(p.url) ?? null,
    alt: String(p.alt),
    sha256: opt(p.sha256) ?? null,
    bytes: optNum(p.bytes) ?? null,
    focalX: Number(p.focal_x ?? 50),
    focalY: Number(p.focal_y ?? 50),
    zoom: Number(p.zoom ?? 1),
    fit: p.fit === 'contain' ? 'contain' : 'cover',
    fitFill: p.fit_fill === 'paper' || p.fit_fill === 'navy' ? p.fit_fill : 'blur',
    caption: String(p.caption ?? ''),
  }));
}

/** One story by slug. Unpublished stories are only returned when asked for. */
export function getStoryBySlug(slug: string, opts: { includeUnpublished?: boolean } = {}): Story | undefined {
  const r = getDb().prepare('SELECT * FROM stories WHERE slug = ?').get(slug) as Row | undefined;
  if (!r || (r.status !== 'live' && !opts.includeUnpublished)) return undefined;
  return fromRow(r, photosOf(Number(r.id)));
}

export interface ListOptions {
  section?: string;
  area?: string;
  featured?: boolean;
  /** Default 'live'; 'all' includes unpublished stories. */
  status?: StoryStatus | 'all';
  /** 1-200, default 20. */
  limit?: number;
  offset?: number;
}

export const LIST_MAX = 200;

function filters(opts: ListOptions): { sql: string; args: (string | number)[] } {
  const where: string[] = [];
  const args: (string | number)[] = [];
  const status = opts.status ?? 'live';
  if (status !== 'all') { where.push('status = ?'); args.push(status); }
  if (opts.section) { where.push(opts.area ? 'section = ?' : sectionMembershipSql()); args.push(...(opts.area ? [opts.section] : [opts.section, opts.section])); }
  if (opts.area) { where.push('area = ?'); args.push(opts.area); }
  if (opts.featured !== undefined) { where.push('featured = ?'); args.push(opts.featured ? 1 : 0); }
  return { sql: where.length ? 'WHERE ' + where.join(' AND ') : '', args };
}

/** Stories, newest first (date, then published_at, then slug), with paging. */
export function listStories(opts: ListOptions = {}): Story[] {
  const { sql, args } = filters(opts);
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 20) || 20, 1), LIST_MAX);
  const offset = Math.max(Math.trunc(opts.offset ?? 0) || 0, 0);
  const rows = getDb().prepare(`SELECT * FROM stories ${sql} ORDER BY date DESC, published_at DESC, slug ASC LIMIT ? OFFSET ?`).all(...args, limit, offset) as Row[];
  return rows.map((r) => fromRow(r, photosOf(Number(r.id))));
}

export const listRecent = (limit = 20, offset = 0) => listStories({ limit, offset });
export const listBySection = (section: string, area?: string, limit = 20, offset = 0) => listStories({ section, area, limit, offset });
export const listFeatured = (limit = 20, offset = 0) => listStories({ featured: true, limit, offset });

/** How many stories match (same filters as listStories, ignoring paging). */
export function countStories(opts: Omit<ListOptions, 'limit' | 'offset'> = {}): number {
  const { sql, args } = filters(opts);
  const r = getDb().prepare(`SELECT COUNT(*) AS n FROM stories ${sql}`).get(...args) as { n: number };
  return Number(r.n);
}

const nul = (v: string | undefined) => v ?? null;

let appliedAt015: number | undefined;
/**
 * A person's edit is stamped no earlier than one millisecond after migration 015 was applied, whatever the host clock says:
 * if the clock steps backwards, a step-4 edit must still look newer than the upgrade (the adoption and the import script
 * compare edited_at with that moment).
 */
export function editStamp(now: number): number {
  if (appliedAt015 === undefined) {
    try {
      appliedAt015 = Number((getDb().prepare("SELECT applied_at FROM schema_migrations WHERE name = '015_stories_source_of_truth.sql'").get() as { applied_at: number } | undefined)?.applied_at ?? 0);
    } catch { appliedAt015 = 0; }
  }
  return Math.max(now, appliedAt015 + 1);
}

export type WriteOutcome = 'inserted' | 'updated' | 'unchanged';

/**
 * Write one story and its photo rows and index it for search. NO transaction of its own: the caller has one open
 * (BEGIN IMMEDIATE), so a publish can change several tables, or several stories, all or nothing. `mode: 'insert'`
 * fails with a UNIQUE error when the slug exists (a new story must never silently take another's address).
 */
export function writeStory(input: StoryInput, now: number, mode: 'upsert' | 'insert' = 'upsert'): { outcome: WriteOutcome; id: number } {
  const db = getDb();
  const s = settleSections(db, input); // never filed under a section retired while this write was being prepared
  // draft_id and published_by are plain columns (no foreign keys, see migration 011), so check them here.
  if (s.draftId !== undefined && !db.prepare('SELECT 1 FROM drafts WHERE id = ?').get(s.draftId)) throw new Error('writeStory: unknown draft');
  if (s.publishedBy !== undefined && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(s.publishedBy)) throw new Error('writeStory: unknown user');
  const cur = mode === 'insert' ? undefined : (db.prepare('SELECT id, content_hash, status, source, announcement, additional_sections, extra_sections, newsletter_issue, newsletter_position, key_points, story_blocks, story_design, drop_cap, author_id, church_id, topics, series_id, series_part, content_type, content_details, search_title, search_description, focus_words, group_key, language, translation_set, document, episode, opening FROM stories WHERE slug = ?').get(s.slug) as
    { opening: string | null; language: string; translation_set: string; group_key: string; search_title: string; search_description: string; focus_words: string; document: string | null; episode: string | null; content_type: string; content_details: string | null; topics: string; series_id: number | null; series_part: number | null; church_id: number | null; author_id: number | null; story_design: string; drop_cap: number; story_blocks: string | null; key_points: string; id: number; content_hash: string | null; status: string; source: string; announcement: string | null; additional_sections: string; newsletter_issue: number | null; newsletter_position: number | null } | undefined);
  // undefined keeps the stored issue (Studio, adoption and the import script never send one); null clears it.
  const issue = s.newsletterIssue === undefined ? (cur?.newsletter_issue == null ? null : { number: Number(cur.newsletter_issue), position: cur.newsletter_position == null ? null : Number(cur.newsletter_position) }) : s.newsletterIssue;
  if (issue && !db.prepare('SELECT 1 FROM newsletter_issues WHERE number = ?').get(issue.number)) throw new Error('writeStory: unknown newsletter issue');
  // undefined keeps the stored key points (Studio, bulk edit, adoption and the import script never send them); [] clears.
  const keyPoints = normalizeKeyPoints(s.keyPoints === undefined ? cur?.key_points : s.keyPoints);
  // What a client sent was checked where it came in; keys the row holds that this version does not know stay.
  const held = readAdditionalSections(cur?.additional_sections, cur?.extra_sections);
  const additionalSections = keepUnknownSections(parseAdditionalSections(s.additionalSections === undefined ? held : s.additionalSections, s.section), held, s.section);
  if (cur && s.contentHash && cur.content_hash === s.contentHash && cur.status === s.status && cur.source === s.source && JSON.stringify(readAdditionalSections(cur.additional_sections, cur.extra_sections, s.section)) === JSON.stringify(additionalSections) && (cur.newsletter_issue ?? null) === (issue?.number ?? null) && (cur.newsletter_position ?? null) === (issue?.position ?? null) && JSON.stringify(normalizeKeyPoints(cur.key_points)) === JSON.stringify(keyPoints) && (s.groupKey ?? cur.group_key) === cur.group_key && (s.language ?? cur.language) === cur.language && (s.translationSet ?? cur.translation_set) === cur.translation_set) return { outcome: 'unchanged', id: Number(cur.id) };
  // Every writer comes through here (publish, edit-live, bulk edit, Studio, adoption): modules this version can't read are never replaced.
  if (cur && readStoredStoryBlocks(cur.story_blocks) === null) throw new EditorError('modules_newer');
  // Module text follows the body contract (every "<" is &lt;), and an image module may only show this story's own photos.
  const blocks = escapeStoryBlocks(normalizeStoryBlocks(s.storyBlocks ?? []));
  assertOwnStoryImages(blocks, [...(s.image ? [s.image] : []), ...s.photos]);
  const cols = [s.title, nul(s.dek), s.section, nul(s.area), '', s.author, nul(s.authorTitle), nul(s.church), s.date, nul(s.image), nul(s.imageAlt), nul(s.photoCredit),
    JSON.stringify(s.photos), JSON.stringify(s.photoAlts), s.featured ? 1 : 0, s.draft ? 1 : 0, s.body, s.status, s.source, s.draftId ?? null,
    s.publishedAt, now, s.publishedBy ?? null, s.contentHash ?? null, photoLayoutOrDefault(s.photoLayout), JSON.stringify(blocks), s.announcement === undefined ? cur?.announcement ?? null : announcementJson(s.announcement), ...splitAdditionalSections(additionalSections), issue?.number ?? null, issue?.position ?? null, JSON.stringify(keyPoints)];
  // undefined keeps the stored design (Studio, bulk edit, adoption and the import script may not send it).
  const design = [s.storyDesign ?? cur?.story_design ?? 'standard', s.dropCap === undefined ? cur?.drop_cap ?? 0 : s.dropCap ? 1 : 0];
  // undefined keeps the stored profile link (Studio, bulk edit, adoption and the import script never send one).
  const authorId = s.authorId === undefined ? cur?.author_id ?? null : s.authorId || null;
  const churchId = s.churchId === undefined ? cur?.church_id ?? null : s.churchId || null;
  // Topics and series (issue #190) are kept the same way. Ids are resolved here, inside the caller's transaction, so a
  // publish that read its draft before a merge still writes the target.
  const topics = JSON.stringify(resolveTopics(s.topics === undefined ? cur?.topics : s.topics));
  const seriesId = s.seriesId === undefined ? cur?.series_id ?? null : s.seriesId || null;
  const seriesPart = !seriesId ? null : s.seriesId === undefined ? cur?.series_part ?? null : s.seriesPart ?? null;
  const editedAt = s.editedAt === undefined ? null : editStamp(s.editedAt);
  // Issue #274: kept when not said; only a publish from the dashboard says it.
  const opening = s.opening === undefined ? cur?.opening ?? null : s.opening;
  // Issue #271: kept when not said. At most one live version of a set in a language, checked inside the caller's transaction.
  const language = s.language ?? cur?.language ?? '';
  const translationSet = s.translationSet ?? cur?.translation_set ?? '';
  const setKey = translationSet || (cur ? `s:${cur.id}` : '');
  if (s.status === 'live' && !s.draft && liveClash(setKey, language, s.slug)) throw new EditorError('translation_live');
  // Issue #264: kept when not said (Studio, bulk edit, adoption and the import script never send them).
  const search = [s.searchTitle ?? cur?.search_title ?? '', s.searchDescription ?? cur?.search_description ?? '', s.focusWords ?? cur?.focus_words ?? ''];
  // Issue #259: kept when not said (Studio, adoption, the import script, a type this release does not know).
  const contentType = s.contentType === undefined ? cur?.content_type ?? '' : s.contentType;
  const contentDetails = s.contentType !== undefined && s.contentType !== 'live' ? null : s.liveDetails === undefined ? cur?.content_details ?? null : contentType === 'live' && s.liveDetails ? JSON.stringify(s.liveDetails) : null;
  const file = s.document === undefined ? cur?.document ?? null : s.document ? JSON.stringify(s.document) : null;
  const episode = s.episode === undefined ? cur?.episode ?? null : s.episode ? JSON.stringify(s.episode) : null;
  let id: number;
  if (cur) {
    id = Number(cur.id);
    db.prepare(`UPDATE stories SET title=?, dek=?, section=?, area=?, story_column=?, author=?, author_title=?, church=?, date=?, image=?, image_alt=?, photo_credit=?,
      photos=?, photo_alts=?, featured=?, draft=?, body=?, status=?, source=?, draft_id=?, published_at=?, updated_at=?, published_by=?, content_hash=?, photo_layout=?, story_blocks=?, announcement=?, additional_sections=?, extra_sections=?, newsletter_issue=?, newsletter_position=?, key_points=?, story_design=?, drop_cap=?, author_id=?, church_id=?, topics=?, series_id=?, series_part=?, content_type=?, content_details=?, search_title=?, search_description=?, focus_words=?, document=?, episode=?, group_key=?, language=?, translation_set=?, opening=?, edited_at=COALESCE(?, edited_at), first_live_at=COALESCE(first_live_at, ?), rev=rev+1 WHERE id = ?`).run(...cols, ...design, authorId, churchId, topics, seriesId, seriesPart, contentType, contentDetails, ...search, file, episode, s.groupKey ?? cur.group_key, language, translationSet, opening, editedAt, s.publishedAt, id);
    db.prepare('DELETE FROM story_photos WHERE story_id = ?').run(id);
  } else {
    const r = db.prepare(`INSERT INTO stories (title, dek, section, area, story_column, author, author_title, church, date, image, image_alt, photo_credit,
      photos, photo_alts, featured, draft, body, status, source, draft_id, published_at, updated_at, published_by, content_hash, photo_layout, story_blocks, announcement, additional_sections, extra_sections, newsletter_issue, newsletter_position, key_points, story_design, drop_cap, author_id, church_id, topics, series_id, series_part, content_type, content_details, search_title, search_description, focus_words, document, episode, group_key, language, translation_set, opening, edited_at, first_live_at, slug)
      VALUES (${Array(cols.length + 21).fill('?').join(',')})`).run(...cols, ...design, authorId, churchId, topics, seriesId, seriesPart, contentType, contentDetails, ...search, file, episode, s.groupKey ?? '', language, translationSet, opening, editedAt, s.publishedAt, s.slug);
    id = Number(r.lastInsertRowid);
  }
  const ins = db.prepare('INSERT INTO story_photos (story_id, position, kind, path, url, alt, sha256, bytes, focal_x, focal_y, zoom, fit, fit_fill, caption) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (const p of s.photoRows) ins.run(id, p.position, p.kind, p.path, p.url, p.alt, p.sha256, p.bytes, p.focalX ?? 50, p.focalY ?? 50, p.zoom ?? 1, p.fit ?? 'cover', p.fitFill ?? 'blur', (p.caption ?? '').slice(0, 300));
  indexStory(db, id, s, now); // search index row (migration 013), in the same transaction: findable as soon as it is saved
  return { outcome: cur ? 'updated' : 'inserted', id };
}

/**
 * Insert or update a story by slug, replacing its photo rows, in one transaction of its own (the adoption pass and
 * tests use this). When the row exists with the same contentHash, status and source, nothing is written ('unchanged').
 * Callers do all file reading and hashing first: the write lock is held only for these few statements.
 */
export function upsertStory(s: StoryInput, now = Date.now()): WriteOutcome {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const { outcome } = writeStory(s, now);
    db.exec('COMMIT');
    if (outcome !== 'unchanged') invalidateStories();
    return outcome;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  }
}

/**
 * Take a story off the site (the row and its photos stay). True when a live story was changed. `editedAt` marks it as
 * changed through the dashboard. No transaction of its own, so a caller can combine it with the draft's change; the
 * caller invalidates the cache after committing (use unpublishStoryNow outside a transaction).
 */
export function unpublishStory(slug: string, now = Date.now(), edited = false): boolean {
  const r = getDb().prepare("UPDATE stories SET status = 'unpublished', updated_at = ?, edited_at = CASE WHEN ? THEN MAX(?, COALESCE(edited_at, 0) + 1) ELSE edited_at END, rev = rev + 1 WHERE slug = ? AND status = 'live'").run(now, edited ? 1 : 0, editStamp(now), slug);
  return Number(r.changes) > 0;
}

/**
 * Set Featured on a story that is NOT on the site (issue #178): the decision of someone who may set it, made on the linked
 * draft, so that a later publish by someone who may not uses it. A live story is left alone (the change waits for a
 * publish). `rev` and `edited_at` move as for every person's change. No transaction of its own, and nothing public
 * changes, so there is no cache to clear. True when a row changed.
 */
export function setStoryFeatured(slug: string, featured: boolean, now = Date.now()): boolean {
  const r = getDb().prepare("UPDATE stories SET featured = ?, edited_at = MAX(?, COALESCE(edited_at, 0) + 1), rev = rev + 1 WHERE slug = ? AND status <> 'live' AND featured <> ?").run(featured ? 1 : 0, editStamp(now), slug, featured ? 1 : 0);
  return Number(r.changes) > 0;
}

/** Whether a story row exists, live or not. */
export function storyExists(slug: string): boolean {
  return !!getDb().prepare('SELECT 1 FROM stories WHERE slug = ?').get(slug);
}

/** Slugs of the stories of one source with a given status (the git sync uses this to find stories that left the build). */
export function slugsBySource(source: StorySource, status: StoryStatus): string[] {
  return (getDb().prepare('SELECT slug FROM stories WHERE source = ? AND status = ?').all(source, status) as { slug: string }[]).map((r) => r.slug);
}

/** What the sync needs to decide whether a story changed, without loading it. */
export function getStoryHash(slug: string): { hash: string | null; status: string; source: string } | undefined {
  const r = getDb().prepare('SELECT content_hash, status, source FROM stories WHERE slug = ?').get(slug) as { content_hash: string | null; status: string; source: string } | undefined;
  return r ? { hash: r.content_hash, status: r.status, source: r.source } : undefined;
}

// ---- Editor dashboard: the paged Published list (issue #140) ----
// Read-only. Every filter is whitelisted by parsePublishedFilter() and every value is a bound parameter; the search
// text is LIKE-escaped. The set is the live, non-draft stories (what the public site shows).

export const PUBLISHED_SORTS = ['published_desc', 'published_asc', 'edited_desc', 'date_desc', 'title', 'section', 'event'] as const;
export type PublishedSort = (typeof PUBLISHED_SORTS)[number];
export const PUBLISHED_PER_PAGE = [25, 50, 100] as const;
export const PUBLISHED_Q_MAX = 200;
const PUBLISHED_PAGE_MAX = 100_000;

export const PUBLISHED_KINDS = ['all', 'story', 'announcement', 'event', ...CONTENT_TYPES] as const;
export type PublishedKind = (typeof PUBLISHED_KINDS)[number];

export interface PublishedFilter {
  /** Content type: no announcement is a story (issue #164). */
  kind: PublishedKind;
  q: string;
  section: string;
  area: string;
  /** Issue #267: a conference or group key, `none`, or ''. */
  group: string;
  issue: number | 'none' | null;
  /** Story date year, "2026". */
  year: string;
  featured: boolean;
  openDraft: boolean;
  /** Edited (dashboard or Studio change) since the first day of the current month. */
  editedThisMonth: boolean;
  sort: PublishedSort;
  perPage: number;
  page: number;
}

export interface PublishedRow {
  slug: string;
  /** Its conference or group (issue #267), '' = none. */
  groupKey: string;
  kind: 'story' | 'announcement' | 'event';
  title: string;
  section: string;
  area?: string;
  church?: string;
  author: string;
  date: string;
  featured: boolean;
  issue: number | null;
  editedAt: number | null;
  publishedAt: number | null;
  publishedBy: string | null;
  openDraft: boolean;
  draftId: number | null;
  /** The announcement's event date (YYYY-MM-DD), or null when it has none (issue #168). */
  eventDate: string | null;
}

/** The current year and the instant (ms) the current month began, in the organization's time zone. */
export function chicagoMonthStart(now = Date.now()): { year: string; startMs: number } {
  const month = zoneDay(now).slice(0, 7);
  return { year: month.slice(0, 4), startMs: dayStartMs(`${month}-01`) };
}

/** Turn query-string parameters into a filter. Anything unknown or malformed falls back to its default. */
export function parsePublishedFilter(params: URLSearchParams): PublishedFilter {
  const one = (k: string) => params.get(k) ?? '';
  const sec = getSection(currentSectionKey(one('section').trim()));
  const area = sec?.areas?.some((a) => a.key === one('area')) ? one('area') : '';
  const issueRaw = one('issue');
  const sort = (PUBLISHED_SORTS as readonly string[]).includes(one('sort')) ? (one('sort') as PublishedSort) : 'published_desc';
  const perPage = (PUBLISHED_PER_PAGE as readonly number[]).includes(Number(one('perPage'))) ? Number(one('perPage')) : 25;
  const pageRaw = /^\d{1,6}$/.test(one('page')) ? Number(one('page')) : 1;
  const kindRaw = one('kind');
  return {
    kind: (PUBLISHED_KINDS as readonly string[]).includes(kindRaw) && kindOn(kindRaw) ? (kindRaw as PublishedKind) : 'all',
    // Control characters would be noise in a LIKE; the length is capped before it reaches SQL.
    q: one('q').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, PUBLISHED_Q_MAX),
    section: sec ? sec.key : '',
    area,
    group: groupFilter(one('group')),
    issue: !featureOn('newsletter') ? null : issueRaw === 'none' ? 'none' : /^\d{1,4}$/.test(issueRaw) && Number(issueRaw) > 0 ? Number(issueRaw) : null,
    year: /^\d{4}$/.test(one('year')) ? one('year') : '',
    featured: one('featured') === 'yes',
    openDraft: one('openDraft') === 'yes',
    editedThisMonth: one('edited') === 'month',
    sort,
    perPage,
    page: Math.min(Math.max(pageRaw, 1), PUBLISHED_PAGE_MAX),
  };
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => '\\' + c);
const PUB_LIVE = 'd.published_commit IS NOT NULL AND d.unpublished_at IS NULL';
export const PUB_AT = `COALESCE(CASE WHEN ${PUB_LIVE} THEN d.published_at END, s.published_at)`;
/** Who a Studio publish is credited to; the same name as STUDIO_NAME in drafts.ts. */
const STUDIO_PUBLISHER = 'IMConnected Studio';
const PUB_FROM = 'FROM stories s LEFT JOIN drafts d ON d.slug = s.slug LEFT JOIN users u ON u.id = d.published_by';
// "Edited" means changed after the story first went live. Publishing writes published_at and edited_at together (and republishing
// rewrites both), so neither marks the first publish; drafts.submitter_notified_at does (set once, at a draft's first publish, and
// kept by every later one; migration 034 backfilled it, 0 when unknown). Fall back to the story's own published_at.
const FIRST_LIVE = 'COALESCE(NULLIF(d.submitter_notified_at, 0), s.published_at)';
export const EDITED_GRACE_MS = 60_000;
const EDITED_COND = `s.edited_at IS NOT NULL AND s.edited_at > ${FIRST_LIVE} + ${EDITED_GRACE_MS}`;
/** The content type of a live story: no (or unreadable) announcement is a story. Bound values only ever compare against it. */
export const PUB_KIND_SQL = `CASE WHEN ${NOTICE_SQL('s.')} THEN json_extract(s.announcement,'$.kind') WHEN s.content_type IN (${CONTENT_TYPES.map((t) => `'${t}'`).join(', ')}) THEN s.content_type ELSE 'story' END`;
/** The announcement's event date as text, or NULL (no announcement, unreadable JSON, a missing, empty or non-text value). A constant expression. */
const EVENT_DATE_SQL = "NULLIF(CASE WHEN json_valid(s.announcement) THEN CASE WHEN json_type(s.announcement,'$.eventDate') = 'text' THEN json_extract(s.announcement,'$.eventDate') END END, '')";
const OPEN_DRAFT = "d.status IN ('new', 'in_review')";

const ORDER: Record<Exclude<PublishedSort, 'event'>, string> = {
  published_desc: `${PUB_AT} DESC, s.slug ASC`,
  published_asc: `${PUB_AT} ASC, s.slug ASC`,
  edited_desc: `CASE WHEN (${EDITED_COND}) THEN s.edited_at END IS NULL, CASE WHEN (${EDITED_COND}) THEN s.edited_at END DESC, s.slug ASC`,
  date_desc: 's.date DESC, s.slug ASC',
  title: 's.title COLLATE NOCASE ASC, s.slug ASC',
  section: "s.section COLLATE NOCASE ASC, COALESCE(s.area, '') COLLATE NOCASE ASC, s.slug ASC",
};

/**
 * ORDER BY text and its bound values. `event` (issue #168): upcoming first, soonest at the top, then past events newest
 * first, then those without a date. The text is constant; today (the organization's day, YYYY-MM-DD) is the only bound
 * value, passed three times.
 */
function orderFor(sort: PublishedSort, now: number): { sql: string; args: string[] } {
  if (sort !== 'event') return { sql: ORDER[sort], args: [] };
  const today = zoneDay(now);
  const ev = EVENT_DATE_SQL;
  return {
    sql: `CASE WHEN ${ev} IS NULL THEN 2 WHEN ${ev} >= ? THEN 0 ELSE 1 END, CASE WHEN ${ev} >= ? THEN ${ev} END ASC, CASE WHEN ${ev} < ? THEN ${ev} END DESC, ${ORDER.published_desc}`,
    args: [today, today, today],
  };
}

/**
 * The live stories a person's lists and counts cover (issue #178): everything, or the ones whose PRIMARY section is one of
 * a section editor's. Every value is bound. Anything else sees nothing.
 */
export function scopeCond(scope: StoryScope): { sql: string; args: (string | number)[] } {
  if (scope === 'all') return { sql: '', args: [] };
  if (scope === 'none') return { sql: '0', args: [] };
  const parts: string[] = [];
  const args: (string | number)[] = [];
  if (scope.sections.length) { parts.push(`s.section IN (${scope.sections.map(() => '?').join(', ')})`); args.push(...scope.sections); }
  if (scope.groups?.length) { parts.push(`s.group_key IN (${scope.groups.map(() => '?').join(', ')})`); args.push(...scope.groups); }
  // An "own" scope (issue #244): stories this person started in the dashboard.
  if (scope.own !== undefined) { parts.push("EXISTS (SELECT 1 FROM drafts od WHERE od.slug = s.slug AND od.source = 'editor' AND od.created_by = ?)"); args.push(scope.own); }
  return { sql: parts.length ? `(${parts.join(' OR ')})` : '0', args };
}
/** ' AND <scope>' or ''. */
const andScope = (cond: { sql: string }) => (cond.sql ? ` AND ${cond.sql}` : '');

/** The Published list's conditions; also the story side of the Content list (issue #251). */
export function publishedWhere(f: PublishedFilter, now: number, scope: StoryScope): { sql: string; args: (string | number)[] } {
  const where = ["s.status = 'live'", 's.draft = 0'];
  const args: (string | number)[] = [];
  const mine = scopeCond(scope);
  if (mine.sql) { where.push(mine.sql); args.push(...mine.args); }
  if (f.kind !== 'all') { where.push(`${PUB_KIND_SQL} = ?`); args.push(f.kind); }
  if (f.q) {
    const like = `%${escapeLike(f.q)}%`;
    where.push("(s.title LIKE ? ESCAPE '\\' OR s.slug LIKE ? ESCAPE '\\' OR COALESCE(s.church, '') LIKE ? ESCAPE '\\' OR s.author LIKE ? ESCAPE '\\' OR s.body LIKE ? ESCAPE '\\')");
    args.push(like, like, like, like, like);
  }
  if (f.section) {
    if (f.area) { where.push('s.section = ?', 's.area = ?'); args.push(f.section, f.area); }
    else { where.push(sectionMembershipSql('s.')); args.push(f.section, f.section); }
  }
  if (f.issue === 'none') where.push('s.newsletter_issue IS NULL');
  else if (f.issue !== null) { where.push('s.newsletter_issue = ?'); args.push(f.issue); }
  if (f.year) { where.push('substr(s.date, 1, 4) = ?'); args.push(f.year); }
  if (f.group) { where.push('s.group_key = ?'); args.push(f.group === 'none' ? '' : f.group); }
  if (f.featured) where.push('s.featured = 1');
  if (f.openDraft) where.push(OPEN_DRAFT);
  if (f.editedThisMonth) { where.push(`(${EDITED_COND}) AND s.edited_at >= ?`); args.push(chicagoMonthStart(now).startMs); }
  return { sql: 'WHERE ' + where.join(' AND '), args };
}

/** One page of the Published list and how many stories match all filters. The page is clamped to the last one. */
export function listStoriesPage(f: PublishedFilter, scope: StoryScope, now = Date.now()): { items: PublishedRow[]; total: number; page: number; pages: number } {
  const db = getDb();
  const { sql, args } = publishedWhere(f, now, scope);
  const order = orderFor(f.sort, now);
  const total = Number((db.prepare(`SELECT COUNT(*) AS n ${PUB_FROM} ${sql}`).get(...args) as { n: number }).n);
  const pages = Math.max(1, Math.ceil(total / f.perPage));
  const page = Math.min(f.page, pages);
  const rows = db.prepare(`SELECT s.slug, ${PUB_KIND_SQL} AS kind, s.title, s.section, s.area, s.church, s.author, s.date, s.featured, s.newsletter_issue AS issue, CASE WHEN (${EDITED_COND}) THEN s.edited_at END AS edited_at,
      ${PUB_AT} AS pub_at, CASE WHEN ${PUB_LIVE} THEN CASE WHEN d.published_via_studio = 1 THEN ? ELSE u.name END END AS pub_by, CASE WHEN ${OPEN_DRAFT} THEN 1 ELSE 0 END AS open_draft, d.id AS draft_id, s.group_key, ${EVENT_DATE_SQL} AS event_date
    ${PUB_FROM} ${sql} ORDER BY ${order.sql} LIMIT ? OFFSET ?`).all(STUDIO_PUBLISHER, ...args, ...order.args, f.perPage, (page - 1) * f.perPage) as Row[];
  return {
    total, page, pages,
    items: rows.map((r) => ({
      slug: String(r.slug), kind: ((PUBLISHED_KINDS as readonly unknown[]).includes(r.kind) ? r.kind : 'story') as PublishedRow['kind'], title: String(r.title), section: String(r.section), area: opt(r.area), church: opt(r.church), author: String(r.author), date: String(r.date),
      featured: Number(r.featured) === 1, issue: optNum(r.issue) ?? null, editedAt: optNum(r.edited_at) ?? null, publishedAt: optNum(r.pub_at) ?? null,
      publishedBy: opt(r.pub_by) ?? null, openDraft: Number(r.open_draft) === 1, draftId: optNum(r.draft_id) ?? null, eventDate: opt(r.event_date) ?? null, groupKey: String(r.group_key ?? ''),
    })),
  };
}

export interface PublishedCounts { all: number; featured: number; openDraft: number; editedThisMonth: number; thisYear: number; year: string }

/** The summary cards: one aggregate query over the live set (of one content type when `kind` is not 'all'). */
export function publishedCounts(scope: StoryScope, now = Date.now(), kind: PublishedKind = 'all'): PublishedCounts {
  const { year, startMs } = chicagoMonthStart(now);
  const mine = scopeCond(scope);
  const r = getDb().prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(s.featured = 1), 0) AS f, COALESCE(SUM(${OPEN_DRAFT}), 0) AS o,
      COALESCE(SUM((${EDITED_COND}) AND s.edited_at >= ?), 0) AS e, COALESCE(SUM(substr(s.date, 1, 4) = ?), 0) AS y ${PUB_FROM} WHERE s.status = 'live' AND s.draft = 0${andScope(mine)}${kind === 'all' ? '' : ` AND ${PUB_KIND_SQL} = ?`}`).get(startMs, year, ...mine.args, ...(kind === 'all' ? [] : [kind])) as Row;
  return { all: Number(r.n), featured: Number(r.f), openDraft: Number(r.o), editedThisMonth: Number(r.e), thisYear: Number(r.y), year };
}

/** Values for the filter menus: issues and years that at least one live story has. */
export function publishedFacets(scope: StoryScope): { issues: number[]; years: string[] } {
  const db = getDb();
  const mine = scopeCond(scope);
  const issues = (db.prepare(`SELECT DISTINCT s.newsletter_issue AS n FROM stories s WHERE s.status = 'live' AND s.draft = 0 AND s.newsletter_issue IS NOT NULL${andScope(mine)} ORDER BY n DESC`).all(...mine.args) as { n: number }[]).map((r) => Number(r.n));
  const years = (db.prepare(`SELECT DISTINCT substr(s.date, 1, 4) AS y FROM stories s WHERE s.status = 'live' AND s.draft = 0${andScope(mine)} ORDER BY y DESC`).all(...mine.args) as { y: string }[]).map((r) => String(r.y)).filter((y) => /^\d{4}$/.test(y));
  return { issues, years };
}

/** Live, non-draft items per content type: one grouped read-only query (the tabs and the Published cards). */
export function publishedKindCounts(scope: StoryScope): Record<PublishedKind, number> {
  const mine = scopeCond(scope);
  const rows = getDb().prepare(`SELECT ${PUB_KIND_SQL} AS kind, COUNT(*) AS n FROM stories s WHERE s.status = 'live' AND s.draft = 0${andScope(mine)} GROUP BY 1`).all(...mine.args) as { kind: string; n: number }[];
  const out = Object.fromEntries(PUBLISHED_KINDS.map((k) => [k, 0])) as Record<PublishedKind, number>;
  for (const r of rows) {
    const k = (PUBLISHED_KINDS as readonly string[]).includes(r.kind) && r.kind !== 'all' ? (r.kind as PublishedKind) : 'story';
    out[k] += Number(r.n);
    out.all += Number(r.n);
  }
  return out;
}

/**
 * Live items per section for one content type ('all' for every type), by membership: a story counts under its primary
 * section and under each additional section, once per section. Every section in site.ts is present, empty ones as 0.
 */
export function publishedSectionCounts(scope: StoryScope, kind: PublishedKind = 'all'): Record<string, number> {
  const mine = scopeCond(scope);
  const cond = `s.status = 'live' AND s.draft = 0${andScope(mine)}${kind === 'all' ? '' : ` AND ${PUB_KIND_SQL} = ?`}`;
  const one = [...mine.args, ...(kind === 'all' ? [] : [kind])];
  const args = [...one, ...one, ...one];
  const rows = getDb().prepare(`SELECT m.k AS k, COUNT(*) AS n FROM (
      SELECT s.id AS id, s.section AS k FROM stories s WHERE ${cond}
      UNION
      SELECT s.id AS id, je.value AS k FROM stories s, json_each(s.additional_sections) je WHERE ${cond}
      UNION
      SELECT s.id AS id, je.value AS k FROM stories s, json_each(s.extra_sections) je WHERE ${cond}
    ) m GROUP BY m.k`).all(...args) as { k: string; n: number }[];
  const out: Record<string, number> = Object.fromEntries(sections().map((x) => [x.key, 0]));
  for (const r of rows) if (Object.hasOwn(out, r.k)) out[r.k] = Number(r.n);
  return out;
}
