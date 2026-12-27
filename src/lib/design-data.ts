// What a Studio design is (issue #273): the types, the limits, the names a value may take and the only validator. Pure and
// import-free, so the server, the browser and the tests share it. A design is data, never HTML: text is plain text, colors
// are #rrggbb, numbers are finite and clamped, everything else is a name from a list here, and a photo is named by the
// draft photo's media_key, never by an address. Places are percentages of the canvas, so one design fits every size.
// #274 and #275 read this too: add values freely, but a new key or value an older release can't read needs DESIGN_VERSION.

export const DESIGN_VERSION = 1;
export const DESIGN_LIMITS = { layers: 40, text: 500, bytes: 100_000, name: 80, perDraft: 10, templates: 100 } as const;

export const SIZES = {
  wide: { label: 'Website', w: 16, h: 9 }, phone: { label: 'Phone', w: 4, h: 5 }, cover: { label: 'Magazine cover', w: 3, h: 4 },
  tall: { label: 'Phone story', w: 9, h: 16 }, square: { label: 'Square post', w: 1, h: 1 },
  // Kept for #275 and #277; the editor does not offer them yet.
  mail: { label: 'Email picture', w: 12, h: 5 }, link: { label: 'Link preview', w: 40, h: 21 },
} as const;
export type SizeKey = keyof typeof SIZES;
export const SIZE_KEYS = Object.keys(SIZES) as SizeKey[];
export const EDITOR_SIZES: readonly SizeKey[] = ['wide', 'phone', 'cover', 'tall', 'square'];

/** Self-hosted OFL families (src/assets/design-fonts). `em` and `caps` are the measured average letter widths, for fitting. */
export const FONTS = {
  archivo: { label: 'Archivo (heavy sans)', file: 'archivo', weights: [800], fallback: 'sans-serif', em: 0.51, caps: 0.64 },
  outfit: { label: 'Outfit (modern)', file: 'outfit', weights: [700], fallback: 'sans-serif', em: 0.47, caps: 0.59 },
  fraunces: { label: 'Fraunces (soft and lively)', file: 'fraunces', weights: [700], fallback: 'serif', em: 0.56, caps: 0.71 },
  dmserif: { label: 'DM Serif (high contrast)', file: 'dm-serif-display', weights: [400], fallback: 'serif', em: 0.46, caps: 0.55 },
  bebas: { label: 'Bebas Neue (tall capitals)', file: 'bebas-neue', weights: [400], fallback: 'sans-serif', em: 0.36, caps: 0.36 },
  cormorant: { label: 'Cormorant (light and formal)', file: 'cormorant-garamond', weights: [700], fallback: 'serif', em: 0.41, caps: 0.58 },
  caveat: { label: 'Caveat (handwriting)', file: 'caveat', weights: [700], fallback: 'cursive', em: 0.37, caps: 0.48 },
  sourcesans: { label: 'Source Sans', file: 'source-sans-3', weights: [400, 700], fallback: 'sans-serif', em: 0.45, caps: 0.53 },
  worksans: { label: 'Work Sans', file: 'work-sans', weights: [400, 700], fallback: 'sans-serif', em: 0.51, caps: 0.61 },
  lora: { label: 'Lora (warm serif)', file: 'lora', weights: [400, 700], fallback: 'serif', em: 0.49, caps: 0.61 },
  nunito: { label: 'Nunito (rounded)', file: 'nunito', weights: [400, 700], fallback: 'sans-serif', em: 0.48, caps: 0.61 },
} as const;
export type FontKey = keyof typeof FONTS;

/** Shapes, drawn in a 100 by 100 box. */
export const SHAPES = {
  soft: { label: 'Rounded block', d: 'M6 0H94Q100 0 100 6V94Q100 100 94 100H6Q0 100 0 94V6Q0 0 6 0z' },
  pill: { label: 'Label', d: 'M10 0H90Q100 0 100 50T90 100H10Q0 100 0 50T10 0z' },
  slope: { label: 'Slope', d: 'M0 0L50 30.6L100 82.9V100H0z' },
  shard: { label: 'Shard', d: 'M0 11.2L100 0V100L17.5 82.1z' },
  leafs: { label: 'Corner', d: 'M0 0L32 5L100 77L0 100z' },
  rect: { label: 'Block', d: 'M0 0h100v100H0z' },
  circle: { label: 'Circle', d: 'M50 0a50 50 0 1 0 .01 0z' },
  ring: { label: 'Ring', d: 'M50 0a50 50 0 1 0 .01 0zM50 9a41 41 0 1 1-.01 0z' },
  arch: { label: 'Arch', d: 'M0 100V50a50 50 0 0 1 100 0v50z' },
  blob: { label: 'Pebble', d: 'M52 3c24-4 45 14 46 39s-8 30-14 41-28 18-48 14S2 76 2 52 14 9 52 3z' },
  burst: { label: 'Burst', d: 'M50 0l9 20 18-13-2 22 22-2-13 18 20 9-20 9 13 18-22-2 2 22-18-13-9 20-9-20-18 13 2-22-22 2 13-18L0 50l20-9L7 23l22 2-2-22 18 13z' },
  leaf: { label: 'Leaf', d: 'M4 96C0 40 40 0 98 2 100 60 60 100 14 88L70 30 8 84z' },
  wave: { label: 'Wave', d: 'M0 40q12.5-40 25 0t25 0 25 0 25 0v20q-12.5 40-25 0t-25 0-25 0-25 0z' },
  arrow: { label: 'Arrow', d: 'M0 40h62V12l38 38-38 38V60H0z' },
  star: { label: 'Spark', d: 'M50 0l14 36 36 14-36 14-14 36-14-36L0 50l36-14z' },
  cross: { label: 'Cross', d: 'M38 0h24v28h28v24H62v48H38V52H10V28h28z' },
  quote: { label: 'Quote mark', d: 'M0 90V52Q0 14 40 10v18Q24 32 24 48h16v42zm58 0V52q0-38 42-42v18Q82 32 82 48h18v42z' },
} as const;
export type ShapeKey = keyof typeof SHAPES;
/** The shapes a photo can be cut out with ('rect' = not cut). */
export const MASKS = ['rect', 'soft', 'circle', 'arch', 'blob', 'burst', 'star'] as const;
export type MaskKey = (typeof MASKS)[number];

export const BLENDS = { normal: 'Normal', multiply: 'Darken', screen: 'Lighten', overlay: 'Mix with photo', difference: 'Opposite' } as const;
export type BlendKey = keyof typeof BLENDS;
export const ALIGNS = { left: 'Left', center: 'Center', right: 'Right' } as const;
export type AlignKey = keyof typeof ALIGNS;
/** Height over width of each device frame. */
export const DEVICES = { phone: { label: 'Phone', ratio: 2.05 }, tab: { label: 'Tablet', ratio: 1.36 } } as const;
export type DeviceKey = keyof typeof DEVICES;
/** What a text layer holds, so a saved template can fill it again without keeping the words. */
export const ROLES = { title: 'The story’s title', summary: 'The story’s summary', word: 'The title’s first word', site: 'The organization’s name', other: 'Other words' } as const;
export type RoleKey = keyof typeof ROLES;

/** The starting ideas, in the order shown (their layouts are in design-ideas.ts). */
export const IDEAS = { type: 'Huge words', collage: 'Cut-out collage', poster: 'Travel poster', circle: 'Through a window', split: 'Bold split', quiet: 'Quiet frame', hand: 'Handmade', echo: 'Mixed with photo' } as const;
export type IdeaKey = keyof typeof IDEAS;

/**
 * How far each number may go. Widening one needs a new DESIGN_VERSION too: a release that knows the narrower range would
 * otherwise clamp the stored number. (As a backstop, readDesign() makes a design with such a number read only.)
 */
export const RANGES = {
  x: [-100, 150], y: [-100, 150], w: [4, 140], r: [-180, 180], op: [0.1, 1], s: [1.2, 34], lh: [0.7, 1.8], ls: [-0.08, 0.4],
  h: [0.02, 3], z: [1, 4], px: [0, 100], py: [0, 100], border: [0, 3], dim: [0, 0.9], scroll: [0, 100], room: [1, 400],
} as const;
export type RangeKey = keyof typeof RANGES;
export const clamp = (key: RangeKey, v: number): number => Math.round(Math.min(RANGES[key][1], Math.max(RANGES[key][0], v)) * 100) / 100;

/** Colors used when the photo has not been read (they are design data, not the dashboard's tokens). */
export const DEFAULT_PALETTE = ['#0b3954', '#f2c9b8', '#ff6b4a', '#22303a', '#f7f3ea'] as const;
export const INK = '#101a21';
export const WHITE = '#ffffff';
export const SHADE = '#0b141a';

export interface Place { x: number; y: number; w: number; r: number; s?: number; h?: number; room?: number }
interface Base { id: number; x: number; y: number; w: number; r: number; op: number; blend: BlendKey; at?: Partial<Record<SizeKey, Place>> }
export interface TextLayer extends Base { type: 'text'; text: string; role: RoleKey; font: FontKey; s: number; color: string; align: AlignKey; lh: number; ls: number; upper: boolean; /** The height the words were given, in % of the canvas width. */ room?: number }
export interface PhotoLayer extends Base { type: 'photo'; key: string; h: number; z: number; px: number; py: number; mask: MaskKey; border: number }
export interface ShapeLayer extends Base { type: 'shape'; shape: ShapeKey; color: string; h: number }
export interface PhoneLayer extends Base { type: 'phone'; device: DeviceKey; color: string; scroll: number }
export type Layer = TextLayer | PhotoLayer | ShapeLayer | PhoneLayer;
export interface Background { color: string; photo: boolean; key: string; z: number; px: number; py: number; dim: number; dimColor: string }
export interface Design { v: number; idea: IdeaKey | ''; bg: Background; layers: Layer[] }

export const blankDesign = (): Design => ({ v: DESIGN_VERSION, idea: '', bg: { color: WHITE, photo: false, key: '', z: 1, px: 50, py: 50, dim: 0, dimColor: SHADE }, layers: [] });

// ---------- the validator ----------
export type Checked = { ok: true; design: Design } | { ok: false; error: string };

class Refused extends Error {}
const no = (why: string): never => { throw new Refused(why); };
type Bag = Record<string, unknown>;
const bag = (v: unknown, what: string): Bag => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Bag) : no(`${what} is not readable.`));
const only = (v: Bag, keys: readonly string[], what: string) => { for (const k of Object.keys(v)) if (!keys.includes(k)) no(`${what} holds something this site does not know.`); };
const num = (v: unknown, key: RangeKey, what: string): number => (typeof v === 'number' && Number.isFinite(v) ? clamp(key, v) : no(`${what} needs a number.`));
const colorOf = (v: unknown, what: string): string => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : no(`${what} needs a color.`));
const name = <T extends object>(v: unknown, list: T, what: string): keyof T & string => (typeof v === 'string' && Object.hasOwn(list, v) ? (v as keyof T & string) : no(`${what} is not one this site knows.`));
const yes = (v: unknown, what: string): boolean => (typeof v === 'boolean' ? v : no(`${what} needs yes or no.`));
/** A draft photo's media_key, or '' (the story has none yet). It can't be an address. */
const keyOf = (v: unknown): string => (typeof v === 'string' && /^[A-Za-z0-9]{0,64}$/.test(v) ? v : no('A photo is named in a way this site does not know.'));
export const cleanWords = (v: string): string => v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ');

function place(value: unknown): Place {
  const v = bag(value, 'A size’s layout');
  only(v, ['x', 'y', 'w', 'r', 's', 'h', 'room'], 'A size’s layout');
  const out: Place = { x: num(v.x, 'x', 'Across'), y: num(v.y, 'y', 'Down'), w: num(v.w, 'w', 'Width'), r: num(v.r, 'r', 'Turn') };
  for (const k of ['s', 'h', 'room'] as const) if (v[k] !== undefined) out[k] = num(v[k], k, 'A size');
  return out;
}

const BASE_KEYS = ['id', 'type', 'x', 'y', 'w', 'r', 'op', 'blend', 'at'];
const TYPE_KEYS = {
  text: ['text', 'role', 'font', 's', 'color', 'align', 'lh', 'ls', 'upper', 'room'],
  photo: ['key', 'h', 'z', 'px', 'py', 'mask', 'border'],
  shape: ['shape', 'color', 'h'],
  phone: ['device', 'color', 'scroll'],
} as const;

export function checkLayer(value: unknown): Layer {
  const v = bag(value, 'A layer');
  const type = name(v.type, TYPE_KEYS, 'A layer’s kind') as Layer['type'];
  only(v, [...BASE_KEYS, ...TYPE_KEYS[type]], 'A layer');
  const id = typeof v.id === 'number' && Number.isInteger(v.id) && v.id > 0 && v.id <= 9999 ? v.id : no('A layer has no number.');
  const base: Base = { id, x: num(v.x, 'x', 'Across'), y: num(v.y, 'y', 'Down'), w: num(v.w, 'w', 'Width'), r: num(v.r, 'r', 'Turn'), op: num(v.op, 'op', 'Strength'), blend: name(v.blend, BLENDS, 'Blend') };
  if (v.at !== undefined) {
    const at = bag(v.at, 'A layer’s sizes');
    only(at, SIZE_KEYS, 'A layer’s sizes');
    base.at = {};
    for (const k of SIZE_KEYS) if (Object.hasOwn(at, k)) base.at[k] = place(at[k]);
  }
  if (type === 'text') {
    if (typeof v.text !== 'string') no('Words are missing.');
    const text = cleanWords(v.text as string);
    if (text.length > DESIGN_LIMITS.text) no(`A block of words can be ${DESIGN_LIMITS.text} characters at most.`);
    return { ...base, type, text, role: name(v.role, ROLES, 'What the words are'), font: name(v.font, FONTS, 'The font'), s: num(v.s, 's', 'Size'), color: colorOf(v.color, 'Words'), align: name(v.align, ALIGNS, 'Line up'), lh: num(v.lh, 'lh', 'Line spacing'), ls: num(v.ls, 'ls', 'Letter spacing'), upper: yes(v.upper, 'All capitals'), ...(v.room === undefined ? {} : { room: num(v.room, 'room', 'A size') }) };
  }
  if (type === 'photo') return { ...base, type, key: keyOf(v.key), h: num(v.h, 'h', 'Height'), z: num(v.z, 'z', 'Zoom'), px: num(v.px, 'px', 'Move across'), py: num(v.py, 'py', 'Move up and down'), mask: MASKS.includes(v.mask as MaskKey) ? (v.mask as MaskKey) : no('The cut-out shape is not one this site knows.'), border: num(v.border, 'border', 'White border') };
  if (type === 'shape') return { ...base, type, shape: name(v.shape, SHAPES, 'The shape'), color: colorOf(v.color, 'A shape'), h: num(v.h, 'h', 'Height') };
  return { ...base, type: 'phone', device: name(v.device, DEVICES, 'The device'), color: colorOf(v.color, 'The frame'), scroll: num(v.scroll, 'scroll', 'Scroll') };
}

function checkBg(value: unknown): Background {
  const v = bag(value, 'The background');
  only(v, ['color', 'photo', 'key', 'z', 'px', 'py', 'dim', 'dimColor'], 'The background');
  return { color: colorOf(v.color, 'The page'), photo: yes(v.photo, 'Photo fills the page'), key: keyOf(v.key), z: num(v.z, 'z', 'Photo size'), px: num(v.px, 'px', 'Move across'), py: num(v.py, 'py', 'Move up and down'), dim: num(v.dim, 'dim', 'Shade'), dimColor: colorOf(v.dimColor, 'The shade') };
}

/** The strict check every save goes through: unknown keys, types and names are refused; numbers are clamped. */
export function checkDesign(value: unknown): Checked {
  try {
    const v = bag(value, 'The design');
    only(v, ['v', 'idea', 'bg', 'layers'], 'The design');
    if (v.v !== DESIGN_VERSION) no('This design is from another version of the site.');
    if (!Array.isArray(v.layers)) no('The layers are missing.');
    const list = v.layers as unknown[];
    if (list.length > DESIGN_LIMITS.layers) no(`A design can have ${DESIGN_LIMITS.layers} layers at most.`);
    const layers = list.map(checkLayer);
    if (new Set(layers.map((l) => l.id)).size !== layers.length) no('Two layers have the same number.');
    const design: Design = { v: DESIGN_VERSION, idea: v.idea === '' ? '' : name(v.idea, IDEAS, 'The starting idea'), bg: checkBg(v.bg), layers };
    if (byteSize(design) > DESIGN_LIMITS.bytes) no('This design is too large to save.');
    return { ok: true, design };
  } catch (err) {
    if (err instanceof Refused) return { ok: false, error: err.message };
    return { ok: false, error: 'The design is not readable.' };
  }
}

export const byteSize = (design: unknown): number => new TextEncoder().encode(JSON.stringify(design)).length;

export function parseDesign(json: string): Checked {
  if (typeof json !== 'string' || json.length > DESIGN_LIMITS.bytes) return { ok: false, error: 'This design is too large to save.' };
  try {
    return checkDesign(JSON.parse(json));
  } catch {
    return { ok: false, error: 'The design is not readable.' };
  }
}

/** Is every number still what was stored (rounding aside)? */
export function sameNumbers(stored: unknown, read: unknown): boolean {
  if (typeof stored === 'number') return typeof read === 'number' && Math.abs(stored - read) < 0.006;
  if (stored === null || typeof stored !== 'object') return true;
  return Object.entries(stored).every(([k, v]) => sameNumbers(v, (read as Bag)[k]));
}

/**
 * For stored data. What this release can't read (a newer release's) is drawn as far as it is understood and is read only:
 * `newer` means nothing may ever write over it ("Rollback safety" in AGENTS.md). A number outside this release's range is
 * one of those: everything saved here is already inside it.
 */
export function readDesign(json: string): { design: Design; newer: boolean } {
  const strict = parseDesign(json);
  if (strict.ok) return { design: strict.design, newer: !sameNumbers(JSON.parse(json), strict.design) };
  const design = blankDesign();
  try {
    const v = bag(JSON.parse(json), 'The design');
    try { design.bg = checkBg(v.bg); } catch { /* the plain page */ }
    for (const item of Array.isArray(v.layers) ? v.layers.slice(0, DESIGN_LIMITS.layers) : []) {
      try {
        const layer = checkLayer(item);
        if (!design.layers.some((l) => l.id === layer.id)) design.layers.push(layer);
      } catch { /* a layer this release does not know */ }
    }
  } catch { /* nothing can be drawn */ }
  return { design, newer: true };
}
