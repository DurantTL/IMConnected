// What an email edition is (issue #275): its settings and blocks, their limits, the ready-made looks and every change the
// builder makes. Pure, for the server and the browser. A block is data, never HTML: newsletter-email.ts draws it.
import { contrast, textOn as usualTextOn } from './design-color.ts';

export const LIMITS = {
  blocks: 40, bytes: 200_000, name: 80, subject: 150, preview: 150, text: 4000, heading: 200, label: 60, url: 500,
  quote: 600, who: 80, alt: 300, title: 200, summary: 600, links: 6, date: 60, size: 60,
} as const;
/** Above this Gmail cuts a message at 102 KB. */
export const SIZE_WARNING = 100 * 1024;

export const TYPES = ['story', 'text', 'heading', 'button', 'quote', 'video', 'sponsor', 'social', 'divider', 'picture', 'design'] as const;
export type BlockType = (typeof TYPES)[number];
export const TYPE_NAMES: Record<BlockType, string> = { story: 'Story', text: 'Text', heading: 'Heading', button: 'Button', quote: 'Quote', video: 'Video link', sponsor: 'Sponsor', social: 'Social links', divider: 'Line', picture: 'Picture', design: 'Studio picture' };
/** The blocks the Add menu offers. A Studio picture is kept in the data but arrives later. */
export const OFFERED: readonly BlockType[] = ['text', 'heading', 'button', 'divider', 'picture', 'sponsor', 'quote', 'video', 'social'];
export const DESIGN_LATER = 'Pictures from Studio arrive with the next update.';

export const PLACES = { auto: 'Automatic', top: 'Above', left: 'Left', right: 'Right', none: 'No photo' } as const;
export type Place = keyof typeof PLACES;
export const ALIGNS = { auto: 'As the look does', left: 'Left', center: 'Center', right: 'Right' } as const;
export type Align = keyof typeof ALIGNS;
/** How the stories after the first are laid out. */
export const STYLES = {
  rows: 'Photo beside the words', columns: 'Two side by side', headline: 'Headline first', zigzag: 'Photos left and right in turn',
  numbered: 'Numbered', stacked: 'Photo above the words', letter: 'Like a letter',
} as const;
export type LayoutStyle = keyof typeof STYLES;
// The first name in each list is on Windows, where Outlook takes only the first; the others are for Apple and Android.
export const FONTS = {
  serif: { label: 'Newspaper (Georgia)', stack: "Georgia, 'Times New Roman', Times, serif" },
  elegant: { label: 'Fine book (Palatino)', stack: "'Palatino Linotype', Palatino, 'Book Antiqua', Georgia, serif" },
  sans: { label: 'Modern (Arial)', stack: 'Arial, Helvetica, sans-serif' },
  heavy: { label: 'Extra bold (Arial Black)', stack: "'Arial Black', 'Helvetica Neue', Arial, sans-serif" },
  poster: { label: 'Tall (Impact)', stack: "Impact, Haettenschweiler, 'Arial Narrow', sans-serif" },
  slab: { label: 'Sturdy (Rockwell)', stack: "Rockwell, 'Roboto Slab', 'Courier New', Georgia, serif" },
  rounded: { label: 'Rounded (Arial Rounded)', stack: "'Arial Rounded MT Bold', 'Trebuchet MS', Arial, sans-serif" },
  friendly: { label: 'Friendly (Trebuchet)', stack: "'Trebuchet MS', Verdana, sans-serif" },
  hand: { label: 'Handwritten (Segoe Print)', stack: "'Segoe Print', 'Bradley Hand', Noteworthy, 'Comic Sans MS', cursive" },
  typewriter: { label: 'Typewriter (Courier)', stack: "'Courier New', Courier, monospace" },
} as const;
export type Font = keyof typeof FONTS;
export const SHAPES = { original: 'As it is', wide: 'Wide', square: 'Square' } as const;
export type Shape = keyof typeof SHAPES;

/**
 * A picture's copy for email. `full` is the whole copy, `file` the one shown (cut to the edition's photo shape), `w` and `h`
 * its true size and `alt` the description that came with the photo. `raw`: kept as it came because no browser has made an
 * email copy yet (too large, or turned by a camera note Outlook ignores). The store sets size and `raw` from its own table.
 */
export interface Pic { full: string; file: string; w: number; h: number; from: string; alt: string; raw: boolean }
export const NO_PIC: Pic = { full: '', file: '', w: 0, h: 0, from: '', alt: '', raw: false };
/** The widest copy: twice the email's 600 pixels. */
export const PICTURE_WIDTH = 1200;
export const PICTURE_FILE = /^[0-9a-f]{64}\.(?:jpg|png)$/;
export const PICTURE_FROM = /^(?:|upload|story:[a-z0-9][a-z0-9-]{0,199}:\d{1,2}|library:[0-9a-f]{64})$/;

export interface Link { label: string; url: string }
export interface Block {
  id: number; type: BlockType;
  /** Text block, heading and quote words. */
  text: string;
  /** Button and video words, sponsor name, and a story's own button words. */
  label: string;
  url: string; who: string; slug: string;
  /** A story's words for this newsletter; '' = the story's own. */
  title: string; summary: string;
  alt: string; place: Place; pic: Pic; links: Link[]; design: number;
  bg: string; color: string; align: Align; size: number; space: number;
}
export interface Settings {
  look: string; style: LayoutStyle; font: Font; color: string; accent: string;
  /** The colors were chosen here, so another look keeps them. */
  own: boolean;
  button: string; lead: boolean; photos: boolean; shape: Shape;
}
/** `next` is the number the next block gets. It only grows, so the number of a removed block never comes back. */
export interface EditionData { settings: Settings; blocks: Block[]; next: number }

export const DEFAULT_SETTINGS: Settings = { look: 'classic', style: 'rows', font: 'serif', color: '#13294b', accent: '#9a3324', own: false, button: 'Read the story', lead: true, photos: true, shape: 'original' };
export const newBlock = (type: BlockType, id: number): Block => ({
  id, type, text: '', label: '', url: '', who: '', slug: '', title: '', summary: '', alt: '', place: 'auto', pic: { ...NO_PIC }, links: [], design: 0,
  bg: '', color: '', align: 'auto', size: 0, space: 14,
});
/** The number for a new block: never one that is, or was, in this edition. */
export const nextId = (data: { blocks: readonly { id: number }[]; next?: number }): number => Math.max(data.next ?? 1, ...data.blocks.map((b) => b.id + 1));
/** A block added at the end or after place `at`, and the number after it noted. */
export function withBlock(data: EditionData, block: Block, at = data.blocks.length): EditionData {
  const blocks = data.blocks.slice();
  blocks.splice(at, 0, block);
  return { ...data, blocks, next: Math.max(nextId(data), block.id + 1) };
}

/** The fields each type keeps, beyond its place in the list and its style. */
export const FIELDS: Record<BlockType, readonly (keyof Block)[]> = {
  story: ['slug', 'title', 'summary', 'label', 'place', 'pic', 'alt'], text: ['text'], heading: ['text'], button: ['label', 'url'],
  quote: ['text', 'who'], video: ['label', 'url', 'pic', 'alt'], sponsor: ['label', 'url', 'pic', 'alt'], social: ['links'],
  divider: [], picture: ['pic', 'alt', 'url'], design: ['design', 'alt'],
};
const STYLE_FIELDS = ['bg', 'color', 'align', 'size', 'space'] as const;
const LENGTHS: Partial<Record<keyof Block, number>> = { label: LIMITS.label, url: LIMITS.url, who: LIMITS.who, slug: 200, title: LIMITS.title, summary: LIMITS.summary, alt: LIMITS.alt };
export const textLimit = (type: BlockType): number => (type === 'heading' ? LIMITS.heading : type === 'quote' ? LIMITS.quote : LIMITS.text);
const WORDS: Partial<Record<keyof Block, string>> = { text: 'words', label: 'button words or name', url: 'link', who: 'who said it', title: 'title', summary: 'summary', alt: 'picture description', slug: 'story' };

/** One line of plain text: control characters and line breaks become spaces. */
export const oneLine = (value: unknown): string => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim() : '');
export const manyLines = (value: unknown): string => (typeof value === 'string' ? value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').replace(/^\n+|\s+$/g, '') : '');
export const isColor = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/.test(v);

const plainAddress = (s: string): string => s.replace(/\[/g, '%5B').replace(/\]/g, '%5D').replace(/%(?![0-9a-f]{2})/gi, '%25');

/**
 * Words with no email service's merge tag in them: `{{x}}`, `{%x%}`, `{$x}`, `*|X|*`, `[[x]]`, `%%x%%` and `%X%` get a space
 * inside the marks, so people read the same words and no service fills them in. Everything a person or a story wrote goes
 * through this on its way into an email, the subject and preview line too (#276 must use it for those).
 */
export const noMergeTags = (words: string): string => words
  .replace(/\{(?=[{%#$])|[}%#](?=\})|\*(?=\|)|\|(?=\*)|\[(?=\[)|\](?=\])|%(?=%)/g, '$& ')
  // Inside an address %E2 is a letter's code: there only a stray percent sign is changed.
  .replace(/https?:\/\/[^\s<>"']+|%([A-Za-z][A-Za-z0-9_.-]*)%/g, (all: string, name?: string) => (name === undefined ? plainAddress(all) : `% ${name} %`));

/**
 * The one checker for every link in a newsletter: an absolute http, https or mailto address, or ''. Nothing with spaces,
 * quotes, angle brackets or braces. An address can hold no service's merge tag: square brackets and stray percent signs are
 * written as their codes.
 */
export function safeLink(value: unknown): string {
  if (typeof value !== 'string') return '';
  const url = value.trim();
  if (!url || url.length > 2000 || /[\s<>"'`\\{}|^\u0000-\u001f\u007f]/.test(url)) return '';
  if (/^mailto:/i.test(url)) return /^mailto:[^@/?#]+@[^@/?#]+\.[^@/?#]+(\?.*)?$/i.test(url) ? plainAddress(url) : '';
  if (!/^https?:\/\/[^/?#]/i.test(url)) return '';
  try { const at = new URL(url); return (at.protocol === 'http:' || at.protocol === 'https:') && !at.username && !at.password ? at.origin + plainAddress(at.href.slice(at.origin.length)) : ''; } catch { return ''; }
}

/** A video block's link: YouTube, Vimeo or a page of this site. */
export function videoLink(value: unknown, site: string): string {
  const url = safeLink(value);
  if (!url || url.startsWith('mailto:')) return '';
  const at = new URL(url);
  if (at.origin === new URL(site).origin) return url;
  return at.protocol === 'https:' && /^(?:www\.|m\.|player\.)?(?:youtube\.com|vimeo\.com)$|^youtu\.be$/.test(at.hostname) ? url : '';
}

// ---------- looks ----------
/** What a look is made of. How each part is drawn is in newsletter-email.ts. */
export interface Look {
  key: string; name: string; note: string;
  settings: Pick<Settings, 'style' | 'font' | 'color' | 'accent' | 'lead'>;
  /** Around the email, behind its words, its words, and its quiet words. */
  page: string; paper: string; ink: string; muted: string;
  /** Lettering of ordinary words, their size and line height, and the space at the sides. */
  body: Font; size: number; line: number; pad: number;
}
export const LOOKS: readonly Look[] = [
  { key: 'classic', name: 'Classic', note: 'A newspaper: ruled name line, one big story, then rows', settings: { style: 'rows', font: 'serif', color: '#13294b', accent: '#9a3324', lead: true }, page: '#e7e3da', paper: '#ffffff', ink: '#1b2430', muted: '#56606b', body: 'serif', size: 17, line: 28, pad: 36 },
  { key: 'bright', name: 'Bright magazine', note: 'Sunny color blocks, stories two by two', settings: { style: 'columns', font: 'rounded', color: '#0a5f5a', accent: '#ffd23f', lead: true }, page: '#fff3c9', paper: '#ffffff', ink: '#1d2b2a', muted: '#4d5c5a', body: 'sans', size: 17, line: 27, pad: 20 },
  { key: 'bold', name: 'Big headline', note: 'Black, white and one hot color; words before pictures', settings: { style: 'headline', font: 'heavy', color: '#c81e0e', accent: '#111111', lead: true }, page: '#ffffff', paper: '#ffffff', ink: '#111111', muted: '#555555', body: 'sans', size: 17, line: 27, pad: 28 },
  { key: 'hand', name: 'Handmade', note: 'Handwriting, taped headings and snapshots on craft paper', settings: { style: 'zigzag', font: 'hand', color: '#2c5a38', accent: '#f4b8a4', lead: false }, page: '#cda877', paper: '#fff9ec', ink: '#3b2f24', muted: '#6b5842', body: 'friendly', size: 17, line: 28, pad: 34 },
  { key: 'poster', name: 'Poster', note: 'Dark, tall lettering and numbered bands', settings: { style: 'numbered', font: 'poster', color: '#ff7a2f', accent: '#fff1dc', lead: true }, page: '#120e0c', paper: '#1e1815', ink: '#fff1dc', muted: '#cbb9a4', body: 'sans', size: 17, line: 27, pad: 28 },
  { key: 'calm', name: 'Quiet', note: 'Soft stone paper, fine lettering, lots of room', settings: { style: 'stacked', font: 'elegant', color: '#45604f', accent: '#b9a88a', lead: true }, page: '#efebe2', paper: '#f8f5ee', ink: '#34393a', muted: '#62645d', body: 'elegant', size: 18, line: 31, pad: 60 },
  { key: 'letter', name: 'Plain letter', note: 'Typed on plain paper in an airmail envelope, signed at the end', settings: { style: 'letter', font: 'typewriter', color: '#1d3f8f', accent: '#c0392b', lead: false }, page: '#d9e2ea', paper: '#fffefa', ink: '#22252b', muted: '#5a5f68', body: 'typewriter', size: 16, line: 27, pad: 48 },
];
export const lookOf = (s: Pick<Settings, 'look'>): Look => LOOKS.find((l) => l.key === s.look) ?? LOOKS[0];

/**
 * A look sets the layout, lettering and colors and clears the block styles chosen before. Words and pictures stay, and so do
 * colors the person chose (`own`).
 */
export function wearLook(data: EditionData, key: string): EditionData {
  const look = LOOKS.find((l) => l.key === key);
  if (!look) return data;
  const { color, accent, own } = data.settings;
  const settings = { ...data.settings, ...look.settings, look: key, ...(own ? { color, accent } : {}) };
  return { ...data, settings, blocks: data.blocks.map((b) => ({ ...b, bg: '', color: '', align: 'auto' as const, size: 0, space: 14 })) };
}

export const BACKGROUNDS = ['', '#f7f3ea', '#e8f4f3', '#fdf3d7', '#fbe9e4'] as const;
export const BACKGROUND_NAMES: Record<string, string> = { '': 'As the look does', '#f7f3ea': 'Cream', '#e8f4f3': 'Mint', '#fdf3d7': 'Butter', '#fbe9e4': 'Blush' };

/** Words on a solid color: the site's white or dark, or black on the few middle colors where neither is clear enough. */
export const textOn = (bg: string): string => { const usual = usualTextOn(bg); return contrast(usual, bg) >= 4.5 ? usual : '#000000'; };

/** The word color a block starts with. */
export const wordColor = (b: Block, s: Settings): string => b.color || (b.bg ? textOn(b.bg) : lookOf(s).ink);

// ---------- reading ----------
type Bad = { ok: false; error: string };
const bad = (error: string): Bad => ({ ok: false, error });
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const whole = (v: unknown, min: number, max: number, fallback: number) => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : fallback);

function readPic(v: unknown): Pic {
  if (!obj(v)) return { ...NO_PIC };
  const file = typeof v.file === 'string' && PICTURE_FILE.test(v.file) ? v.file : '';
  const full = typeof v.full === 'string' && PICTURE_FILE.test(v.full) ? v.full : file;
  const from = typeof v.from === 'string' && PICTURE_FROM.test(v.from) ? v.from : '';
  const alt = oneLine(v.alt).slice(0, LIMITS.alt);
  return file ? { full, file, w: whole(v.w, 1, 100_000, PICTURE_WIDTH), h: whole(v.h, 1, 100_000, 675), from, alt, raw: v.raw === true } : { ...NO_PIC, from, alt };
}

/** One block as stored or posted. `strict` refuses what is too long or unknown; otherwise it is cut and `odd` is set. */
function readBlock(v: unknown, strict: boolean, note: () => void): Block | Bad {
  if (!obj(v) || !(TYPES as readonly unknown[]).includes(v.type)) return bad('A block of an unknown kind.');
  const type = v.type as BlockType;
  const block = newBlock(type, whole(v.id, 1, 1_000_000, 0));
  if (!block.id) return bad('A block without a number.');
  const keep = new Set<string>(['id', 'type', ...FIELDS[type], ...STYLE_FIELDS]);
  if (Object.keys(v).some((k) => !keep.has(k))) note();
  const named = TYPE_NAMES[type];
  // A value that is given but not one this release offers: a save refuses it, a read notes it.
  let wrong = '';
  const expect = (key: string, ok: (value: unknown) => boolean, words: string) => { if (v[key] !== undefined && !ok(v[key])) wrong ||= `${named}: ${words}`; };
  const colored = (x: unknown) => x === '' || isColor(x);
  const between = (min: number, max: number) => (x: unknown) => typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max;
  expect('bg', colored, 'that background isn’t a color.');
  expect('color', colored, 'that color isn’t a color.');
  expect('align', (x) => typeof x === 'string' && (x === '' || Object.hasOwn(ALIGNS, x)), 'choose how to line it up from the list.');
  expect('size', (x) => x === 0 || between(13, LIMITS.size)(x), `the size is from 13 to ${LIMITS.size}.`);
  expect('space', between(0, 50), 'the space around it is from 0 to 50.');
  if (FIELDS[type].includes('pic')) expect('pic', (x) => obj(x) && (['file', 'full'] as const).every((k) => x[k] === undefined || x[k] === '' || (typeof x[k] === 'string' && PICTURE_FILE.test(x[k] as string))), 'that picture can’t be used.');
  if (FIELDS[type].includes('place')) expect('place', (x) => typeof x === 'string' && (x === '' || Object.hasOwn(PLACES, x)), 'choose the photo place from the list.');
  if (wrong) { if (strict) return bad(wrong); note(); }
  for (const field of FIELDS[type]) {
    const raw = v[field];
    if (field === 'pic') block.pic = readPic(raw);
    else if (field === 'place') block.place = typeof raw === 'string' && Object.hasOwn(PLACES, raw) ? (raw as Place) : 'auto';
    else if (field === 'design') block.design = whole(raw, 0, 1_000_000_000, 0);
    else if (field === 'links') {
      const list = Array.isArray(raw) ? raw : [];
      const links = list.filter(obj).map((l) => ({ label: oneLine(l.label), url: oneLine(l.url) })).filter((l) => l.label || l.url);
      if (links.length > LIMITS.links) { if (strict) return bad(`${named}: at most ${LIMITS.links} links.`); note(); }
      if (strict && links.some((l) => l.label.length > LIMITS.label || l.url.length > LIMITS.url)) return bad(`${named}: a link or its name is too long.`);
      block.links = links.slice(0, LIMITS.links).map((l) => ({ label: l.label.slice(0, LIMITS.label), url: l.url.slice(0, LIMITS.url) }));
    } else {
      const many = field === 'text' && type !== 'heading';
      const value = many ? manyLines(raw) : oneLine(raw);
      const max = field === 'text' ? textLimit(type) : LENGTHS[field]!;
      if (value.length > max) { if (strict) return bad(`${named}: the ${WORDS[field]} may be up to ${max} characters.`); note(); }
      (block as unknown as Record<string, string>)[field] = value.slice(0, max);
    }
  }
  block.bg = isColor(v.bg) ? v.bg : '';
  block.color = isColor(v.color) ? v.color : '';
  block.align = typeof v.align === 'string' && Object.hasOwn(ALIGNS, v.align) ? (v.align as Align) : 'auto';
  block.size = whole(v.size, 13, LIMITS.size, 0);
  block.space = whole(v.space, 0, 50, 14);
  return block;
}

function readSettings(v: unknown, note: () => void): Settings {
  const s = obj(v) ? v : {};
  if (Object.keys(s).some((k) => !Object.hasOwn(DEFAULT_SETTINGS, k))) note();
  const pick = <T extends string>(value: unknown, table: Record<T, unknown>, fallback: T): T => {
    if (typeof value === 'string' && Object.hasOwn(table, value)) return value as T;
    if (value !== undefined) note();
    return fallback;
  };
  for (const c of [s.color, s.accent]) if (c !== undefined && !isColor(c)) note();
  const look = typeof s.look === 'string' && LOOKS.some((l) => l.key === s.look) ? s.look : DEFAULT_SETTINGS.look;
  if (s.look !== undefined && s.look !== look) note();
  return {
    look,
    style: pick(s.style, STYLES, DEFAULT_SETTINGS.style), font: pick(s.font, FONTS, DEFAULT_SETTINGS.font),
    color: isColor(s.color) ? s.color : DEFAULT_SETTINGS.color, accent: isColor(s.accent) ? s.accent : DEFAULT_SETTINGS.accent, own: s.own === true, button: oneLine(s.button).slice(0, LIMITS.label) || DEFAULT_SETTINGS.button,
    lead: typeof s.lead === 'boolean' ? s.lead : DEFAULT_SETTINGS.lead, photos: typeof s.photos === 'boolean' ? s.photos : DEFAULT_SETTINGS.photos,
    shape: pick(s.shape, SHAPES, DEFAULT_SETTINGS.shape),
  };
}

export const serializeData = (data: EditionData): string => JSON.stringify({
  v: 1, next: nextId(data), settings: data.settings,
  blocks: data.blocks.map((b) => Object.fromEntries((['id', 'type', ...FIELDS[b.type], ...STYLE_FIELDS] as const).map((k) => [k, b[k as keyof Block]]))),
});

const bytesOf = (s: string): number => new TextEncoder().encode(s).length;

/** The strict reader every save goes through. */
export function checkData(value: unknown): { ok: true; data: EditionData } | Bad {
  if (!obj(value) || !Array.isArray(value.blocks)) return bad('The edition could not be read.');
  if (value.blocks.length > LIMITS.blocks) return bad(`An edition can have ${LIMITS.blocks} blocks. Remove some first.`);
  const blocks: Block[] = [];
  const ids = new Set<number>();
  for (const raw of value.blocks) {
    const block = readBlock(raw, true, () => {});
    if ('ok' in block) return block;
    if (ids.has(block.id)) return bad('Two blocks have the same number.');
    ids.add(block.id);
    blocks.push(block);
  }
  let odd = false;
  const data: EditionData = { settings: readSettings(value.settings, () => { odd = true; }), blocks, next: nextId({ blocks, next: whole(value.next, 1, 1_000_001, 1) }) };
  if (odd) return bad('One of the design choices isn’t offered. Choose it again.');
  return bytesOf(serializeData(data)) > LIMITS.bytes ? bad('This edition is too large to save. Shorten some blocks.') : { ok: true, data };
}

/** The lenient reader for stored rows. `newer`: a later release wrote something here, so it may only be looked at. */
export function readData(json: string): EditionData & { newer: boolean } {
  let newer = false;
  const note = () => { newer = true; };
  let v: unknown;
  try { v = JSON.parse(json); } catch { return { settings: { ...DEFAULT_SETTINGS }, blocks: [], next: 1, newer: true }; }
  if (!obj(v) || v.v !== 1 || !Array.isArray(v.blocks)) note();
  const source = obj(v) ? v : {};
  const blocks: Block[] = [];
  for (const raw of Array.isArray(source.blocks) ? source.blocks.slice(0, 200) : []) {
    const block = readBlock(raw, false, note);
    if ('ok' in block || blocks.some((b) => b.id === block.id)) note(); else blocks.push(block);
  }
  return { settings: readSettings(source.settings, note), blocks, next: nextId({ blocks, next: whole(source.next, 1, 1_000_001, 1) }), newer };
}

// ---------- changes ----------
/**
 * One button of the builder: 'up:3', 'down:3', 'remove:3', 'copy:3', 'words:3' (use the story's words again), 'nopic:3', 'move:3:0',
 * 'add:text', 'look:bright', 'site:#rrggbb' (the main color of the site's theme) or 'palette' (the look's own colors again).
 */
export function applyOp(data: EditionData, op: string): EditionData {
  const [what, arg = '', to = ''] = op.split(':');
  const blocks = data.blocks.slice();
  const at = blocks.findIndex((b) => String(b.id) === arg);
  const move = (from: number, place: number) => {
    const [b] = blocks.splice(from, 1);
    blocks.splice(Math.max(0, Math.min(place, blocks.length)), 0, b);
  };
  if (what === 'look') return wearLook(data, arg);
  if (what === 'site') return isColor(arg) ? { ...data, settings: { ...data.settings, color: arg, own: true } } : data;
  if (what === 'palette') { const { color, accent } = lookOf(data.settings).settings; return { ...data, settings: { ...data.settings, color, accent, own: false } }; }
  if (what === 'add') {
    if (!(OFFERED as readonly string[]).includes(arg) || blocks.length >= LIMITS.blocks) return data;
    return withBlock(data, newBlock(arg as BlockType, nextId(data)));
  }
  if (at < 0) return data;
  if (what === 'up' && at > 0) move(at, at - 1);
  else if (what === 'down' && at < blocks.length - 1) move(at, at + 1);
  else if (what === 'move' && /^\d{1,3}$/.test(to)) move(at, Number(to));
  else if (what === 'remove') blocks.splice(at, 1);
  else if (what === 'copy' && blocks.length < LIMITS.blocks) return withBlock(data, { ...structuredClone(blocks[at]), id: nextId(data) }, at + 1);
  else if (what === 'words') blocks[at] = { ...blocks[at], title: '', summary: '', label: '' };
  else if (what === 'nopic') blocks[at] = { ...blocks[at], pic: { ...NO_PIC }, alt: '' };
  else return data;
  return { ...data, blocks };
}

// ---------- the builder's form ----------
export interface FormLike { get(name: string): unknown; getAll(name: string): unknown[]; has(name: string): boolean }

/**
 * The settings and blocks as the builder's form holds them: `b` names each block in order, `b<id>_<field>` its fields.
 * `held` is the stored edition: a picture comes from there, and only while the block is still the same kind for the same
 * story. (After someone else's save, the same number may be another block.)
 */
export function dataFromForm(form: FormLike, held: EditionData): unknown {
  const str = (name: string, fallback = ''): string => { const v = form.get(name); return typeof v === 'string' ? v : fallback; };
  const num = (name: string) => (/^\d{1,9}$/.test(str(name)) ? Number(str(name)) : 0);
  const before = new Map(held.blocks.map((b) => [b.id, b]));
  const blocks = form.getAll('b').slice(0, LIMITS.blocks + 1).map((raw) => {
    const id = Number(raw);
    const p = `b${id}_`;
    const at = before.get(id);
    const type = (form.has(`${p}type`) ? str(`${p}type`) : at?.type ?? '') as BlockType;
    const slug = form.has(`${p}slug`) ? str(`${p}slug`) : at?.type === type ? at.slug : '';
    const old = at && at.type === type && at.slug === slug ? at : undefined;
    const out: Record<string, unknown> = { id, type, bg: str(`${p}bg`), color: form.has(`${p}colorOn`) ? str(`${p}color`) : '', align: str(`${p}align`), size: num(`${p}size`), space: form.has(`${p}space`) ? num(`${p}space`) : 14 };
    for (const field of Object.hasOwn(FIELDS, type) ? FIELDS[type] : []) {
      if (field === 'pic') out.pic = old?.pic ?? NO_PIC;
      else if (field === 'slug') out.slug = slug;
      else if (field === 'design') out.design = old?.design ?? 0;
      else if (field === 'links') out.links = Array.from({ length: LIMITS.links }, (_, i) => ({ label: str(`${p}ln${i}`), url: str(`${p}lu${i}`) }));
      else out[field] = str(`${p}${field}`);
    }
    return out;
  });
  const s = held.settings;
  return {
    settings: form.has('s_style') ? { look: str('s_look'), style: str('s_style'), font: str('s_font'), color: str('s_color'), accent: str('s_accent'), own: form.has('s_own'), button: str('s_button'), lead: form.has('s_lead'), photos: form.has('s_photos'), shape: str('s_shape') } : s,
    blocks, next: held.next,
  };
}
