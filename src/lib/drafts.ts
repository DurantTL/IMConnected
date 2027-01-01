import { CONTENT_TYPES, NOTICE_SQL, isContentType, readContentType, readLiveDetails, readDocument, readEpisode, type DocumentFile, type Episode, settleType, type ContentType, type ContentTypeValue, type LiveDetails } from './content-types';
import { ownPhotoPath } from './admin-photo';
import { chooseOpening, writeDraftOpening } from './opening-store';
import { agentTranslation } from './agent-translation';
import { draftTranslation, dropMachine, effective, languageAllowed, carryCheck, markChecked, markMachine, storedCode, writeDraftLanguage, writeDraftSet } from './translations';
import { isLanguageCode } from './languages';
import { featureOn, hiddenKindSql, kindOn } from './features';
import { draftExtraSql, sectionMembershipSql } from './site';
import { usesAllowedAudio } from './audio-files';
import { documentStore } from './document-files';
import { usesAllowedVideo } from './video-files';
import { inPlaceWords, organization, zoneDay } from './organization';
import { DEFAULT_ORGANIZATION } from './organization-rules';
import { currentSectionKey, keepUnknownSections, normalizeAdditionalSections, parseAdditionalSections, readAdditionalSections, splitAdditionalSections, settleSections } from './sections';
import { editorialSnapshot, recordDraftRevision, readDraftRevision, sameContent } from './draft-revisions';
import { forgetAuthors } from './publishing';
import { restoreMediaMarkers } from './revision-media';
import { audit } from './auth/audit';
import { draftKindOff, loadActor, loadDraftItem, userMay, userMayDraft, storyCreator, storyGroup, storyItem } from './draft-access';
import { activeSql, statusSql } from './actor-sql';
import { viewingNow } from './view-context';
import { DRAFT_GROUP_SQL, MAX_FAILURES, NEEDS_OWNER_SQL, NOT_SCHEDULED_SQL, OPEN_SQL, chicagoDay } from './work-sql';
import { REVIEW_STATES, nextReviewState, readReviewState, writerMayEdit, type ReviewState } from './review-state';
import { can, contactScope, publishReach, mayMoveDraft, mergeAdditional, type Actor, type DraftItem, type DraftScope, type StoryScope } from './permissions';
import { parseAnnouncement, announcementJson, mergeAnnouncement, type Announcement } from './announcement';
import { storyBlockPhotos, mapStoryPhotos } from './story-blocks';
import { setStoryFeatured } from './story-store';
import { authorNames, getAuthor, mayChoose } from './authors';
import { sameByline } from './byline';
import { churchNames, getChurch, listChurches, mayChooseChurch } from './churches';
import { LIMITS } from './limits';
import { issueExists, normalizeRef, refFromRow, resolveIssueInput, type NewsletterRef } from './newsletter-issues';
// Story drafts: the rows in `drafts` / `draft_photos` and the uploaded photo files under DATA_DIR/uploads/.
// Submitter contact fields live here for signed-in editors to read. They are never logged or committed.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { mustClean } from './photo-clean.mjs';
import { AgentError, assertLiveType, mergeAgentLive, AgentConflict, assertPhotoMarkers, checkSuggestionFuture, refusalDetails, refusalReason, type RefusalReason, refuseWhatIsOff } from './agent';
import { getDb } from './db';
import { dataDir } from './db/db-core.mjs';
import { defaultArea, getSection, isValidArea } from './sections';
import { validDate } from './storyfile';
import { keyPointsJson, normalizeKeyPoints } from './key-points';
import { ERRORS, EditorError, type ErrorCode } from './messages';
import { checkStoryBlockLength, readStoredStoryBlocks, normalizeStoryBlocks, storyBlocksToMarkdown, OWN_PHOTO_ERROR, type PhotoCrop, type PhotoFit, type PhotoFitFill, type StoryBlock } from './story-blocks';
import { DEFAULT_STORY_DESIGN, isStoryDesign, storyDesignOrDefault, type StoryDesign } from './story-design';
import { DEFAULT_PHOTO_LAYOUT, isPhotoLayout, photoLayoutOrDefault, type PhotoLayout } from './photo-layouts';
import { groupAllowed, groupFilter, groupsOn, groupWord } from './groups';
import { getTag, mayChooseTag, resolveTopics, nextPart, partTaken, type TagKind } from './topics';
import { TOPICS_MAX, tagIds } from './topic-rules';

export type DraftStatus = 'new' | 'in_review' | 'published' | 'rejected';
export type DraftSource = 'form' | 'studio' | 'editor' | 'agent';
export const STATUSES: DraftStatus[] = ['new', 'in_review', 'published', 'rejected'];
export const STATUS_LABEL: Record<DraftStatus, string> = { new: 'New', in_review: 'Opened', published: 'Published', rejected: 'Rejected' };
export const SOURCE_LABEL: Record<DraftSource, string> = { form: 'Submit form', studio: 'Studio', editor: 'Editor', agent: 'AI agent' };

/** Rejected drafts keep their photos this long. */
export const REJECTED_PHOTO_DAYS = 30;
/** Largest text the save endpoint accepts per field (publishing enforces the real limits in LIMITS). */
export const FIELD_MAX = { title: 300, dek: 600, short: 200, body: 100_000 };

export interface DraftFields {
  /** Issue #271: '' = the site's main language, else a code; undefined = not said (the story's). */
  language?: string;
  /** The version set (translations.ts); undefined = not said. */
  translationSet?: string;
  /** A person's tick "translated by a machine"; only raised here, lowered by someone who may check translations. */
  machineTranslated?: boolean;
  announcement?: Announcement | null;
  /** The content type (issue #259, src/lib/content-types.ts). undefined = not sent (a save keeps the stored one); '' = none. */
  contentType?: ContentTypeValue;
  /** A live stream's start, end and watch link. undefined = not sent; null = none. */
  liveDetails?: LiveDetails | null;
  /** A document item's PDF and a podcast item's numbers (issue #310). undefined keeps what is stored. */
  document?: DocumentFile | null;
  episode?: Episode | null;
  title: string;
  dek: string;
  section: string;
  additionalSections?: string[];
  /** The newsletter issue this story first appeared in (issue #98). undefined = not sent (a save keeps the stored one); null = none. */
  newsletterIssue?: NewsletterRef | null;
  /** Up to three plain-text key points (issue #117). undefined = not sent (a save keeps the stored list); [] = none. */
  keyPoints?: string[];
  /** Search and sharing (issue #264). undefined = no choice (kept on a save; a publish keeps the story's); '' = use the headline and summary. */
  searchTitle?: string;
  searchDescription?: string;
  /** Private to the team. */
  focusWords?: string;
  area: string;
  column: string;
  author: string;
  authorTitle: string;
  /** The linked author profile (issue #184). undefined = no choice (kept on a save; a publish keeps the story's); 0 = "No profile". */
  authorId?: number;
  church: string;
  /** The linked church or school entry (issue #185), with the same meaning as authorId. */
  churchId?: number;
  /** The conference or group (issue #267), '' = none. Undefined: no choice, so the story's stands and a save keeps it. */
  groupKey?: string;
  /** Topic ids (issue #190). undefined = no choice (kept on a save; a publish keeps the story's); [] = none. */
  topics?: number[];
  /** Story series (0 = none) and part number, with the same meaning. In a save, a null part means "not typed". */
  seriesId?: number;
  seriesPart?: number | null;
  date: string;
  photoCredit: string;
  /** How the story page arranges the photos (src/lib/photo-layouts.ts). */
  photoLayout: PhotoLayout;
  /** The story page design (issue #193, src/lib/story-design.ts). undefined = not sent (a save keeps the stored one). */
  storyDesign?: StoryDesign;
  /** Issue #274: the design that opens the story; 0 = none, undefined = keep. */
  openingDesign?: number;
  /** The Feature design's optional drop cap. undefined = not sent. */
  dropCap?: boolean;
  featured: boolean;
  body: string;
  storyBlocks?: StoryBlock[];
  /** Read-only field of a stored draft: its modules come from a newer version. Every write of its content is refused. */
  modulesUnreadable?: boolean;
}

export interface Draft extends DraftFields {
  id: number;
  status: DraftStatus;
  source: DraftSource;
  slug: string | null;
  publishedCommit: string | null;
  submitterName: string | null;
  submitterEmail: string | null;
  submitterPhone: string | null;
  submitterChurch: string | null;
  emailVerified: boolean;
  /** Source `agent` only: the original post's URL (http or https) and the agent's note to the editors. */
  sourceUrl: string | null;
  agentNote: string | null;
  rejectNote: string | null;
  rejectedAt: number | null;
  createdAt: number;
  updatedAt: number;
  updatedByName: string | null;
  publishedAt: number | null;
  publishedByName: string | null;
  /** Studio published over this story while this draft had unpublished edits (ms), else null. */
  studioOverwroteAt: number | null;
  /** When an editor unpublished the story (the draft keeps its slug; cleared by a publish) */
  unpublishedAt: number | null;
  /** True when this draft's story is live on the site (published and not unpublished since). */
  live: boolean;
  /** Scheduled publishing (issue #124): when the server will publish it (ms), who scheduled it, and the last failed attempt. null = not scheduled. */
  publishAt: number | null;
  publishAtBy: number | null;
  publishAtByName: string | null;
  publishFailCount: number;
  publishError: string | null;
  /** The AI agent's suggested time (ms). Advice only; a person schedules. */
  suggestedPublishAt: number | null;
  /** The review step (issue #179) and the request-changes note (plain text, escaped on output). */
  reviewState: ReviewState;
  reviewNote: string | null;
  reviewNoteByName: string | null;
  reviewNoteAt: number | null;
}

export interface DraftPhoto {
  id: number;
  draftId: number;
  path: string | null;
  url: string | null;
  ext: string | null;
  alt: string;
  caption: string;
  position: number;
  focalX: number;
  focalY: number;
  zoom: number;
  fit: PhotoFit;
  fitFill: PhotoFitFill;
}

export interface DraftListItem {
  id: number;
  status: DraftStatus;
  source: DraftSource;
  kind: ContentKind;
  title: string;
  section: string;
  /** Its conference or group (issue #267), '' = none. */
  groupKey: string;
  additionalSections?: string[];
  slug: string | null;
  church: string;
  author: string;
  emailVerified: boolean;
  photoCount: number;
  /** The story date (YYYY-MM-DD) and newsletter issue number, if any. */
  date: string;
  newsletterIssue: number | null;
  createdAt: number;
  updatedAt: number;
  /** Scheduled publishing (issue #124): when it will go live (ms) and the last failed attempt's code, else null. */
  publishAt: number | null;
  publishError: string | null;
  /** True when a schedule gave up after MAX_FAILURES: nothing will publish it until someone reschedules. */
  scheduleStopped: boolean;
  reviewState: ReviewState;
  /** Issue #180. The name is for people who may assign this draft only; the page decides what to show. */
  assigneeId: number | null;
  assigneeName: string | null;
  dueDate: string | null;
  needsOwner: boolean;
}

type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === 'string' ? v : '');
const sn = (v: unknown) => (typeof v === 'string' ? v : null);
const n = (v: unknown) => (typeof v === 'number' ? v : Number(v ?? 0));

/** Shown as the publisher of a story that Studio published. */
export const STUDIO_NAME = 'IMConnected Studio';

const DRAFT_SELECT = `SELECT d.*, u.name AS updated_by_name, p.name AS published_by_name, ni.date AS issue_date, ni.title AS issue_title, sb.name AS publish_at_by_name, rn.name AS review_note_by_name
  FROM drafts d LEFT JOIN users u ON u.id = d.updated_by LEFT JOIN users p ON p.id = d.published_by LEFT JOIN users sb ON sb.id = d.publish_at_by LEFT JOIN users rn ON rn.id = d.review_note_by LEFT JOIN newsletter_issues ni ON ni.number = d.newsletter_issue`;

/** The added sections of a draft row: NULL means an older release made it, and the linked story's own list stands. */
function extraOf(r: Row): unknown {
  if (r.extra_sections !== null && r.extra_sections !== undefined) return r.extra_sections;
  if (!r.slug) return '[]';
  return (getDb().prepare('SELECT extra_sections FROM stories WHERE slug = ?').get(String(r.slug)) as { extra_sections: string } | undefined)?.extra_sections ?? '[]';
}

function toDraft(r: Row): Draft {
  const blocks = readStoredStoryBlocks(r.story_blocks);
  return {
    id: n(r.id),
    status: r.status as DraftStatus,
    source: r.source as DraftSource,
    title: s(r.title),
    dek: s(r.dek),
    section: s(r.section),
    additionalSections: readAdditionalSections(r.additional_sections, extraOf(r), s(r.section)),
    newsletterIssue: refFromRow(r),
    keyPoints: normalizeKeyPoints(r.key_points),
    searchTitle: sn(r.search_title) ?? undefined,
    searchDescription: sn(r.search_description) ?? undefined,
    focusWords: sn(r.focus_words) ?? undefined,
    area: s(r.area),
    column: '', // issue #136: column names are retired (migration 036 cleared them)
    author: s(r.author),
    authorTitle: s(r.author_title),
    authorId: r.author_id == null ? undefined : n(r.author_id),
    churchId: r.church_id == null ? undefined : n(r.church_id),
    groupKey: r.group_key == null ? undefined : s(r.group_key),
    language: r.language == null ? undefined : s(r.language),
    translationSet: r.translation_set == null ? undefined : s(r.translation_set),
    church: s(r.church),
    topics: r.topics == null ? undefined : tagIds(r.topics),
    seriesId: r.series_id == null ? undefined : n(r.series_id),
    seriesPart: r.series_id == null ? undefined : r.series_part == null ? null : n(r.series_part),
    date: s(r.date),
    photoCredit: s(r.photo_credit),
    photoLayout: photoLayoutOrDefault(r.photo_layout),
    storyDesign: storyDesignOrDefault(r.story_design),
    dropCap: n(r.drop_cap) === 1,
    featured: n(r.featured) === 1,
    body: s(r.body),
    storyBlocks: blocks ?? undefined,
    ...(blocks === null ? { modulesUnreadable: true } : {}),
    announcement: parseAnnouncement(r.announcement),
    // Unknown (a later release's type) is "not said", so a save or publish through this release keeps it.
    // An announcement beside a type was put there by an earlier release, so it is the later choice (TYPE_SQL says the same).
    contentType: parseAnnouncement(r.announcement) ? '' : r.content_type === '' || r.content_type === undefined || isContentType(r.content_type) ? readContentType(r.content_type) : undefined,
    liveDetails: r.content_type === 'live' && !parseAnnouncement(r.announcement) ? readLiveDetails(r.content_details) : null,
    // A column no release has written is "not said": publishing then keeps what the story has.
    ...(r.document == null ? {} : { document: readDocument(r.document) }),
    ...(r.episode == null ? {} : { episode: readEpisode(r.episode) }),
    slug: sn(r.slug),
    publishedCommit: sn(r.published_commit),
    submitterName: sn(r.submitter_name),
    submitterEmail: sn(r.submitter_email),
    submitterPhone: sn(r.submitter_phone),
    submitterChurch: sn(r.submitter_church),
    emailVerified: n(r.email_verified) === 1,
    sourceUrl: sn(r.source_url),
    agentNote: sn(r.agent_note),
    rejectNote: sn(r.reject_note),
    rejectedAt: r.rejected_at == null ? null : n(r.rejected_at),
    createdAt: n(r.created_at),
    updatedAt: n(r.updated_at),
    updatedByName: sn(r.updated_by_name),
    publishedAt: r.published_at == null ? null : n(r.published_at),
    // A Studio publish has no editor (published_by is NULL) and sets published_via_studio.
    publishedByName: n(r.published_via_studio) === 1 ? STUDIO_NAME : sn(r.published_by_name),
    studioOverwroteAt: r.studio_overwrote_at == null ? null : n(r.studio_overwrote_at),
    unpublishedAt: r.unpublished_at == null ? null : n(r.unpublished_at),
    live: r.published_commit != null && r.slug != null && r.unpublished_at == null,
    publishAt: r.publish_at == null ? null : n(r.publish_at),
    publishAtBy: r.publish_at_by == null ? null : n(r.publish_at_by),
    publishAtByName: sn(r.publish_at_by_name),
    publishFailCount: n(r.publish_fail_count),
    publishError: sn(r.publish_error),
    suggestedPublishAt: r.suggested_publish_at == null ? null : n(r.suggested_publish_at),
    reviewState: readReviewState(r.review_state, r.review_version, r.updated_at),
    reviewNote: sn(r.review_note),
    reviewNoteByName: sn(r.review_note_by_name),
    reviewNoteAt: r.review_note_at == null ? null : n(r.review_note_at),
  };
}

function toPhoto(r: Row): DraftPhoto {
  return { id: n(r.id), draftId: n(r.draft_id), path: sn(r.path), url: sn(r.url), ext: sn(r.ext), alt: s(r.alt), caption: s(r.caption), position: n(r.position), focalX: Number(r.focal_x ?? 50), focalY: Number(r.focal_y ?? 50), zoom: Number(r.zoom ?? 1), fit: r.fit === 'contain' ? 'contain' : 'cover', fitFill: r.fit_fill === 'paper' || r.fit_fill === 'navy' ? r.fit_fill : 'blur' };
}

/** Run `fn` inside one write transaction (BEGIN IMMEDIATE ... COMMIT; rolled back if it throws). */
export function tx<T>(fn: () => T): T {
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

/** The date a new draft starts with: the UTC day, as it always was, unless the organization chose a time zone (issue #255). */
export const todayUtc = () => (organization().timeZone === DEFAULT_ORGANIZATION.timeZone ? new Date().toISOString().slice(0, 10) : zoneDay());

export function emptyFields(over: Partial<DraftFields> = {}): DraftFields {
  return { title: '', dek: '', section: 'news', area: defaultArea('news'), column: '', author: '', authorTitle: '', church: '', date: todayUtc(), photoCredit: '', photoLayout: DEFAULT_PHOTO_LAYOUT, storyDesign: DEFAULT_STORY_DESIGN, dropCap: false, featured: false, body: '', announcement: null, ...over };
}

export interface NewDraft {
  source: DraftSource;
  userId?: number | null;
  status?: DraftStatus;
  fields?: Partial<DraftFields>;
  slug?: string | null;
  submitter?: { name?: string; email?: string; phone?: string; church?: string };
  emailVerified?: boolean;
  /** Source `agent` only. */
  sourceUrl?: string | null;
  agentNote?: string | null;
}

/** Create a draft (also the entry point for the submit form and Studio in the next issue). */
export function createDraft(opts: NewDraft): number {
  const made = settleType(emptyFields(opts.fields));
  const f = { ...made, ...settleSections(getDb(), { section: made.section, area: made.area, additionalSections: made.additionalSections }) };
  f.area ??= '';
  const bulletin = announcementJson(f.announcement);
  const blocks = f.storyBlocks === undefined ? undefined : normalizeStoryBlocks(f.storyBlocks);
  const now = Date.now();
  const status = opts.status ?? (opts.source === 'editor' ? 'in_review' : 'new');
  const sub = opts.submitter ?? {};
  const r = getDb()
    .prepare(
      `INSERT INTO drafts (status, source, title, dek, section, area, story_column, author, author_title, church, date, photo_credit, photo_layout, featured, body,
         slug, submitter_name, submitter_email, submitter_phone, submitter_church, email_verified, created_at, created_by, updated_at, updated_by, source_url, agent_note, review_state)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      status, opts.source, f.title, f.dek, f.section, f.area, '', f.author, f.authorTitle, f.church, f.date, f.photoCredit, f.photoLayout, f.featured ? 1 : 0, f.body,
      opts.slug ?? null, sub.name ?? null, sub.email ?? null, sub.phone ?? null, sub.church ?? null, opts.emailVerified ? 1 : 0,
      now, opts.userId ?? null, now, opts.userId ?? null, opts.sourceUrl ?? null, opts.agentNote ?? null,
      // Issue #179: a dashboard draft is its writer's to work on; a form or agent submission waits for review; a published
      // record (Studio) is closed.
      opts.source === 'editor' || status === 'published' ? 'draft' : 'submitted',
    );
  const id = Number(r.lastInsertRowid);
  getDb().prepare('UPDATE drafts SET announcement = ?, additional_sections = ?, extra_sections = ? WHERE id = ?').run(bulletin, ...splitAdditionalSections(parseAdditionalSections(f.additionalSections, f.section)), id);
  writeDraftDesign(id, f.storyDesign, f.dropCap);
  writeDraftType(id, f.contentType, f.liveDetails);
  writeDraftExtras(id, f.document, f.episode);
  if (f.authorId !== undefined) writeDraftAuthor(id, f.authorId);
  if (f.churchId !== undefined) writeDraftChurch(id, f.churchId);
  if (f.groupKey !== undefined) writeDraftGroup(id, f.groupKey);
  if (f.language !== undefined) writeDraftLanguage(id, f.language);
  if (f.translationSet !== undefined) writeDraftSet(id, f.translationSet);
  if (f.machineTranslated) markMachine(id);
  if (f.newsletterIssue) writeDraftIssue(id, f.newsletterIssue);
  if (f.keyPoints !== undefined) getDb().prepare('UPDATE drafts SET key_points = ? WHERE id = ?').run(keyPointsJson(f.keyPoints), id);
  if (blocks !== undefined) getDb().prepare('UPDATE drafts SET story_blocks = ?, body = ? WHERE id = ?').run(JSON.stringify(blocks), blocks.length ? storyBlocksToMarkdown(blocks) : f.body, id);
  writeDraftSearch(id, f);
  return id;
}

/** Sets a draft's content type and a live stream's details; an undefined value keeps the stored one. */
export function writeDraftType(id: number, type: ContentTypeValue | undefined, live: LiveDetails | null | undefined): void {
  if (type !== undefined) getDb().prepare("UPDATE drafts SET content_type = ? WHERE id = ?").run(type, id);
  // Details belong to a live stream only: any other type has none, and '' leaves an unknown later type's alone.
  if (type !== undefined && type !== 'live' && type !== '') getDb().prepare('UPDATE drafts SET content_details = NULL WHERE id = ?').run(id);
  if (live !== undefined) getDb().prepare("UPDATE drafts SET content_details = ? WHERE id = ? AND (content_type = 'live' OR ? IS NULL)").run(live ? JSON.stringify(live) : null, id, live ? 1 : null);
}

/** Sets a draft's document and episode numbers (issue #310); undefined keeps the stored ones. */
function writeDraftExtras(id: number, document: DocumentFile | null | undefined, episode: Episode | null | undefined): void {
  if (document !== undefined) getDb().prepare('UPDATE drafts SET document = ? WHERE id = ?').run(document ? JSON.stringify(document) : null, id);
  // '{}' is "none chosen", which publishing applies; NULL is "not said", which it doesn't.
  if (episode !== undefined) getDb().prepare('UPDATE drafts SET episode = ? WHERE id = ?').run(JSON.stringify(episode ?? {}), id);
}

/** A type a later release added can't be said here, so the draft of such a story gets the stored values as they are. */
function copyStoryType(id: number): void {
  getDb().prepare('UPDATE drafts SET (content_type, content_details) = (SELECT s.content_type, s.content_details FROM stories s WHERE s.slug = drafts.slug) WHERE id = ? AND EXISTS (SELECT 1 FROM stories s WHERE s.slug = drafts.slug)').run(id);
}

/** Sets a draft's search and sharing details; an undefined value keeps the stored one (NULL reads as the story's). */
export function writeDraftSearch(id: number, f: Pick<DraftFields, 'searchTitle' | 'searchDescription' | 'focusWords'>): void {
  getDb().prepare('UPDATE drafts SET search_title = COALESCE(?, search_title), search_description = COALESCE(?, search_description), focus_words = COALESCE(?, focus_words) WHERE id = ?')
    .run(f.searchTitle ?? null, f.searchDescription ?? null, f.focusWords ?? null, id);
}

/** The details in effect: the draft's own, else its story's. */
export function draftSearch(id: number): { searchTitle: string; searchDescription: string; focusWords: string } {
  const r = getDb().prepare('SELECT COALESCE(d.search_title, s.search_title) AS t, COALESCE(d.search_description, s.search_description) AS x, COALESCE(d.focus_words, s.focus_words) AS f FROM drafts d LEFT JOIN stories s ON s.slug = d.slug WHERE d.id = ?').get(id) as Row | undefined;
  return { searchTitle: s(r?.t), searchDescription: s(r?.x), focusWords: s(r?.f) };
}

/** Sets a draft's page design; an undefined value keeps the stored one. */
function writeDraftDesign(id: number, design: StoryDesign | undefined, dropCap: boolean | undefined): void {
  getDb().prepare('UPDATE drafts SET story_design = COALESCE(?, story_design), drop_cap = COALESCE(?, drop_cap) WHERE id = ?').run(design ?? null, dropCap === undefined ? null : dropCap ? 1 : 0, id);
}

/** Sets a draft's author profile choice: null = no choice, 0 = "No profile". */
export function writeDraftAuthor(id: number, authorId: number | null): void {
  getDb().prepare('UPDATE drafts SET author_id = ? WHERE id = ?').run(authorId, id);
}

/** The same for its church or school page. */
export function writeDraftChurch(id: number, churchId: number | null): void {
  getDb().prepare('UPDATE drafts SET church_id = ? WHERE id = ?').run(churchId, id);
}

/** And its conference or group (issue #267): '' = none. */
export function writeDraftGroup(id: number, group: string | null): void {
  getDb().prepare('UPDATE drafts SET group_key = ? WHERE id = ?').run(group, id);
}

/** The group a draft is in now: its own choice, else its story's. '' = none. */
export function draftGroup(id: number): string {
  const r = getDb().prepare(`SELECT ${DRAFT_GROUP_SQL} AS g FROM drafts d WHERE d.id = ?`).get(id) as { g: string } | undefined;
  return r?.g ?? '';
}

/** Sets a draft's topic choice: null = no choice. */
export function writeDraftTopics(id: number, topics: number[] | null): void {
  getDb().prepare('UPDATE drafts SET topics = ? WHERE id = ?').run(topics === null ? null : JSON.stringify(tagIds(topics)), id);
}

/** The same for its series: null = no choice, 0 = none. */
export function writeDraftSeries(id: number, seriesId: number | null, part: number | null): void {
  getDb().prepare('UPDATE drafts SET series_id = ?, series_part = ? WHERE id = ?').run(seriesId, seriesId ? part : null, id);
}

/** Sets (or, with null, clears) a draft's newsletter issue and position. The issue row must already exist. */
export function writeDraftIssue(id: number, ref: NewsletterRef | null): void {
  getDb().prepare('UPDATE drafts SET newsletter_issue = ?, newsletter_position = ? WHERE id = ?').run(ref?.number ?? null, ref ? ref.position ?? null : null, id);
}

export function getDraft(id: number): Draft | null {
  const r = getDb().prepare(`${DRAFT_SELECT} WHERE d.id = ?`).get(id) as Row | undefined;
  return r ? toDraft(r) : null;
}

export function getDraftBySlug(slug: string): Draft | null {
  const r = getDb().prepare(`${DRAFT_SELECT} WHERE d.slug = ?`).get(slug) as Row | undefined;
  return r ? toDraft(r) : null;
}

/** Drafts whose story is live (including ones being edited again). */
export function listLiveDrafts(): Draft[] {
  return (getDb().prepare(`${DRAFT_SELECT} WHERE d.slug IS NOT NULL AND d.published_commit IS NOT NULL AND d.unpublished_at IS NULL ORDER BY d.published_at DESC`).all() as Row[]).map(toDraft);
}

/** Slugs the editor has unpublished (they may still be in the last site build). */
export function listUnpublishedSlugs(): Set<string> {
  return new Set((getDb().prepare('SELECT slug FROM drafts WHERE slug IS NOT NULL AND unpublished_at IS NOT NULL').all() as { slug: string }[]).map((r) => r.slug));
}

export type StatusFilter = DraftStatus | 'open' | 'all' | 'scheduled';
export const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: 'open', label: 'New and opened' },
  { value: 'new', label: 'New' },
  { value: 'in_review', label: 'Opened' },
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'published', label: 'Published' },
  { value: 'all', label: 'All' },
];

export type ContentKind = 'story' | 'announcement' | 'event' | ContentType;
export const CONTENT_KINDS: readonly ContentKind[] = ['story', 'announcement', 'event', ...CONTENT_TYPES];

// ---- Drafts list (issue #139): search, filters, sorting and pages, all in SQL ----
export type DraftSort = 'updated' | 'created_desc' | 'created_asc' | 'date_desc' | 'title' | 'scheduled' | 'due';
export const DRAFT_SORTS: { value: DraftSort; label: string }[] = [
  { value: 'updated', label: 'Recently updated' },
  { value: 'created_desc', label: 'Newest received' },
  { value: 'created_asc', label: 'Oldest received' },
  { value: 'date_desc', label: 'Story date, newest first' },
  { value: 'title', label: 'Title A to Z' },
  { value: 'scheduled', label: 'Publish time, soonest first' },
  { value: 'due', label: 'Due date, soonest first' },
];
export const PER_PAGE_CHOICES = [25, 50, 100] as const;
export const DRAFT_SOURCES: DraftSource[] = ['form', 'agent', 'editor', 'studio'];
export const DRAFT_QUERY_MAX = 200;

export const WORK_GROUPS = ['changes', 'assigned', 'review', 'mine'] as const;
export type WorkGroup = (typeof WORK_GROUPS)[number];
export const WORK_LABEL: Record<WorkGroup, string> = { changes: 'Changes requested from me', assigned: 'Assigned to me', review: 'Waiting for my review', mine: 'My drafts' };

export interface DraftListFilter {
  q: string;
  status: StatusFilter;
  kind: ContentKind | 'all';
  section: string;
  /** Issue #267: a conference or group key, `none`, or '' for any (only while the feature is on). */
  group: string;
  source: DraftSource | '';
  /** The review step of open drafts (issue #179), or '' for no filter. */
  review: ReviewState | '';
  /** A newsletter issue number as digits, `none`, or '' for no filter. */
  issue: string;
  from: string;
  to: string;
  sort: DraftSort;
  perPage: number;
  page: number;
  /** Issue #180: who it is assigned to ('me', 'nobody', 'needs_owner' or a user id as digits), or '' for anyone. */
  assigned: string;
  /** 'yes' = only open drafts past their due date. */
  overdue: 'yes' | '';
  /** One of the My work groups (src/lib/my-work.ts), or ''. */
  work: WorkGroup | '';
  /** 'yes' = only what is waiting for this person's review (issue #250), assigned to them or not. */
  check: 'yes' | '';
  /** Page of the "Live on the site" section on /admin/announcements and /admin/events (issue #168); the drafts query ignores it. */
  livePage: number;
}

/**
 * Turns whatever came in (query-string values, anything) into a safe filter: every value is checked against a
 * whitelist and an unknown one falls back to the default. Nothing here is ever put into SQL text.
 */
export function normalizeDraftFilter(raw: { [K in keyof DraftListFilter]?: unknown } = {}, defaultKind: ContentKind | 'all' = 'all'): DraftListFilter {
  const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
  const status = STATUS_FILTERS.some((f) => f.value === raw.status) ? (raw.status as StatusFilter) : 'open';
  const asked = raw.kind === 'all' || (CONTENT_KINDS as readonly unknown[]).includes(raw.kind) ? (raw.kind as ContentKind | 'all') : defaultKind;
  const kind = kindOn(asked) ? asked : 'all'; // issue #296: a type that is turned off is not a filter
  const sectionRaw = str(raw.section);
  const sectionKey = sectionRaw ? (currentSectionKey(sectionRaw) as string) : '';
  const section = sectionKey && getSection(sectionKey) ? sectionKey : '';
  const source = DRAFT_SOURCES.includes(raw.source as DraftSource) ? (raw.source as DraftSource) : '';
  const group = groupFilter(raw.group);
  const review = REVIEW_STATES.includes(raw.review as ReviewState) ? (raw.review as ReviewState) : '';
  const issueRaw = str(raw.issue).trim();
  const issue = !featureOn('newsletter') ? '' : issueRaw === 'none' ? 'none' : /^[1-9]\d{0,3}$/.test(issueRaw) ? issueRaw : '';
  const date = (v: unknown) => {
    const t = str(v).trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(t) && validDate(t) ? t : '';
  };
  const sort = DRAFT_SORTS.some((o) => o.value === raw.sort) ? (raw.sort as DraftSort) : status === 'scheduled' ? 'scheduled' : 'updated';
  const perPageNum = Number(str(raw.perPage));
  const perPage = (PER_PAGE_CHOICES as readonly number[]).includes(perPageNum) ? perPageNum : 25;
  const pageNum = Number(str(raw.page));
  const page = Number.isInteger(pageNum) && pageNum >= 1 ? Math.min(pageNum, 1_000_000) : 1;
  const liveRaw = str(raw.livePage).trim();
  const liveNum = /^\d{1,6}$/.test(liveRaw) ? Number(liveRaw) : 0;
  const livePage = Number.isInteger(liveNum) && liveNum >= 1 ? Math.min(liveNum, 100_000) : 1;
  // eslint-disable-next-line no-control-regex
  const q = str(raw.q).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, DRAFT_QUERY_MAX).trim();
  const assignedRaw = str(raw.assigned);
  const assigned = assignedRaw === 'me' || assignedRaw === 'nobody' || assignedRaw === 'needs_owner' || /^[1-9]\d{0,11}$/.test(assignedRaw) ? assignedRaw : '';
  const overdue = raw.overdue === 'yes' ? 'yes' : '';
  const work = WORK_GROUPS.includes(raw.work as WorkGroup) ? (raw.work as WorkGroup) : '';
  const check = raw.check === 'yes' ? 'yes' : '';
  return { q, status, kind, section, group, source, review, assigned, overdue, work, check, issue, from: date(raw.from), to: date(raw.to), sort, perPage, page, livePage };
}

export const KIND_SQL = `CASE WHEN ${NOTICE_SQL('d.')} THEN json_extract(d.announcement,'$.kind') WHEN d.content_type IN (${CONTENT_TYPES.map((t) => `'${t}'`).join(', ')}) THEN d.content_type ELSE 'story' END`;
/** The same rule as readReviewState(), in SQL. */
export const REVIEW_SQL = "CASE WHEN d.review_state IN ('draft', 'changes') THEN d.review_state WHEN d.review_state = 'approved' AND d.review_version = d.updated_at THEN 'approved' ELSE 'submitted' END";
const SORT_SQL: Record<DraftSort, string> = {
  updated: 'd.updated_at DESC, d.id DESC',
  created_desc: 'd.created_at DESC, d.id DESC',
  created_asc: 'd.created_at ASC, d.id ASC',
  date_desc: 'd.date DESC, d.id DESC',
  title: 'LOWER(d.title) ASC, d.id ASC',
  scheduled: '(d.publish_at IS NULL) ASC, d.publish_at ASC, d.id ASC',
  due: '(d.due_date IS NULL) ASC, d.due_date ASC, d.updated_at DESC, d.id DESC',
};

/**
 * The My work groups (issue #180) for one person, each leaving out what an earlier group already holds. Always combined
 * with the person's draft scope, which decides what they may see at all.
 */
export function workWhere(group: WorkGroup, actor: Actor): { sql: string; args: (string | number)[] } {
  const me = actor.id;
  // Plain equality, so the assignee and creator indexes can be used. A NULL column makes a condition NULL, not false, so
  // earlier groups are left out with IS NOT TRUE, never NOT.
  const mineSql = "(d.created_by = ? AND d.source = 'editor')";
  const changes = { sql: `(+${OPEN_SQL} AND ${REVIEW_SQL} = 'changes' AND (d.assignee_id = ? OR ${mineSql}))`, args: [me, me] };
  const assigned = { sql: `(d.assignee_id = ? AND ${OPEN_SQL})`, args: [me] };
  const review = toCheckWhere(actor);
  const own = { sql: `(${OPEN_SQL} AND ${mineSql})`, args: [me] };
  const order = { changes, assigned, review, mine: own };
  const earlier = WORK_GROUPS.slice(0, WORK_GROUPS.indexOf(group)).map((g) => order[g]);
  return {
    sql: [order[group].sql, ...earlier.map((e) => `${e.sql} IS NOT TRUE`)].join(' AND ') + hiddenKindSql('d.'), // nothing of an off type is waiting (issue #296)
    args: [...order[group].args, ...earlier.flatMap((e) => e.args)],
  };
}

/**
 * What is waiting for this person's review: open, submitted, not scheduled, in a section they may publish in. Their own
 * drafts are not "waiting for me". Used by the My work group and by the new dashboard's Review (issue #250).
 */
export function toCheckWhere(actor: Actor): { sql: string; args: (string | number)[] } {
  const publishes = assignReach(actor).where ?? { sql: '1', args: [] as string[] };
  return { sql: `(${OPEN_SQL} AND ${NOT_SCHEDULED_SQL} AND ${REVIEW_SQL} = 'submitted' AND d.created_by IS NOT ? AND ${publishes.sql}${hiddenKindSql('d.')})`, args: [actor.id, ...publishes.args] };
}

/**
 * The first two My work groups together, for the badge: assigned to me, or changes requested on a draft I wrote. One query
 * over the two indexes (the `+` keeps SQLite from scanning every open draft by status instead).
 */
export function badgeWhere(actor: Actor): { sql: string; args: number[] } {
  return { sql: `(d.assignee_id = ? OR (d.created_by = ? AND d.source = 'editor' AND ${REVIEW_SQL} = 'changes')) AND +${OPEN_SQL}${hiddenKindSql('d.')}`, args: [actor.id, actor.id] };
}

/** The drafts in these sections or groups, as conditions over `d`. */
const placeSql = (sections: readonly string[], groups: readonly string[]): { sql: string[]; args: string[] } => ({
  sql: [...(sections.length ? [`d.section IN (${sections.map(() => '?').join(', ')})`] : []), ...(groups.length ? [`${DRAFT_GROUP_SQL} IN (${groups.map(() => '?').join(', ')})`] : [])],
  args: [...sections, ...groups],
});

/**
 * Where a person may publish, and so assign drafts: `where` is null for every draft, else a condition over `d`; `here`
 * answers the same for one item of a list, and `any` is false when that is nowhere.
 */
export function assignReach(actor: Actor | null | undefined): { any: boolean; where: { sql: string; args: string[] } | null; here: (item: { section: string; groupKey: string }) => boolean } {
  const reach = publishReach(actor);
  if (!reach) return { any: true, where: null, here: () => true };
  const { sql, args } = placeSql(reach.sections, reach.groups);
  return {
    any: sql.length > 0,
    where: { sql: sql.length ? `(${sql.join(' OR ')})` : '0', args },
    here: (item) => reach.sections.includes(item.section) || (item.groupKey !== '' && reach.groups.includes(item.groupKey)),
  };
}

/** SQL: may the viewer see the submitter's details of draft `d` (the submitter's church is one of them)? */
function contactSql(viewer: Actor | null): { sql: string; args: (string | number)[] } {
  const scope = contactScope(viewer);
  if (scope === 'all') return { sql: '1', args: [] };
  if (scope === 'none') return { sql: '0', args: [] };
  const { sql: parts, args } = placeSql(scope.sections, scope.groups);
  if (scope.own !== null) parts.push("(d.created_by = ? AND d.source = 'editor')");
  return { sql: `(${parts.join(' OR ')})`, args: [...args, ...(scope.own !== null ? [scope.own] : [])] };
}

/** The drafts list's conditions, bound values only; also the draft side of the Content list (issue #251). */
export function draftWhere(f: DraftListFilter, scope: DraftScope, viewer: Actor | null = null, now = Date.now()): { sql: string; args: (string | number)[] } {
  const where: string[] = [];
  const args: (string | number)[] = [];
  const own = scopeSql(scope);
  if (own.sql) {
    where.push(own.sql);
    args.push(...own.args);
  }
  if (f.kind !== 'all') {
    where.push(`${KIND_SQL} = ?`);
    args.push(f.kind);
  }
  if (f.status === 'open') where.push("d.status IN ('new', 'in_review')");
  else if (f.status === 'scheduled') where.push("d.publish_at IS NOT NULL AND d.status IN ('new', 'in_review')");
  else if (f.status !== 'all') {
    where.push('d.status = ?');
    args.push(f.status);
  }
  if (f.section) {
    where.push(sectionMembershipSql('d.', draftExtraSql('d')));
    args.push(f.section, f.section);
  }
  if (f.group) {
    where.push(`${DRAFT_GROUP_SQL} = ?`);
    args.push(f.group === 'none' ? '' : f.group);
  }
  if (f.source) {
    where.push('d.source = ?');
    args.push(f.source);
  }
  if (f.review) {
    where.push(`d.status IN ('new', 'in_review') AND ${REVIEW_SQL} = ?`);
    args.push(f.review);
  }
  if (f.assigned === 'nobody') where.push('d.assignee_id IS NULL');
  else if (f.assigned === 'me') {
    where.push('d.assignee_id = ?');
    args.push(viewer?.id ?? 0);
  } else if (f.assigned) {
    // Another person, or "needs a new owner": only among drafts the viewer may assign, so a filter never tells someone
    // who a draft they can merely open is assigned to. Someone who may assign nothing gets no filtering at all.
    const reach = assignReach(viewer);
    if (reach.any) {
      if (reach.where) {
        where.push(reach.where.sql);
        args.push(...reach.where.args);
      }
      if (f.assigned === 'needs_owner') where.push(NEEDS_OWNER_SQL);
      else {
        where.push('d.assignee_id = ?');
        args.push(Number(f.assigned));
      }
    }
  }
  if (f.overdue) {
    where.push(`${OPEN_SQL} AND d.due_date IS NOT NULL AND d.due_date < ?`);
    args.push(chicagoDay(now));
  }
  if (f.work) {
    const w = viewer ? workWhere(f.work, viewer) : { sql: '0', args: [] };
    where.push(w.sql);
    args.push(...w.args);
  }
  if (f.check) {
    const c = viewer ? toCheckWhere(viewer) : { sql: '0', args: [] };
    where.push(c.sql);
    args.push(...c.args);
  }
  if (f.issue === 'none') where.push('d.newsletter_issue IS NULL');
  else if (f.issue) {
    where.push('d.newsletter_issue = ?');
    args.push(Number(f.issue));
  }
  if (f.from) {
    where.push('d.date >= ?');
    args.push(f.from);
  }
  if (f.to) {
    where.push('d.date <= ?');
    args.push(f.to);
  }
  if (f.q) {
    // Title, church, author and body only. Never the submitter's name, email or phone; their church only for those who may see it.
    const contact = contactSql(viewer);
    const like = '%' + f.q.replace(/[\\%_]/g, '\\$&') + '%';
    where.push(`(d.title LIKE ? ESCAPE '\\' OR d.church LIKE ? ESCAPE '\\' OR (${contact.sql} AND d.submitter_church LIKE ? ESCAPE '\\') OR d.author LIKE ? ESCAPE '\\' OR d.body LIKE ? ESCAPE '\\')`);
    args.push(like, like, ...contact.args, like, like, like);
  }
  return { sql: where.length ? 'WHERE ' + where.join(' AND ') : '', args };
}

export interface DraftListPage {
  items: DraftListItem[];
  total: number;
  page: number;
  pages: number;
  perPage: number;
  filter: DraftListFilter;
}

/** `viewer` is needed for the assignment and My work filters; without one they match nothing. `now` is for tests. */
export function listDraftsPage(input: { [K in keyof DraftListFilter]?: unknown }, scope: DraftScope, viewer: Actor | null = null, now = Date.now()): DraftListPage {
  const filter = normalizeDraftFilter(input);
  const { sql, args } = draftWhere(filter, scope, viewer, now);
  const contact = contactSql(viewer);
  const total = Number((getDb().prepare(`SELECT COUNT(*) AS c FROM drafts d ${sql}`).get(...args) as { c: number }).c);
  const pages = Math.max(1, Math.ceil(total / filter.perPage));
  const page = Math.min(filter.page, pages);
  const rows = getDb()
    .prepare(
      `SELECT d.id, d.status, d.source, d.title, d.section, d.additional_sections, ${draftExtraSql('d')} AS extra_sections, ${DRAFT_GROUP_SQL} AS group_in, d.slug, d.church, d.author, CASE WHEN ${contact.sql} THEN d.submitter_church END AS submitter_church, d.email_verified, d.date, d.newsletter_issue, d.created_at, d.updated_at, d.publish_at, d.publish_error, d.publish_fail_count, d.review_state, d.review_version, d.assignee_id, d.due_date,
         (SELECT name FROM users au WHERE au.id = d.assignee_id) AS assignee_name,
         ${NEEDS_OWNER_SQL} AS needs_owner,
         ${KIND_SQL} AS kind,
         (SELECT COUNT(*) FROM draft_photos ph WHERE ph.draft_id = d.id) AS photo_count
       FROM drafts d ${sql} ORDER BY ${SORT_SQL[filter.sort]} LIMIT ? OFFSET ?`,
    )
    .all(...contact.args, ...args, filter.perPage, (page - 1) * filter.perPage) as Row[];
  const items: DraftListItem[] = rows.map((r) => ({
    id: n(r.id),
    status: r.status as DraftStatus,
    source: r.source as DraftSource,
    kind: (CONTENT_KINDS as readonly unknown[]).includes(r.kind) ? (r.kind as ContentKind) : 'story',
    title: s(r.title),
    section: s(r.section),
    groupKey: s(r.group_in),
    additionalSections: readAdditionalSections(r.additional_sections, r.extra_sections, s(r.section)),
    slug: sn(r.slug),
    church: s(r.submitter_church) || s(r.church),
    author: s(r.author),
    emailVerified: n(r.email_verified) === 1,
    photoCount: n(r.photo_count),
    date: s(r.date),
    newsletterIssue: r.newsletter_issue == null ? null : n(r.newsletter_issue),
    createdAt: n(r.created_at),
    updatedAt: n(r.updated_at),
    publishAt: r.publish_at == null ? null : n(r.publish_at),
    publishError: sn(r.publish_error),
    scheduleStopped: r.publish_at != null && n(r.publish_fail_count) >= MAX_FAILURES,
    reviewState: readReviewState(r.review_state, r.review_version, r.updated_at),
    assigneeId: r.assignee_id == null ? null : n(r.assignee_id),
    assigneeName: sn(r.assignee_name),
    dueDate: sn(r.due_date),
    needsOwner: n(r.needs_owner) === 1,
  }));
  return { items, total, page, pages, perPage: filter.perPage, filter: { ...filter, page } };
}

export interface DraftStatusCounts {
  open: number;
  new: number;
  in_review: number;
  scheduled: number;
  rejected: number;
}

/** Counts for the status cards: one grouped query, honouring only the content type. */
export function countDraftsByStatus(kind: ContentKind | 'all', scope: DraftScope): DraftStatusCounts {
  const counts: DraftStatusCounts = { open: 0, new: 0, in_review: 0, scheduled: 0, rejected: 0 };
  const own = scopeSql(scope);
  const where = [kind === 'all' ? '' : `${KIND_SQL} = ?`, own.sql].filter(Boolean);
  const rows = getDb()
    .prepare(`SELECT d.status AS status, (d.publish_at IS NOT NULL) AS scheduled, COUNT(*) AS c FROM drafts d ${where.length ? 'WHERE ' + where.join(' AND ') : ''} GROUP BY d.status, (d.publish_at IS NOT NULL)`)
    .all(...(kind === 'all' ? [] : [kind]), ...own.args) as Row[];
  for (const r of rows) {
    const c = n(r.c);
    if (r.status === 'new' || r.status === 'in_review') {
      counts[r.status] += c;
      counts.open += c;
      if (n(r.scheduled)) counts.scheduled += c;
    } else if (r.status === 'rejected') counts.rejected += c;
  }
  return counts;
}

export function listPhotos(draftId: number): DraftPhoto[] {
  return (getDb().prepare('SELECT * FROM draft_photos WHERE draft_id = ? ORDER BY position, id').all(draftId) as Row[]).map(toPhoto);
}

export function getPhoto(id: number): DraftPhoto | null {
  const r = getDb().prepare('SELECT * FROM draft_photos WHERE id = ?').get(id) as Row | undefined;
  return r ? toPhoto(r) : null;
}

/** True when the stored draft holds modules this version can't read: nothing may rewrite its content. */
export function hasUnreadableModules(id: number): boolean {
  const row = getDb().prepare('SELECT story_blocks FROM drafts WHERE id = ?').get(id) as { story_blocks: string | null } | undefined;
  return !!row && readStoredStoryBlocks(row.story_blocks) === null;
}

/** A draft can be edited while it is new or in review. */
export const isEditable = (d: Pick<Draft, 'status'>) => d.status === 'new' || d.status === 'in_review';

/**
 * Take the optimistic lock: succeeds only when the draft's updated_at is still `expected`, and moves it
 * forward (always strictly, even within one millisecond). Call inside tx().
 * The check of a machine translation (issue #271) counts for the words checked: it moves to the new version when the
 * person writing may check translations, or when `keepsWords` says that this step changes nothing a reader would see.
 */
export function takeVersion(id: number, expected: number, userId: number, extra = '', keepsWords = false): number | null {
  // `extra` is a fixed SQL fragment with no bound values.
  const next = Math.max(Date.now(), expected + 1);
  const before = getDb().prepare('SELECT review_state, review_version FROM drafts WHERE id = ?').get(id) as { review_state: string; review_version: number | null } | undefined;
  const carries = keepsWords || userMay(userId, 'translation.check');
  const r = getDb()
    .prepare(`UPDATE drafts SET translation_checked_version = CASE WHEN ? AND translation_checked_version = updated_at THEN ? ELSE translation_checked_version END, updated_at = ?, updated_by = ?${extra ? ', ' + extra : ''} WHERE id = ? AND updated_at = ? AND status IN ('new', 'in_review')`)
    .run(carries ? 1 : 0, next, next, userId, id, expected); // left behind, the old version no longer counts
  if (Number(r.changes) !== 1) return null;
  // Issue #179: an approval moves to the new version only when the person making the change may publish the draft where it
  // is; anyone else's change sends it back to review. (Without this the version mismatch would end it anyway.)
  if (before?.review_state === 'approved') {
    const t = nextReviewState(readReviewState(before.review_state, before.review_version, expected), 'edit', userMayDraft(userId, 'draft.publish', id) ? 'reviewer' : 'writer');
    if (t.ok) setReviewState(id, t.state, t.state === 'approved' ? next : null);
  }
  return next;
}

/** Store a review step (call inside tx()). The note belongs to 'changes' only. */
export function setReviewState(id: number, state: ReviewState, approvedVersion: number | null = null): void {
  getDb().prepare('UPDATE drafts SET review_state = ?, review_version = ? WHERE id = ?').run(state, approvedVersion, id);
  if (state !== 'changes') getDb().prepare('UPDATE drafts SET review_note = NULL, review_note_by = NULL, review_note_at = NULL WHERE id = ?').run(id);
}

export type Failure = { ok: false; reason: 'conflict' | 'locked' | 'invalid' | 'forbidden'; code: ErrorCode; message: string };
export const fail = (reason: Failure['reason'], code: ErrorCode): Failure => ({ ok: false, reason, code, message: ERRORS[code] });
export type SaveResult = { ok: true; updatedAt: number } | Failure;

const CONFLICT = fail('conflict', 'conflict');
const FORBIDDEN = fail('forbidden', 'not_allowed');
/** Issue #177: every shared draft mutation asks here, whatever route called it. A draft the person may not open reads as gone. */
function refused(userId: number, action: string, id: number): Failure | null {
  if (userMayDraft(userId, action, id)) return null;
  if (!userMayDraft(userId, 'draft.view', id)) return fail('invalid', 'draft_gone');
  if (draftKindOff(id)) return fail('forbidden', 'feature_off'); // issue #296
  return action === 'draft.edit' && lockedByReview(loadActor(userId), loadDraftItem(id)) ? LOCKED_BY_REVIEW : FORBIDDEN;
}

const LOCKED_BY_REVIEW = fail('forbidden', 'review_locked');
/** True when the only thing stopping this person editing this open draft is its review step. */
export function lockedByReview(actor: Actor | null, item: DraftItem | null): boolean {
  return !!item && !writerMayEdit(item.reviewState) && !can(actor, 'draft.edit', item) && can(actor, 'draft.edit', { ...item, reviewState: 'draft' });
}

/** SQL for the drafts a list may cover (permissions.draftScope), with the person's id as a bound value. */
export function scopeSql(scope: DraftScope): { sql: string; args: (string | number)[] } {
  if (scope === 'all') return { sql: '', args: [] };
  if (scope === 'none') return { sql: '0', args: [] };
  // Their own never-live drafts, or with an "own" scope on other actions (issue #244) everything they started.
  const own = `d.created_by = ? AND d.source = 'editor'${scope.ownAll ? '' : ' AND d.slug IS NULL AND d.published_commit IS NULL AND d.published_at IS NULL AND d.unpublished_at IS NULL AND d.submitter_notified_at IS NULL'}`;
  // A section editor (issue #178) or communicator (issue #267): drafts in their sections or groups, or their own.
  const { sql: places, args } = placeSql(scope.sections ?? [], scope.groups ?? []);
  if (!places.length) return { sql: own, args: [scope.own] };
  return { sql: `(${places.join(' OR ')} OR (${own}))`, args: [...args, scope.own] };
}

/**
 * Validation common to saving (lenient) — publishing enforces the full rules. `stored` is what the draft holds now: a
 * section this version does not know may stay where it is, and may never be newly chosen.
 */
export function checkFieldValues(f: DraftFields, stored?: { section: string; additionalSections?: string[] }): ErrorCode | null {
  if (!getSection(f.section) && !(f.section && stored?.section === f.section)) return 'bad_section';
  const held = (k: string) => !getSection(k) && !!stored?.additionalSections?.includes(k);
  try { normalizeAdditionalSections(Array.isArray(f.additionalSections) ? f.additionalSections.filter((k) => !held(k)) : f.additionalSections, f.section); } catch { return 'bad_section'; }
  if (f.date && !validDate(f.date)) return 'bad_date';
  if (!isPhotoLayout(f.photoLayout)) return 'bad_layout';
  if (f.storyDesign !== undefined && !isStoryDesign(f.storyDesign)) return 'bad_design';
  return null;
}

export function saveDraft(id: number, expected: number, f: DraftFields, photoAlts: Map<number, string>, userId: number, layout: string | null = null, photoFocus: Map<number, PhotoCrop> = new Map(), photoCaptions: Map<number, string> = new Map()): SaveResult {
  return tx(() => saveDraftInTransaction(id, expected, f, photoAlts, userId, layout, photoFocus, false, photoCaptions));
}

function saveDraftInTransaction(id: number, expected: number, f: DraftFields, photoAlts: Map<number, string>, userId: number, layout: string | null = null, photoFocus: Map<number, PhotoCrop> = new Map(), forceRevision = false, photoCaptions: Map<number, string> = new Map()): SaveResult {
  f = settleType(f);
  const bulletin = f.announcement === undefined ? undefined : announcementJson(f.announcement);
  // Restoring a revision (forceRevision) puts stored values back, so the keys it holds count as stored.
  const held = getDraft(id);
  const bad = checkFieldValues(f, !held ? undefined : forceRevision ? { section: f.section, additionalSections: [...(held.additionalSections ?? []), ...(f.additionalSections ?? [])] } : held);
  if (bad) return fail('invalid', bad);
  // null = the form did not carry the picker: keep the draft's layout.
  if (layout !== null && !isPhotoLayout(layout)) return fail('invalid', 'bad_layout');
  {
    const cur = getDraft(id);
    if (!cur) return fail('invalid', 'draft_gone') as SaveResult;
    // The stored pair is kept even if this version of the definitions no longer knows the category (issue #187).
    // In a section this version does not know there is nothing to choose from: the stored category stays.
    const area = f.section === cur.section && !getSection(f.section) ? cur.area : isValidArea(f.section, f.area) || (f.section === cur.section && f.area === cur.area) ? f.area : '';
    const actor = loadActor(userId), item = loadDraftItem(id);
    if (!can(actor, 'draft.view', item)) return fail('invalid', 'draft_gone') as SaveResult;
    if (!isEditable({ status: cur.status })) return fail('locked', 'closed') as SaveResult;
    if (item?.off || (f.announcement && !kindOn(f.announcement.kind)) || (f.contentType && !kindOn(f.contentType))) return fail('forbidden', 'feature_off');
    if (!can(actor, 'draft.edit', item)) return lockedByReview(actor, item) ? LOCKED_BY_REVIEW : FORBIDDEN;
    if (cur.modulesUnreadable) return fail('invalid', 'modules_newer') as SaveResult;
    // The form can only say "Story" for a type a later release added, so that is "not said": the type and its details stay.
    if (cur.contentType === undefined && !f.contentType && !f.announcement) f = { ...f, contentType: undefined, liveDetails: undefined };
    // Issue #178: a change of primary section needs rights over the stored one (read above, inside this transaction) and the new one.
    if (!mayMoveDraft(actor, item!, f.section)) return fail('forbidden', 'section_not_yours') as SaveResult;
    // Issue #267: so does a change of conference or group. One this person can't choose is refused, never dropped.
    const group = f.groupKey === undefined || f.groupKey === item!.group ? null : f.groupKey;
    if (group !== null && !groupAllowed(group, item!.group)) return fail('invalid', 'bad_group') as SaveResult;
    if (group !== null && !mayMoveDraft(actor, item!, f.section, group)) return fail('forbidden', 'group_not_yours') as SaveResult;
    const moved = { ...item!, section: f.section, group: group ?? item!.group };
    // Fields this person may not set keep their stored value, whatever was posted or restored.
    if (!can(actor, 'draft.feature', item) || !can(actor, 'draft.feature', moved)) f = { ...f, featured: cur.featured };
    if (!can(actor, 'draft.set_issue', item) || !can(actor, 'draft.set_issue', moved)) f = { ...f, newsletterIssue: undefined };
    // A section editor changes only their own additional sections; the others stored stay.
    if (f.additionalSections !== undefined) {
      const stored = parseAdditionalSections(cur.additionalSections);
      const known = (list: readonly string[]) => list.filter((k) => getSection(k)) as typeof stored;
      // Unknown keys that may be here (stored, or in the revision being restored) sit out the merge and are added back after it.
      const sent = f.additionalSections.filter((k) => getSection(k) || !(forceRevision || stored.includes(k as never)));
      const merged = mergeAdditional(actor, known(stored), normalizeAdditionalSections(sent));
      f = { ...f, additionalSections: keepUnknownSections(merged, forceRevision ? [...stored, ...parseAdditionalSections(f.additionalSections)] : stored, f.section) };
    }
    const blocks = f.storyBlocks === undefined ? cur.storyBlocks ?? [] : normalizeStoryBlocks(f.storyBlocks);
    if (storyBlockPhotos(blocks).some((b) => b.url)) return fail('invalid', 'block_image_url');
    try { checkStoryBlockLength(blocks); } catch { return fail('invalid', 'body_long'); }
    if (!usesAllowedAudio(blocks, id, cur.slug)) return fail('invalid', 'audio_gone') as SaveResult;
    if (!usesAllowedVideo(blocks, id, cur.slug)) return fail('invalid', 'video_gone') as SaveResult;
    if (f.document && !documentStore.allowed(id, cur.slug).has(f.document.file)) return fail('invalid', 'document_gone') as SaveResult;
    const ownedPhotos = listPhotos(id);
    if (storyBlockPhotos(blocks).some((b) => b.photoId !== undefined && !ownedPhotos.some((p) => p.id === b.photoId))) return fail('invalid', 'photo_gone');
    const body = blocks.length ? storyBlocksToMarkdown(blocks) : f.body;
    if (f.newsletterIssue && !issueExists(f.newsletterIssue.number)) return fail('invalid', 'bad_issue');
    const link = linkChoice('author', cur, f.authorId, actor);
    const church = linkChoice('church', cur, f.churchId, actor);
    const topics = topicsChoice(cur, f.topics, actor);
    if (topics === 'many') return fail('invalid', 'topics_many');
    const series = seriesChoice(cur, f.seriesId, f.seriesPart, actor);
    if (church && !f.church.trim()) f = { ...f, church: getChurch(church)!.name };
    // Choosing a profile with nothing typed fills the byline in; typed text is never replaced.
    if (link) {
      const chosen = getAuthor(link)!;
      if (!f.author.trim()) f = { ...f, author: chosen.name, authorTitle: f.authorTitle.trim() ? f.authorTitle : chosen.title };
    }
    const v = takeVersion(id, expected, userId, "status = 'in_review'");
    if (v === null) return CONFLICT;
    const before = editorialSnapshot(id, cur, expected);
    getDb()
      .prepare('UPDATE drafts SET title = ?, dek = ?, section = ?, area = ?, story_column = ?, author = ?, author_title = ?, church = ?, date = ?, photo_credit = ?, photo_layout = COALESCE(?, photo_layout), featured = ?, body = ?, story_blocks = ?, announcement = CASE WHEN ? THEN ? ELSE announcement END WHERE id = ?')
      .run(f.title, f.dek, f.section, area, '', f.author, f.authorTitle, f.church, f.date, f.photoCredit, layout, f.featured ? 1 : 0, body, JSON.stringify(blocks), bulletin !== undefined ? 1 : 0, bulletin ?? null, id);
    const upd = getDb().prepare('UPDATE draft_photos SET alt = ? WHERE id = ? AND draft_id = ?');
    for (const [pid, alt] of photoAlts) upd.run(alt, pid, id);
    const focus = getDb().prepare('UPDATE draft_photos SET focal_x = COALESCE(?, focal_x), focal_y = COALESCE(?, focal_y), zoom = COALESCE(?, zoom), fit = COALESCE(?, fit), fit_fill = COALESCE(?, fit_fill) WHERE id = ? AND draft_id = ?');
    for (const [pid, f] of photoFocus) focus.run(f.focalX ?? null, f.focalY ?? null, f.zoom ?? null, f.fit ?? null, f.fitFill ?? null, pid, id);
    // Captions (issue #84): a photo missing from the map keeps its caption (an older form or client that has no caption field).
    const cap = getDb().prepare('UPDATE draft_photos SET caption = ? WHERE id = ? AND draft_id = ?');
    for (const [pid, caption] of photoCaptions) cap.run(caption.slice(0, 300), pid, id);
    writeDraftDesign(id, f.storyDesign, f.dropCap);
    writeDraftType(id, f.contentType, f.liveDetails);
    writeDraftSearch(id, f);
    writeDraftExtras(id, f.document, f.episode);
    if (link !== null) writeDraftAuthor(id, link);
    if (church !== null) writeDraftChurch(id, church);
    if (group !== null) writeDraftGroup(id, group);
    // Issue #271: a language that isn't offered is not stored (the caller says so); a revision puts its own back.
    if (f.language !== undefined) {
      const held = draftTranslation(id).language;
      const code = effective(f.language);
      if (forceRevision ? isLanguageCode(code) : languageAllowed(code, held)) writeDraftLanguage(id, storedCode(code));
    }
    if (f.machineTranslated) markMachine(id);
    else if (f.machineTranslated === false && !forceRevision && can(actor, 'translation.check')) dropMachine(id);
    if (topics !== null) writeDraftTopics(id, topics);
    if (series !== null) writeDraftSeries(id, series.id, series.part);
    chooseOpening(id, f.openingDesign, forceRevision);
    getDb().prepare('UPDATE drafts SET additional_sections = ?, extra_sections = ? WHERE id = ?').run(...splitAdditionalSections(parseAdditionalSections(f.additionalSections === undefined ? cur.additionalSections : f.additionalSections, f.section)), id);
    if (f.newsletterIssue !== undefined) writeDraftIssue(id, f.newsletterIssue);
    if (f.keyPoints !== undefined) getDb().prepare('UPDATE drafts SET key_points = ? WHERE id = ?').run(keyPointsJson(f.keyPoints), id);
    // Issue #178: a save by someone who may set Featured also puts the draft's value onto a linked story that is off the site
    // (setStoryFeatured does nothing when the row already matches or the story is live).
    if (cur.slug && can(actor, 'draft.feature', item)) setStoryFeatured(cur.slug, f.featured);
    // Issue #179: an approval does not travel with a draft moved to another section or group.
    if (f.section !== cur.section || group !== null) {
      const state = getDraft(id)!.reviewState;
      const moved = nextReviewState(state, 'move', 'reviewer');
      if (moved.ok && moved.state !== state) setReviewState(id, moved.state);
    }
    const after = editorialSnapshot(id, getDraft(id)!);
    const same = sameContent(before, after);
    // The save that says a machine wrote it: the words before it were most likely the same ones (markMachine() has the rest).
    if (f.machineTranslated && !before.machine) before.machine = 'unchecked';
    if (forceRevision || !same) recordDraftRevision(id, userId, before);
    // Issue #271: a save that changed nothing (a form posted whole, without JavaScript) leaves the checked words as they were.
    else if (before.machine === 'checked') carryCheck(id, true);
    return { ok: true, updatedAt: v } as SaveResult;
  }
}

// ---- the author profile and church page links (issues #184 and #185) ----

/** The two links a draft can hold. `column` and `field` are fixed names from this file, never input. */
const DRAFT_LINKS = {
  author: { column: 'author_id', field: 'authorId', typed: 'author', get: getAuthor, names: authorNames, may: mayChoose },
  church: { column: 'church_id', field: 'churchId', typed: 'church', get: getChurch, names: churchNames, may: mayChooseChurch },
} as const;
type LinkKind = keyof typeof DRAFT_LINKS;
type LinkedDraft = Pick<Draft, 'authorId' | 'churchId' | 'slug'>;

/** The entry a draft is linked to as its editor sees it: its own choice, else the story's. 0 = none. */
function draftLinkId(kind: LinkKind, draft: LinkedDraft): number {
  const { column, field } = DRAFT_LINKS[kind];
  const chosen = draft[field];
  if (chosen !== undefined) return chosen;
  const live = draft.slug ? (getDb().prepare(`SELECT ${column} AS id FROM stories WHERE slug = ?`).get(draft.slug) as { id: number | null } | undefined) : undefined;
  return Number(live?.id ?? 0);
}
export const draftAuthorId = (draft: LinkedDraft): number => draftLinkId('author', draft);
export const draftChurchId = (draft: LinkedDraft): number => draftLinkId('church', draft);

/** May this person newly pick (or knowingly remove) this entry? Hidden without the right, unknown and forged ids are alike. */
function visibleLink(kind: LinkKind, actor: Actor | null | undefined, id: number): boolean {
  if (kind === 'author') { const a = id > 0 ? getAuthor(id) : null; return !!a && mayChoose(actor, a); }
  const c = id > 0 ? getChurch(id) : null;
  return !!c && mayChooseChurch(actor, c);
}

/**
 * Is the draft linked to an entry this person cannot see? They neither replace nor remove it: they were never shown it, and
 * telling them would reveal it. (An id whose entry is gone is not one.)
 */
function hiddenLink(kind: LinkKind, actor: Actor | null | undefined, id: number): boolean {
  return id > 0 && !!DRAFT_LINKS[kind].get(id) && !visibleLink(kind, actor, id);
}

/**
 * What a posted choice changes: an id or 0 to store, or null to keep what is there. A person can only newly pick an entry they
 * may choose (a hidden, unknown or forged id is silently kept out, all alike), and can only remove a link they could see, so
 * nothing here tells anyone about a hidden entry.
 */
function linkChoice(kind: LinkKind, cur: Draft, posted: number | undefined, actor: Actor | null): number | null {
  if (posted === undefined) return null;
  const effective = draftLinkId(kind, cur);
  if (posted === effective || hiddenLink(kind, actor, effective)) return null;
  return visibleLink(kind, actor, posted > 0 ? posted : effective) ? posted : null;
}

/**
 * The story editor's "Author profile" state for one person: the value its menu shows ('' = no profile or one they may not
 * see) and the note under it. Worked out here, so other names never have to reach a page that may not list them.
 */
export function authorPickerState(actor: Actor | null | undefined, draft: Pick<Draft, 'authorId' | 'slug' | 'author'>): { offered: string; note: string } {
  const linked = draftAuthorId(draft as LinkedDraft);
  const a = linked > 0 ? getAuthor(linked) : null;
  if (!a || !mayChoose(actor, a)) return { offered: '', note: '' };
  const note = !sameByline(draft.author, authorNames(a)) ? `The name typed does not match “${a.name}”, so the byline will not link. Type it that way, or choose No profile.`
    : a.visible ? '' : 'This profile is hidden, so readers see no link until it is shown.';
  return { offered: String(a.id), note };
}

/**
 * The same for "Church page". With nothing chosen yet, a typed church that is an entry's name is pointed out, so an editor
 * confirms it: a form submission never links itself.
 */
export function churchPickerState(actor: Actor | null | undefined, draft: Pick<Draft, 'churchId' | 'slug' | 'church'>): { offered: string; note: string } {
  const linked = draftChurchId(draft as LinkedDraft);
  const c = linked > 0 ? getChurch(linked) : null;
  if (c && mayChooseChurch(actor, c)) {
    const note = !sameByline(draft.church, churchNames(c)) ? inPlaceWords('The church typed does not match “{name}”, so the story will not link to its page. Type it that way, or choose No church page.').replace('{name}', () => c.name)
      : c.visible ? '' : 'This entry is hidden, so readers see no link until it is shown.';
    return { offered: String(c.id), note };
  }
  // A link this person cannot see reads exactly like no link, so the note below never gives it away.
  if (draft.churchId === 0) return { offered: '', note: '' };
  const matches = listChurches().filter((o) => mayChooseChurch(actor, o) && sameByline(draft.church, churchNames(o)));
  if (!matches.length) return { offered: '', note: '' };
  return { offered: '', note: matches.length === 1 ? inPlaceWords('The church typed matches “{name}”. To link the story to its page, choose it under Church page.').replace('{name}', () => matches[0].name) : inPlaceWords('The church typed matches more than one entry. To link the story, choose the right one under Church page.') };
}

// ---- topics and series (issue #190) ----

type TaggedDraft = Pick<Draft, 'id' | 'topics' | 'seriesId' | 'seriesPart' | 'slug'>;
const storyTags = (slug: string | null) => (slug ? (getDb().prepare('SELECT topics, series_id, series_part FROM stories WHERE slug = ?').get(slug) as { topics: string; series_id: number | null; series_part: number | null } | undefined) : undefined);

/** The topics a draft has as its editor sees it: its own choice, else the story's. */
export const draftTopicIds = (draft: TaggedDraft): number[] => resolveTopics(draft.topics ?? storyTags(draft.slug)?.topics);
/** The same for its series; id 0 = none. */
export function draftSeries(draft: TaggedDraft): { id: number; part: number | null } {
  const own = draft.seriesId !== undefined;
  const story = own ? undefined : storyTags(draft.slug);
  const id = Number((own ? draft.seriesId : story?.series_id) ?? 0);
  if (!id || !getTag('series', id)) return { id: 0, part: null };
  return { id, part: (own ? draft.seriesPart : story?.series_part) ?? null };
}

const mayPickTag = (actor: Actor | null | undefined, kind: TagKind, id: number): boolean => { const t = id > 0 ? getTag(kind, id) : null; return !!t && mayChooseTag(actor, t); };

/**
 * What a posted topic choice stores, or null to keep what is there. A topic the person cannot see is never added or removed
 * (they were not shown it). Where those leave no room for all that was ticked, the extra ones are left out (and the editor
 * is told, as for any choice not saved).
 */
function topicsChoice(cur: Draft, posted: number[] | undefined, actor: Actor | null): number[] | null | 'many' {
  if (posted === undefined) return null;
  const stored = draftTopicIds(cur);
  const hidden = stored.filter((id) => !mayPickTag(actor, 'topic', id));
  const chosen = resolveTopics(posted).filter((id) => mayPickTag(actor, 'topic', id));
  if (chosen.length > TOPICS_MAX) return 'many';
  const held = chosen.filter((id) => stored.includes(id));
  const next = tagIds([...hidden, ...held, ...chosen.filter((id) => !stored.includes(id)).slice(0, Math.max(0, TOPICS_MAX - hidden.length - held.length))]);
  return JSON.stringify(next) === JSON.stringify(stored) ? null : next;
}

/** The same for the series and part: a series the person cannot see is never replaced or removed. */
function seriesChoice(cur: Draft, posted: number | undefined, part: number | null | undefined, actor: Actor | null): { id: number; part: number | null } | null {
  if (posted === undefined) return null;
  const stored = draftSeries(cur);
  if (stored.id && !mayPickTag(actor, 'series', stored.id)) return null;
  if (posted === 0) return stored.id ? { id: 0, part: null } : null;
  if (posted !== stored.id && !mayPickTag(actor, 'series', posted)) return null;
  const number = part ?? (posted === stored.id ? stored.part : null) ?? nextPart(posted);
  return posted === stored.id && number === stored.part ? null : { id: posted, part: number };
}

export interface TagPickerState {
  /** The topic ids and series shown to this person as chosen; series '' = none or one they may not see. */
  topics: number[];
  series: string;
  part: string;
  topicsNote: string;
  seriesNote: string;
}

export function tagPickerState(actor: Actor | null | undefined, draft: TaggedDraft): TagPickerState {
  const topics = draftTopicIds(draft).filter((id) => mayPickTag(actor, 'topic', id));
  const hidden = topics.filter((id) => getTag('topic', id)!.hidden).map((id) => `“${getTag('topic', id)!.name}”`);
  const topicsNote = hidden.length ? `${hidden.join(' and ')} ${hidden.length === 1 ? 'is a hidden topic' : 'are hidden topics'}, so readers don’t see ${hidden.length === 1 ? 'it' : 'them'} until shown.` : '';
  const series = draftSeries(draft);
  if (!series.id || !mayPickTag(actor, 'series', series.id)) return { topics, series: '', part: '', topicsNote, seriesNote: '' };
  const seriesNote = [
    getTag('series', series.id)!.hidden ? 'This series is hidden, so readers don’t see it until it is shown.' : '',
    series.part && partTaken(series.id, series.part, draft.slug, draftTranslation(draft.id).set) ? `Another live story is also part ${series.part} of this series. The two are ordered by date, earlier first.` : '',
  ].filter(Boolean).join(' ');
  return { topics, series: String(series.id), part: series.part ? String(series.part) : '', topicsNote, seriesNote };
}

export type RevisionRestoreResult = { ok: true; updatedAt: number; warnings: string[]; replacedKept: boolean } | Failure;
export function restoreDraftRevision(id: number, expected: number, revisionId: number, userId: number): RevisionRestoreResult {
  return tx((): RevisionRestoreResult => {
    const cur = getDraft(id);
    if (!cur) return fail('invalid', 'draft_gone');
    if (!userMayDraft(userId, 'draft.view', id)) return fail('invalid', 'draft_gone');
    if (!isEditable(cur)) return fail('locked', 'closed');
    const no = refused(userId, 'draft.edit', id);
    if (no) return no;
    if (cur.modulesUnreadable) return fail('invalid', 'modules_newer');
    if (cur.updatedAt !== expected) return CONFLICT;
    const snapshot = readDraftRevision(id, revisionId);
    if (!snapshot) return fail('invalid', 'revision_gone');
    if (readStoredStoryBlocks(snapshot.fields.storyBlocks ?? []) === null) return fail('invalid', 'modules_newer_revision');
    const current = editorialSnapshot(id, cur);
    const byKey = new Map(current.photos.map((p) => [p.key, p]));
    // A photo replaced since the revision has a new media_key; follow the recorded lineage so the slot (place, references, metadata) survives.
    const aliasOf = getDb().prepare('SELECT new_key FROM draft_photo_key_aliases WHERE old_key = ? AND draft_id = ?');
    let usedNewerFile = false;
    snapshot.photos = snapshot.photos.map((p) => {
      let key = p.key;
      for (let hops = 0; hops < 50 && !byKey.has(key); hops++) {
        const next = aliasOf.get(key, id) as { new_key: string } | undefined;
        if (!next) break;
        key = next.new_key;
      }
      if (key !== p.key && byKey.has(key)) { usedNewerFile = true; return { ...p, key }; }
      return p;
    });
    const oldToCurrent = new Map(snapshot.photos.flatMap((p) => { const match = byKey.get(p.key); return match ? [[p.id, match] as const] : []; }));
    const ordered = [...snapshot.photos.flatMap((p) => byKey.has(p.key) ? [byKey.get(p.key)!] : []), ...current.photos.filter((p) => !snapshot.photos.some((old) => old.key === p.key))];
    let removedReferences = false;
    const blocks = mapStoryPhotos(normalizeStoryBlocks(snapshot.fields.storyBlocks ?? []), (p) => {
      if (p.photoId === undefined) return p;
      const match = oldToCurrent.get(p.photoId);
      if (!match) { removedReferences = true; return null; }
      return { ...p, photoId: match.id };
    });
    const markers = snapshot.fields.storyBlocks?.length ? { body: snapshot.fields.body, missing: false } : restoreMediaMarkers(snapshot.fields.body, snapshot.photos.map((p) => p.key), ordered.map((p) => p.key));
    // An older revision has no issue (null); an issue deleted since is dropped rather than failing the restore.
    const snapshotIssue = normalizeRef(snapshot.fields.newsletterIssue);
    const fields = { ...snapshot.fields, body: markers.body, storyBlocks: blocks, newsletterIssue: snapshotIssue && issueExists(snapshotIssue.number) ? snapshotIssue : null, keyPoints: normalizeKeyPoints(snapshot.fields.keyPoints) }; // an older revision has no key points: restores to none
    const alts = new Map<number, string>(), focus = new Map<number, PhotoCrop>(), captions = new Map<number, string>();
    for (const p of snapshot.photos) { const match = byKey.get(p.key); if (match) { alts.set(match.id, p.alt); captions.set(match.id, p.caption ?? ''); focus.set(match.id, { focalX: p.focalX, focalY: p.focalY, zoom: p.zoom, fit: p.fit ?? 'cover', fitFill: p.fitFill ?? 'blur' }); } } // a pre-027 revision restores the default fit
    // Author profile (issue #184) and church page (issue #185): restoring is not choosing, so it bypasses the picker's rule. A
    // revision from before them keeps the current link; an entry deleted since is dropped.
    const { authorId: was, churchId: wasChurch, topics: wasTopics, seriesId: wasSeries, seriesPart: wasPart, ...rest } = fields as typeof fields & { authorId?: number | null; churchId?: number | null };
    // A conference or group retired since (or the feature off) can't be restored: the draft keeps the one it has.
    const was267 = rest.groupKey;
    const keptGroup = was267 !== undefined && !groupAllowed(was267, draftGroup(id));
    if (keptGroup) delete rest.groupKey;
    const saved = saveDraftInTransaction(id, expected, rest, alts, userId, fields.photoLayout, focus, true, captions);
    if (!saved.ok) return saved;
    // Issue #271: words a machine wrote come back as that, whatever the draft is now, and as checked only when they had been
    // and the person may check. A revision that doesn't say, or was written by a person, leaves the draft's own mark.
    if (snapshot.machine) {
      markMachine(id, true);
      if (snapshot.machine === 'checked' && userMay(userId, 'translation.check')) markChecked(id, saved.updatedAt, userId);
      else carryCheck(id, false);
    }
    // The snapshot holds the effective choice. Writing it only when it differs leaves a draft that follows its story alone.
    if (was !== undefined) {
      const want = was && getAuthor(was) ? was : 0;
      const now = draftAuthorId(getDraft(id)!);
      if (want !== now && !hiddenLink('author', loadActor(userId), now)) writeDraftAuthor(id, want);
    }
    if (wasChurch !== undefined) {
      const want = wasChurch && getChurch(wasChurch) ? wasChurch : 0;
      const now = draftChurchId(getDraft(id)!);
      if (want !== now && !hiddenLink('church', loadActor(userId), now)) writeDraftChurch(id, want);
    }
    // Topics and series (issue #190), the same way: merged topics read as their target, deleted entries are dropped, and
    // ones this person cannot see stay as they are.
    if (wasTopics !== undefined) {
      const actor = loadActor(userId), now = draftTopicIds(getDraft(id)!);
      const hidden = now.filter((t) => !mayPickTag(actor, 'topic', t));
      const next = tagIds([...hidden, ...resolveTopics(wasTopics).filter((t) => mayPickTag(actor, 'topic', t)).slice(0, TOPICS_MAX - hidden.length)]);
      if (JSON.stringify(next) !== JSON.stringify(now)) writeDraftTopics(id, next);
    }
    if (wasSeries !== undefined) {
      const actor = loadActor(userId), now = draftSeries(getDraft(id)!);
      const want = wasSeries && getTag('series', wasSeries) ? { id: wasSeries, part: wasPart ?? null } : { id: 0, part: null };
      if ((want.id !== now.id || want.part !== now.part) && (!now.id || mayPickTag(actor, 'series', now.id)) && (!want.id || want.id === now.id || mayPickTag(actor, 'series', want.id))) writeDraftSeries(id, want.id, want.part);
    }
    const position = getDb().prepare('UPDATE draft_photos SET position=? WHERE draft_id=? AND id=?');
    ordered.forEach((p, index) => position.run(index, id, p.id));
    const missing = removedReferences || markers.missing || snapshot.photos.some((p) => !byKey.has(p.key));
    audit('draft.revision_restore', { userId, target: `draft:${id}`, detail: { revisionId, missingMedia: missing } });
    const warnings = missing ? ['Some older photos are no longer available. Missing module references were removed; review inline markers and the first photo or flyer before publishing.'] : [];
    if (keptGroup && groupsOn()) warnings.push(`The ${groupWord().toLowerCase()} this version had can’t be chosen any more, so the draft keeps the one it has now.`);
    return { ok: true, updatedAt: saved.updatedAt, warnings, replacedKept: usedNewerFile };
  });
}

export type OpResult = { ok: true; updatedAt: number; warning?: 'markers'; noop?: boolean } | Failure;

/** Max photos a draft may hold. */
export function photoCount(draftId: number): number {
  return Number((getDb().prepare('SELECT COUNT(*) AS c FROM draft_photos WHERE draft_id = ?').get(draftId) as { c: number }).c);
}

export const uploadsRoot = () => path.join(dataDir(), 'uploads');

/** Resolve a stored relative upload path to a file, or null when it would leave the uploads folder. */
export function uploadFile(rel: string): string | null {
  const root = path.resolve(uploadsRoot());
  const full = path.resolve(root, rel);
  return full.startsWith(root + path.sep) ? full : null;
}

/** Write an upload to disk under a random name; returns the relative path to store. */
export function writeUpload(draftId: number, bytes: Uint8Array, ext: string): string {
  // Every photo is stored without its hidden information (photo-clean.mjs). Callers clean first to report a refusal
  // nicely; this is the backstop, so a new way in cannot forget it. An unclean photo throws.
  bytes = mustClean(bytes);
  const rel = `${draftId}/${randomBytes(16).toString('hex')}.${ext}`;
  const full = uploadFile(rel)!;
  fs.mkdirSync(path.dirname(full), { recursive: true, mode: 0o700 });
  try { fs.writeFileSync(full, bytes, { mode: 0o600 }); }
  catch (err) { fs.rmSync(full, { force: true }); throw err; }
  return rel;
}

function removeUploadFiles(rels: (string | null)[]): void {
  for (const rel of rels) {
    const full = rel ? uploadFile(rel) : null;
    if (full) fs.rmSync(full, { force: true });
  }
}

/** Add uploaded photos (already validated and written to disk). On a conflict the files are removed again. */
/** `wanted` is asked inside the transaction: false when the page has since been told this upload will not happen. */
export function addUploadedPhotos(draftId: number, expected: number, userId: number, files: { rel: string; ext: string }[], wanted: () => boolean = () => true): OpResult & { photoIds?: number[] } {
  let res: OpResult & { photoIds?: number[] };
  try { res = tx((): OpResult & { photoIds?: number[] } => {
    const no = refused(userId, 'draft.edit', draftId);
    if (no) return no;
    if (hasUnreadableModules(draftId)) return fail('invalid', 'modules_newer');
    if (!wanted()) return fail('invalid', 'upload_given_up');
    const v = takeVersion(draftId, expected, userId);
    if (v === null) return lockFailure(draftId);
    if (files.length) recordDraftRevision(draftId, userId, editorialSnapshot(draftId, getDraft(draftId)!, expected));
    const start = Number((getDb().prepare('SELECT COALESCE(MAX(position) + 1, 0) AS p FROM draft_photos WHERE draft_id = ?').get(draftId) as { p: number }).p);
    const ins = getDb().prepare('INSERT INTO draft_photos (draft_id, path, ext, position, created_at) VALUES (?, ?, ?, ?, ?)');
    const photoIds = files.map((f, i) => Number(ins.run(draftId, f.rel, f.ext, start + i, Date.now()).lastInsertRowid));
    return { ok: true, updatedAt: v, photoIds };
  });
  } catch (err) { removeUploadFiles(files.map((f) => f.rel)); throw err; }
  if (!res.ok) removeUploadFiles(files.map((f) => f.rel));
  return res;
}

/**
 * Add one photo copied from the library (issue #183, media-library.ts). Same checks, version lock and revision as an upload,
 * plus the photo limit inside the transaction. `words` is asked inside it too: null = the library no longer shows it.
 * The draft's photo credit is one per story, so the library's is used only when the draft has none.
 */
export function addLibraryPhoto(draftId: number, expected: number, userId: number, file: { rel: string; ext: string; sha: string }, words: () => { alt: string; caption: string; credit: string } | null, ip?: string): OpResult & { photoId?: number } {
  return tx((): OpResult & { photoId?: number } => {
    const no = refused(userId, 'draft.edit', draftId) ?? (userMay(userId, 'media.use') ? null : FORBIDDEN);
    if (no) return no;
    if (hasUnreadableModules(draftId)) return fail('invalid', 'modules_newer');
    const w = words();
    if (!w) return fail('invalid', 'library_gone');
    if (photoCount(draftId) >= LIMITS.maxPhotos) return fail('invalid', 'photo_limit');
    const v = takeVersion(draftId, expected, userId);
    if (v === null) return lockFailure(draftId);
    const before = getDraft(draftId)!;
    recordDraftRevision(draftId, userId, editorialSnapshot(draftId, before, expected));
    const position = Number((getDb().prepare('SELECT COALESCE(MAX(position) + 1, 0) AS p FROM draft_photos WHERE draft_id = ?').get(draftId) as { p: number }).p);
    const photoId = Number(getDb().prepare('INSERT INTO draft_photos (draft_id, path, ext, alt, caption, position, created_at, library_sha) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(draftId, file.rel, file.ext, w.alt, w.caption, position, Date.now(), file.sha).lastInsertRowid);
    if (w.credit && !before.photoCredit.trim()) getDb().prepare('UPDATE drafts SET photo_credit = ? WHERE id = ?').run(w.credit, draftId);
    audit('draft.photo_library', { userId, target: `draft:${draftId}`, ip, detail: { photoId, sha256: file.sha } });
    return { ok: true, updatedAt: v, photoId };
  });
}

/** The library picture a draft photo was copied from, if any. */
export function librarySource(draftId: number, photoId: number): string | null {
  const r = getDb().prepare('SELECT library_sha FROM draft_photos WHERE id = ? AND draft_id = ?').get(photoId, draftId) as { library_sha: string | null } | undefined;
  return r?.library_sha ?? null;
}

function lockFailure(draftId: number): OpResult {
  const cur = getDb().prepare('SELECT status FROM drafts WHERE id = ?').get(draftId) as { status: DraftStatus } | undefined;
  if (cur && !isEditable({ status: cur.status })) return fail('locked', 'closed');
  return CONFLICT;
}

/**
 * Moves an unchanged draft on by one version (issue #222): an upload sent under `expected` can then no longer be added,
 * even by a server that has restarted since. No content changes, but `updated_by` is the person who asked, as after a
 * save, so the agent treats the draft as touched. Null when the draft has changed or may not be.
 */
export function giveUpUpload(draftId: number, expected: number, userId: number): number | null {
  return tx(() => (refused(userId, 'draft.edit', draftId) ? null : takeVersion(draftId, expected, userId, '', true)));
}

/** Reorder, set the lead image, or delete one photo, under the same version check as a save. `ctx.ip` is for the audit entry written in the same transaction. */
export function changePhoto(draftId: number, expected: number, userId: number, op: 'up' | 'down' | 'lead' | 'delete' | 'move', photoId: number, toPosition?: number, ctx: { ip?: string } = {}): OpResult {
  let removed: string | null = null;
  let warning: 'markers' | undefined;
  const res = tx((): OpResult => {
    const no = refused(userId, 'draft.edit', draftId);
    if (no) return no;
    if (hasUnreadableModules(draftId)) return fail('invalid', 'modules_newer');
    const photos = listPhotos(draftId);
    const i = photos.findIndex((p) => p.id === photoId);
    if (i === -1) return fail('invalid', 'photo_gone');
    const order = photos.map((p) => p.id);
    if (op === 'lead') {
      order.splice(i, 1);
      order.unshift(photoId);
    } else if (op === 'move') {
      // Drag and drop: toPosition is 1-based. Anything out of range is clamped to the ends.
      const target = Math.min(order.length, Math.max(1, Math.trunc(toPosition ?? i + 1))) - 1;
      order.splice(i, 1);
      order.splice(target, 0, photoId);
    } else if (op !== 'delete') {
      const j = op === 'up' ? i - 1 : i + 1;
      if (j >= 0 && j < order.length) [order[i], order[j]] = [order[j], order[i]];
    }
    if (op !== 'delete' && order.every((id, pos) => id === photos[pos].id)) {
      // Nothing moves: no version bump, revision or audit entry, but a stale page or closed draft is still refused.
      const cur = getDraft(draftId);
      if (!cur || !isEditable(cur)) return lockFailure(draftId);
      return cur.updatedAt === expected ? { ok: true, updatedAt: expected, noop: true } : CONFLICT;
    }
    const v = takeVersion(draftId, expected, userId);
    if (v === null) return lockFailure(draftId);
    const before = editorialSnapshot(draftId, getDraft(draftId)!, expected);
    if (op === 'delete') {
      order.splice(i, 1);
      removed = photos[i].path;
      getDb().prepare('DELETE FROM draft_photos WHERE id = ?').run(photoId);
      getDb().prepare('DELETE FROM draft_photo_key_aliases WHERE new_key = ? AND draft_id = ?').run(before.photos[i].key, draftId); // lineage of a deleted photo is never needed again
      const blocks = getDraft(draftId)?.storyBlocks ?? [];
      if (storyBlockPhotos(blocks).some((b) => b.photoId === photoId)) {
        const kept = mapStoryPhotos(blocks, (p) => p.photoId === photoId ? null : p);
        getDb().prepare('UPDATE drafts SET story_blocks = ?, body = ? WHERE id = ?').run(JSON.stringify(kept), storyBlocksToMarkdown(kept), draftId);
      }
    }
    const set = getDb().prepare('UPDATE draft_photos SET position = ? WHERE id = ?');
    order.forEach((id, pos) => set.run(pos, id));
    warning = remapMarkersAfterReorder(draftId, before.photos.map((p) => p.key), order);
    if (!sameContent(before, editorialSnapshot(draftId, getDraft(draftId)!))) recordDraftRevision(draftId, userId, before);
    if (op !== 'delete') audit('draft.photo_move', { userId, target: `draft:${draftId}`, ip: ctx.ip, detail: op === 'move' ? { op, to: toPosition } : { op } });
    return { ok: true, updatedAt: v };
  });
  if (res.ok && removed) removeUploadFiles([removed]);
  return res.ok && warning ? { ...res, warning } : res;
}

/**
 * {{photo N}} markers count positions, so a reorder or delete must rewrite them to follow their photos (by stable media_key,
 * through the Markdown AST so code, links and escaped examples stay inert). Module stories use photo IDs and need nothing.
 * Returns 'markers' when a marker changed meaning and needs a look (a gallery shrank or could not be kept, a deleted photo's
 * marker became "missing"). Call inside tx().
 */
function remapMarkersAfterReorder(draftId: number, oldKeys: string[], newOrder: number[]): 'markers' | undefined {
  const draft = getDraft(draftId);
  if (!draft || draft.storyBlocks?.length) return undefined;
  const keyOf = new Map((getDb().prepare('SELECT id, media_key FROM draft_photos WHERE draft_id = ?').all(draftId) as { id: number; media_key: string }[]).map((r) => [Number(r.id), String(r.media_key)]));
  const mapped = restoreMediaMarkers(draft.body, oldKeys, newOrder.map((id) => keyOf.get(id)!), { reorder: true });
  if (mapped.body !== draft.body) getDb().prepare('UPDATE drafts SET body = ? WHERE id = ?').run(mapped.body, draftId);
  return mapped.missing ? 'markers' : undefined;
}

/**
 * Replace the file in one slot (issue 87). The slot keeps its id, position, alt, caption and crop; it gets a new media_key so
 * revisions can tell the two files apart, so markers and modules (which follow the slot, not the file) keep pointing at it.
 * The old key is recorded as an alias of the new one so restoring an older revision still finds the slot.
 * The new file is already on disk; it is removed again on any failure, and the old upload only after the commit.
 */
export function replacePhotoFile(draftId: number, expected: number, userId: number, photoId: number, file: { rel: string; ext: string }, ctx: { ip?: string } = {}): OpResult {
  let old: string | null = null;
  let res: OpResult;
  try { res = tx((): OpResult => {
    const no = refused(userId, 'draft.edit', draftId);
    if (no) return no;
    if (hasUnreadableModules(draftId)) return fail('invalid', 'modules_newer');
    const row = getDb().prepare('SELECT path, media_key FROM draft_photos WHERE id = ? AND draft_id = ?').get(photoId, draftId) as { path: string | null; media_key: string } | undefined;
    if (!row) return fail('invalid', 'photo_gone');
    const v = takeVersion(draftId, expected, userId);
    if (v === null) return lockFailure(draftId);
    recordDraftRevision(draftId, userId, editorialSnapshot(draftId, getDraft(draftId)!, expected));
    old = row.path;
    const newKey = randomBytes(16).toString('hex');
    getDb().prepare('UPDATE draft_photos SET path = ?, url = NULL, ext = ?, media_key = ?, created_at = ?, library_sha = NULL WHERE id = ? AND draft_id = ?').run(file.rel, file.ext, newKey, Date.now(), photoId, draftId);
    getDb().prepare('UPDATE draft_photo_key_aliases SET new_key = ? WHERE new_key = ? AND draft_id = ?').run(newKey, row.media_key, draftId);
    getDb().prepare('INSERT INTO draft_photo_key_aliases (old_key, new_key, draft_id) VALUES (?, ?, ?)').run(row.media_key, newKey, draftId);
    audit('draft.photo_replace', { userId, target: `draft:${draftId}`, ip: ctx.ip });
    return { ok: true, updatedAt: v };
  });
  } catch (err) { removeUploadFiles([file.rel]); throw err; }
  if (!res.ok) removeUploadFiles([file.rel]);
  else if (old) removeUploadFiles([old]);
  return res;
}

/** Replace a draft's photos (used when a published story is loaded into the editor). Call inside tx(). */
export function replacePhotos(draftId: number, photos: { url: string; alt: string; caption: string; focalX?: number; focalY?: number; zoom?: number; fit?: PhotoFit; fitFill?: PhotoFitFill }[]): string[] {
  const old = listPhotos(draftId).map((p) => p.path).filter((p): p is string => !!p);
  const before = keysByUrl(draftId);
  getDb().prepare('DELETE FROM draft_photos WHERE draft_id = ?').run(draftId);
  const ins = getDb().prepare('INSERT INTO draft_photos (draft_id, url, alt, caption, position, created_at, focal_x, focal_y, zoom, fit, fit_fill) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  photos.forEach((p, i) => ins.run(draftId, p.url, p.alt, p.caption, i, Date.now(), p.focalX ?? 50, p.focalY ?? 50, p.zoom ?? 1, p.fit ?? 'cover', p.fitFill ?? 'blur'));
  followPhotos(draftId, before, keysByUrl(draftId));
  return old;
}

const keysByUrl = (draftId: number): Map<string, string> =>
  new Map((getDb().prepare("SELECT url, media_key FROM draft_photos WHERE draft_id = ? AND url IS NOT NULL").all(draftId) as { url: string; media_key: string }[]).map((r) => [r.url, r.media_key]));

/** The same published photo under a new key (issue #274): a design and an older revision still find it. */
function followPhotos(draftId: number, before: Map<string, string>, after: Map<string, string>): void {
  for (const [url, was] of before) {
    const now = after.get(url);
    if (!now || now === was) continue;
    getDb().prepare('UPDATE draft_photo_key_aliases SET new_key = ? WHERE new_key = ? AND draft_id = ?').run(now, was, draftId);
    getDb().prepare('INSERT OR REPLACE INTO draft_photo_key_aliases (old_key, new_key, draft_id) VALUES (?, ?, ?)').run(was, now, draftId);
  }
}

export { removeUploadFiles };

/** Mark a draft rejected (optional internal note). Works from new or in_review. */
export function rejectDraft(id: number, expected: number, userId: number, note: string): OpResult {
  return tx((): OpResult => {
    const no = refused(userId, 'draft.reject', id);
    if (no) return no;
    const now = Date.now();
    const r = getDb()
      .prepare("UPDATE drafts SET assignee_id = NULL, assigned_by = NULL, assigned_at = NULL, due_date = NULL, work_version = work_version + 1, publish_at = NULL, publish_at_by = NULL, publish_claimed_at = NULL, publish_fail_count = 0, publish_error = NULL, publish_error_at = NULL, status = 'rejected', reject_note = ?, rejected_at = ?, updated_at = ?, updated_by = ? WHERE id = ? AND updated_at = ? AND status IN ('new', 'in_review')")
      .run(note || null, now, Math.max(now, expected + 1), userId, id, expected);
    return Number(r.changes) === 1 ? { ok: true, updatedAt: Math.max(now, expected + 1) } : lockFailure(id);
  });
}

/** Restoring a rejected draft returns it to in_review. */
export function restoreDraft(id: number, expected: number, userId: number): OpResult {
  return tx((): OpResult => {
    const no = refused(userId, 'draft.restore', id);
    if (no) return no;
    const now = Date.now();
    const next = Math.max(now, expected + 1);
    const r = getDb()
      .prepare("UPDATE drafts SET status = 'in_review', rejected_at = NULL, updated_at = ?, updated_by = ? WHERE id = ? AND updated_at = ? AND status = 'rejected'")
      .run(next, userId, id, expected);
    if (Number(r.changes) !== 1) return CONFLICT;
    setReviewState(id, 'submitted'); // issue #179: a restored draft waits for review again
    return { ok: true, updatedAt: next };
  });
}

/** The marker stored in drafts.published_commit for a story published to the database (the column predates the move off git). */
export const DB_PUBLISH_MARKER = 'db';

/**
 * Publish the draft row: under the version check (updated_at must still be `expected`, the draft still new / in
 * review) mark it published, take the slug (the unique index refuses a slug another draft holds) and move the
 * version forward. Call inside the same transaction that writes the story, so both happen or neither does.
 * Throws only on a database error; a lost race is returned as a Failure.
 */
export function publishDraftRow(id: number, expected: number, info: { slug: string; userId: number }, scheduled?: { now: number }): { ok: true; updatedAt: number; firstPublish: boolean } | Failure {
  const now = Date.now();
  const next = Math.max(now, expected + 1);
  // Issue #177: the actor must be allowed to publish this draft. An inactive scheduler is left to the guard below, which names it.
  const actor = loadActor(info.userId);
  if (!(scheduled && actor?.status !== 'active') && !can(actor, 'draft.publish', loadDraftItem(id))) {
    return scheduled ? fail('forbidden', 'schedule_owner_not_allowed') : FORBIDDEN;
  }
  try {
    // issue #121: every draft records its first publish here, in the publish transaction, whether or not an email will be sent.
    const firstPublish = (getDb().prepare('SELECT submitter_notified_at FROM drafts WHERE id = ?').get(id) as { submitter_notified_at: number | null } | undefined)?.submitter_notified_at == null;
    const r = getDb()
      .prepare("UPDATE drafts SET assignee_id = NULL, assigned_by = NULL, assigned_at = NULL, due_date = NULL, work_version = work_version + 1, submitter_notified_at = COALESCE(submitter_notified_at, ?), publish_at = NULL, publish_at_by = NULL, publish_claimed_at = NULL, publish_fail_count = 0, publish_error = NULL, publish_error_at = NULL, suggested_publish_at = NULL, status = 'published', slug = ?, published_commit = ?, published_at = ?, published_by = ?, updated_at = ?, updated_by = ?, rejected_at = NULL, unpublished_at = NULL, studio_overwrote_at = NULL, published_via_studio = 0, review_state = 'draft', review_version = NULL, review_note = NULL, review_note_by = NULL, review_note_at = NULL, translation_checked_version = CASE WHEN translation_checked_version = updated_at THEN ? ELSE NULL END WHERE id = ? AND updated_at = ? AND status IN ('new', 'in_review')" + (scheduled ? ' AND publish_at IS NOT NULL AND publish_at <= ? AND studio_overwrote_at IS NULL AND EXISTS (SELECT 1 FROM users WHERE users.id = drafts.publish_at_by AND ' + activeSql('users') + ')' : ''))
      .run(now, info.slug, DB_PUBLISH_MARKER, now, info.userId, next, info.userId, next, id, expected, ...(scheduled ? [scheduled.now] : []));
    if (Number(r.changes) === 1) return { ok: true, updatedAt: next, firstPublish };
    if (scheduled) {
      // The scheduler's guard (issue #124): said no, so find out why, inside this same transaction.
      const cur = getDb().prepare("SELECT status, publish_at, studio_overwrote_at, (SELECT " + statusSql('users') + " FROM users WHERE users.id = drafts.publish_at_by) AS owner_status FROM drafts WHERE id = ?").get(id) as { status: string; publish_at: number | null; studio_overwrote_at: number | null; owner_status: string | null } | undefined;
      if (cur && (cur.status === 'new' || cur.status === 'in_review')) {
        if (cur.studio_overwrote_at !== null) return fail('conflict', 'schedule_studio_overwrote');
        if (cur.publish_at === null || cur.publish_at > scheduled.now) return fail('conflict', 'schedule_not_due');
        if (cur.owner_status !== 'active') return fail('conflict', 'schedule_owner_inactive');
      }
    }
    return lockFailure(id) as Failure;
  } catch (err) {
    if (/UNIQUE/i.test(err instanceof Error ? err.message : '')) return fail('conflict', 'slug_taken');
    throw err;
  }
}

/**
 * After a publish the photos live in the database's media folder. Turn the published uploads into site images (so the draft
 * still shows them) and delete the uploaded files and folder. `published` maps photo id -> public path.
 */
export function retireUploads(draftId: number, published: Map<number, string>): void {
  const rows = listPhotos(draftId).filter((p) => p.path && published.has(p.id));
  if (!rows.length) return;
  tx(() => {
    const upd = getDb().prepare('UPDATE draft_photos SET url = ?, path = NULL, ext = NULL WHERE id = ?');
    for (const p of rows) upd.run(published.get(p.id)!, p.id);
  });
  removeUploadFiles(rows.map((p) => p.path));
  const dir = uploadFile(String(draftId));
  if (dir) {
    try {
      fs.rmdirSync(dir); // only when empty
    } catch {
      /* other uploads remain */
    }
  }
}

/** After an unpublish the story's draft goes back to in review, keeping its slug so publishing again restores it. */
export function markUnpublished(slug: string, userId: number): void {
  const now = Date.now();
  // A schedule must not republish a story a person just took down (issue #124).
  for (const r of getDb().prepare('SELECT id, publish_at FROM drafts WHERE slug = ? AND publish_at IS NOT NULL').all(slug) as { id: number; publish_at: number }[]) {
    getDb().prepare('UPDATE drafts SET publish_at = NULL, publish_at_by = NULL, publish_claimed_at = NULL, publish_fail_count = 0, publish_error = NULL, publish_error_at = NULL WHERE id = ?').run(r.id);
    audit('draft.unschedule', { userId, target: `draft:${r.id}`, detail: { reason: 'unpublished', was: new Date(r.publish_at).toISOString() } });
  }
  getDb()
    // Issue #179: a story back from the site waits for review; an open draft loses any approval.
    .prepare("UPDATE drafts SET status = CASE WHEN status = 'published' THEN 'in_review' ELSE status END, review_state = CASE WHEN status = 'published' OR review_state = 'approved' THEN 'submitted' ELSE review_state END, review_version = NULL, unpublished_at = ?, translation_checked_version = CASE WHEN translation_checked_version = updated_at THEN MAX(?, updated_at + 1) ELSE translation_checked_version END, updated_at = MAX(?, updated_at + 1), updated_by = ? WHERE slug = ?")
    .run(now, now, now, userId, slug);
}

/**
 * A person's bulk edit of a live story's metadata (issue #89): keep the linked, closed (published) draft in step, so a later
 * Unpublish returns it to review with the edited section, category, featured flag and date instead of stale ones. Call inside
 * the transaction that wrote the story. Open drafts are never touched (the bulk edit refuses those stories).
 */
export function syncPublishedDraftFields(slug: string, draftId: number | undefined, f: { section: string; area: string; column: string; additionalSections: string[]; featured?: boolean; date: string; announcement?: Announcement | null; clearsType?: boolean; group?: string }): void {
  const now = Date.now();
  // `announcement` undefined keeps the closed draft's value; null or an object (a bulk content-type change, issue #154) replaces it.
  getDb()
    .prepare("UPDATE drafts SET section = ?, area = ?, story_column = ?, additional_sections = ?, extra_sections = ?, featured = COALESCE(?, featured), date = ?, announcement = CASE WHEN ? THEN ? ELSE announcement END, content_type = CASE WHEN ? THEN '' ELSE content_type END, content_details = CASE WHEN ? THEN NULL ELSE content_details END, translation_checked_version = CASE WHEN translation_checked_version = updated_at THEN MAX(?, updated_at + 1) ELSE translation_checked_version END, updated_at = MAX(?, updated_at + 1) WHERE status = 'published' AND (slug = ? OR id = ?)")
    .run(f.section, f.area, '', ...splitAdditionalSections(f.additionalSections), f.featured === undefined ? null : f.featured ? 1 : 0, f.date, f.announcement === undefined ? 0 : 1, f.announcement === undefined ? null : announcementJson(f.announcement), f.clearsType ? 1 : 0, f.clearsType ? 1 : 0, now, now, slug, draftId ?? -1);
  // Issue #267: a changed conference or group is the story's; the closed draft follows it again.
  if (f.group !== undefined) getDb().prepare("UPDATE drafts SET group_key = NULL WHERE status = 'published' AND (slug = ? OR id = ?)").run(slug, draftId ?? -1);
}

let lastCleanup = 0;
/**
 * Deletes the photos of drafts rejected more than 30 days ago (the draft text stays). Cheap and
 * idempotent; called when the inbox opens, at most once a day per server process.
 */
export function cleanupRejectedPhotos(now = Date.now(), force = false): number {
  // Seeing the dashboard as a role (issue #245) is read only: a list opened then deletes nothing.
  if (viewingNow()) return 0;
  if (!force && now - lastCleanup < 24 * 60 * 60 * 1000) return 0;
  lastCleanup = now;
  const cutoff = now - REJECTED_PHOTO_DAYS * 24 * 60 * 60 * 1000;
  const photos = getDb()
    .prepare("SELECT ph.id, ph.path FROM draft_photos ph JOIN drafts d ON d.id = ph.draft_id WHERE d.status = 'rejected' AND d.rejected_at IS NOT NULL AND d.rejected_at < ?")
    .all(cutoff) as { id: number; path: string | null }[];
  if (!photos.length) return 0;
  removeUploadFiles(photos.map((p) => p.path));
  const del = getDb().prepare('DELETE FROM draft_photos WHERE id = ?');
  for (const p of photos) del.run(p.id);
  return photos.length;
}

/** story.edit in every one of these sections (those that exist), for the live story's group and the draft's, or EditorError. */
function requireStoryRights(userId: number, sections: (string | null | undefined)[], slug: string | null = null, draftGroup?: string): void {
  const createdBy = storyCreator(slug), groups = new Set([storyGroup(slug), ...(draftGroup === undefined ? [] : [draftGroup])]);
  if (![...groups].every((group) => sections.every((section) => section == null || userMay(userId, 'story.edit', { section, group, createdBy })))) throw new EditorError('not_allowed');
}

/** Put a live story's current content into an existing draft (a draft linked to that slug) and reopen it. */
export function reloadDraftFromStory(id: number, userId: number, f: DraftFields, photos: { url: string; alt: string; caption: string; focalX?: number; focalY?: number; zoom?: number; fit?: PhotoFit; fitFill?: PhotoFitFill }[]): void {
  const old = tx(() => {
    // Read inside the transaction: the draft's stored section and the live story's (issue #178).
    const stored = getDb().prepare('SELECT d.section AS draft, d.featured AS kept, d.slug, s.section AS live, s.featured AS featured, ' + DRAFT_GROUP_SQL + ' AS in_group FROM drafts d LEFT JOIN stories s ON s.slug = d.slug WHERE d.id = ?').get(id) as { in_group: string; draft: string; kept: number; slug: string | null; live: string | null; featured: number | null } | undefined;
    requireStoryRights(userId, [f.section, stored?.draft, stored?.live], stored?.slug ?? null, stored?.in_group);
    // Featured (issue #178): someone who may not set it never changes the draft's value, so an Editor's choice that is not
    // applied yet survives a reload (and is shown as a difference). Anyone else gets the story's value, read here.
    const may = userMay(userId, 'story.feature', storyItem(stored?.slug, f.section));
    const featured = !may && stored ? stored.kept === 1 : stored?.featured == null ? f.featured : stored.featured === 1;
    return resetDraftFromStory(id, userId, { ...f, featured }, photos);
  });
  removeUploadFiles(old);
}

/** Caller owns the transaction and removes returned superseded uploads only after COMMIT. */
export function resetDraftFromStory(id: number, userId: number | null, f: DraftFields, photos: { url: string; alt: string; caption: string; focalX?: number; focalY?: number; zoom?: number; fit?: PhotoFit; fitFill?: PhotoFitFill }[]): string[] {
    if (hasUnreadableModules(id)) throw new EditorError('modules_newer');
    const now = Date.now();
    const wasChecked = userId !== null && userMay(userId, 'translation.check') && draftTranslation(id).checked; // issue #271: as in takeVersion
    getDb()
      .prepare(
        "UPDATE drafts SET status = 'in_review', rejected_at = NULL, studio_overwrote_at = NULL, title = ?, dek = ?, section = ?, area = ?, story_column = ?, author = ?, author_title = ?, church = ?, date = ?, photo_credit = ?, photo_layout = ?, featured = ?, body = ?, updated_at = MAX(?, updated_at + 1), updated_by = ? WHERE id = ?",
      )
      .run(f.title, f.dek, f.section, f.area, '', f.author, f.authorTitle, f.church, f.date, f.photoCredit, f.photoLayout, f.featured ? 1 : 0, f.body, now, userId, id);
    writeDraftDesign(id, f.storyDesign, f.dropCap);
    if (f.contentType === undefined) copyStoryType(id); else writeDraftType(id, f.contentType, f.liveDetails ?? null);
    writeDraftExtras(id, f.document ?? null, f.episode ?? null);
    writeDraftAuthor(id, f.authorId ?? null); // a reopened draft mirrors the story
    writeDraftChurch(id, f.churchId ?? null);
    writeDraftGroup(id, f.groupKey ?? null); // issue #267: the same
    writeDraftLanguage(id, f.language ?? null); // issue #271: the same
    writeDraftSet(id, f.translationSet ?? null);
    if (wasChecked) getDb().prepare('UPDATE drafts SET translation_checked_version = updated_at WHERE id = ?').run(id);
    writeDraftTopics(id, null); // issue #190: the draft follows the story until someone chooses
    writeDraftSeries(id, null, null);
    writeDraftOpening(id, null); // issue #274: the story's, until someone chooses
    getDb().prepare('UPDATE drafts SET search_title = NULL, search_description = NULL, focus_words = NULL WHERE id = ?').run(id); // the story's (issue #264)
    getDb().prepare('UPDATE drafts SET announcement = ?, additional_sections = ?, extra_sections = ? WHERE id = ?').run(announcementJson(f.announcement), ...splitAdditionalSections(parseAdditionalSections(f.additionalSections, f.section)), id);
    writeDraftIssue(id, f.newsletterIssue ?? null);
    getDb().prepare('UPDATE drafts SET key_points = ? WHERE id = ?').run(keyPointsJson(f.keyPoints ?? []), id);
    const old = replacePhotos(id, photos);
    remapStoryBlocks(id, f.storyBlocks);
    setReviewState(id, userId === null ? 'submitted' : 'draft'); // issue #179: a person's reopen starts at Draft, the agent's waits for review
    forgetAuthors(id); // issue #304: it reads as the live story again, so nothing in it is anyone's change
    return old;
}

/** Resolve published image module URLs to this draft's newly assigned photo ids. */
function remapStoryBlocks(id: number, input: StoryBlock[] | undefined): void {
  const photos = listPhotos(id);
  const blocks = mapStoryPhotos(normalizeStoryBlocks(input ?? []), (b) => {
    if (b.url === undefined) return b;
    const photo = b.photoIndex !== undefined && photos[b.photoIndex]?.url === b.url ? photos[b.photoIndex] : photos.find((p) => p.url === b.url);
    if (!photo) throw new Error(OWN_PHOTO_ERROR); // only this story's own photos
    return { ...b, photoId: photo.id, photoIndex: undefined, url: undefined, focalX: undefined, focalY: undefined, zoom: undefined, fit: undefined, fitFill: undefined };
  });
  // The Markdown box shows the modules' projection, as createDraft does, so a page without JavaScript saves cleanly.
  if (blocks.length) getDb().prepare('UPDATE drafts SET story_blocks = ?, body = ? WHERE id = ?').run(JSON.stringify(blocks), storyBlocksToMarkdown(blocks), id);
  else getDb().prepare('UPDATE drafts SET story_blocks = ? WHERE id = ?').run(JSON.stringify(blocks), id);
}

/** An editor draft for a live story: its text and photos, linked to the story's slug. */
export function createDraftFromStory(userId: number, slug: string, f: DraftFields, photos: { url: string; alt: string; caption: string; focalX?: number; focalY?: number; zoom?: number; fit?: PhotoFit; fitFill?: PhotoFitFill }[]): number {
  return tx(() => {
    const live = getDb().prepare('SELECT section, featured FROM stories WHERE slug = ?').get(slug) as { section: string; featured: number } | undefined;
    requireStoryRights(userId, [f.section, live?.section], slug);
    // A new draft copies the story's Featured value as it is now.
    const id = createDraft({ source: 'editor', userId, fields: { ...f, featured: live ? live.featured === 1 : f.featured }, slug });
    if (f.contentType === undefined) copyStoryType(id);
    replacePhotos(id, photos);
    remapStoryBlocks(id, f.storyBlocks);
    return id;
  });
}

const AUDIT_SAVE_EVERY_MS = 10 * 60 * 1000;
/** True when this editor has not had a draft.save audit entry for this draft in the last 10 minutes. */
export function saveAuditDue(userId: number, draftId: number): boolean {
  const r = getDb()
    .prepare('SELECT MAX(at) AS at FROM audit_log WHERE action = ? AND user_id = ? AND target = ?')
    .get('draft.save', userId, `draft:${draftId}`) as { at: number | null };
  return !r.at || Date.now() - r.at > AUDIT_SAVE_EVERY_MS;
}

/** New plus in-review drafts (the badge on the Drafts nav item). */
export function countOpenDrafts(kind: ContentKind | undefined, scope: DraftScope): number {
  const own = scopeSql(scope);
  const where = ["d.status IN ('new', 'in_review')", kind ? `${KIND_SQL} = ?` : '', own.sql].filter(Boolean);
  return Number((getDb().prepare(`SELECT COUNT(*) AS c FROM drafts d WHERE ${where.join(' AND ')}`).get(...(kind ? [kind] : []), ...own.args) as { c: number }).c);
}

export interface SubmissionInput {
  title: string;
  dek: string;
  section: string;
  additionalSections?: string[];
  area?: string;
  /** Already safe Markdown (textToMarkdown). */
  body: string;
  church: string;
  photoCredit: string;
  /** Set for a public announcement or event; links and video stay editor-only. */
  announcement?: Announcement | null;
  submitter: { name: string; email: string; phone: string; church: string };
  /** Validated image bytes with their sniffed extension, plus the submitter's optional visible caption and alt text (one line each). */
  photos: { bytes: Uint8Array; ext: string; caption?: string; alt?: string }[];
}

/**
 * A public submission becomes a `new` draft (source form), with its photos saved under DATA_DIR/uploads.
 * All or nothing: if anything fails the row and the files are removed again and the error is rethrown.
 */
export function createSubmissionDraft(sub: SubmissionInput): number {
  const written: string[] = [];
  try {
    return tx(() => {
      const id = createDraft({
        source: 'form',
        status: 'new',
        fields: { title: sub.title, dek: sub.dek, section: sub.section, area: sub.area ?? '', author: sub.submitter.name, church: sub.church, photoCredit: sub.photoCredit, body: sub.body, ...(sub.announcement ? { announcement: sub.announcement } : {}) },
        submitter: sub.submitter,
      });
      const ins = getDb().prepare('INSERT INTO draft_photos (draft_id, path, ext, alt, caption, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
      sub.photos.forEach((p, i) => {
        const rel = writeUpload(id, p.bytes, p.ext);
        written.push(rel);
        ins.run(id, rel, p.ext, p.alt ?? '', p.caption ?? '', i, Date.now());
      });
      return id;
    });
  } catch (err) {
    removeUploadFiles(written);
    throw err;
  }
}

/** The submitter confirmed their address. Does not move the draft's version (an editor may be mid-edit). */
export function markEmailVerified(draftId: number): boolean {
  const r = getDb().prepare('UPDATE drafts SET email_verified = 1 WHERE id = ? AND source = ? AND submitter_email IS NOT NULL').run(draftId, 'form');
  return Number(r.changes) === 1;
}

export interface StudioStory {
  announcement?: Announcement | null;
  slug: string;
  title: string;
  dek: string;
  section: string;
  additionalSections?: string[];
  /** The story row's issue (Studio never sends one): copied onto the draft so both agree. */
  newsletterIssue?: NewsletterRef | null;
  area?: string;
  author: string;
  date: string;
  photoCredit: string;
  photoLayout: PhotoLayout;
  /** The Markdown that was published. */
  body: string;
  photos: { url: string; alt: string; caption: string; focalX?: number; focalY?: number; zoom?: number; fit?: PhotoFit; fitFill?: PhotoFitFill }[];
}

/** Recent live stories for the inbox overview: only the columns it shows. */
export function listRecentPublished(limit: number, scope: StoryScope): { slug: string; title: string; publishedAt: number | null; publishedByName: string | null }[] {
  if (scope === 'none') return [];
  // A section editor (issue #178): by the LIVE story's primary section, and the live title (a draft's may hold unpublished changes).
  const mine = scope === 'all' ? [] : scope.sections;
  const own = scope === 'all' || scope.own === undefined ? [] : [scope.own];
  // By primary section or, for an "own" scope (issue #244), by who started it.
  const groups = scope === 'all' ? [] : scope.groups ?? [];
  const inScope = [groups.length ? `s.group_key IN (${groups.map(() => '?').join(', ')})` : '', mine.length ? `s.section IN (${mine.map(() => '?').join(', ')})` : '', own.length ? "(d.created_by = ? AND d.source = 'editor')" : ''].filter(Boolean).join(' OR ') || '0';
  const rows = getDb()
    .prepare(
      `SELECT d.slug, ${scope === 'all' ? 'd.title' : 's.title'} AS title, d.published_at, d.published_via_studio, u.name AS by_name FROM drafts d LEFT JOIN users u ON u.id = d.published_by
       ${scope === 'all' ? '' : `JOIN stories s ON s.slug = d.slug AND (${inScope})`}
       WHERE d.slug IS NOT NULL AND d.published_commit IS NOT NULL AND d.unpublished_at IS NULL${hiddenKindSql('d.')} ORDER BY d.published_at DESC LIMIT ?`,
    )
    .all(...groups, ...mine, ...own, limit) as Row[];
  return rows.map((r) => ({
    slug: s(r.slug),
    title: s(r.title),
    publishedAt: r.published_at == null ? null : n(r.published_at),
    publishedByName: n(r.published_via_studio) === 1 ? STUDIO_NAME : sn(r.by_name),
  }));
}

/**
 * The lead picture of each of these live stories, for Home (issue #350): only the site's own pictures, and only of a story
 * that is live now. Call it with slugs the person's own list already returned.
 */
export function liveLeadPhotos(slugs: string[]): Map<string, { src: string; alt: string; focalX: number; focalY: number; whole: boolean }> {
  const out = new Map<string, { src: string; alt: string; focalX: number; focalY: number; whole: boolean }>();
  if (!slugs.length) return out;
  const rows = getDb().prepare(`SELECT s.slug, s.announcement IS NOT NULL AS notice, p.path, p.url, p.alt, p.focal_x, p.focal_y FROM stories s JOIN story_photos p ON p.story_id = s.id
    WHERE s.status = 'live' AND s.draft = 0 AND s.slug IN (${slugs.map(() => '?').join(', ')}) ORDER BY s.id, p.position`).all(...slugs) as Row[];
  for (const r of rows) {
    const slug = s(r.slug);
    const src = sn(r.path) ? `/media/${s(r.path)}` : ownPhotoPath(s(r.url));
    // Announcements and events show their flyer whole.
    if (!out.has(slug)) out.set(slug, src ? { src, alt: s(r.alt), focalX: n(r.focal_x ?? 50), focalY: n(r.focal_y ?? 50), whole: n(r.notice) === 1 } : { src: '', alt: '', focalX: 50, focalY: 50, whole: false });
  }
  return out;
}

/**
 * Record Studio publishes as `published` drafts (source studio, published_by NULL). A slug that already has a
 * draft is updated in place only when that draft is a Studio one or is closed (published / rejected). A linked
 * draft that is still new / in review (it may hold an editor's unsaved-to-site work, or be mid-publish with the
 * slug reserved) keeps its content: only the live markers and its version change, and it gets a notice. Call it INSIDE the transaction that
 * writes the stories (no transaction of its own); delete `oldUploads` (a rejected draft's own files) after the commit.
 */
export function recordStudioPublish(stories: StudioStory[], commit: string = DB_PUBLISH_MARKER): { ids: number[]; overwrote: number[]; oldUploads: string[] } {
  const ids: number[] = [];
  const overwrote: number[] = [];
  let oldUploads: string[] = [];
  {
    const now = Date.now();
    for (const raw of stories) {
      // Settled inside the publish transaction: the section may have been retired while the photos were being prepared.
      const st = settleSections(getDb(), raw);
      const fields = emptyFields({ title: st.title, dek: st.dek, section: st.section, additionalSections: st.additionalSections, area: st.area ?? '', author: st.author, date: st.date, photoCredit: st.photoCredit, photoLayout: st.photoLayout, body: st.body, announcement: st.announcement });
      const cur = getDraftBySlug(st.slug);
      if (cur && !isEditable(cur) && cur.modulesUnreadable) throw new EditorError('modules_newer');
      let id: number;
      if (cur && isEditable(cur)) {
        id = cur.id;
        // Studio's version is live now: a schedule would later overwrite it with this draft's older text. Clear it (issue #124).
        if (cur.publishAt !== null) {
          getDb().prepare('UPDATE drafts SET publish_at = NULL, publish_at_by = NULL, publish_claimed_at = NULL, publish_fail_count = 0, publish_error = NULL, publish_error_at = NULL WHERE id = ?').run(id);
          audit('draft.unschedule', { userId: null, target: `draft:${id}`, detail: { reason: 'studio_publish', was: new Date(cur.publishAt).toISOString() } });
        }
        getDb().prepare('UPDATE drafts SET submitter_notified_at = COALESCE(submitter_notified_at, ?), published_commit = ?, published_at = ?, published_by = NULL, published_via_studio = 1, unpublished_at = NULL, review_version = CASE WHEN review_version = updated_at THEN MAX(?, updated_at + 1) ELSE review_version END, translation_checked_version = CASE WHEN translation_checked_version = updated_at THEN MAX(?, updated_at + 1) ELSE translation_checked_version END, studio_overwrote_at = MAX(?, updated_at + 1), updated_at = MAX(?, updated_at + 1) WHERE id = ?').run(now, commit, now, now, now, now, now, id);
        // The version moves, so a tab opened before this cannot save over it without being told. updated_at and
        // studio_overwrote_at get the same value: that is how last-change.ts knows Studio made this version. An approval
        // still counts (the draft itself did not change), and updated_by stays. A scheduled publish in flight is stopped
        // by the version and by its studio_overwrote_at IS NULL guard.
        overwrote.push(id);
      } else {
        // The draft mirrors the story row's key points ([] when there is no story); Studio never sends them.
        const liveKeyPoints = keyPointsJson((getDb().prepare('SELECT key_points FROM stories WHERE slug = ?').get(st.slug) as { key_points: string } | undefined)?.key_points);
        if (cur) {
          id = cur.id;
          // Studio sends plain text, which takes the place of a story built from modules. What it was (its recordings and
          // clips too, whose files the history keeps) stays in the draft's history (issue #258).
          if (cur.storyBlocks?.length) recordDraftRevision(id, null, editorialSnapshot(id, cur));
          // Issue #271: after the history has it, and before the status: the database refuses to publish an unchecked machine draft.
          dropMachine(id);
          getDb()
            .prepare(
              "UPDATE drafts SET assignee_id = NULL, assigned_by = NULL, assigned_at = NULL, due_date = NULL, work_version = work_version + 1, submitter_notified_at = COALESCE(submitter_notified_at, ?), publish_at = NULL, publish_at_by = NULL, publish_claimed_at = NULL, publish_fail_count = 0, publish_error = NULL, publish_error_at = NULL, suggested_publish_at = NULL, status = 'published', author_id = NULL, church_id = NULL, group_key = NULL, language = NULL, translation_set = NULL, machine_translated = 0, translation_checked_version = NULL, topics = NULL, series_id = NULL, series_part = NULL, search_title = NULL, search_description = NULL, focus_words = NULL, title = ?, dek = ?, section = ?, area = ?, story_column = '', author = ?, author_title = '', church = '', date = ?, photo_credit = ?, photo_layout = ?, featured = 0, body = ?, story_blocks = '[]', key_points = ?, review_state = 'draft', review_version = NULL, review_note = NULL, published_commit = ?, published_at = ?, published_by = NULL, published_via_studio = 1, unpublished_at = NULL, rejected_at = NULL, studio_overwrote_at = NULL, updated_at = MAX(?, updated_at + 1), updated_by = NULL WHERE id = ?",
            )
            .run(now, fields.title, fields.dek, fields.section, fields.area, fields.author, fields.date, fields.photoCredit, fields.photoLayout, fields.body, liveKeyPoints, commit, now, now, id);
        } else {
          id = createDraft({ source: 'studio', status: 'published', fields, slug: st.slug });
          getDb().prepare('UPDATE drafts SET published_commit = ?, published_at = ?, published_via_studio = 1, key_points = ? WHERE id = ?').run(commit, now, liveKeyPoints, id);
        }
        const liveDesign = getDb().prepare('SELECT story_design, drop_cap, content_type, content_details, document, episode FROM stories WHERE slug = ?').get(st.slug) as { story_design: string; drop_cap: number; content_type: string; content_details: string | null; document: string | null; episode: string | null } | undefined;
        if (liveDesign) {
          writeDraftDesign(id, storyDesignOrDefault(liveDesign.story_design), liveDesign.drop_cap === 1);
          // The content type is the story's, byte for byte: Studio never sends one, so a later release's type stays.
          getDb().prepare('UPDATE drafts SET content_type = ?, content_details = ?, document = ?, episode = ? WHERE id = ?').run(liveDesign.content_type, liveDesign.content_details, liveDesign.document, liveDesign.episode, id);
        }
        // Photos: only a Studio draft's own are replaced (it holds no uploads); another draft's uploaded files are never deleted.
        // A rejected draft may still hold its uploads: they are replaced and the files deleted once the commit below succeeds.
        const keepsUploads = cur && cur.source !== 'studio' && cur.status !== 'rejected' && listPhotos(id).some((p) => p.path);
        if (st.additionalSections !== undefined) getDb().prepare('UPDATE drafts SET additional_sections = ?, extra_sections = ? WHERE id = ?').run(...splitAdditionalSections(parseAdditionalSections(st.additionalSections, st.section)), id);
        if (st.announcement !== undefined) getDb().prepare('UPDATE drafts SET announcement = ? WHERE id = ?').run(announcementJson(st.announcement), id);
        if (st.newsletterIssue !== undefined) writeDraftIssue(id, st.newsletterIssue);
        if (!keepsUploads) oldUploads = oldUploads.concat(replacePhotos(id, st.photos));
      }
      ids.push(id);
    }
  }
  return { ids, overwrote, oldUploads };
}

/** Merge an agent's partial announcement into the stored one; an invalid result is a typed 400. */
export function mergeAgentAnnouncement(current: Announcement | null, patch: Record<string, unknown>): Announcement {
  try { return mergeAnnouncement(current, patch); } catch (e) { throw new AgentError('bad_announcement', (e as Error).message); }
}

/** The agent's newsletterIssue against the stored issues (creates an unknown one). Call inside the draft's write transaction; a conflict is a typed 400 and rolls everything back. */
export function resolveAgentIssue(input: { number: number; date: string; title: string; position: number | null } | null): NewsletterRef | null {
  if (input === null) return null;
  const r = resolveIssueInput(input);
  if (!r.ok) throw new AgentError(r.code, r.message);
  return r.ref;
}

export interface AgentDraftInput {
  /** Issue #271: see agent-translation.ts. */
  language?: string;
  translationOf?: string;
  announcement?: Announcement | null;
  /** A partial announcement merged into the stored one (create: must carry `kind`). */
  announcementPatch?: Record<string, unknown>;
  /** Issue #259: undefined = not sent; '' = none. */
  contentType?: ContentTypeValue;
  /** A partial live stream object merged into the stored one; null removes the details. */
  livePatch?: Record<string, unknown> | null;
  authorTitle?: string;
  photoCredit?: string;
  /** undefined = not sent. */
  featured?: boolean;
  title: string;
  dek: string;
  /** Already safe Markdown. */
  body: string;
  section: string;
  additionalSections?: string[];
  /** undefined = not sent (keeps the stored one); null = clear; an object is resolved against the stored issues inside the write transaction. */
  newsletterIssue?: { number: number; date: string; title: string; position: number | null } | null;
  /** undefined = not sent (keeps the stored list); [] = clear. Already validated by parseAgentStory. */
  keyPoints?: string[];
  /** Issue #124: ms since the epoch; undefined = not sent (keeps the stored one), null = clear. Advice only. */
  suggestedPublishAt?: number | null;
  /** Issue #267: a conference or group key; '' = none. Undefined = not sent (keeps the stored one). */
  group?: string;
  area: string;
  author: string;
  church: string;
  /** '' = today on create, unchanged on update. */
  date: string;
  sourceUrl: string | null;
  note: string;
  /** null = not sent: a new draft gets the default, an updated one keeps its layout. */
  photoLayout: PhotoLayout | null;
  /** null = leave an updated draft's photos alone. */
  photos: { bytes: Uint8Array; ext: string; alt: string; caption?: string; focalX?: number; focalY?: number; zoom?: number; fit?: PhotoFit; fitFill?: PhotoFitFill }[] | null;
  /** Optional retry key (raw) and the canonical content it covers; only sha256 hashes are stored. */
  requestId?: string | null;
  payloadKey?: string;
  /** Keys the request sent; an update changes only these. Missing = all keys count as sent. */
  present?: ReadonlySet<string>;
}

/** The agent's group (issue #267), checked against the stored one: an unknown or retired key is a typed 400. */
export function agentGroup(key: string, stored: string): string {
  if (!groupAllowed(key, stored)) throw new AgentError('bad_group', 'That group is not one in use. GET /api/agent/sections lists them.');
  return key;
}

interface ExistingAgentRow { id: number; status: string; updated_by: number | null; slug: string | null; published_commit: string | null; unpublished_at: number | null }

export type AgentUpsertResult =
  | { ok: true; id: number; status: 'created' | 'updated' | 'replayed'; originalStatus?: 'created' | 'updated' }
  | { ok: false; id: number; reason: RefusalReason; message: string };

/**
 * An AI-agent story becomes a `new` draft (source agent, no author account). The same `sourceUrl` finds the same
 * draft again, and it is updated only while no editor has touched it: still `new` and `updated_by` still NULL
 * (every editor save, photo change or publish step sets it). Otherwise `{ ok: false }` and nothing changes.
 * All or nothing, like createSubmissionDraft: on any failure the files written here are removed again.
 */
export function upsertAgentDraft(input: AgentDraftInput): AgentUpsertResult {
  const written: string[] = [];
  let oldFiles: string[] = [];
  const sha = (v: string) => createHash('sha256').update(v).digest('hex');
  const requestHash = input.requestId ? sha(input.requestId) : null;
  const payloadHash = sha(input.payloadKey ?? '');
  const sent = (key: string) => !input.present || input.present.has(key);
  try {
    const res = tx((): AgentUpsertResult => {
      const db = getDb();
      if (requestHash) {
        const receipt = db.prepare('SELECT payload_hash, draft_id, result FROM agent_requests WHERE request_hash = ?').get(requestHash) as { payload_hash: string; draft_id: number; result: string } | undefined;
        if (receipt) {
          if (receipt.payload_hash !== payloadHash) throw new AgentConflict('request_id_reused', 'Use a new requestId for a different payload.', 409, { reason: 'request_id_reused', message: 'This requestId was already used for a different request. Use a new requestId, or retry the identical body.' });
          return { ok: true, id: Number(receipt.draft_id), status: 'replayed', originalStatus: receipt.result as 'created' | 'updated' };
        }
      }
      // Issue #124: the "in the future" rule applies only to a new request; an identical retry (a receipt above) is acknowledged even if the time has since passed.
      if (input.suggestedPublishAt != null) checkSuggestionFuture(input.suggestedPublishAt);
      const existing = input.sourceUrl
        ? (db.prepare("SELECT id, status, updated_by, slug, published_commit, unpublished_at FROM drafts WHERE source = 'agent' AND source_url = ?").get(input.sourceUrl) as ExistingAgentRow | undefined)
        : undefined;
      let id: number;
      let status: 'created' | 'updated';
      const refuse = (e: ExistingAgentRow): AgentUpsertResult => ({ ok: false, ...refusalDetails(refusalReason(e.status, e.updated_by !== null), Number(e.id), e.slug, e.published_commit != null && e.slug != null && e.unpublished_at == null) });
      if (existing) {
        if (existing.status !== 'new' || existing.updated_by !== null) return refuse(existing);
        id = Number(existing.id);
        status = 'updated';
        const current = getDraft(id)!;
        refuseWhatIsOff([current.announcement?.kind, input.announcement?.kind, input.announcementPatch?.kind, current.contentType, input.contentType], input.newsletterIssue !== undefined);
        if (current.modulesUnreadable) throw new AgentConflict('modules_newer', ERRORS.modules_newer, 409, { reason: 'modules_newer', message: ERRORS.modules_newer });
        // Omitted keys keep the stored value; "" (or null) on an optional text field clears it.
        const sets: string[] = [];
        const args: (string | number | null)[] = [];
        const set = (col: string, v: string | number | null) => { sets.push(`${col} = ?`); args.push(v); };
        if (sent('title')) set('title', input.title);
        if (sent('body')) set('body', input.body);
        if (sent('dek')) set('dek', input.dek);
        if (sent('author')) set('author', input.author);
        if (sent('church')) set('church', input.church);
        if (sent('authorTitle')) set('author_title', input.authorTitle ?? '');
        if (sent('photoCredit')) set('photo_credit', input.photoCredit ?? '');
        if (input.featured !== undefined) set('featured', input.featured ? 1 : 0);
        if (input.suggestedPublishAt !== undefined) set('suggested_publish_at', input.suggestedPublishAt);
        if (sent('note')) set('agent_note', input.note || null);
        set('review_state', 'submitted'); // issue #179: what the agent sends waits for review
        const section = sent('section') ? input.section : current.section;
        if (sent('section')) set('section', section);
        let area = current.area;
        if (sent('area')) area = input.area;
        else if (sent('section') && section !== current.section && area && !isValidArea(section, area)) {
          throw new AgentError('bad_area', 'The stored area is not valid for the new section. Send "area" with the new section (or "" to clear it).');
        }
        if (sent('area') && area && !isValidArea(section, area)) throw new AgentError('bad_area', section ? 'That area is not valid for this section.' : 'Send a section together with an area.');
        if (area !== current.area) set('area', area);
        if (input.group !== undefined) set('group_key', agentGroup(input.group, current.groupKey ?? ''));
        if (input.photoLayout !== null) set('photo_layout', input.photoLayout);
        const notice = !!(input.announcement || input.announcementPatch);
        const type = input.contentType !== undefined ? input.contentType : notice ? '' : undefined;
        const live = input.livePatch !== undefined ? mergeAgentLive(current.liveDetails, input.livePatch) : type !== undefined && type !== 'live' ? null : undefined;
        assertLiveType(type ?? current.contentType ?? '', live ?? null);
        if (type) set('announcement', null);
        else if (input.announcement !== undefined) set('announcement', announcementJson(input.announcement));
        else if (input.announcementPatch) set('announcement', announcementJson(mergeAgentAnnouncement(current.announcement ?? null, input.announcementPatch)));
        if (sent('body') || input.photos) assertPhotoMarkers(sent('body') ? input.body : current.body, input.photos ? input.photos.length : listPhotos(id).length);
        if (input.date) set('date', input.date);
        const now = Date.now();
        const r = db
          .prepare(`UPDATE drafts SET ${sets.length ? sets.join(', ') + ', ' : ''}updated_at = MAX(?, updated_at + 1) WHERE id = ? AND status = 'new' AND updated_by IS NULL`)
          .run(...args, now, id);
        if (Number(r.changes) !== 1) return refuse(db.prepare('SELECT id, status, updated_by, slug, published_commit, unpublished_at FROM drafts WHERE id = ?').get(id) as ExistingAgentRow);
        db.prepare('UPDATE drafts SET additional_sections = ?, extra_sections = ? WHERE id = ?').run(...splitAdditionalSections(keepUnknownSections(parseAdditionalSections(input.additionalSections === undefined ? current.additionalSections : input.additionalSections, section), current.additionalSections, section)), id);
        writeDraftType(id, type, live);
        if (input.newsletterIssue !== undefined) writeDraftIssue(id, resolveAgentIssue(input.newsletterIssue));
        if (input.keyPoints !== undefined) db.prepare('UPDATE drafts SET key_points = ? WHERE id = ?').run(keyPointsJson(input.keyPoints), id);
        if (input.photos) {
          oldFiles = listPhotos(id).map((p) => p.path).filter((p): p is string => !!p);
          db.prepare('DELETE FROM draft_photos WHERE draft_id = ?').run(id);
        }
      } else {
        status = 'created';
        refuseWhatIsOff([input.announcement?.kind, input.announcementPatch?.kind, input.contentType], input.newsletterIssue !== undefined);
        const liveDetails = input.livePatch ? mergeAgentLive(null, input.livePatch) : null;
        assertLiveType(input.contentType ?? '', liveDetails);
        if (!input.title) throw new AgentError('title_required', 'A story needs a title.');
        if (!input.body) throw new AgentError('body_required', 'A story needs body text.');
        if (input.area && !input.section) throw new AgentError('bad_area', 'Send a section together with an area.');
        assertPhotoMarkers(input.body, input.photos?.length ?? 0);
        const announcement = input.announcement !== undefined ? input.announcement : input.announcementPatch ? mergeAgentAnnouncement(null, input.announcementPatch) : undefined;
        const group = input.group === undefined ? undefined : agentGroup(input.group, '');
        id = createDraft({
          source: 'agent',
          status: 'new',
          fields: { groupKey: group, additionalSections: input.additionalSections, keyPoints: input.keyPoints, announcement, contentType: input.contentType, liveDetails, authorTitle: input.authorTitle ?? '', photoCredit: input.photoCredit ?? '', featured: input.featured === true, title: input.title, dek: input.dek, section: input.section, area: input.area, author: input.author, church: input.church, body: input.body, ...(input.photoLayout ? { photoLayout: input.photoLayout } : {}), ...(input.date ? { date: input.date } : {}) },
          sourceUrl: input.sourceUrl,
          agentNote: input.note || null,
        });
        if (input.newsletterIssue) writeDraftIssue(id, resolveAgentIssue(input.newsletterIssue));
        if (input.suggestedPublishAt != null) db.prepare('UPDATE drafts SET suggested_publish_at = ? WHERE id = ?').run(input.suggestedPublishAt, id);
      }
      if (input.photos) {
        const ins = db.prepare('INSERT INTO draft_photos (draft_id, path, ext, alt, caption, position, created_at, focal_x, focal_y, zoom, fit, fit_fill) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        input.photos.forEach((p, i) => {
          const rel = writeUpload(id, p.bytes, p.ext);
          written.push(rel);
          ins.run(id, rel, p.ext, p.alt, p.caption ?? '', i, Date.now(), p.focalX ?? 50, p.focalY ?? 50, p.zoom ?? 1, p.fit ?? 'cover', p.fitFill ?? 'blur');
        });
      }
      agentTranslation(id, input, input.present ?? ['body']);
      if (requestHash) db.prepare('INSERT INTO agent_requests (request_hash, payload_hash, draft_id, result, created_at) VALUES (?, ?, ?, ?, ?)').run(requestHash, payloadHash, id, status, Date.now());
      return { ok: true, id, status };
    });
    if (res.ok) removeUploadFiles(oldFiles);
    else removeUploadFiles(written);
    return res;
  } catch (err) {
    removeUploadFiles(written);
    throw err;
  }
}

/**
 * The newest drafts still waiting for an editor (new or in review), for the Studio story list. A machine translation nobody
 * has checked is left out (issue #271): Studio publishes at once, and its words would go live without the check.
 */
export function listOpenDraftsNewestFirst(limit: number, section?: string): { draft: Draft; photos: DraftPhoto[] }[] {
  const rows = getDb()
    .prepare(`SELECT id FROM drafts WHERE status IN ('new', 'in_review') AND NOT (machine_translated = 1 AND translation_checked_version IS NOT updated_at)${section ? ' AND ' + sectionMembershipSql('drafts.', draftExtraSql('drafts')) : ''} ORDER BY created_at DESC, id DESC LIMIT ?`)
    .all(...(section ? [section, section, limit] : [limit])) as { id: number }[];
  const out: { draft: Draft; photos: DraftPhoto[] }[] = [];
  for (const r of rows) {
    const draft = getDraft(Number(r.id));
    if (draft) out.push({ draft, photos: listPhotos(draft.id) });
  }
  return out;
}
