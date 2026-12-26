// What an email edition is (issue #275): its settings and blocks, their limits, the ready-made looks and every change the
// builder makes. Pure, for the server and the browser. A block is data, never HTML: newsletter-email.ts draws it.
import { contrast, textOn } from './design-color.ts';

export const LIMITS = {
  blocks: 40, bytes: 200_000, name: 80, subject: 150, preview: 150, text: 4000, heading: 200, label: 60, url: 500,
  quote: 600, who: 80, alt: 300, title: 200, summary: 600, links: 6,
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
export const ALIGNS = { left: 'Left', center: 'Center', right: 'Right' } as const;
export type Align = keyof typeof ALIGNS;
export const STYLES = { classic: 'Classic', cards: 'Cards', plain: 'Plain' } as const;
export type LayoutStyle = keyof typeof STYLES;
export const FONTS = {
  serif: { label: 'Book (Georgia)', stack: "Georgia, 'Times New Roman', Times, serif" },
  sans: { label: 'Modern (Arial)', stack: 'Arial, Helvetica, sans-serif' },
  condensed: { label: 'Poster (Arial Narrow)', stack: "'Arial Narrow', 'Helvetica Neue', Arial, sans-serif" },
  friendly: { label: 'Friendly (Trebuchet)', stack: "'Trebuchet MS', Verdana, sans-serif" },
} as const;
export type Font = keyof typeof FONTS;
export const SHAPES = { original: 'As it is', wide: 'Wide', square: 'Square' } as const;
export type Shape = keyof typeof SHAPES;

/** A picture's copy for email. `full` is the whole copy, `file` the one shown (cut to the edition's photo shape). */
export interface Pic { full: string; file: string; w: number; h: number; from: string }
export const NO_PIC: Pic = { full: '', file: '', w: 0, h: 0, from: '' };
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
export interface Settings { look: string; style: LayoutStyle; font: Font; color: string; button: string; lead: boolean; photos: boolean; shape: Shape }
export interface EditionData { settings: Settings; blocks: Block[] }

export const DEFAULT_SETTINGS: Settings = { look: 'classic', style: 'classic', font: 'serif', color: '#13294b', button: 'Read the story', lead: true, photos: true, shape: 'original' };
export const newBlock = (type: BlockType, id: number): Block => ({
  id, type, text: '', label: '', url: '', who: '', slug: '', title: '', summary: '', alt: '', place: 'auto', pic: { ...NO_PIC }, links: [], design: 0,
  bg: '', color: '', align: 'left', size: 0, space: 14,
});
export const nextId = (blocks: readonly Block[]): number => Math.max(0, ...blocks.map((b) => b.id)) + 1;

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

/**
 * The one checker for every link in a newsletter: an absolute http, https or mailto address, or ''. Nothing with spaces,
 * quotes, brackets or braces (a service's merge fields are written with braces).
 */
export function safeLink(value: unknown): string {
  if (typeof value !== 'string') return '';
  const url = value.trim();
  if (!url || url.length > 2000 || /[\s<>"'`\\{}|^\u0000-\u001f\u007f]/.test(url)) return '';
  if (/^mailto:/i.test(url)) return /^mailto:[^@/?#]+@[^@/?#]+\.[^@/?#]+(\?.*)?$/i.test(url) ? url : '';
  if (!/^https?:\/\/[^/?#]/i.test(url)) return '';
  try { const at = new URL(url); return (at.protocol === 'http:' || at.protocol === 'https:') && !at.username && !at.password ? at.href : ''; } catch { return ''; }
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
export interface Look { key: string; name: string; note: string; settings: Partial<Settings>; paint?: (block: Block, main: string) => void }
const warm = '#fdf3d7';
export const LOOKS: readonly Look[] = [
  { key: 'classic', name: 'Classic', note: 'Centered name band and ruled headings', settings: { style: 'classic', font: 'serif', lead: true } },
  { key: 'bright', name: 'Bright magazine', note: 'Cards, big pictures, warm text boxes', settings: { style: 'cards', font: 'sans', lead: true }, paint: (b) => { if (b.type === 'text') b.bg = warm; } },
  { key: 'bold', name: 'Big headline', note: 'Large words first', settings: { style: 'plain', font: 'sans', lead: true }, paint: (b) => { if (b.type === 'heading') { b.size = 36; b.color = ''; } } },
  { key: 'hand', name: 'Handmade', note: 'Friendly lettering on warm paper', settings: { style: 'plain', font: 'friendly', lead: false }, paint: (b) => { if (b.type === 'text' || b.type === 'quote') b.bg = warm; if (b.type === 'heading') b.align = 'center'; } },
  { key: 'poster', name: 'Poster', note: 'Tall headings on your main color', settings: { style: 'classic', font: 'condensed', lead: true }, paint: (b, main) => { if (b.type === 'heading') { b.bg = main; b.color = textOn(main); b.align = 'center'; b.size = 30; } } },
  { key: 'calm', name: 'Quiet', note: 'Plain and open', settings: { style: 'plain', font: 'serif', lead: true }, paint: (b) => { if (b.type === 'heading') b.align = 'center'; } },
  { key: 'letter', name: 'Plain letter', note: 'Reads like a letter', settings: { style: 'plain', font: 'serif', lead: false } },
];

/** A look sets the style, lettering and block styles, replacing the block styles chosen before. */
export function wearLook(data: EditionData, key: string): EditionData {
  const look = LOOKS.find((l) => l.key === key);
  if (!look) return data;
  const settings = { ...data.settings, ...look.settings, look: key };
  const blocks = data.blocks.map((b) => {
    const next: Block = { ...b, bg: '', color: '', align: 'left', size: 0, space: 14 };
    look.paint?.(next, settings.color);
    return next;
  });
  return { settings, blocks };
}

export const BACKGROUNDS = ['', '#f7f3ea', '#e8f4f3', '#fdf3d7', '#fbe9e4'] as const;
export const BACKGROUND_NAMES: Record<string, string> = { '': 'None', '#f7f3ea': 'Cream', '#e8f4f3': 'Mint', '#fdf3d7': 'Butter', '#fbe9e4': 'Blush' };
export const INK = '#1b2430';
export const PAPER = '#ffffff';

/** The word color a block is drawn with. */
export const wordColor = (b: Block): string => b.color || (b.bg ? textOn(b.bg) : INK);

export interface Readability { where: string; block: number; ratio: number }
/** Pairs of word and background colors that are hard to read (under 4.5 to 1). */
export function hardToRead(data: EditionData): Readability[] {
  const out: Readability[] = [];
  const main = data.settings.color;
  const add = (where: string, block: number, fg: string, bg: string) => { const ratio = contrast(fg, bg); if (ratio < 4.5) out.push({ where, block, ratio: Math.round(ratio * 10) / 10 }); };
  if (data.settings.style === 'plain') add('The main color on white', 0, main, PAPER);
  else add('The name band', 0, textOn(main), main);
  data.blocks.forEach((b, i) => {
    const name = `Block ${i + 1} (${TYPE_NAMES[b.type]})`;
    const bg = b.bg || PAPER;
    if (b.type === 'button') add(name, b.id, textOn(b.color || main), b.color || main);
    else if (b.type === 'story') { add(name, b.id, b.color || (b.bg ? textOn(b.bg) : INK), bg); if (data.settings.style === 'plain') add(name, b.id, main, bg); }
    else if (b.type !== 'divider' && b.type !== 'design' && b.type !== 'picture') add(name, b.id, wordColor(b), bg);
  });
  return out;
}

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
  return file ? { full, file, w: whole(v.w, 1, 1200, 1200), h: whole(v.h, 1, 4000, 675), from } : { ...NO_PIC, from };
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
  expect('size', (x) => x === 0 || between(13, 44)(x), 'the size is from 13 to 44.');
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
  block.align = typeof v.align === 'string' && Object.hasOwn(ALIGNS, v.align) ? (v.align as Align) : 'left';
  block.size = whole(v.size, 13, 44, 0);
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
  if (s.color !== undefined && !isColor(s.color)) note();
  return {
    look: typeof s.look === 'string' && (s.look === '' || LOOKS.some((l) => l.key === s.look)) ? s.look : '',
    style: pick(s.style, STYLES, DEFAULT_SETTINGS.style), font: pick(s.font, FONTS, DEFAULT_SETTINGS.font),
    color: isColor(s.color) ? s.color : DEFAULT_SETTINGS.color, button: oneLine(s.button).slice(0, LIMITS.label) || DEFAULT_SETTINGS.button,
    lead: typeof s.lead === 'boolean' ? s.lead : DEFAULT_SETTINGS.lead, photos: typeof s.photos === 'boolean' ? s.photos : DEFAULT_SETTINGS.photos,
    shape: pick(s.shape, SHAPES, DEFAULT_SETTINGS.shape),
  };
}

export const serializeData = (data: EditionData): string => JSON.stringify({
  v: 1, settings: data.settings,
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
  const data = { settings: readSettings(value.settings, () => { odd = true; }), blocks };
  if (odd) return bad('One of the design choices isn’t offered. Choose it again.');
  return bytesOf(serializeData(data)) > LIMITS.bytes ? bad('This edition is too large to save. Shorten some blocks.') : { ok: true, data };
}

/** The lenient reader for stored rows. `newer`: a later release wrote something here, so it may only be looked at. */
export function readData(json: string): EditionData & { newer: boolean } {
  let newer = false;
  const note = () => { newer = true; };
  let v: unknown;
  try { v = JSON.parse(json); } catch { return { settings: { ...DEFAULT_SETTINGS }, blocks: [], newer: true }; }
  if (!obj(v) || v.v !== 1 || !Array.isArray(v.blocks)) note();
  const source = obj(v) ? v : {};
  const blocks: Block[] = [];
  for (const raw of Array.isArray(source.blocks) ? source.blocks.slice(0, 200) : []) {
    const block = readBlock(raw, false, note);
    if ('ok' in block || blocks.some((b) => b.id === block.id)) note(); else blocks.push(block);
  }
  return { settings: readSettings(source.settings, note), blocks, newer };
}

// ---------- changes ----------
/**
 * One button of the builder: 'up:3', 'down:3', 'remove:3', 'copy:3', 'words:3' (use the story's words again), 'nopic:3', 'move:3:0',
 * 'add:text', 'look:bright' or 'site:#rrggbb' (the main color of the site's theme).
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
  if (what === 'site') return isColor(arg) ? { settings: { ...data.settings, color: arg }, blocks } : data;
  if (what === 'add') {
    if (!(OFFERED as readonly string[]).includes(arg) || blocks.length >= LIMITS.blocks) return data;
    blocks.push(newBlock(arg as BlockType, nextId(blocks)));
    return { ...data, blocks };
  }
  if (at < 0) return data;
  if (what === 'up' && at > 0) move(at, at - 1);
  else if (what === 'down' && at < blocks.length - 1) move(at, at + 1);
  else if (what === 'move' && /^\d{1,3}$/.test(to)) move(at, Number(to));
  else if (what === 'remove') blocks.splice(at, 1);
  else if (what === 'copy' && blocks.length < LIMITS.blocks) blocks.splice(at + 1, 0, { ...structuredClone(blocks[at]), id: nextId(blocks) });
  else if (what === 'words') blocks[at] = { ...blocks[at], title: '', summary: '', label: '' };
  else if (what === 'nopic') blocks[at] = { ...blocks[at], pic: { ...NO_PIC } };
  else return data;
  return { ...data, blocks };
}

// ---------- the builder's form ----------
export interface FormLike { get(name: string): unknown; getAll(name: string): unknown[]; has(name: string): boolean }

/**
 * The settings and blocks as the builder's form holds them: `b` names each block in order, `b<id>_<field>` its fields.
 * `held` is the stored edition: what a form can't carry (a picture, a story's address) comes from there.
 */
export function dataFromForm(form: FormLike, held: EditionData): unknown {
  const str = (name: string, fallback = ''): string => { const v = form.get(name); return typeof v === 'string' ? v : fallback; };
  const num = (name: string) => (/^\d{1,9}$/.test(str(name)) ? Number(str(name)) : 0);
  const before = new Map(held.blocks.map((b) => [b.id, b]));
  const blocks = form.getAll('b').slice(0, LIMITS.blocks + 1).map((raw) => {
    const id = Number(raw);
    const old = before.get(id);
    const type = old?.type ?? (str(`b${id}_type`) as BlockType);
    const p = `b${id}_`;
    const out: Record<string, unknown> = { id, type, bg: str(`${p}bg`), color: form.has(`${p}colorOn`) ? str(`${p}color`) : '', align: str(`${p}align`), size: num(`${p}size`), space: form.has(`${p}space`) ? num(`${p}space`) : 14 };
    for (const field of FIELDS[type] ?? []) {
      if (field === 'pic') out.pic = old?.pic ?? NO_PIC;
      else if (field === 'slug') out.slug = old?.slug ?? str(`${p}slug`);
      else if (field === 'design') out.design = old?.design ?? 0;
      else if (field === 'links') out.links = Array.from({ length: LIMITS.links }, (_, i) => ({ label: str(`${p}ln${i}`), url: str(`${p}lu${i}`) }));
      else out[field] = str(`${p}${field}`);
    }
    return out;
  });
  const s = held.settings;
  return {
    settings: form.has('s_style') ? { look: str('s_look'), style: str('s_style'), font: str('s_font'), color: str('s_color'), button: str('s_button'), lead: form.has('s_lead'), photos: form.has('s_photos'), shape: str('s_shape') } : s,
    blocks,
  };
}
