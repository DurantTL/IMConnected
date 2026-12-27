// The picture sets of a social post (issue #277) and how a post's data is kept. Each picture is an ordinary Studio design
// (design-data.ts), drawn by design-render.ts and saved by scripts/design/picture.ts; there is no second drawing engine.
// Pure: no database, so the tests can import it. Only the story's own words are used; nothing is made up.
import { DESIGN_VERSION, SHADE, WHITE, checkDesign, cleanWords, type Design, type FontKey, type Layer, type Place, type ShapeKey, type TextLayer } from './design-data.ts';
import { fitSize, tallness } from './design-layout.ts';
import { COLOR_SETS, NET_KEYS, SOCIAL_SIZES, WORDS_MAX, isColors, isNet, type ColorKey, type NetKey, type SetKey, type SocialSize } from './social-rules.ts';

export const SOCIAL_LIMITS = { slides: 10, photos: 60, bytes: 500_000 } as const;

/** A photo a post uses, by name. The file is never copied: it is looked up, and checked, every time it is shown. */
export interface PhotoRef { key: string; from: 'story' | 'library'; slug: string; sha: string }
export interface Slide {
  id: number; kind: string; colors: ColorKey; design: Design;
  /** By layer number: what each box of words is called, and the largest it may be in Post, Story and Square. */
  labels: Record<string, string>; most: Record<string, number[]>;
}
export interface PostData { v: 1; slides: Slide[]; photos: PhotoRef[]; words: Partial<Record<NetKey, string>>; nets: NetKey[]; next: number }

/** What the pictures say: the story's (or edition's) own words. */
export interface SetWords {
  title: string; summary: string; site: string; domain: string; section: string; day: string; place: string;
  /** The titles inside a newsletter edition; empty for a story. */
  inside: string[];
}

// ---------- building one picture ----------
/** x, y, width in %, then for words: room in % of the height and the largest size; otherwise: height over width. */
type Box = [x: number, y: number, w: number, a?: number, most?: number];
type Boxes = { phone: Box; tall: Box; square: Box };
type Style = { font: FontKey; color: string; align?: 'left' | 'center' | 'right'; lh?: number; ls?: number; upper?: boolean };
const SIZES_ = SOCIAL_SIZES.map((s) => s.key);
const round = (v: number) => Math.round(v * 100) / 100;

class Sheet {
  layers: Layer[] = [];
  labels: Record<string, string> = {};
  most: Record<string, number[]> = {};
  private nextId() { return this.layers.length + 1; }
  private base(boxes: Boxes, r: number) {
    const at: Partial<Record<SocialSize, Place>> = {};
    for (const size of SIZES_) at[size] = { x: boxes[size][0], y: boxes[size][1], w: boxes[size][2], r, ...(boxes[size][3] === undefined ? {} : { h: boxes[size][3]! }) };
    return { id: this.nextId(), x: boxes.phone[0], y: boxes.phone[1], w: boxes.phone[2], r, op: 1, blend: 'normal' as const, at };
  }
  words(label: string, words: string, style: Style, boxes: Boxes): void {
    const text = cleanWords(words).trim().slice(0, 500);
    if (!text) return;
    const s = { font: style.font, upper: !!style.upper, ls: style.ls ?? 0, lh: style.lh ?? 1.15 };
    const at: Partial<Record<SocialSize, Place>> = {};
    for (const size of SIZES_) {
      const [x, y, w, high = 20, most = 5] = boxes[size];
      const room = round(high * tallness(size));
      at[size] = { x, y, w, r: 0, s: fitSize(text, s, w, room, most), room };
    }
    const id = this.nextId();
    const first = at.phone!;
    this.labels[id] = label;
    this.most[id] = SIZES_.map((size) => boxes[size][4] ?? 5);
    this.layers.push({ id, type: 'text', text, role: 'other', ...s, color: style.color, align: style.align ?? 'left', x: first.x, y: first.y, w: first.w, s: first.s!, room: first.room, r: 0, op: 1, blend: 'normal', at });
  }
  photo(key: string, boxes: Boxes, mask: 'soft' | 'circle' | 'rect' = 'soft', r = 0): void {
    const base = this.base(boxes, r);
    this.labels[base.id] = 'Photo';
    this.layers.push({ ...base, type: 'photo', key, h: boxes.phone[3] ?? 1, z: 1, px: 50, py: 50, mask, border: 0 });
  }
  shape(shape: ShapeKey, color: string, boxes: Boxes, r = 0): void {
    this.layers.push({ ...this.base(boxes, r), type: 'shape', shape, color, h: boxes.phone[3] ?? 1 });
  }
  phone(color: string, boxes: Boxes, r = 0): void {
    const at: Partial<Record<SocialSize, Place>> = {};
    for (const size of SIZES_) at[size] = { x: boxes[size][0], y: boxes[size][1], w: boxes[size][2], r };
    this.layers.push({ id: this.nextId(), type: 'phone', device: 'phone', color, scroll: 0, x: boxes.phone[0], y: boxes.phone[1], w: boxes.phone[2], r, op: 1, blend: 'normal', at });
  }
  slide(id: number, kind: string, colors: ColorKey, bg: { color: string; photo?: string; dim?: number; z?: number }): Slide {
    const design: Design = { v: DESIGN_VERSION, idea: '', bg: { color: bg.color, photo: bg.photo !== undefined, key: bg.photo ?? '', z: bg.z ?? 1, px: 50, py: 50, dim: bg.dim ?? 0, dimColor: SHADE }, layers: this.layers };
    return { id, kind, colors, design, labels: this.labels, most: this.most };
  }
}

export const SLIDE_KINDS: Record<string, string> = {
  cover: 'Cover', summary: 'Summary', collage: 'Photos', closing: 'Closing picture', phone: 'Phone screen', inside: 'Inside', card: 'Story card', inbox: 'Invitation to read',
  event: 'Event', details: 'Details', savedate: 'Save the date', quote: 'Quote', photo: 'Photo with words', words: 'Words',
};
/** What “Add a picture” offers. */
export const ADDABLE = ['photo', 'words', 'closing'] as const;

/** One picture of a kind. `keys` are the post's photos, the first one leading. */
export function makeSlide(id: number, kind: string, colors: ColorKey, w: SetWords, keys: readonly string[]): Slide {
  const [main, soft, accent, ink, paper] = COLOR_SETS[colors].colors;
  const key = (i: number) => (keys.length ? keys[i % keys.length] : '');
  const s = new Sheet();
  const story = !w.inside.length;

  switch (kind) {
    case 'cover': {
      s.shape('slope', main, { phone: [0, 46, 100, 0.19], tall: [0, 55, 100, 0.17], square: [0, 42, 100, 0.17] });
      s.shape('rect', main, { phone: [0, 60, 100, 0.5], tall: [0, 64, 100, 0.65], square: [0, 58, 100, 0.43] });
      s.words('Name', w.site, { font: 'outfit', color: WHITE, upper: true, ls: 0.12 }, { phone: [7, 5, 86, 7, 4.2], tall: [7, 6, 86, 5, 4.4], square: [7, 5, 86, 8, 3.6] });
      if (w.section) {
        s.shape('pill', accent, { phone: [7, 59, 40, 0.18], tall: [7, 63.5, 42, 0.18], square: [7, 57, 34, 0.18] });
        s.words('Label', w.section, { font: 'outfit', color: ink, upper: true, ls: 0.08, align: 'center' }, { phone: [9, 60.2, 36, 4, 3], tall: [9, 64.6, 38, 2.8, 3.2], square: [9, 58.4, 30, 4, 2.5] });
      }
      s.words('Headline', w.title || 'Untitled story', { font: 'dmserif', color: WHITE, lh: 1.04 }, { phone: [7, 67, 86, 22, 9], tall: [7, 70, 86, 20, 10], square: [7, 66, 86, 25, 7.2] });
      s.words('Web address', w.domain, { font: 'sourcesans', color: WHITE }, { phone: [7, 91.5, 86, 5, 3.6], tall: [7, 93, 86, 4, 3.8], square: [7, 92, 86, 6, 3] });
      return s.slide(id, kind, colors, { color: main, photo: key(0), dim: 0.3 });
    }
    case 'summary': {
      s.photo(key(1), { phone: [7, 5, 86, 0.62], tall: [7, 5, 86, 1], square: [7, 5, 86, 0.48] });
      s.shape('rect', accent, { phone: [10, 53, 16, 0.07], tall: [10, 57, 16, 0.07], square: [10, 50, 16, 0.07] });
      s.words('Summary', w.summary || w.title, { font: 'dmserif', color: ink, lh: 1.25 }, { phone: [10, 56.5, 80, 30, 5.6], tall: [10, 60, 80, 27, 6.2], square: [10, 53, 80, 31, 4.6] });
      s.words('Name', w.site, { font: 'outfit', color: main, upper: true, ls: 0.1 }, { phone: [10, 90, 80, 5, 3.4], tall: [10, 91, 80, 4, 3.6], square: [10, 89, 80, 7, 2.8] });
      return s.slide(id, kind, colors, { color: paper });
    }
    case 'collage': {
      s.photo(key(1), { phone: [5, 4, 57, 1], tall: [5, 4, 57, 1.3], square: [5, 4, 57, 0.9] });
      s.photo(key(2), { phone: [65, 4, 30, 0.9], tall: [65, 4, 30, 1.15], square: [65, 4, 30, 0.8] });
      s.photo(key(3), { phone: [65, 27, 30, 0.9], tall: [65, 25, 30, 1.15], square: [65, 30, 30, 0.8] });
      s.photo(key(0), { phone: [5, 52, 90, 0.55], tall: [5, 48, 90, 0.87], square: [5, 57, 90, 0.36] });
      s.shape('rect', main, { phone: [0, 93, 100, 0.09], tall: [0, 94, 100, 0.11], square: [0, 91, 100, 0.09] });
      s.words('Name', w.site, { font: 'outfit', color: WHITE, align: 'center', upper: true, ls: 0.12 }, { phone: [7, 94.5, 86, 4, 3.2], tall: [7, 95.5, 86, 3, 3.4], square: [7, 93.5, 86, 5, 2.8] });
      return s.slide(id, kind, colors, { color: soft });
    }
    case 'closing': {
      s.shape('circle', accent, { phone: [66, -7, 52, 1], tall: [64, -4, 56, 1], square: [70, -9, 46, 1] });
      s.words('Name', w.site, { font: 'dmserif', color: WHITE, lh: 1.04 }, { phone: [8, 30, 84, 23, 10], tall: [8, 32, 84, 19, 10.5], square: [8, 28, 84, 27, 8] });
      s.words('Invitation', story ? 'Read the full story at' : 'Read it all at', { font: 'sourcesans', color: soft }, { phone: [8, 57, 84, 6, 4.6], tall: [8, 55, 84, 5, 5], square: [8, 60, 84, 8, 4] });
      s.words('Web address', w.domain, { font: 'outfit', color: WHITE }, { phone: [8, 64, 84, 9, 5.6], tall: [8, 61, 84, 8, 6], square: [8, 69, 84, 11, 4.8] });
      s.shape('wave', accent, { phone: [8, 86, 30, 0.2], tall: [8, 88, 30, 0.2], square: [8, 86, 24, 0.2] });
      return s.slide(id, kind, colors, { color: main });
    }
    case 'phone': {
      s.shape('circle', accent, { phone: [16, 31, 68, 1], tall: [12, 35, 76, 1], square: [21, 38, 58, 1] });
      s.phone(ink, { phone: [22, 27, 56], tall: [19, 26, 62], square: [27, 30, 46] });
      s.words('Headline', w.title, { font: 'dmserif', color: WHITE, align: 'center', lh: 1.06 }, { phone: [7, 5, 86, 19, 8], tall: [7, 6, 86, 17, 8.6], square: [7, 4, 86, 23, 6] });
      return s.slide(id, kind, colors, { color: main });
    }
    case 'inside': {
      s.words('Heading', story ? 'In this story' : 'Inside this issue', { font: 'dmserif', color: main }, { phone: [7, 6, 86, 9, 7.6], tall: [7, 6, 86, 7, 8], square: [7, 6, 86, 11, 6] });
      const list = story ? w.summary || w.title : w.inside.slice(0, 6).map((t) => `• ${t}`).join('\n\n');
      s.words('List', list, { font: 'worksans', color: ink, lh: 1.3 }, { phone: [7, 19, 47, 72, 4.2], tall: [7, 17, 52, 72, 4.6], square: [7, 21, 49, 72, 3.4] });
      s.phone(ink, { phone: [59, 30, 46], tall: [62, 40, 46], square: [62, 26, 38] }, 7);
      return s.slide(id, kind, colors, { color: paper });
    }
    case 'card': {
      s.shape('soft', main, { phone: [6, 57, 88, 0.43], tall: [6, 61, 88, 0.56], square: [6, 50, 88, 0.48] });
      s.words('Headline', w.title, { font: 'dmserif', color: WHITE, lh: 1.06 }, { phone: [11, 60, 78, 15, 7], tall: [11, 64, 78, 13, 8], square: [11, 53.5, 78, 20, 6] });
      s.words('Summary', w.summary, { font: 'sourcesans', color: soft, lh: 1.3 }, { phone: [11, 77, 78, 12, 3.8], tall: [11, 79, 78, 11, 4.2], square: [11, 76, 78, 18, 3.2] });
      return s.slide(id, kind, colors, { color: main, photo: key(1), dim: 0.1 });
    }
    case 'inbox': {
      s.words('Invitation', story ? 'Read it on our site' : 'Get it in your inbox', { font: 'dmserif', color: ink, align: 'center', lh: 1.04 }, { phone: [7, 5, 86, 16, 8.4], tall: [7, 6, 86, 13, 9], square: [7, 4, 86, 20, 6.6] });
      s.words('Web address', w.domain, { font: 'outfit', color: ink, align: 'center' }, { phone: [7, 22, 86, 6, 4.6], tall: [7, 21, 86, 5, 4.8], square: [7, 26, 86, 7, 3.8] });
      s.phone(ink, { phone: [9, 33, 39], tall: [6, 34, 43], square: [15, 38, 32] }, -8);
      s.phone(main, { phone: [52, 40, 39], tall: [51, 42, 43], square: [53, 43, 32] }, 8);
      return s.slide(id, kind, colors, { color: accent });
    }
    case 'event': {
      s.shape('rect', main, { phone: [0, 52, 100, 0.61], tall: [0, 56, 100, 0.79], square: [0, 48, 100, 0.53] });
      if (w.day) {
        s.shape('soft', accent, { phone: [7, 46, 56, 0.19], tall: [7, 51, 58, 0.19], square: [7, 42, 48, 0.19] });
        s.words('Date', w.day, { font: 'outfit', color: ink, align: 'center' }, { phone: [9, 47.6, 52, 5.4, 4.6], tall: [9, 52.4, 54, 3.8, 4.8], square: [9, 43.8, 44, 6, 3.8] });
      }
      s.words('Headline', w.title, { font: 'outfit', color: WHITE, lh: 1.05 }, { phone: [7, 59, 86, 28, 9.6], tall: [7, 62, 86, 26, 10.4], square: [7, 56, 86, 30, 7.4] });
      s.words('Name', w.site, { font: 'sourcesans', color: soft }, { phone: [7, 91, 86, 5, 3.6], tall: [7, 92, 86, 4, 3.8], square: [7, 90, 86, 7, 3] });
      return s.slide(id, kind, colors, { color: main, photo: key(0), dim: 0.15 });
    }
    case 'details': {
      s.shape('blob', accent, { phone: [56, -6, 56, 1], tall: [54, -2, 58, 1], square: [58, -8, 52, 1] });
      s.photo(key(0), { phone: [52, 7, 42, 1], tall: [50, 8, 44, 1], square: [54, 6, 40, 1] }, 'circle');
      s.words('Headline', w.title, { font: 'dmserif', color: main, lh: 1.08 }, { phone: [7, 8, 41, 30, 6.4], tall: [7, 8, 40, 26, 6.6], square: [7, 8, 43, 38, 5] });
      s.words('Date', w.day, { font: 'outfit', color: ink }, { phone: [7, 46, 86, 9, 7.4], tall: [7, 39, 86, 7, 7.8], square: [7, 50, 86, 12, 6] });
      s.words('Place', w.place, { font: 'worksans', color: main }, { phone: [7, 57, 86, 9, 4.8], tall: [7, 48, 86, 8, 5], square: [7, 64, 86, 11, 4] });
      s.words('Summary', w.summary, { font: 'lora', color: ink, lh: 1.35 }, { phone: [7, 69, 86, 26, 4.2], tall: [7, 59, 86, 34, 4.8], square: [7, 77, 86, 20, 3.2] });
      return s.slide(id, kind, colors, { color: paper });
    }
    case 'savedate': {
      s.words('Heading', 'Save the date', { font: 'caveat', color: soft }, { phone: [8, 20, 84, 15, 14], tall: [8, 24, 84, 11, 14], square: [8, 12, 84, 20, 12] });
      s.words('Date', w.day || w.title, { font: 'outfit', color: WHITE }, { phone: [8, 40, 84, 13, 9.4], tall: [8, 39, 84, 11, 10], square: [8, 36, 84, 16, 8] });
      s.shape('wave', accent, { phone: [8, 57, 40, 0.2], tall: [8, 54, 40, 0.2], square: [8, 56, 34, 0.2] });
      if (w.day) s.words('Headline', w.title, { font: 'dmserif', color: WHITE, lh: 1.1 }, { phone: [8, 66, 84, 20, 6.4], tall: [8, 60, 84, 22, 7], square: [8, 65, 84, 22, 5] });
      s.words('Name', w.site, { font: 'sourcesans', color: soft }, { phone: [8, 91, 84, 5, 3.6], tall: [8, 91, 84, 4, 4], square: [8, 90, 84, 7, 3] });
      return s.slide(id, kind, colors, { color: main });
    }
    case 'quote': {
      s.shape('quote', accent, { phone: [8, 8, 22, 1], tall: [8, 10, 24, 1], square: [8, 6, 17, 1] });
      s.words('Quote', w.summary || w.title, { font: 'dmserif', color: WHITE, lh: 1.2 }, { phone: [8, 31, 84, 44, 8.4], tall: [8, 29, 84, 45, 9], square: [8, 29, 84, 46, 6.6] });
      s.words('Headline', w.summary ? w.title : '', { font: 'lora', color: soft, lh: 1.25 }, { phone: [8, 78, 84, 11, 4], tall: [8, 77, 84, 10, 4.4], square: [8, 77, 84, 12, 3.4] });
      s.words('Name', w.site, { font: 'outfit', color: WHITE, upper: true, ls: 0.12 }, { phone: [8, 92, 84, 4, 3], tall: [8, 92, 84, 3, 3.2], square: [8, 92, 84, 5, 2.6] });
      return s.slide(id, kind, colors, { color: main });
    }
    case 'words': {
      s.shape('rect', accent, { phone: [10, 18, 16, 0.07], tall: [10, 22, 16, 0.07], square: [10, 14, 16, 0.07] });
      s.words('Words', w.summary || w.title, { font: 'dmserif', color: ink, lh: 1.25 }, { phone: [10, 22, 80, 56, 7], tall: [10, 26, 80, 52, 7.6], square: [10, 19, 80, 62, 5.6] });
      s.words('Name', w.site, { font: 'outfit', color: main, upper: true, ls: 0.1 }, { phone: [10, 90, 80, 5, 3.4], tall: [10, 91, 80, 4, 3.6], square: [10, 89, 80, 7, 2.8] });
      return s.slide(id, kind, colors, { color: paper });
    }
    default: {
      s.shape('soft', paper, { phone: [6, 61, 88, 0.4], tall: [6, 66, 88, 0.47], square: [6, 54, 88, 0.39] });
      s.words('Headline', w.title, { font: 'dmserif', color: ink, lh: 1.08 }, { phone: [11, 63.5, 78, 18, 6.6], tall: [11, 69, 78, 15, 7.4], square: [11, 57, 78, 22, 5.4] });
      s.words('Name', w.site, { font: 'outfit', color: main, upper: true, ls: 0.1 }, { phone: [11, 85, 78, 5, 3.4], tall: [11, 85.5, 78, 4, 3.6], square: [11, 83.5, 78, 6, 2.8] });
      return s.slide(id, 'photo', colors, { color: main, photo: key(2) });
    }
  }
}

const SET_SLIDES: Record<SetKey, string[]> = {
  news: ['cover', 'summary', 'collage', 'closing'],
  phone: ['phone', 'inside', 'card', 'inbox'],
  event: ['event', 'details', 'savedate'],
  quote: ['quote', 'photo'],
};
export const makeSet = (set: SetKey, colors: ColorKey, w: SetWords, keys: readonly string[]): Slide[] => SET_SLIDES[set].map((kind, i) => makeSlide(i + 1, kind, colors, w, keys));

// ---------- changing a picture ----------
/** New words in one box, made as large as the box allows in each size. False when there is no such box. */
export function setWords(slide: Slide, layerId: number, words: string): boolean {
  const layer = slide.design.layers.find((l): l is TextLayer => l.id === layerId && l.type === 'text');
  if (!layer) return false;
  const text = cleanWords(words).slice(0, 500);
  if (text === layer.text) return true;
  layer.text = text;
  const most = slide.most[layerId] ?? [];
  SIZES_.forEach((size, i) => {
    const place = layer.at?.[size];
    if (place?.room) place.s = fitSize(text, layer, place.w, place.room, most[i] ?? place.s ?? layer.s);
  });
  const phone = layer.at?.phone;
  if (phone?.s) layer.s = phone.s;
  return true;
}

export function recolor(slide: Slide, to: ColorKey): void {
  const from = COLOR_SETS[slide.colors].colors as readonly string[];
  const next = COLOR_SETS[to].colors as readonly string[];
  const map = (c: string) => next[from.indexOf(c)] ?? c;
  slide.design.bg.color = map(slide.design.bg.color);
  for (const l of slide.design.layers) if (l.type !== 'photo') l.color = map(l.color);
  slide.colors = to;
}

/** The boxes a person can fill: the words, and the photos (the background first, as 'bg'). */
export const wordBoxes = (slide: Slide): { id: number; label: string; text: string }[] =>
  slide.design.layers.flatMap((l) => (l.type === 'text' ? [{ id: l.id, label: slide.labels[l.id] ?? 'Words', text: l.text }] : []));
export function photoBoxes(slide: Slide): { id: string; label: string; key: string }[] {
  const boxes = slide.design.layers.flatMap((l) => (l.type === 'photo' ? [{ id: String(l.id), key: l.key }] : []));
  if (slide.design.bg.photo) boxes.unshift({ id: 'bg', key: slide.design.bg.key });
  return boxes.map((b, i) => ({ ...b, label: b.id === 'bg' ? 'Background photo' : boxes.length > 1 ? `Photo ${slide.design.bg.photo ? i : i + 1}` : 'Photo' }));
}
export function setPhoto(slide: Slide, box: string, key: string): void {
  if (box === 'bg') { if (slide.design.bg.photo) slide.design.bg.key = key; return; }
  const layer = slide.design.layers.find((l) => String(l.id) === box);
  if (layer?.type === 'photo') layer.key = key;
}
/** Every photo a picture shows, a phone screen's included. */
export const slideKeys = (slide: Slide, lead: string): string[] => [
  ...(slide.design.bg.photo ? [slide.design.bg.key] : []),
  ...slide.design.layers.flatMap((l) => (l.type === 'photo' ? [l.key] : l.type === 'phone' && lead ? [lead] : [])),
].filter(Boolean);

// ---------- stored data ----------
export const emptyData = (): PostData => ({ v: 1, slides: [], photos: [], words: {}, nets: [], next: 1 });
type Bag = Record<string, unknown>;
const isBag = (v: unknown): v is Bag => !!v && typeof v === 'object' && !Array.isArray(v);
const strings = (v: unknown): Record<string, string> => Object.fromEntries(Object.entries(isBag(v) ? v : {}).filter((e): e is [string, string] => typeof e[1] === 'string').slice(0, 60));

/**
 * The stored data. `newer`: something in it this release can't read (a later release's), so nothing may write over it
 * ("Rollback safety" in AGENTS.md); what is understood is still shown.
 */
export function readData(json: string): { data: PostData; newer: boolean } {
  const data = emptyData();
  let newer = false;
  let v: unknown;
  try { v = JSON.parse(json); } catch { return { data, newer: true }; }
  if (!isBag(v) || v.v !== 1 || !Array.isArray(v.slides) || !Array.isArray(v.photos)) return { data, newer: true };
  for (const raw of v.slides.slice(0, SOCIAL_LIMITS.slides + 1)) {
    const design = isBag(raw) ? checkDesign(raw.design) : null;
    if (!isBag(raw) || !design?.ok || !isColors(raw.colors) || !Number.isInteger(raw.id) || typeof raw.kind !== 'string') { newer = true; continue; }
    const most = Object.fromEntries(Object.entries(isBag(raw.most) ? raw.most : {}).filter((e): e is [string, number[]] => Array.isArray(e[1]) && e[1].every((n) => typeof n === 'number')));
    data.slides.push({ id: Number(raw.id), kind: raw.kind, colors: raw.colors, design: design.design, labels: strings(raw.labels), most });
  }
  for (const p of v.photos.slice(0, SOCIAL_LIMITS.photos + 1)) {
    if (isBag(p) && typeof p.key === 'string' && /^p\d{1,4}$/.test(p.key) && (p.from === 'story' || p.from === 'library') && typeof p.slug === 'string' && typeof p.sha === 'string' && /^[0-9a-f]{64}$/.test(p.sha)) data.photos.push({ key: p.key, from: p.from, slug: p.slug, sha: p.sha });
    else newer = true;
  }
  for (const [k, text] of Object.entries(strings(v.words))) if (isNet(k)) data.words[k] = text.slice(0, WORDS_MAX); else newer = true;
  data.nets = NET_KEYS.filter((k) => Array.isArray(v.nets) && v.nets.includes(k));
  data.next = Number.isInteger(v.next) && Number(v.next) > 0 ? Number(v.next) : data.photos.length + 1;
  return { data, newer };
}

export const writeData = (data: PostData): string => JSON.stringify(data);
