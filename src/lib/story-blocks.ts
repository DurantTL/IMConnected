// Version-one story modules. Pure validation and Markdown projection shared by the editor and server.
// The Markdown body remains available to search, feeds and older consumers; the structured modules own layout.
import { isMainMedia, type ContentTypeValue } from './content-types.ts';
export const STORY_BLOCK_TYPES = ['text', 'heading', 'quote', 'list', 'image', 'gallery', 'flyer', 'video', 'button', 'divider', 'section', 'pullquote', 'factbox', 'timeline', 'qa', 'audio', 'clip'] as const;
export type StoryBlockType = (typeof STORY_BLOCK_TYPES)[number];
export interface StoryPhotoRef {
  photoId?: number;
  photoIndex?: number;
  url?: string;
  alt?: string;
  focalX?: number;
  focalY?: number;
  zoom?: number;
  fit?: PhotoFit;
  fitFill?: PhotoFitFill;
}
export interface StoryTimelineEntry { label: string; text: string }
export interface StoryQaPair { question: string; answer: string }

/** Magazine modules (issue #195): plain-text fields only. Lengths are counted as typed; every repeated item is inside ONE module node. */
export const MAGAZINE_LIMITS = {
  pullText: 500, attribution: 120, heading: 120,
  factItems: 8, factItem: 240,
  entries: 20, entryLabel: 60, entryText: 600,
  pairs: 30, question: 300, answer: 3000,
} as const;

/** Audio modules (issue #257). A transcript has its own limits and is NOT part of the 20,000 characters or the Markdown body
 *  (a long interview would not fit); the title and caption are. */
/** Recordings and clips marked for the top first, as a reader sees them (dashboard previews; the story page puts them up there). */
export const audioFirst = <T extends { type: string; top?: boolean }>(blocks: T[]): T[] => { const up = (b: T) => (b.type === 'audio' || b.type === 'clip') && !!b.top; return [...blocks.filter(up), ...blocks.filter((b) => !up(b))]; };
export const AUDIO_TEXT = { title: 200, caption: 300, transcript: 60_000, transcriptTotal: 80_000, link: 2048 } as const;
/** An uploaded recording is named by the hash of its cleaned content (audio-files.ts); this is the only form of the key. */
export const AUDIO_KEY = /^[0-9a-f]{64}\.(?:mp3|m4a)$/;
/** A recording, or a clip that is heard (a silent loop is not), without its words: what the publishing rule asks for (issue #304). */
export const lacksTranscript = (b: { type?: string; file?: string; url?: string; loop?: boolean; transcript?: string }): boolean =>
  ((b.type === 'audio' && !!(b.file || b.url)) || (b.type === 'clip' && !!b.file && !b.loop)) && !String(b.transcript ?? '').trim();

/** Uploaded clips (issue #258). The transcript shares a story's transcript total with recordings (AUDIO_TEXT). */
export const VIDEO_TEXT = { title: 200, caption: 300, credit: 120 } as const;
export const VIDEO_KEY = /^[0-9a-f]{64}\.mp4$/;
export const CAPTIONS_KEY = /^[0-9a-f]{64}\.vtt$/;
/** An https address of an audio file on another site: a plain host name, no user or port. It is never fetched by the server. */
export function isAudioLink(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > AUDIO_TEXT.link || !/^https:\/\//i.test(value) || /[\u0000-\u0020\u007f\\<>"']/.test(value)) return false;
  try {
    const u = new URL(value);
    // Only a name with a dot: never an IP address, localhost or an internationalised host.
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && /^(?!\d+(?:\.\d+)*$)[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(u.hostname) && !u.hostname.split('.').some((p) => p.startsWith('xn--')) && /^https:\/\/[a-z0-9.-]+(?:[/?#]|$)/i.test(value);
  } catch { return false; }
}

export interface StoryBlock extends StoryPhotoRef {
  id: string;
  type: StoryBlockType;
  text?: string;
  level?: 2 | 3;
  /** List and fact box: strings. Q&A: question and answer pairs (read them with `stringItems` / `qaItems`). */
  items?: any[];
  /** Timeline only. */
  entries?: StoryTimelineEntry[];
  /** Fact box and timeline. */
  heading?: string;
  /** Pull quote only. */
  attribution?: string;
  photos?: StoryPhotoRef[];
  columns?: 2 | 3;
  content?: StoryBlock[][];
  label?: string;
  align?: 'left' | 'center' | 'right';
  spacing?: 'compact' | 'normal' | 'relaxed';
  /** Image modules only (issue #86): wider than the text column, page width, or floated beside the text; absent = column width. */
  placement?: 'wide' | 'full' | 'left' | 'right';
  /** Image modules only (issue #220): the photo's width as a whole percent of the text column; absent = column width, or 45% floated. Not used when wide or full. */
  width?: number;
  /** Image modules only (issue #220): how many whole lines below the top of the next paragraph a left or right photo starts; absent = at the top. */
  linesDown?: number;
  /** Audio only: the uploaded recording (AUDIO_KEY), or an https link in `url`; `label` is its title. */
  file?: string;
  caption?: string;
  transcript?: string;
  /** Audio: shown under the headline instead of at its place in the story. Clip: shown instead of the story's main photo. */
  top?: boolean;
  /** Audio and clips: length and size of an uploaded file, for the page. */
  seconds?: number;
  bytes?: number;
  /** Clip only (issue #258): the uploaded file is `file` (VIDEO_KEY), `label` its title; the poster is this module's photo. */
  captions?: string;
  credit?: string;
  /** Clip only: wider than the text column; plays silently in a loop. */
  wide?: boolean;
  loop?: boolean;
  /** Clip only: the picture's shown size in pixels. */
  vw?: number;
  vh?: number;
}

export const PHOTO_FITS = ['cover', 'contain'] as const;
export const PHOTO_FIT_FILLS = ['blur', 'paper', 'navy'] as const;
export type PhotoFit = (typeof PHOTO_FITS)[number];
export type PhotoFitFill = (typeof PHOTO_FIT_FILLS)[number];
export interface PhotoCrop { focalX?: number; focalY?: number; zoom?: number; fit?: PhotoFit; fitFill?: PhotoFitFill }


export const PHOTO_SIZE = { widthMin: 20, widthMax: 100, linesMax: 60 } as const;
const SECTION_SIZE_ERROR = 'Size and alignment is not available for photos inside a section. Place the photo outside the section.';
export const STORY_BLOCK_LIMIT = 60;
/** All module text together becomes the Markdown body, which publishing limits to LIMITS.bodyMax: saving refuses it first. */
export const STORY_BLOCKS_TEXT_MAX = 20_000; // = LIMITS.bodyMax (limits.ts); no imports here: scripts/import-git-stories.mjs loads this file with Node's type stripping
// Same as clean() in storyfile.ts: control characters out (a copy, because this file must stay import-free).
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;
const clean = (v: string) => v.replace(CONTROL, '');
const error = (message: string): never => { throw new Error(message); };
const text = (value: unknown, limit: number, label: string): string => {
  if (value === undefined) return '';
  // Limits count the text as typed: a stored "<" is &lt; (4 characters), which must never push a field over its limit.
  if (typeof value !== 'string' || value.replace(/&lt;/g, '<').length > limit) return error(`${label} must be text of at most ${limit.toLocaleString('en-US')} characters.`);
  return clean(value);
};

export const stringItems = (b: StoryBlock): string[] => (b.items ?? []) as string[];
export const qaItems = (b: StoryBlock): StoryQaPair[] => (b.items ?? []) as StoryQaPair[];

/** The repeated rows of a magazine module: refused (never trimmed) outside 1..max; absent means one empty row, like a new module. */
function rows<T>(value: unknown, max: number, label: string, parse: (row: unknown, n: number) => T): T[] {
  const list = value === undefined ? [undefined] : value;
  if (!Array.isArray(list) || list.length < 1 || list.length > max) return error(`${label} needs 1 to ${max}.`);
  return list.map((row, i) => parse(row, i + 1));
}
const record = (value: unknown, message: string): Record<string, unknown> => {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return error(message);
  return value as Record<string, unknown>;
};

/**
 * A constrained image source: only a story's own published photo paths (/media/stories/... or /images/stories/...).
 * Never an external address, HTML, CSS, a data URL or a protected draft endpoint. Whether the path belongs to THIS
 * story is checked by assertOwnStoryImages.
 */
export function isStoryImageUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u0020\u007f\\]/.test(value)) return false;
  if (!/^\/(?:media|images)\/stories\/[A-Za-z0-9._/-]+$/.test(value)) return false;
  return !value.split('/').some((part) => part === '.' || part === '..');
}

export const OWN_PHOTO_ERROR = "Image modules can only use this story's own photos.";

/** Every image module with an address must point at one of the story's own photos (`own` = its lead image and gallery). */
export function assertOwnStoryImages(blocks: readonly StoryBlock[], own: Iterable<string>): void {
  const ordered = [...own], allowed = new Set(ordered);
  for (const p of storyBlockPhotos(blocks)) if (p.url && (!allowed.has(p.url) || p.photoIndex !== undefined && ordered[p.photoIndex] !== p.url)) error(OWN_PHOTO_ERROR);
}

/** Sections keep column-major source order and globally unique node IDs. */
export function walkStoryBlocks(blocks: readonly StoryBlock[]): StoryBlock[] {
  return blocks.flatMap((b) => [b, ...(b.content ? b.content.flatMap((column) => walkStoryBlocks(column)) : [])]);
}
/** The modules without one of them. A Section column it leaves empty goes too, so the text beside it gets the full width. */
export function withoutBlock(blocks: StoryBlock[], id: string): StoryBlock[] {
  const alone = blocks.find((b) => b.content?.some((c) => c.length === 1 && c[0].id === id))?.id;
  return mapStoryBlocks(blocks, (b) => (b.id === id ? null : b)).flatMap((b) => {
    if (!alone || b.id !== alone) return [b];
    const content = b.content!.filter((c) => c.length);
    return content.length ? [{ ...b, content }] : [];
  });
}
/** A video or audio item's own media (issue #259) stands first, and only there, as the story page shows it. */
export function mainFirst(blocks: StoryBlock[], type: ContentTypeValue): StoryBlock[] {
  const main = type ? walkStoryBlocks(blocks).find((b) => isMainMedia(type, b)) : undefined;
  if (!main) return blocks;
  return [main.type === 'video' ? main : { ...main, top: true }, ...withoutBlock(blocks, main.id)];
}
export const countStoryBlocks = (blocks: readonly StoryBlock[]): number => walkStoryBlocks(blocks).length;
export function mapStoryBlocks(blocks: StoryBlock[], map: (block: StoryBlock) => StoryBlock | null): StoryBlock[] {
  return blocks.flatMap((b) => { const result = map({ ...b, ...(b.content ? { content: b.content.map((column) => mapStoryBlocks(column, map)) } : {}) }); return result ? [result] : []; });
}
export function findStoryBlockLocation(blocks: StoryBlock[], id: string): { siblings: StoryBlock[]; index: number; section?: StoryBlock; column?: number } | undefined {
  const index = blocks.findIndex((b) => b.id === id);
  if (index >= 0) return { siblings: blocks, index };
  for (const section of blocks) for (const [column, children] of (section.content ?? []).entries()) {
    const i = children.findIndex((b) => b.id === id);
    if (i >= 0) return { siblings: children, index: i, section, column };
  }
}

/** Does a clip name a poster? (Other photo modules always stand for a photo, chosen or not.) */
export const hasPhotoRef = (p: StoryPhotoRef): boolean => p.photoId !== undefined || p.photoIndex !== undefined || !!p.url;

/** Shared traversal keeps photo ownership, publishing and derived data aligned. */
export function storyBlockPhotos(blocks: readonly StoryBlock[]): StoryPhotoRef[] {
  return walkStoryBlocks(blocks).flatMap((b) => ['image', 'flyer'].includes(b.type) || (b.type === 'clip' && hasPhotoRef(b)) ? [b] : b.type === 'gallery' ? b.photos ?? [] : []);
}
export function mapStoryPhotos(blocks: StoryBlock[], map: (photo: StoryPhotoRef) => StoryPhotoRef | null): StoryBlock[] {
  return blocks.flatMap((b) => {
    if (b.content) return [{ ...b, content: b.content.map((column) => mapStoryPhotos(column, map)) }];
    if (['image', 'flyer'].includes(b.type)) { const photo = map(b); return photo ? [{ ...b, ...photo }] : []; }
    // A clip stays when its poster goes: only the reference is taken off.
    if (b.type === 'clip' && hasPhotoRef(b)) { const photo = map(b); if (photo) return [{ ...b, ...photo }]; const { photoId: _1, photoIndex: _2, url: _3, alt: _4, ...rest } = b; return [rest]; }
    if (b.type === 'gallery') return [{ ...b, photos: (b.photos ?? []).flatMap((p) => { const photo = map(p); return photo ? [photo] : []; }) }];
    return [b];
  });
}
function normalizePhoto(r: Record<string, unknown>): StoryPhotoRef {
  const p: StoryPhotoRef = {};
  if (r.photoId !== undefined) {
    if (typeof r.photoId !== 'number' || !Number.isSafeInteger(r.photoId) || r.photoId < 1) return error('Choose a valid story photo.');
    p.photoId = r.photoId;
  }
  if (r.photoIndex !== undefined) {
    if (!Number.isInteger(r.photoIndex) || Number(r.photoIndex) < 0 || Number(r.photoIndex) > 5) return error('Choose a valid story photo position.');
    p.photoIndex = r.photoIndex as number;
  }
  if (r.url !== undefined && r.url !== '') { if (!isStoryImageUrl(r.url)) return error(OWN_PHOTO_ERROR); p.url = r.url; }
  p.alt = text(r.alt, 300, 'Photo description');
  if (r.focalX !== undefined) p.focalX = focalPoint(r.focalX);
  if (r.focalY !== undefined) p.focalY = focalPoint(r.focalY);
  if (r.zoom !== undefined) p.zoom = photoZoom(r.zoom);
  if (r.fit !== undefined) p.fit = photoFit(r.fit);
  if (r.fitFill !== undefined) p.fitFill = photoFitFill(r.fitFill);
  return p;
}

/** Explicit action links only. No script schemes, protocol-relative addresses or embedded credentials. */
export function isStoryButtonUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u0020\u007f\\<>"]/.test(value)) return false;
  try {
    const u = new URL(value);
    return ['http:', 'https:', 'mailto:', 'tel:'].includes(u.protocol) && !u.username && !u.password;
  } catch { return false; }
}

/** Derive embed URLs from exact providers/IDs; never accept iframe HTML or arbitrary embed addresses. */
export function parseStoryVideo(value: unknown): { provider: 'YouTube' | 'Vimeo'; url: string; embed: string } | null {
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u0020\u007f\\<>"']/.test(value)) return null;
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be', 'www.youtube-nocookie.com', 'youtube-nocookie.com'].includes(u.hostname)) {
      const id = u.hostname === 'youtu.be' ? /^\/([A-Za-z0-9_-]{11})\/?$/.exec(u.pathname)?.[1] : u.pathname === '/watch' ? u.searchParams.get('v') : /^\/(?:embed|shorts)\/([A-Za-z0-9_-]{11})\/?$/.exec(u.pathname)?.[1];
      if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
      return { provider: 'YouTube', url: `https://www.youtube.com/watch?v=${id}`, embed: `https://www.youtube-nocookie.com/embed/${id}?rel=0` };
    }
    if (['vimeo.com', 'www.vimeo.com', 'player.vimeo.com'].includes(u.hostname)) {
      const id = /^\/(?:video\/)?([1-9]\d{0,11})\/?$/.exec(u.pathname)?.[1];
      if (id) return { provider: 'Vimeo', url: `https://vimeo.com/${id}`, embed: `https://player.vimeo.com/video/${id}` };
    }
  } catch { /* unsupported input */ }
  return null;
}

export function focalPoint(value: unknown): number {
  if (value === undefined || value === null || value === '') return 50;
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > 100) return error('Photo focus must be between 0 and 100.');
  return Math.round(n * 100) / 100;
}

export function photoZoom(value: unknown): number {
  if (value === undefined || value === null || value === '') return 1;
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(n) || n < 1 || n > 3) return error('Photo zoom must be between 100% and 300%.');
  return Math.round(n * 100) / 100;
}

export function photoFit(value: unknown): PhotoFit {
  if (value === undefined || value === null || value === '') return 'cover';
  if (typeof value !== 'string' || !(PHOTO_FITS as readonly string[]).includes(value)) return error('Photo fit must be cover or contain.');
  return value as PhotoFit;
}

export function photoFitFill(value: unknown): PhotoFitFill {
  if (value === undefined || value === null || value === '') return 'blur';
  if (typeof value !== 'string' || !(PHOTO_FIT_FILLS as readonly string[]).includes(value)) return error('Photo fit fill must be blur, paper or navy.');
  return value as PhotoFitFill;
}

/** True when the photo is shown whole (object-fit: contain) instead of cropped. */
export const isFitWhole = (crop?: PhotoCrop | null): boolean => crop?.fit === 'contain';

/** The crop of a photo that is shown whole whatever was saved (an announcement's flyer): a saved whole-photo fit, else a plain
 *  paper-filled frame. */
export const wholeCrop = (crop?: PhotoCrop | null): PhotoCrop => (isFitWhole(crop) ? crop! : { ...(crop ?? { focalX: 50, focalY: 50 }), fit: 'contain', fitFill: 'paper' });

/** Attributes for the clipping frame (the link or media box around the image) of a whole-photo fit; null for a cropped photo.
 *  The blur fill is a CSS background of the frame (decorative: no element, no alt, not focusable). */
export function photoFrameAttrs(crop: PhotoCrop | null | undefined, src: string, aspect?: string): { 'data-fit': 'contain'; 'data-fit-fill': PhotoFitFill; style: string } | null {
  if (!isFitWhole(crop)) return null;
  const fill = photoFitFill(crop?.fitFill);
  let css = '';
  if (fill === 'blur') {
    try { css = `--fit-src:url("${src.replace(/[^A-Za-z0-9\-._~:/?#@!$&*+,;=%]/gu, (c) => encodeURIComponent(c))}");`; } catch { css = ''; } // an unencodable address means no blur
  }
  return { 'data-fit': 'contain', 'data-fit-fill': fill, style: `${css}${aspect ? `aspect-ratio:${aspect};` : ''}` };
}
/** The same attributes as an escaped HTML string, for the string renderers. */
export function photoFrameHtml(crop: PhotoCrop | null | undefined, src: string, aspect?: string, baseStyle = ''): string {
  const a = photoFrameAttrs(crop, src, aspect);
  const style = `${a?.style ?? ''}${baseStyle}`.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return `${a ? ` data-fit="contain" data-fit-fill="${a['data-fit-fill']}"` : ''}${style ? ` style="${style}"` : ''}`;
}

/** Zoomed images need a clipping parent. Defaults keep existing markup and object-position unchanged.
 *  A whole-photo fit ignores pan and zoom: the image is contained and centred inside its frame. */
export function photoFocusStyle(focus?: PhotoCrop | null): string | undefined {
  if (isFitWhole(focus)) return 'object-fit:contain;object-position:50% 50%;';
  const x = focalPoint(focus?.focalX), y = focalPoint(focus?.focalY);
  const zoom = photoZoom(focus?.zoom);
  return x === 50 && y === 50 && zoom === 1 ? undefined : `object-position:${x}% ${y}%;${zoom === 1 ? '' : `scale:${zoom};transform-origin:${x}% ${y}%;`}`;
}

export function normalizeStoryBlocks(input: unknown): StoryBlock[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input) || input.length > STORY_BLOCK_LIMIT) return error(`A story can have at most ${STORY_BLOCK_LIMIT} modules.`);
  const ids = new Set<string>();
  let total = 0, transcripts = 0, topClips = 0;
  const parse = (values: unknown[], depth = 0): StoryBlock[] => values.map((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return error('Every module must be an object.');
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(r.id) || ids.has(r.id)) return error('Every module needs a unique valid ID.');
    if (!STORY_BLOCK_TYPES.includes(r.type as StoryBlockType)) return error('Choose a supported story module.');
    ids.add(r.id);
    if (ids.size > STORY_BLOCK_LIMIT) return error(`A story can have at most ${STORY_BLOCK_LIMIT} modules, including sections.`);
    const b: StoryBlock = { id: r.id, type: r.type as StoryBlockType };
    if (r.align !== undefined) {
      if (!['text', 'heading', 'quote', 'list', 'button'].includes(b.type) || !['left', 'center', 'right'].includes(r.align as string)) return error('Choose a supported text alignment.');
      b.align = r.align as StoryBlock['align'];
    }
    if (r.spacing !== undefined) {
      if (!['compact', 'normal', 'relaxed'].includes(r.spacing as string)) return error('Choose compact, normal or relaxed spacing.');
      b.spacing = r.spacing as StoryBlock['spacing'];
    }
    if (b.type === 'section') {
      if (depth > 0) return error('Sections cannot be nested.');
      if (!Array.isArray(r.content) || r.content.length < 1 || r.content.length > 2 || !r.content.every(Array.isArray)) return error('A section needs one or two columns.');
      b.content = r.content.map((column) => parse(column as unknown[], depth + 1));
    }
    if (['text', 'heading', 'quote'].includes(b.type)) {
      b.text = text(r.text, b.type === 'heading' ? 300 : 20_000, 'Module text');
      total += b.text.length;
    }
    if (b.type === 'heading') {
      if (r.level !== undefined && r.level !== 2 && r.level !== 3) return error('Module headings must use level 2 or 3.');
      b.level = r.level === 3 ? 3 : 2;
    }
    if (b.type === 'list') {
      if (r.items !== undefined && (!Array.isArray(r.items) || r.items.length > 50)) return error('A list can have at most 50 items.');
      b.items = ((r.items ?? []) as unknown[]).map((item) => text(item, 2000, 'List item'));
      total += b.items.join('').length;
    }
    const L = MAGAZINE_LIMITS;
    if (b.type === 'pullquote') {
      b.text = text(r.text, L.pullText, 'Pull quote');
      b.attribution = text(r.attribution, L.attribution, 'Pull quote name');
      total += b.text.length + b.attribution.length;
    }
    if (b.type === 'factbox') {
      b.heading = text(r.heading, L.heading, 'Fact box heading');
      b.items = rows(r.items, L.factItems, 'A fact box\'s points', (item, n) => text(item, L.factItem, `Fact box point ${n}`));
      total += b.heading.length + stringItems(b).join('').length;
    }
    if (b.type === 'timeline') {
      b.heading = text(r.heading, L.heading, 'Timeline heading');
      b.entries = rows(r.entries, L.entries, 'A timeline\'s entries', (row, n) => {
        const e = record(row, 'Every timeline entry needs a label and text.');
        return { label: text(e.label, L.entryLabel, `Timeline entry ${n} label`), text: text(e.text, L.entryText, `Timeline entry ${n} text`) };
      });
      total += b.heading.length + b.entries.reduce((n, e) => n + e.label.length + e.text.length, 0);
    }
    if (b.type === 'qa') {
      b.items = rows(r.items, L.pairs, 'A Q&A\'s question and answer pairs', (row, n) => {
        const q = record(row, 'Every Q&A pair needs a question and an answer.');
        return { question: text(q.question, L.question, `Question ${n}`), answer: text(q.answer, L.answer, `Answer ${n}`) };
      });
      total += qaItems(b).reduce((n, q) => n + q.question.length + q.answer.length, 0);
    }
    if (r.placement !== undefined && r.placement !== null && r.placement !== '') {
      if (b.type !== 'image' || !['wide', 'full', 'left', 'right'].includes(r.placement as string)) return error('Choose column width, wide, full width, left or right for an image.');
      if (depth > 0) return error(SECTION_SIZE_ERROR);
      b.placement = r.placement as StoryBlock['placement'];
    }
    for (const [key, min, max, message] of [
      ['width', PHOTO_SIZE.widthMin, PHOTO_SIZE.widthMax, `An image's width must be a whole percent from ${PHOTO_SIZE.widthMin} to ${PHOTO_SIZE.widthMax}.`],
      ['linesDown', 0, PHOTO_SIZE.linesMax, `An image's start line must be a whole number from 0 to ${PHOTO_SIZE.linesMax}.`],
    ] as const) {
      const value = r[key];
      if (value === undefined || value === null || value === '') continue;
      if (b.type !== 'image' || !Number.isInteger(value) || (value as number) < min || (value as number) > max) return error(message);
      if (depth > 0 && value) return error(SECTION_SIZE_ERROR);
      if (value) b[key] = value as number; // 0 lines is the top: nothing is stored
    }
    if (['image', 'flyer'].includes(b.type)) { Object.assign(b, normalizePhoto(r)); total += b.alt?.length ?? 0; }
    if (b.type === 'gallery') {
      if (r.columns !== undefined && r.columns !== 2 && r.columns !== 3) return error('Gallery columns must be 2 or 3.');
      b.columns = r.columns === 3 ? 3 : 2;
      if (r.photos !== undefined && (!Array.isArray(r.photos) || r.photos.length > 6)) return error('A gallery can contain up to 6 story photos.');
      b.photos = ((r.photos ?? []) as unknown[]).map((p) => {
        if (!p || typeof p !== 'object' || Array.isArray(p)) return error('Choose a valid story photo.');
        return normalizePhoto(p as Record<string, unknown>);
      });
      const identities = b.photos.map((p) => p.photoId ? `id:${p.photoId}` : p.photoIndex !== undefined ? `index:${p.photoIndex}` : p.url);
      if (new Set(identities).size !== identities.length) return error('Choose each gallery photo once.');
      total += b.photos.reduce((n, p) => n + (p.alt?.length ?? 0), 0);
    }
    if (b.type === 'video') {
      b.label = text(r.label, 120, 'Video title');
      b.url = text(r.url, 2048, 'Video URL');
      if (b.url) { const video = parseStoryVideo(b.url); if (!video) return error('Use a supported HTTPS YouTube or Vimeo video URL.'); b.url = video.url; }
      total += b.label.length + b.url.length;
    }
    if (b.type === 'audio') {
      b.label = text(r.label, AUDIO_TEXT.title, 'Audio title');
      b.caption = text(r.caption, AUDIO_TEXT.caption, 'Audio caption');
      b.transcript = text(r.transcript, AUDIO_TEXT.transcript, 'Transcript');
      b.url = text(r.url, AUDIO_TEXT.link, 'Audio link');
      if (b.url && !isAudioLink(b.url)) return error('An audio link must be an https address of an audio file, without a user name or port.');
      if (r.file !== undefined && r.file !== '') {
        if (typeof r.file !== 'string' || !AUDIO_KEY.test(r.file) || b.url) return error('Choose one audio file or one link.');
        b.file = r.file;
        for (const key of ['seconds', 'bytes'] as const) if (Number.isSafeInteger(r[key]) && (r[key] as number) > 0) b[key] = r[key] as number;
      }
      if (r.top !== undefined && r.top !== false) {
        if (r.top !== true || depth > 0) return error('Only a recording outside sections can be shown at the top.');
        b.top = true;
      }
      total += b.label.length + b.caption.length + b.url.length;
      transcripts += b.transcript.replace(/&lt;/g, '<').length;
      if (transcripts > AUDIO_TEXT.transcriptTotal) return error(`Transcripts can hold up to ${AUDIO_TEXT.transcriptTotal.toLocaleString('en-US')} characters in one story.`);
    }
    if (b.type === 'clip') {
      b.label = text(r.label, VIDEO_TEXT.title, 'Video title');
      b.caption = text(r.caption, VIDEO_TEXT.caption, 'Video caption');
      b.credit = text(r.credit, VIDEO_TEXT.credit, 'Video credit');
      b.transcript = text(r.transcript, AUDIO_TEXT.transcript, 'Transcript');
      for (const [key, form] of [['file', VIDEO_KEY], ['captions', CAPTIONS_KEY]] as const) {
        if (r[key] === undefined || r[key] === '') continue;
        if (typeof r[key] !== 'string' || !form.test(r[key] as string)) return error('Upload the video or captions file again.');
        b[key] = r[key] as string;
      }
      if (b.file) for (const key of ['seconds', 'bytes', 'vw', 'vh'] as const) if (Number.isSafeInteger(r[key]) && (r[key] as number) > 0) b[key] = r[key] as number;
      for (const key of ['wide', 'loop', 'top'] as const) {
        if (r[key] === undefined || r[key] === false) continue;
        if (r[key] !== true || (depth > 0 && key !== 'loop')) return error('Only a video outside sections can be wider than the text or shown instead of the main photo.');
        b[key] = true;
      }
      if (b.top && ++topClips > 1) return error('Only one video can be shown instead of the main photo.');
      // Shown instead of the main photo, the main photo is its poster: no second choice is kept.
      if (!b.top) { const { alt: _alt, ...poster } = normalizePhoto({ ...r, alt: undefined }); Object.assign(b, poster); }
      total += b.label.length + b.caption.length + b.credit.length;
      transcripts += b.transcript.replace(/&lt;/g, '<').length;
      if (transcripts > AUDIO_TEXT.transcriptTotal) return error(`Transcripts can hold up to ${AUDIO_TEXT.transcriptTotal.toLocaleString('en-US')} characters in one story.`);
    }
    if (b.type === 'button') {
      b.label = text(r.label, 120, 'Button label');
      b.url = text(r.url, 2048, 'Button URL');
      if (b.url && !isStoryButtonUrl(b.url)) return error('Button links must start with http://, https://, mailto: or tel:.');
      total += b.label.length + b.url.length;
    }
    if (total > 100_000) return error('The story modules contain too much text.');
    return b;
  });
  return parse(input);
}

/** Modules become the Markdown body, which publishing limits to 20,000 characters: refuse at save with a clear message. */
export function checkStoryBlockLength(blocks: StoryBlock[]): void {
  const md = storyBlocksToMarkdown(blocks);
  if (md.replace(/&lt;/g, '<').length > STORY_BLOCKS_TEXT_MAX || md.length > 4 * STORY_BLOCKS_TEXT_MAX) { // as typed, the same rule as text(); stored size capped at 4x
    error(`The story text is too long: modules together can hold up to ${STORY_BLOCKS_TEXT_MAX.toLocaleString('en-US')} characters.`);
  }
}

const lt = (v: string) => v.replace(/</g, '&lt;');
/** Every plain-text field of one module, nested rows included: escaping and unescaping both go through here, so none can be missed. */
function mapStoryText(b: StoryBlock, f: (v: string) => string): StoryBlock {
  const o: StoryBlock = { ...b };
  for (const key of ['text', 'alt', 'label', 'heading', 'attribution', 'caption', 'transcript', 'credit'] as const) if (o[key] !== undefined) o[key] = f(o[key]!);
  if (o.items) o.items = o.items.map((item) => typeof item === 'string' ? f(item) : { question: f(item.question ?? ''), answer: f(item.answer ?? '') });
  if (o.entries) o.entries = o.entries.map((e) => ({ label: f(e.label ?? ''), text: f(e.text ?? '') }));
  if (o.photos) o.photos = o.photos.map((p) => ({ ...p, alt: f(p.alt ?? '') }));
  return o;
}
/**
 * The same contract as the body (escapeHtmlInMarkdown): every "<" in module text becomes &lt;, so a stored module never
 * holds a tag, comment or autolink. Safe to apply twice. The renderer shows these fields as plain text (see story-block-render).
 */
export function escapeStoryBlocks(blocks: StoryBlock[]): StoryBlock[] {
  return mapStoryBlocks(blocks, (b) => mapStoryText(b, lt));
}

export function parseStoryBlocks(input: unknown): StoryBlock[] {
  if (typeof input !== 'string') return normalizeStoryBlocks(input);
  if (input.length > 700_000) return error('The story modules are too large.');
  try { return normalizeStoryBlocks(JSON.parse(input)); } catch (e) {
    if (e instanceof SyntaxError) return error('The story modules could not be read.');
    throw e;
  }
}
export const parseStoredStoryBlocks = parseStoryBlocks;

/**
 * Stored module data as this version reads it, or null when it can't (a module type from a newer version, bad JSON, a wrong
 * shape). A reader then shows the stored Markdown body; a writer must refuse, so the stored modules are never replaced.
 */
export function readStoredStoryBlocks(raw: unknown): StoryBlock[] | null {
  if (raw === null || raw === undefined || raw === '') return [];
  try { return parseStoryBlocks(raw); } catch { return null; }
}

// "<" is left for escapeHtmlInMarkdown (every consumer applies it), so it never turns into the text `\&lt;`.
const plainMarkdown = (value: string) => value.replace(/[\\`*_[\]>#]/g, (c) => `\\${c}`).replace(/\r?\n/g, ' ');

// A plain line that stays a plain line in Markdown: no list marker, code fence or {{photo N}} marker from the editor's own words.
const plainLine = (value: string) => plainMarkdown(value.trim()).replace(/^([-+~=])/, '\\$1').replace(/^(\d+)([.)])/, '$1\\$2').replace(/\{\{/g, '\\{\\{');
const plainLines = (value: string, prefix = '') => value.split(/\r?\n/).map((line) => `${prefix}${plainLine(line)}`).join('\n');

/**
 * Magazine modules carry no level of their own: their headings sit one step under the latest heading above them (a heading module
 * or a Markdown heading in a paragraph module), so nothing skips a level. The title is level 1; `last` follows reading order.
 */
export interface HeadingContext { last: number }
export const nextHeadingLevel = (context: HeadingContext): number => Math.min(6, Math.max(2, context.last + 1));

/**
 * The level of the last heading a paragraph module renders, so the projection agrees with the page (which reads the rendered
 * HTML): ATX and setext headings, also inside quotes and list items; nothing inside code fences or indented code.
 */
export function lastMarkdownHeading(markdown: string): number | undefined {
  let last: number | undefined, fence = '', paragraph = 0; // paragraph: 1 + quote depth of the open paragraph, 0 = none
  for (const raw of markdown.split(/\r\n?|\n/)) {
    const quote = /^(?: {0,3}>[ \t]?)*/.exec(raw)![0];
    const line = raw.slice(quote.length);
    const depth = 1 + quote.split('>').length - 1;
    const item = /^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+/.exec(line);
    const inner = item ? line.slice(item[0].length) : line;
    if (fence) {
      const close = /^ *(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = '';
      continue;
    }
    const open = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/.exec(inner);
    if (open) { fence = open[1]; paragraph = 0; continue; }
    if (!inner.trim()) { paragraph = 0; continue; }
    const atx = /^ {0,3}(#{1,6})(?:[ \t]|$)/.exec(inner);
    if (atx) { last = atx[1].length; paragraph = 0; continue; }
    if (paragraph === depth && /^ {0,3}(?:=+|-+)[ \t]*$/.test(line)) { last = line.trim()[0] === '=' ? 1 : 2; paragraph = 0; continue; }
    if (/^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(line)) { paragraph = 0; continue; }
    if (item) paragraph = 0;
    else if (!paragraph && !/^(?: {4}|\t)/.test(line)) paragraph = depth;
  }
  return last;
}

/** Search/legacy projection. Image modules contribute nothing (no alt-text paragraph, no inaccessible draft-photo URL). */
export function storyBlocksToMarkdown(blocks: StoryBlock[]): string {
  return projectBlocks(normalizeStoryBlocks(blocks), { last: 1 });
}
function projectBlocks(blocks: StoryBlock[], context: HeadingContext): string {
  const heading = (value: string, level = nextHeadingLevel(context)) => value.trim() ? `${'#'.repeat(level)} ${plainMarkdown(value.trim())}` : '';
  return blocks.map((b) => {
    switch (b.type) {
      case 'section': return (b.content ?? []).map((column) => projectBlocks(column, context)).filter(Boolean).join('\n\n');
      case 'text':
        context.last = lastMarkdownHeading(b.text || '') ?? context.last;
        return b.text || '';
      case 'heading': context.last = b.level || 2; return `${'#'.repeat(b.level || 2)} ${plainMarkdown(b.text || '')}`;
      case 'pullquote': {
        if (!b.text?.trim()) return '';
        return `${plainLines(b.text, '> ')}${b.attribution?.trim() ? `\n>\n> — ${plainMarkdown(b.attribution.trim())}` : ''}`;
      }
      case 'factbox': return [heading(b.heading || ''), stringItems(b).filter((i) => i.trim()).map((i) => `- ${plainLine(i)}`).join('\n')].filter(Boolean).join('\n\n');
      case 'timeline': return [heading(b.heading || ''), (b.entries || []).filter((e) => e.label.trim() || e.text.trim()).map((e) =>
        `- ${[e.label.trim() ? `**${plainMarkdown(e.label.trim())}**` : '', plainLine(e.text)].filter(Boolean).join(': ')}`).join('\n')].filter(Boolean).join('\n\n');
      case 'qa': return qaItems(b).map((q) => [heading(q.question), q.answer.trim() ? plainLines(q.answer.trim()) : ''].filter(Boolean).join('\n\n')).filter(Boolean).join('\n\n');
      case 'quote': return (b.text || '').split('\n').map((line) => `> ${line}`).join('\n');
      case 'list': return (b.items || []).map((item) => `- ${plainMarkdown(item)}`).join('\n');
      case 'video': return b.url ? `[${plainMarkdown(b.label || 'Watch video')}](${b.url})` : '';
      case 'flyer': return '';
      case 'gallery': return '';
      case 'image': return ''; // an image has no text of its own: its description is an attribute, not a paragraph
      case 'button': return b.url ? `[${plainMarkdown(b.label || b.url)}](${b.url.replace(/\(/g, '%28').replace(/\)/g, '%29')})` : plainMarkdown(b.label || '');
      case 'divider': return '---';
      // The title and caption are body text (search, excerpts, older releases). The transcript is not (AUDIO_TEXT).
      case 'audio': return b.file || b.url ? [`**${plainLine(b.label || 'Audio recording')}**`, b.caption?.trim() ? plainLine(b.caption) : '',
        b.url ? `[Listen to the audio](${b.url.replace(/\(/g, '%28').replace(/\)/g, '%29')})` : ''].filter(Boolean).join('\n\n') : '';
      // What an older release shows of a clip: its title and caption.
      case 'clip': return b.file ? [`**${plainLine(b.label || 'Video')}**`, b.caption?.trim() ? plainLine(b.caption) : ''].filter(Boolean).join('\n\n') : '';
    }
  }).filter(Boolean).join('\n\n');
}
export const blocksToMarkdown = storyBlocksToMarkdown;

/**
 * Markdown to paragraph modules of at most `max` characters. Cuts only between paragraphs when it can (never inside a Markdown link
 * unless one paragraph alone is longer than `max`), then at a line break, then at a space.
 */
export function splitMarkdownIntoModules(markdown: string, max = 20_000): string[] {
  const out: string[] = [];
  let rest = markdown;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = window.lastIndexOf('\n\n');
    if (cut <= 0) cut = window.lastIndexOf('\n');
    if (cut <= 0) cut = window.lastIndexOf(' ');
    if (cut <= 0) cut = max;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).replace(/^\s+/, '');
  }
  out.push(rest);
  return out;
}

/**
 * Module text (paragraph, heading, quote, list items, button label, alt) back to what the editor typed: stored "&lt;" shown as "<".
 * Paragraph and quote text too. Output is escaped again on write (escapeHtmlInMarkdown for the body, escapeStoryBlocks for modules).
 */
export function unescapeStoryBlockPlainText(blocks: StoryBlock[]): StoryBlock[] {
  // Paragraph and quote too: the editor shows what was typed, and every "<" is escaped again on write.
  return mapStoryBlocks(blocks, (b) => mapStoryText(b, (v) => v.replace(/&lt;/g, '<')));
}
