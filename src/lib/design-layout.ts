// Where a layer is in each size, and how big words must be to fit (issue #273). Pure; shared by the server, the browser and
// the tests.
import { FONTS, SIZES, clamp, type FontKey, type Layer, type Place, type SizeKey, type TextLayer } from './design-data.ts';

/** The canvas height as a share of its width. */
export const tallness = (size: SizeKey): number => SIZES[size].h / SIZES[size].w;

const PLACE_KEYS = ['x', 'y', 'w', 'r', 's', 'h', 'room'] as const;
export type PlaceKey = (typeof PLACE_KEYS)[number];
export const isPlaceKey = (k: string): k is PlaceKey => (PLACE_KEYS as readonly string[]).includes(k);

/** The layer as it lies in a size: its own places there, or one worked out from the Website layout. */
export function placed<T extends Layer>(layer: T, size: SizeKey): T {
  const own = layer.at?.[size];
  if (own) return { ...layer, ...own };
  if (size === 'wide') return layer;
  if (size === 'mail' || size === 'link') {
    const k = size === 'mail' ? 0.74 : 0.93;
    if (layer.type === 'text') return { ...layer, s: layer.s < 3.2 ? layer.s * (size === 'mail' ? 1.15 : 1) : layer.s * k };
    if (layer.w >= 99 || (layer.type === 'shape' && layer.shape === 'rect' && layer.x <= 0)) return layer;
    return { ...layer, w: layer.w * k, x: layer.x + (layer.w * (1 - k)) / 2 };
  }
  if (layer.type === 'phone') {
    const w = Math.min(60, layer.w * 1.7);
    return { ...layer, w, x: (100 - w) / 2, y: Math.max(layer.y, 34) };
  }
  const k = 1 / tallness(size) < 0.6 ? 1.9 : 1.65;
  if (layer.type === 'text') {
    const w = Math.min(94, layer.w * (layer.w > 60 ? 1 : k));
    const s = clamp('s', layer.s * (layer.w > 85 ? 1.35 : k));
    const x = layer.align === 'center' ? (100 - w) / 2 : Math.min(layer.x, 96 - w) >= 0 ? Math.min(layer.x, 96 - w) : 3;
    return { ...layer, w, s, x, y: layer.x > 50 && layer.w < 50 ? layer.y * 0.45 + 50 : layer.y };
  }
  if (layer.type === 'photo') {
    const w = Math.min(86, layer.w * k);
    return { ...layer, w, x: Math.max(-4, Math.min(layer.x, 100 - w)), y: layer.x > 40 ? layer.y * 0.6 + 40 : layer.y * 0.7 };
  }
  if (layer.w >= 99 || (layer.shape === 'rect' && layer.x <= 0)) return { ...layer, w: 100, y: layer.w < 99 ? 44 : layer.y, h: layer.w < 99 ? 0.8 : layer.h * 1.4 };
  return { ...layer, w: Math.min(layer.w * 1.25, 80) };
}

/** Changes where a layer is (or how big) in one size only; the Website size is the layer itself. */
export function setPlace(layer: Layer, size: SizeKey, change: Partial<Place>): void {
  const clean: Partial<Place> = {};
  for (const key of PLACE_KEYS) {
    const v = change[key];
    if (v !== undefined && Number.isFinite(v)) clean[key] = clamp(key, v);
  }
  if (size === 'wide') {
    Object.assign(layer, clean);
    return;
  }
  const now = placed(layer, size) as unknown as Record<string, unknown>;
  const at: Record<string, number> = {};
  for (const key of PLACE_KEYS) if (typeof now[key] === 'number') at[key] = clamp(key, now[key] as number);
  layer.at = { ...layer.at, [size]: { ...at, ...clean } as unknown as Place };
}

// ---------- fitting words ----------
export const weightOf = (font: FontKey, size: number): number => {
  const w = FONTS[font].weights as readonly number[];
  return w.length > 1 && size < 3.4 ? w[0] : w[w.length - 1];
};

type Style = Pick<TextLayer, 'font' | 'upper' | 'ls'>;
/** One letter's share of the font size, a little generous. */
const em = (style: Style): number => (style.upper ? FONTS[style.font].caps : FONTS[style.font].em) * 1.07 + style.ls;

/** Lines the words take at `size` (cqw) in a box `width` (cqw) wide, breaking where a browser would. */
export function countLines(text: string, style: Style, size: number, width: number): number {
  const perLine = Math.max(1, Math.floor(width / (size * em(style))));
  let lines = 0;
  for (const paragraph of text.split('\n')) {
    let used = 0;
    lines++;
    // Each word with the space or hyphen after it. No lookbehind: Safari before 16.4 can't read a script that has one.
    for (const word of paragraph.match(/[^\s-]*[\s-]|[^\s-]+$/g) ?? ['']) {
      const length = word.trimEnd().length;
      if (used && used + length > perLine) { lines++; used = 0; }
      if (length > perLine) { lines += Math.ceil(length / perLine) - 1; used = length % perLine || perLine; continue; }
      used += word.length;
    }
  }
  return lines;
}

/** The biggest size up to `most` at which the words fit the box without breaking a word in two. */
export function fitSize(text: string, style: Style & Pick<TextLayer, 'lh'>, width: number, room: number, most: number): number {
  const longest = Math.max(1, ...text.split(/[\s-]+/).map((w) => w.length));
  let size = Math.min(most, Math.floor((width / (longest * em(style))) * 100) / 100);
  while (size > 1.2 && countLines(text, style, size, width) * size * style.lh > room) size -= 0.1;
  return clamp('s', size);
}
