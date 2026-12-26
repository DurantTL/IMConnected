// Content types (issue #259): video, podcast or audio, photo gallery and live stream. A story without one is an
// ordinary story, or an announcement or event through `announcement.kind` as before. Pure and import-free: used by the
// server, the save readers and the browser. The media itself stays where it already lives (the story's modules and
// photos); only a live stream has details of its own. A document (issue #310) is a PDF
// kept in a column of its own, as is a podcast item's season and episode number, so releases that don't know them leave
// them alone.

export const CONTENT_TYPES = ['video', 'audio', 'gallery', 'live', 'document'] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];
/** '' is a story (or, with an announcement, what it says). */
export type ContentTypeValue = ContentType | '';

/** The words for the choice. */
export const TYPE_LABEL: Record<ContentType, string> = { video: 'Video', audio: 'Podcast or audio', gallery: 'Photo gallery', live: 'Live stream', document: 'Document' };
/** The short words on a card, a row or a page. */
export const TYPE_BADGE: Record<ContentType, string> = { video: 'Video', audio: 'Audio', gallery: 'Photo gallery', live: 'Live stream', document: 'Document' };
export const TYPE_HINT: Record<ContentType, string> = {
  video: 'A clip you upload, or a YouTube or Vimeo link.',
  audio: 'A sermon, interview or episode.',
  gallery: 'A set of pictures with captions.',
  live: 'A start time and a watch link.',
  document: 'A PDF such as a bulletin, form or report.',
};
/** The Settings, Features switch for each type (features-rules.ts). */
export const TYPE_FEATURE = { video: 'videos', audio: 'podcasts', gallery: 'galleries', live: 'livestreams', document: 'documents' } as const;

export const isContentType = (v: unknown): v is ContentType => typeof v === 'string' && (CONTENT_TYPES as readonly string[]).includes(v);
/** Strict: what a save may send ('' for none). */
export const isContentTypeValue = (v: unknown): v is ContentTypeValue => v === '' || isContentType(v);
/** Lenient: a stored value. Anything unknown is an ordinary story. */
export const readContentType = (v: unknown): ContentTypeValue => (isContentType(v) ? v : '');

/** SQL: is a readable announcement or event stored? `alias` is the table's, with its dot. Constant words only. */
export const NOTICE_SQL = (alias = ''): string => `CASE WHEN json_valid(${alias}announcement) THEN COALESCE(json_extract(${alias}announcement, '$.kind') IN ('announcement', 'event'), 0) ELSE 0 END`;
/**
 * SQL: the content type an item really has. Every save stores one type, so both are only there after an earlier release
 * wrote an announcement or event onto a typed item: that was the later choice, so it wins (the row readers do the same).
 */
export const TYPE_SQL = (alias = ''): string => `CASE WHEN ${NOTICE_SQL(alias)} THEN '' ELSE ${alias}content_type END`;

/** A live stream. Times are what the clock says in the organization's time zone, "2027-03-05T18:30". */
export interface LiveDetails { start?: string; end?: string; url?: string }

export function isLocalTime(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return false;
  const d = new Date(`${v}:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 16) === v;
}

export type LiveProblem = 'start' | 'end' | 'order' | 'url';
export const LIVE_PROBLEM_TEXT: Record<LiveProblem, string> = {
  start: 'The start time of the live stream is not a date and time.',
  end: 'The end time of the live stream is not a date and time.',
  order: 'A live stream has to end after it starts.',
  url: 'Use a YouTube or Vimeo link that starts with https://',
};
export class LiveDetailsError extends Error {
  problem: LiveProblem;
  constructor(problem: LiveProblem) {
    super(LIVE_PROBLEM_TEXT[problem]);
    this.problem = problem;
  }
}

/**
 * Strict: what a save may send. Empty values are left out (a draft may be unfinished); null when nothing is given.
 * `watchUrl` turns a link into its canonical YouTube or Vimeo address, or null when it is neither.
 */
export function normalizeLive(input: unknown, watchUrl: (value: string) => string | null): LiveDetails | null {
  if (input === null || input === undefined) return null;
  if (typeof input !== 'object' || Array.isArray(input)) throw new LiveDetailsError('start');
  const raw = input as Record<string, unknown>;
  const out: LiveDetails = {};
  for (const key of ['start', 'end'] as const) {
    const v = raw[key];
    if (v === undefined || v === null || v === '') continue;
    if (!isLocalTime(v)) throw new LiveDetailsError(key);
    out[key] = v;
  }
  if (out.start && out.end && out.end <= out.start) throw new LiveDetailsError('order');
  const link = raw.url;
  if (link !== undefined && link !== null && link !== '') {
    const url = typeof link === 'string' && link.length <= 2048 ? watchUrl(link.trim()) : null;
    if (!url) throw new LiveDetailsError('url');
    out.url = url;
  }
  return Object.keys(out).length ? out : null;
}

/** Lenient: the stored JSON (or an object). What can't be read is left out. */
export function readLiveDetails(stored: unknown): LiveDetails | null {
  let value = stored;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return null; }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const out: LiveDetails = {};
  if (isLocalTime(raw.start)) out.start = raw.start;
  if (isLocalTime(raw.end) && out.start && raw.end > out.start) out.end = raw.end;
  if (typeof raw.url === 'string' && raw.url.startsWith('https://')) out.url = raw.url;
  return Object.keys(out).length ? out : null;
}

/** Why an item of this type can't be published yet: its own media is missing. */
export type TypeProblem = 'video_type_missing' | 'audio_type_missing' | 'gallery_type_missing' | 'live_type_missing' | 'document_type_missing';

export interface TypeMedia {
  /** Every module of the story, sections included. */
  blocks: readonly { type: string; file?: unknown; url?: unknown }[];
  /** How many photos the story has. */
  photos: number;
  live: LiveDetails | null;
  document?: DocumentFile | null;
}

const isVideoBlock = (b: TypeMedia['blocks'][number]) => (b.type === 'clip' && !!b.file) || (b.type === 'video' && !!b.url);
const isAudioBlock = (b: TypeMedia['blocks'][number]) => b.type === 'audio' && !!(b.file || b.url);
/** Is this module the media of an item of this type? */
export const isMainMedia = (type: ContentTypeValue, b: TypeMedia['blocks'][number]): boolean =>
  (type === 'video' && isVideoBlock(b)) || (type === 'audio' && isAudioBlock(b));

export function typeProblem(type: ContentTypeValue, media: TypeMedia): TypeProblem | null {
  if (type === 'video') return media.blocks.some(isVideoBlock) ? null : 'video_type_missing';
  if (type === 'audio') return media.blocks.some(isAudioBlock) ? null : 'audio_type_missing';
  if (type === 'gallery') return media.photos >= 2 ? null : 'gallery_type_missing';
  if (type === 'live') return media.live?.start && media.live.url ? null : 'live_type_missing';
  if (type === 'document') return media.document ? null : 'document_type_missing';
  return null;
}

/**
 * An item has one type. Choosing one of these clears the announcement or event, and choosing an announcement or event
 * clears the type; only a live stream keeps live details. A key left undefined keeps what is stored.
 */
export function settleType<T extends { contentType?: ContentTypeValue; announcement?: unknown; liveDetails?: LiveDetails | null }>(f: T): T {
  if (f.contentType) return { ...f, announcement: null, liveDetails: f.contentType === 'live' ? f.liveDetails : null };
  if (f.announcement) return { ...f, contentType: '', liveDetails: null };
  return f.contentType === '' ? { ...f, liveDetails: null } : f;
}

/** The list names, for headings and tabs. */
export const TYPE_PLURAL: Record<ContentType, string> = { video: 'Videos', audio: 'Podcasts and audio', gallery: 'Photo galleries', live: 'Live streams', document: 'Documents' };
/** Where each type's list is. */
export const typeListPath = (type: ContentType): string => `/admin?kind=${type}`;
/** What the editor says under the Type control. */
export const TYPE_NOTE: Record<ContentType, string> = {
  video: 'Add the video with the Video module, or upload a clip with it. It is shown under the headline.',
  audio: 'Add the recording with the Audio module. It is shown under the headline.',
  gallery: 'Add at least two photos under Photos. They are shown large, with their captions.',
  live: 'Set the start time and the watch link under Live stream in Settings.',
  document: 'Upload the PDF under Document in Settings. A main photo, if you add one, is its cover.',
};
/** What the editor's problem list says while a type's media is missing. */
export const TYPE_PROBLEM_TEXT: Record<TypeProblem, string> = {
  video_type_missing: 'Add the video with the Video module',
  audio_type_missing: 'Add the recording with the Audio module',
  gallery_type_missing: 'A photo gallery needs at least two photos',
  live_type_missing: 'Add the live stream start time and watch link',
  document_type_missing: 'Upload the PDF under Document',
};

export const DOCUMENT_KEY = /^[0-9a-f]{64}\.pdf$/;
/** A document item's PDF: the stored file's name and its size. */
export interface DocumentFile { file: string; bytes: number }

const object = (stored: unknown): Record<string, unknown> | null => {
  let value = stored;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return null; }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
};
const whole = (v: unknown, max: number): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= max ? v : undefined);

/** Lenient: the stored JSON (or an object). */
export function readDocument(stored: unknown): DocumentFile | null {
  const raw = object(stored);
  return raw && typeof raw.file === 'string' && DOCUMENT_KEY.test(raw.file) && whole(raw.bytes, 2 ** 31) ? { file: raw.file, bytes: raw.bytes as number } : null;
}

/** A podcast item's own numbers (issue #310). `seconds` is a typed length, used only when the recording's can't be measured. */
export interface Episode { season?: number; number?: number; seconds?: number }
export const EPISODE_MAX = { season: 999, number: 99_999, seconds: 24 * 3600 } as const;

export function readEpisode(stored: unknown): Episode | null {
  const raw = object(stored);
  if (!raw) return null;
  const out: Episode = {};
  for (const key of ['season', 'number', 'seconds'] as const) {
    const v = whole(raw[key], EPISODE_MAX[key]);
    if (v !== undefined) out[key] = v;
  }
  return Object.keys(out).length ? out : null;
}

export class EpisodeError extends Error {
  constructor() { super('Season and episode numbers are whole numbers, and a length is written as minutes:seconds, such as 42:10.'); }
}

/** "1:02:03" or "42:10", for the editor's box and the feed. */
export const clockLength = (seconds: number): string => {
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = String(seconds % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
};

/** Strict: what the editor's three boxes say. Empty is none. */
export function parseEpisode(season: string, number: string, length: string): Episode | null {
  const out: Episode = {};
  for (const [key, value] of [['season', season], ['number', number]] as const) {
    if (!value.trim()) continue;
    const v = /^\d{1,6}$/.test(value.trim()) ? whole(Number(value), EPISODE_MAX[key]) : undefined;
    if (v === undefined) throw new EpisodeError();
    out[key] = v;
  }
  if (length.trim()) {
    const m = /^(\d{1,2}):([0-5]\d):([0-5]\d)$/.exec(length.trim()) ?? /^()(\d{1,4}):([0-5]\d)$/.exec(length.trim());
    const v = m ? whole(Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]), EPISODE_MAX.seconds) : undefined;
    if (v === undefined) throw new EpisodeError();
    out.seconds = v;
  }
  return Object.keys(out).length ? out : null;
}
