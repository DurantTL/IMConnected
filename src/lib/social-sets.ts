// The picture sets of a social post (issue #277) and how a post's data is kept. Each picture is an ordinary Studio design
// (design-data.ts), drawn by design-render.ts and saved by scripts/design/picture.ts; there is no second drawing engine.
// A picture is always laid out afresh from its words, photos and colors (`lay`), so an empty box leaves no hole.
// Pure: no database, so the tests can import it. Only the story's own words are used; nothing is made up.
import { DESIGN_VERSION, RANGES, SHADE, WHITE, cleanWords, readDesign, sameNumbers, type Design, type FontKey, type Layer, type Place, type ShapeKey, type TextLayer } from './design-data.ts';
import { tallness } from './design-layout.ts';
import type { ScreenLook } from './design-render.ts';
import { READABLE, fitWords, linesOf, shortened, widthOf } from './social-fit.ts';
import { COLOR_SETS, SOCIAL_SIZES, WORDS_MAX, cutWhole, isColors, isNet, phrase, type ColorKey, type NetKey, type SetKey, type SocialSize } from './social-rules.ts';

/** The tallest a photo can be shown whole: its height over its width. */
export const TALLEST = RANGES.h[1];

export const SOCIAL_LIMITS = { slides: 10, photos: 60, bytes: 500_000 } as const;

/** How a photo starts on a picture: its height over its width (0 = not known), its middle, its zoom, and whether it is shown whole. */
export interface Look { r: number; px: number; py: number; z: number; whole: boolean }
/** A photo a post uses, by name. The file is never copied: it is looked up, and checked, every time it is shown. */
export interface PhotoRef extends Look { key: string; from: 'story' | 'library'; slug: string; sha: string }
export interface Slide {
  id: number; kind: string; colors: ColorKey; design: Design;
  /** By layer number: what each box of words is called. */
  labels: Record<string, string>;
  /** The photo boxes that show the whole photo, uncut. */
  whole: string[];
  /** The photo on the phone's screen; null for a picture without a phone. */
  screen: { key: string; px: number; py: number } | null;
}
export interface PostData { v: 1; slides: Slide[]; photos: PhotoRef[]; words: Partial<Record<NetKey, string>>; nets: NetKey[]; next: number }

/** What the pictures say: the story's (or edition's) own words. */
export interface SetWords {
  title: string; summary: string; site: string; domain: string; section: string; day: string; place: string;
  /** The titles inside a newsletter edition; empty for a story. */
  inside: string[];
  /** The story's language, for the few fixed phrases. */
  lang?: string;
}

/** A photo as it lies in one box. */
interface Shot { key: string; px: number; py: number; z: number; whole: boolean; r: number }
interface Content { texts: Record<string, string>; shots: Shot[]; screen: Shot | null; /** The story's words, which are shortened to stay readable; a person's own never are. */ first: boolean }
const NO_SHOT: Shot = { key: '', px: 50, py: 50, z: 1, whole: false, r: 0 };

// ---------- building one picture ----------
/** Left, top and width in %, and where it ends in %; for words also the largest size. */
type Box = [x: number, y: number, w: number, end: number, most?: number];
type Boxes = Record<SocialSize, Box>;
type Style = { font: FontKey; color: string; align?: 'left' | 'center' | 'right'; lh?: number; ls?: number; upper?: boolean; /** Kept on one line. */ line?: boolean; /** In the middle of its box, up and down. */ middle?: boolean };
const SIZES_ = SOCIAL_SIZES.map((s) => s.key);
const round = (v: number) => Math.round(v * 100) / 100;
const same = (box: Box): Boxes => ({ phone: box, tall: box, square: box });
const PHOTO_ID = 40, SHAPE_ID = 60;

class Sheet {
  layers: Layer[] = [];
  labels: Record<string, string> = {};
  private words_ = 0; private shapes = 0;
  private content: Content;
  constructor(content: Content) { this.content = content; }

  has(slot: number): boolean { return !!this.content.shots[slot]?.key; }
  isWhole(slot: number): boolean { const s = this.content.shots[slot]; return !!s?.key && s.whole && s.r > 0; }
  said(label: string): boolean { return !!this.content.texts[label]?.trim(); }

  private push(layer: Record<string, unknown>, id: number, at: Partial<Record<SocialSize, Place>>): void {
    const { x, y, w, r, s, h, room } = at.phone!;
    this.layers.push({ id, x, y, w, r, ...(s === undefined ? {} : { s }), ...(h === undefined ? {} : { h }), ...(room === undefined ? {} : { room }), op: 1, blend: 'normal', at, ...layer } as unknown as Layer);
  }
  /** Words in a box. An empty box is kept (it can be filled later) and draws nothing. */
  words(label: string, style: Style, boxes: Boxes): void {
    const s = { font: style.font, upper: !!style.upper, ls: style.ls ?? 0, lh: style.lh ?? 1.15 };
    let text = cutWhole(cleanWords(this.content.texts[label] ?? '').trim(), 500);
    // A name, an address or a date is never cut: half of one says something else.
    if (this.content.first && text && !['Name', 'Web address', 'Date'].includes(label)) text = shortened(text, s, SIZES_.map((size) => ({ w: boxes[size][2], room: (boxes[size][3] - boxes[size][1]) * tallness(size) })), style.line);
    if (style.line) text = text.replace(/\s+/g, ' ');
    const at: Partial<Record<SocialSize, Place>> = {};
    for (const size of SIZES_) {
      const [x, y, w, end, most = 5] = boxes[size];
      const tall = tallness(size), room = round((end - y) * tall);
      const big = fitWords(text, s, w, room, most, style.line);
      const high = (style.line ? 1 : linesOf(text, s, big, w)) * big * s.lh;
      at[size] = { x, y: style.middle ? round(y + Math.max(0, room - high) / 2 / tall) : y, w, r: 0, s: big, room };
    }
    const id = ++this.words_;
    this.labels[id] = label;
    this.push({ type: 'text', text, role: 'other', ...s, color: style.color, align: style.align ?? 'left' }, id, at);
  }
  /** Words on a colored label that is as wide as they are. */
  tag(label: string, shape: ShapeKey, fill: string, style: Style, boxes: Boxes): void {
    const text = cleanWords(this.content.texts[label] ?? '').replace(/\s+/g, ' ').trim();
    const s = { font: style.font, upper: !!style.upper, ls: style.ls ?? 0, lh: style.lh ?? 1.15 };
    const own = {} as Boxes;
    for (const size of SIZES_) {
      const [x, y, w, end, most = 5] = boxes[size];
      const pad = (end - y) * tallness(size) * 0.42;
      const big = fitWords(text, s, w - pad * 2, (end - y) * tallness(size), most, true);
      own[size] = [x, y, round(Math.min(w, widthOf(text, s) * big + pad * 2)), end, big];
    }
    if (text) this.shape(shape, fill, own);
    this.words(label, { ...style, align: 'center', line: true, middle: true }, own);
  }
  /** A photo: filling its box from its own middle, or whole inside `whole` (a flyer), on a mat when one is given. */
  photo(slot: number, fill: Boxes, { whole = fill, mask = 'rect', mat = '' }: { whole?: Boxes; mask?: 'rect' | 'soft' | 'circle'; mat?: string } = {}): void {
    const shot = this.content.shots[slot] ?? NO_SHOT;
    const uncut = this.isWhole(slot);
    const at: Partial<Record<SocialSize, Place>> = {};
    for (const size of SIZES_) {
      const [x, y, w, end] = (uncut ? whole : fill)[size];
      const tall = tallness(size), high = (end - y) * tall;
      if (!uncut) { at[size] = { x, y, w, r: 0, h: round(high / w) }; continue; }
      // A box can't be taller than a design allows: of a photo taller still, the middle shows.
      const shape = Math.min(TALLEST, Math.max(RANGES.h[0], shot.r));
      const own = Math.max(RANGES.w[0], Math.min(w, high / shape));
      at[size] = { x: round(x + (w - own) / 2), y: round(y + (high - own * shape) / 2 / tall), w: round(own), r: 0, h: round(shape) };
    }
    if (uncut && mat) this.shape('rect', mat, fill);
    this.push({ type: 'photo', key: shot.key, z: uncut ? 1 : shot.z, px: shot.px, py: shot.py, mask: uncut ? 'rect' : mask, border: 0 }, PHOTO_ID + slot, at);
  }
  shape(shape: ShapeKey, color: string, boxes: Boxes): void {
    const at: Partial<Record<SocialSize, Place>> = {};
    for (const size of SIZES_) { const [x, y, w, end] = boxes[size]; at[size] = { x, y, w, r: 0, h: round(((end - y) * tallness(size)) / w) }; }
    this.push({ type: 'shape', shape, color }, SHAPE_ID + this.shapes++, at);
  }
  /** A shape as high as it is wide. */
  round_(shape: ShapeKey, color: string, boxes: Record<SocialSize, [number, number, number]>, h = 1): void {
    this.shape(shape, color, Object.fromEntries(SIZES_.map((size) => { const [x, y, w] = boxes[size]; return [size, [x, y, w, y + (w * h) / tallness(size)]]; })) as unknown as Boxes);
  }
  phone(color: string, boxes: Record<SocialSize, [number, number, number]>, r = 0): void {
    const at: Partial<Record<SocialSize, Place>> = {};
    for (const size of SIZES_) at[size] = { x: boxes[size][0], y: boxes[size][1], w: boxes[size][2], r };
    this.push({ type: 'phone', device: 'phone', color, scroll: 0 }, SHAPE_ID + this.shapes++, at);
  }
}

export const SLIDE_KINDS: Record<string, string> = {
  cover: 'Cover', summary: 'Summary', collage: 'Photos', closing: 'Closing picture', phone: 'Phone screen', inside: 'Inside', card: 'Story card', inbox: 'Invitation to read',
  event: 'Event', details: 'Details', savedate: 'Save the date', quote: 'Quote', photo: 'Photo with words', words: 'Words',
};
/** What “Add a picture” offers. */
export const ADDABLE = ['photo', 'words', 'closing'] as const;
const WITH_PHONE = ['phone', 'inside', 'inbox'];
/** The photos each kind shows, as places in the post's own list. The lead photo comes first where it is the largest. */
const SHOTS: Record<string, number[]> = { cover: [0], summary: [1], collage: [0, 1, 2, 3], card: [1], event: [0], details: [0], photo: [1] };

function lay(id: number, kind: string, colors: ColorKey, content: Content): Slide {
  const [main, soft, accent, ink, paper] = COLOR_SETS[colors].colors;
  const s = new Sheet(content);
  let ground: string = main;
  const NAME: Style = { font: 'outfit', color: WHITE, upper: true, ls: 0.05, lh: 1.2, middle: true };
  /** The bottom line with the organization's name, clear of what a phone lays over a story. */
  const nameRow = (color: string, align: Style['align'] = 'left', x = 7) =>
    s.words('Name', { ...NAME, color, align }, { phone: [x, 90, 96 - x, 96.5, 3.8], tall: [x, 85.5, 96 - x, 90, 4], square: [x, 89.5, 96 - x, 97.5, 3.4] });
  /** The name on a solid strip across the top: readable whatever the photo is. */
  const masthead = () => {
    s.shape('rect', main, { phone: [0, 0, 100, 10], tall: [0, 0, 100, 13], square: [0, 0, 100, 12] });
    s.words('Name', NAME, { phone: [7, 1.6, 86, 8.6, 4], tall: [7, 7.2, 86, 12.2, 4.4], square: [7, 1.8, 86, 10.4, 3.6] });
  };

  switch (kind) {
    case 'cover': {
      if (s.has(0)) {
        const uncut = s.isWhole(0);
        // The photo ends just behind the lowest point of the slope, so its middle is in what people see.
        s.photo(0, uncut ? { phone: [0, 9.5, 100, 60], tall: [0, 12.5, 100, 63], square: [0, 11.5, 100, 57] } : { phone: [0, 9.5, 100, 58.5], tall: [0, 12.5, 100, 63], square: [0, 11.5, 100, 56.5] },
          { whole: { phone: [6, 12, 88, 56.5], tall: [6, 15, 88, 60], square: [6, 14, 88, 53.5] }, mat: soft });
        if (!uncut) s.shape('slope', main, { phone: [0, 45, 100, 60], tall: [0, 51, 100, 64], square: [0, 43, 100, 58] });
        s.shape('rect', main, { phone: [0, uncut ? 59 : 59.9, 100, 101], tall: [0, uncut ? 62 : 63.9, 100, 101], square: [0, uncut ? 56 : 57.9, 100, 101] });
        s.tag('Label', 'pill', accent, { font: 'outfit', color: ink, upper: true, ls: 0.06 }, { phone: [7, 57.6, 60, 63.4, 3.6], tall: [7, 60, 60, 64.6, 3.8], square: [7, 54.5, 60, 61.5, 3.3] });
        s.words('Headline', { font: 'dmserif', color: WHITE, lh: 1.06 }, { phone: [7, 66, 86, 89, 9], tall: [7, 67, 86, 84.5, 10], square: [7, 64, 86, 89, 7.6] });
        s.words('Web address', { font: 'sourcesans', color: WHITE, line: true }, { phone: [7, 91.5, 86, 96.5, 4], tall: [7, 86, 86, 89.5, 4.2], square: [7, 91, 86, 97, 3.5] });
        masthead();
      } else {
        s.round_('circle', accent, { phone: [66, -8, 52], tall: [62, -4, 58], square: [72, -10, 44] });
        s.tag('Label', 'pill', accent, { font: 'outfit', color: ink, upper: true, ls: 0.06 }, { phone: [8, 27, 55, 33, 3.8], tall: [8, 28, 52, 32.8, 4], square: [8, 22, 60, 29.5, 3.4] });
        s.words('Headline', { font: 'dmserif', color: WHITE, lh: 1.05 }, { phone: [8, 37, 84, 84, 12.5], tall: [8, 36, 84, 80, 13.5], square: [8, 33, 84, 86, 10] });
        s.words('Web address', { font: 'sourcesans', color: WHITE, line: true }, { phone: [8, 90, 84, 95, 4], tall: [8, 86, 84, 89.5, 4.2], square: [8, 90, 84, 96, 3.5] });
        s.words('Name', NAME, { phone: [8, 5, 56, 18, 4], tall: [8, 10, 50, 20, 4.2], square: [8, 5, 60, 20.5, 3.5] });
      }
      break;
    }
    case 'summary': {
      ground = paper;
      if (s.has(0)) {
        s.photo(0, { phone: [7, 5, 86, 50], tall: [7, 11, 86, 52], square: [7, 6, 86, 47] }, { mask: 'soft', mat: soft, whole: { phone: [10, 7, 80, 48], tall: [10, 13, 80, 50], square: [10, 8, 80, 45] } });
        s.shape('rect', accent, { phone: [10, 54, 26, 54.9], tall: [10, 55.5, 26, 56.1], square: [10, 51, 26, 52.1] });
        s.words('Summary', { font: 'dmserif', color: ink, lh: 1.25 }, { phone: [10, 57, 80, 88, 5.8], tall: [10, 58, 80, 84, 6.4], square: [10, 54, 80, 88, 5] });
      } else {
        s.photo(0, same([10, 10, 80, 40]));
        s.shape('rect', accent, { phone: [10, 14, 26, 14.9], tall: [10, 17, 26, 17.7], square: [10, 11, 26, 12.2] });
        s.words('Summary', { font: 'dmserif', color: ink, lh: 1.25, middle: true }, { phone: [10, 18, 80, 86, 8], tall: [10, 20, 80, 82, 9], square: [10, 15, 80, 87, 6.6] });
      }
      nameRow(main, 'left', 10);
      break;
    }
    case 'collage': {
      ground = soft;
      const shown = [0, 1, 2, 3].filter((i) => s.has(i));
      /** Where the photos lie for one, two, three and four of them, the largest first. */
      const PLACES: Boxes[][] = [
        [{ phone: [5, 4, 90, 89], tall: [5, 12, 90, 83], square: [5, 5, 90, 87.5] }],
        [{ phone: [5, 4, 90, 45.5], tall: [5, 12, 90, 46.5], square: [5, 5, 90, 45.5] }, { phone: [5, 47.5, 90, 89], tall: [5, 48.2, 90, 83], square: [5, 47.5, 90, 87.5] }],
        [{ phone: [5, 4, 90, 53], tall: [5, 12, 90, 51], square: [5, 5, 90, 51] }, { phone: [5, 55, 44, 89], tall: [5, 52.7, 44, 83], square: [5, 53, 44, 87.5] }, { phone: [51, 55, 44, 89], tall: [51, 52.7, 44, 83], square: [51, 53, 44, 87.5] }],
        [{ phone: [5, 4, 90, 46], tall: [5, 12, 90, 45], square: [5, 5, 90, 46] }, { phone: [5, 48, 57, 89], tall: [5, 46.7, 57, 83], square: [5, 48, 57, 87.5] }, { phone: [64, 48, 31, 67.7], tall: [64, 46.7, 31, 64], square: [64, 48, 31, 66.7] }, { phone: [64, 69.3, 31, 89], tall: [64, 65.7, 31, 83], square: [64, 68.8, 31, 87.5] }],
      ];
      const places = PLACES[Math.max(1, shown.length) - 1];
      for (let i = 0; i < 4; i++) {
        const box = places[Math.max(0, shown.indexOf(i))];
        if (shown.length !== 1 || i !== shown[0] || s.isWhole(i)) { s.photo(i, box, { mask: 'soft' }); continue; }
        // One photo alone keeps near its own shape instead of losing half of itself to a tall box.
        const r = content.shots[i].r || 0.75, own = {} as Boxes;
        for (const size of SIZES_) {
          const [x, y, w, end] = box[size], high = Math.min(end - y, (w * Math.max(0.8, r)) / tallness(size));
          own[size] = [x, round(y + (end - y - high) / 2), w, round(y + (end - y + high) / 2)];
        }
        s.photo(i, own, { mask: 'soft' });
      }
      s.shape('rect', main, { phone: [0, 91.5, 100, 101], tall: [0, 85, 100, 101], square: [0, 90, 100, 101] });
      s.words('Name', { ...NAME, align: 'center' }, { phone: [7, 92.2, 86, 99.3, 3.8], tall: [7, 87, 86, 92.5, 4.2], square: [7, 90.7, 86, 99.4, 3.4] });
      break;
    }
    case 'closing': {
      s.round_('circle', accent, { phone: [68, -10, 46], tall: [64, -2, 56], square: [72, -12, 38] });
      s.words('Name', { font: 'dmserif', color: WHITE, lh: 1.06 }, { phone: [8, 30, 84, 55, 10], tall: [8, 32, 84, 53, 10.5], square: [8, 28, 84, 56, 8] });
      s.words('Invitation', { font: 'sourcesans', color: soft }, { phone: [8, 58, 84, 64, 4.8], tall: [8, 56, 84, 61, 5.2], square: [8, 60, 84, 68, 4.2] });
      s.words('Web address', { font: 'outfit', color: WHITE, line: true }, { phone: [8, 65, 84, 74, 6.4], tall: [8, 61.5, 84, 69, 6.8], square: [8, 69, 84, 79, 5.4] });
      s.round_('wave', accent, { phone: [8, 84, 30], tall: [8, 82, 30], square: [8, 86, 24] }, 0.2);
      break;
    }
    case 'phone': {
      s.round_('circle', accent, { phone: [16, 31, 68], tall: [12, 35, 76], square: [21, 38, 58] });
      s.phone(ink, { phone: [22, 27, 56], tall: [19, 30, 62], square: [27, 30, 46] });
      s.words('Headline', { font: 'dmserif', color: WHITE, align: 'center', lh: 1.08 }, { phone: [7, 5, 86, 25, 8], tall: [7, 11, 86, 28, 8.6], square: [7, 5, 86, 28, 6.4] });
      break;
    }
    case 'inside': {
      ground = paper;
      s.words('Heading', { font: 'dmserif', color: main }, { phone: [7, 6, 86, 15, 7.6], tall: [7, 11, 86, 18, 8], square: [7, 6, 86, 17, 6.4] });
      s.words('List', { font: 'worksans', color: ink, lh: 1.32 }, { phone: [7, 19, 48, 93, 4.6], tall: [7, 21, 52, 86, 5], square: [7, 21, 50, 94, 3.8] });
      s.phone(ink, { phone: [60, 30, 46], tall: [63, 40, 46], square: [62, 26, 40] }, 7);
      break;
    }
    case 'card': {
      ground = soft;
      const uncut = s.isWhole(0);
      if (s.has(0)) {
        s.photo(0, { phone: [0, 0, 100, 57], tall: [0, 0, 100, 57], square: [0, 0, 100, 50] }, { whole: { phone: [6, 4, 88, 51], tall: [6, 11, 88, 53], square: [6, 4, 88, 44] } });
        s.shape('soft', main, { phone: [6, uncut ? 54 : 53, 88, 96], tall: [6, uncut ? 56 : 54, 88, 90], square: [6, 47, 88, 96] });
        s.words('Headline', { font: 'dmserif', color: WHITE, lh: 1.08 }, { phone: [11, 57, 78, 73, 7], tall: [11, 59, 78, 72, 8], square: [11, 50, 78, 69, 6] });
        s.words('Summary', { font: 'sourcesans', color: soft, lh: 1.3 }, { phone: [11, 75, 78, 93, 4.4], tall: [11, 73.5, 78, 87.5, 4.8], square: [11, 71, 78, 93, 3.8] });
      } else {
        s.photo(0, same([10, 10, 80, 40]));
        s.shape('soft', main, { phone: [6, 6, 88, 94], tall: [6, 14, 88, 86], square: [6, 6, 88, 94] });
        s.words('Headline', { font: 'dmserif', color: WHITE, lh: 1.08 }, { phone: [13, 13, 74, 50, 10], tall: [13, 20, 74, 50, 11], square: [13, 13, 74, 52, 8] });
        s.words('Summary', { font: 'sourcesans', color: soft, lh: 1.35 }, { phone: [13, 54, 74, 88, 5.4], tall: [13, 53, 74, 80, 6], square: [13, 56, 74, 88, 4.6] });
      }
      break;
    }
    case 'inbox': {
      ground = accent;
      s.words('Invitation', { font: 'dmserif', color: ink, align: 'center', lh: 1.06 }, { phone: [7, 5, 86, 20, 8.4], tall: [7, 11, 86, 23, 9], square: [7, 5, 86, 24, 7] });
      s.words('Web address', { font: 'outfit', color: ink, align: 'center', line: true }, { phone: [7, 21.5, 86, 28, 5], tall: [7, 24, 86, 29, 5.4], square: [7, 26, 86, 34, 4.2] });
      s.phone(ink, { phone: [9, 34, 39], tall: [6, 37, 43], square: [15, 39, 32] }, -8);
      s.phone(main, { phone: [52, 41, 39], tall: [51, 45, 43], square: [53, 44, 32] }, 8);
      break;
    }
    case 'event': {
      const DATE: Style = { font: 'outfit', color: ink };
      const PLACE: Style = { font: 'worksans', color: soft, lh: 1.25 };
      const uncut = s.isWhole(0);
      if (s.has(0)) {
        s.photo(0, { phone: [0, 0, 100, 54], tall: [0, 0, 100, 56], square: [0, 0, 100, 49] }, { whole: { phone: [5, 3, 90, 47], tall: [5, 10, 90, 50], square: [5, 3, 90, 42] }, mat: soft });
        s.shape('rect', main, { phone: [0, 53, 100, 101], tall: [0, 55, 100, 101], square: [0, 48, 100, 101] });
        s.tag('Date', 'pill', accent, DATE, { phone: [7, uncut ? 49 : 48.5, 86, 58, 5.6], tall: [7, uncut ? 51.5 : 51.3, 86, 58.6, 6], square: [7, uncut ? 44 : 43, 86, 53, 4.8] });
        s.words('Headline', { font: 'outfit', color: WHITE, lh: 1.08 }, { phone: [7, 61, 86, 79.8, 9.6], tall: [7, 61, 86, 77, 10.4], square: [7, 55.5, 86, 77.4, 7.6] });
        s.words('Place', PLACE, { phone: [7, 81, 86, 88.4, 4.4], tall: [7, 78.5, 86, 84.5, 4.8], square: [7, 79, 86, 87.5, 3.8] });
      } else {
        s.photo(0, same([10, 10, 80, 40]));
        s.round_('circle', accent, { phone: [62, -14, 54], tall: [56, -6, 66], square: [68, -14, 44] });
        s.words('Date', { ...DATE, color: soft, line: true }, { phone: [7, 34, 86, 43, 7], tall: [7, 34, 86, 41, 7.4], square: [7, 32, 86, 42, 6] });
        s.words('Headline', { font: 'outfit', color: WHITE, lh: 1.06 }, { phone: [7, 45, 86, 77, 12], tall: [7, 43, 86, 74, 13], square: [7, 44, 86, 77, 9.4] });
        s.words('Place', PLACE, { phone: [7, 79, 86, 88, 5], tall: [7, 76, 86, 84, 5.4], square: [7, 79, 86, 89, 4.2] });
      }
      nameRow(soft);
      break;
    }
    case 'details': {
      ground = paper;
      const uncut = s.isWhole(0), pic = s.has(0);
      if (pic && !uncut) s.round_('blob', accent, { phone: [56, -6, 56], tall: [54, 4, 58], square: [60, -8, 50] });
      if (!pic) s.round_('circle', accent, { phone: [74, -8, 40], tall: [74, 1, 40], square: [78, -10, 34] });
      s.photo(0, { phone: [52, 7, 42, 40.6], tall: [50, 13, 44, 37.7], square: [56, 6, 38, 44] }, { mask: 'circle', whole: { phone: [52, 6, 42, 43], tall: [50, 12, 44, 42], square: [56, 5, 38, 46] } });
      s.words('Headline', { font: 'dmserif', color: main, lh: 1.1 }, pic ? { phone: [7, 8, 42, 43, 7], tall: [7, 13, 40, 41, 7.4], square: [7, 7, 46, 46, 5.8] } : { phone: [7, 8, 66, 43, 10], tall: [7, 13, 66, 41, 11], square: [7, 7, 68, 46, 8] });
      s.words('Date', { font: 'outfit', color: ink, line: true }, { phone: [7, 47, 86, 56, 7.4], tall: [7, 45, 86, 52, 7.8], square: [7, 50, 86, 60, 6.2] });
      const top = s.said('Date') ? [57, 52.5, 61] : [47, 45, 50];
      s.words('Place', { font: 'worksans', color: main, lh: 1.2 }, { phone: [7, top[0], 86, top[0] + 9, 5], tall: [7, top[1], 86, top[1] + 7, 5.4], square: [7, top[2], 86, top[2] + 10, 4.2] });
      const under = s.said('Place') ? [11, 9, 11.5] : [1, 1, 1];
      s.words('Summary', { font: 'lora', color: ink, lh: 1.38 }, { phone: [7, top[0] + under[0], 86, 95, 5], tall: [7, top[1] + under[1], 86, 88, 5.6], square: [7, top[2] + under[2], 86, 96, 4] });
      break;
    }
    case 'savedate': {
      s.words('Heading', { font: 'caveat', color: soft }, { phone: [8, 16, 84, 34, 14], tall: [8, 20, 84, 34, 15], square: [8, 10, 84, 30, 12] });
      s.words('Date', { font: 'outfit', color: WHITE, line: true }, { phone: [8, 37, 84, 50, 9.4], tall: [8, 36, 84, 47, 10], square: [8, 33, 84, 48, 8.4] });
      s.round_('wave', accent, { phone: [8, 53, 40], tall: [8, 50, 40], square: [8, 51, 32] }, 0.2);
      s.words('Headline', { font: 'dmserif', color: WHITE, lh: 1.12 }, { phone: [8, 63, 84, 87, 7.6], tall: [8, 58, 84, 82, 8.4], square: [8, 62, 84, 87, 6] });
      nameRow(soft, 'left', 8);
      break;
    }
    case 'quote': {
      s.round_('quote', accent, { phone: [8, 8, 20], tall: [8, 13, 22], square: [8, 7, 15] });
      s.words('Quote', { font: 'dmserif', color: WHITE, lh: 1.2 }, { phone: [8, 28, 84, 74, 8.6], tall: [8, 28, 84, 71, 9.4], square: [8, 26, 84, 74, 7] });
      s.words('Headline', { font: 'lora', color: soft, lh: 1.25 }, { phone: [8, 77, 84, 88.5, 4.4], tall: [8, 74, 84, 84, 4.8], square: [8, 76.5, 84, 88.5, 3.7] });
      nameRow(WHITE, 'left', 8);
      break;
    }
    case 'words': {
      ground = paper;
      s.shape('rect', accent, { phone: [10, 14, 26, 14.9], tall: [10, 17, 26, 17.7], square: [10, 11, 26, 12.2] });
      s.words('Words', { font: 'dmserif', color: ink, lh: 1.25, middle: true }, { phone: [10, 18, 80, 86, 8], tall: [10, 20, 80, 82, 9], square: [10, 15, 80, 87, 6.6] });
      nameRow(main, 'left', 10);
      break;
    }
    default: {
      const block = { font: 'dmserif', color: ink, lh: 1.1 } as const;
      const uncut = s.isWhole(0);
      if (s.has(0)) {
        s.photo(0, { phone: [0, 0, 100, 66], tall: [0, 0, 100, 67], square: [0, 0, 100, 60] }, { whole: { phone: [6, 4, 88, 60], tall: [6, 11, 88, 62], square: [6, 4, 88, 54] } });
        s.shape('soft', paper, { phone: [6, uncut ? 63 : 62, 88, 95], tall: [6, uncut ? 65 : 63.5, 88, 90], square: [6, uncut ? 57 : 56, 88, 95] });
        s.words('Headline', block, { phone: [11, 65.5, 78, 83, 7], tall: [11, 67.5, 78, 81, 7.8], square: [11, 60, 78, 80.5, 6] });
        s.words('Name', { ...NAME, color: main }, { phone: [11, 83.6, 78, 93.8, 3.7], tall: [11, 81.6, 78, 88.8, 4], square: [11, 81.2, 78, 94, 3.4] });
      } else {
        s.photo(0, same([10, 10, 80, 40]));
        s.shape('soft', paper, { phone: [6, 6, 88, 94], tall: [6, 14, 88, 86], square: [6, 6, 88, 94] });
        s.words('Headline', { ...block, middle: true }, { phone: [13, 12, 74, 78, 11], tall: [13, 19, 74, 74, 12], square: [13, 12, 74, 78, 9] });
        s.words('Name', { ...NAME, color: main }, { phone: [13, 80, 74, 91, 3.8], tall: [13, 76, 74, 84, 4], square: [13, 79, 74, 92, 3.4] });
      }
    }
  }
  const shots = content.shots;
  return {
    id, kind, colors,
    design: { v: DESIGN_VERSION, idea: '', bg: { color: ground, photo: false, key: '', z: 1, px: 50, py: 50, dim: 0, dimColor: SHADE }, layers: s.layers },
    labels: s.labels,
    whole: [...shots.flatMap((p, i) => (p.key && p.whole ? [String(PHOTO_ID + i)] : [])), ...(content.screen?.key && content.screen.whole ? ['screen'] : [])],
    screen: content.screen ? { key: content.screen.key, px: content.screen.px, py: content.screen.py } : null,
  };
}

/** The titles inside an edition as a list that fits at a readable size: each is shortened before any is left out. */
function listOf(titles: string[]): string {
  const boxes: [number, number][] = [[48, 74 * 1.25], [52, 65 * (16 / 9)], [50, 73]];
  for (let count = Math.min(6, titles.length); count > 0; count--) for (let most = 120; most >= 36; most -= 6) {
    const text = titles.slice(0, count).map((t) => `• ${t.length > most ? `${cutWhole(t, most).replace(/\s+\S*$/, '')}…` : t}`).join('\n\n');
    if (boxes.every(([w, room]) => linesOf(text, { font: 'worksans', upper: false, ls: 0, lh: 1.32 }, READABLE + 0.2, w) * (READABLE + 0.2) * 1.32 <= room)) return text;
  }
  return '';
}

type FirstPhoto = Pick<PhotoRef, 'key'> & Partial<Look>;
const shotOf = (p: FirstPhoto | undefined): Shot => (p ? { key: p.key, px: p.px ?? 50, py: p.py ?? 50, z: p.z ?? 1, whole: !!p.whole && !!p.r, r: p.r ?? 0 } : NO_SHOT);

/** One picture of a kind, from the story. `photos` are the post's, the first one leading. */
export function makeSlide(id: number, kind: string, colors: ColorKey, w: SetWords, photos: readonly FirstPhoto[]): Slide {
  const story = !w.inside.length, say = (key: Parameters<typeof phrase>[1]) => phrase(w.lang ?? '', key);
  const title = w.title || say('untitled'), summary = w.summary || title;
  const texts: Record<string, string> = {
    Name: w.site, 'Web address': w.domain, Label: w.section, Headline: title, Summary: w.summary, Date: w.day, Place: w.place, Words: summary, Quote: summary,
    Invitation: kind === 'inbox' ? say(story ? 'site' : 'inbox') : say(story ? 'full' : 'all'), Heading: kind === 'savedate' ? say('save') : say(story ? 'story' : 'issue'),
    List: story ? summary : listOf(w.inside),
  };
  if (kind === 'summary') texts.Summary = summary;
  if (kind === 'quote' && !w.summary) texts.Headline = '';
  return lay(id, SLIDE_KINDS[kind] ? kind : 'photo', colors, {
    // A picture that would show the second photo shows the only one there is, except the summary, which follows the cover.
    texts, shots: (SHOTS[kind] ?? []).map((n) => shotOf(photos[n] ?? (kind === 'photo' || kind === 'card' ? photos[0] : undefined))), screen: WITH_PHONE.includes(kind) ? shotOf(photos[0]) : null, first: true,
  });
}

const SET_SLIDES: Record<SetKey, string[]> = {
  news: ['cover', 'summary', 'collage', 'closing'],
  phone: ['phone', 'inside', 'card', 'inbox'],
  event: ['event', 'details', 'savedate'],
  quote: ['quote', 'photo'],
};
/** `from`: the first number to give, so a picture is never taken for one that was there before. */
export const makeSet = (set: SetKey, colors: ColorKey, w: SetWords, photos: readonly FirstPhoto[], from = 1): Slide[] =>
  SET_SLIDES[set].filter((kind) => kind !== 'collage' || photos.length > 0).map((kind, i) => makeSlide(from + i, kind, colors, w, photos));

// ---------- changing a picture ----------
/** What is on the picture now, to lay it out again. `photos` answers each photo's own shape. */
function contentOf(slide: Slide, photos: readonly PhotoRef[]): Content {
  const shape = (key: string) => photos.find((p) => p.key === key)?.r ?? 0;
  const texts: Record<string, string> = {};
  const shots: Shot[] = [];
  for (const l of slide.design.layers) {
    if (l.type === 'text') texts[slide.labels[l.id] ?? ''] = l.text;
    if (l.type === 'photo') shots[l.id - PHOTO_ID] = { key: l.key, px: l.px, py: l.py, z: l.z, whole: slide.whole.includes(String(l.id)), r: shape(l.key) };
  }
  return { texts, shots, screen: slide.screen ? { ...slide.screen, z: 1, whole: slide.whole.includes('screen'), r: shape(slide.screen.key) } : null, first: false };
}
function relay(slide: Slide, content: Content, colors = slide.colors): void { Object.assign(slide, lay(slide.id, slide.kind, colors, content)); }

/** New words in one box, made as large as the box allows in each size and never cut short. False when there is no such box. */
export function setWords(slide: Slide, layerId: number, words: string, photos: readonly PhotoRef[] = []): boolean {
  const layer = slide.design.layers.find((l): l is TextLayer => l.id === layerId && l.type === 'text');
  if (!layer) return false;
  const text = cutWhole(cleanWords(words), 500);
  if (text === layer.text) return true;
  const content = contentOf(slide, photos);
  content.texts[slide.labels[layerId]] = text;
  relay(slide, content);
  return true;
}
export const recolor = (slide: Slide, to: ColorKey, photos: readonly PhotoRef[] = []): void => relay(slide, contentOf(slide, photos), to);

/** The boxes a person can fill: the words, and the photos ('screen' is the one on a phone). */
export const wordBoxes = (slide: Slide): { id: number; label: string; text: string }[] =>
  slide.design.layers.flatMap((l) => (l.type === 'text' ? [{ id: l.id, label: slide.labels[l.id] ?? 'Words', text: l.text }] : [])).sort((a, b) => a.id - b.id);
export interface PhotoBox { id: string; label: string; key: string; px: number; py: number; z: number; whole: boolean }
export function photoBoxes(slide: Slide): PhotoBox[] {
  const boxes = slide.design.layers.flatMap((l) => (l.type === 'photo' ? [{ id: String(l.id), key: l.key, px: l.px, py: l.py, z: l.z, whole: slide.whole.includes(String(l.id)) }] : [])).sort((a, b) => Number(a.id) - Number(b.id));
  return [...boxes.map((b, i) => ({ ...b, label: boxes.length > 1 ? `Photo ${i + 1}` : 'Photo' })), ...(slide.screen ? [{ id: 'screen', label: 'Photo on the phone', ...slide.screen, z: 1, whole: slide.whole.includes('screen') }] : [])];
}
/** Another photo, or the same one lying differently, in a box. */
export function setPhoto(slide: Slide, box: string, shot: Omit<PhotoBox, 'id' | 'label'>, photos: readonly PhotoRef[]): void {
  const content = contentOf(slide, photos);
  const next: Shot = { key: shot.key, px: shot.px, py: shot.py, z: shot.z, whole: shot.whole, r: photos.find((p) => p.key === shot.key)?.r ?? 0 };
  if (box === 'screen') { if (content.screen) content.screen = next; } else if (content.shots[Number(box) - PHOTO_ID]) content.shots[Number(box) - PHOTO_ID] = next;
  relay(slide, content);
}
/** Every photo a picture shows, a phone screen's included. */
export const slideKeys = (slide: Slide): string[] => [...slide.design.layers.flatMap((l) => (l.type === 'photo' ? [l.key] : [])), slide.screen?.key ?? ''].filter(Boolean);
/** The boxes whose words are smaller than is easy to read on a phone (a person's own long words are never cut). */
export const smallWords = (slide: Slide): string[] =>
  slide.design.layers.flatMap((l) => (l.type === 'text' && l.text.trim() && SIZES_.some((size) => (l.at?.[size]?.s ?? l.s) < READABLE) ? [slide.labels[l.id] ?? 'Words'] : []));

/** The design as it is drawn: without its empty boxes, so nothing stands in for a photo that is not there. */
export const drawable = (slide: Slide): Design => ({ ...slide.design, layers: slide.design.layers.filter((l) => (l.type === 'photo' ? !!l.key : l.type !== 'text' || !!l.text.trim())) });
/** What the phone on a picture shows. */
export function screenOf(slide: Slide, photos: readonly PhotoRef[], title: string, summary: string): { title: string; summary: string; key: string; look?: ScreenLook } {
  if (!slide.screen?.key) return { title, summary, key: '' };
  const r = photos.find((p) => p.key === slide.screen!.key)?.r ?? 0;
  return { title, summary, key: slide.screen.key, look: { px: slide.screen.px, py: slide.screen.py, h: slide.whole.includes('screen') && r ? Math.min(3, r) : 0.75 } };
}
/** What each box of words of a kind is called, by number. */
export const labelsOf = (kind: string): Record<string, string> =>
  (SLIDE_KINDS[kind] ? lay(1, kind, 'navy', { texts: {}, shots: (SHOTS[kind] ?? []).map(() => NO_SHOT), screen: null, first: false }).labels : {});

// ---------- stored data ----------
export const emptyData = (): PostData => ({ v: 1, slides: [], photos: [], words: {}, nets: [], next: 1 });
type Bag = Record<string, unknown>;
const isBag = (v: unknown): v is Bag => !!v && typeof v === 'object' && !Array.isArray(v);
const only = (v: Bag, keys: readonly string[]): boolean => Object.keys(v).every((k) => keys.includes(k));
const between = (v: unknown, low: number, high: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= low && v <= high;
const whole = (v: unknown): v is number => Number.isInteger(v) && Number(v) > 0;

/**
 * The stored data. `newer`: something in it this release can't read (a later release's), so nothing may write over it
 * ("Rollback safety" in AGENTS.md); what is understood is still shown. Every key and value this release does not know is
 * one of those: leaving it out quietly would lose it at the next save.
 */
export function readData(json: string): { data: PostData; newer: boolean } {
  const data = emptyData();
  let v: unknown;
  try { v = JSON.parse(json); } catch { return { data, newer: true }; }
  if (!isBag(v) || v.v !== 1 || !Array.isArray(v.slides) || !Array.isArray(v.photos)) return { data, newer: true };
  let newer = !only(v, ['v', 'slides', 'photos', 'words', 'nets', 'next']) || v.slides.length > SOCIAL_LIMITS.slides || v.photos.length > SOCIAL_LIMITS.photos;
  for (const p of v.photos.slice(0, SOCIAL_LIMITS.photos)) {
    const known = isBag(p) && only(p, ['key', 'from', 'slug', 'sha', 'r', 'px', 'py', 'z', 'whole']) && typeof p.key === 'string' && /^p\d{1,9}$/.test(p.key) && (p.from === 'story' || p.from === 'library')
      && typeof p.slug === 'string' && typeof p.sha === 'string' && /^[0-9a-f]{64}$/.test(p.sha) && between(p.r, 0, 100) && between(p.px, 0, 100) && between(p.py, 0, 100) && between(p.z, 1, 4) && typeof p.whole === 'boolean'
      && !data.photos.some((other) => other.key === p.key);
    if (known) data.photos.push(p as unknown as PhotoRef); else newer = true;
  }
  for (const raw of v.slides.slice(0, SOCIAL_LIMITS.slides)) {
    if (!isBag(raw) || !isColors(raw.colors) || !whole(raw.id) || typeof raw.kind !== 'string' || data.slides.some((s) => s.id === raw.id)) { newer = true; continue; }
    const read = readDesign(JSON.stringify(raw.design ?? null));
    const labels = isBag(raw.labels) ? Object.fromEntries(Object.entries(raw.labels).filter((e): e is [string, string] => typeof e[1] === 'string')) : {};
    const list = Array.isArray(raw.whole) ? raw.whole.filter((x): x is string => typeof x === 'string') : [];
    const screen = isBag(raw.screen) && typeof raw.screen.key === 'string' && between(raw.screen.px, 0, 100) && between(raw.screen.py, 0, 100) ? { key: raw.screen.key, px: raw.screen.px, py: raw.screen.py } : null;
    const slide: Slide = { id: raw.id, kind: raw.kind, colors: raw.colors, design: read.design, labels, whole: list, screen };
    // The whole picture must read back as it was stored, down to each number.
    if (read.newer || !SLIDE_KINDS[raw.kind] || !sameAll(raw, slide)) newer = true;
    data.slides.push(slide);
  }
  if (isBag(v.words)) for (const [k, text] of Object.entries(v.words)) { if (isNet(k) && typeof text === 'string' && text.length <= WORDS_MAX) data.words[k] = text; else newer = true; } else newer = true;
  const nets = Array.isArray(v.nets) ? v.nets : [];
  data.nets = nets.filter((n): n is NetKey => isNet(n));
  if (!Array.isArray(v.nets) || data.nets.length !== nets.length) newer = true;
  if (whole(v.next)) data.next = v.next; else newer = true;
  return { data, newer };
}
/** Is everything stored also in what was read, and nothing else? */
function sameAll(stored: unknown, read: unknown): boolean {
  if (typeof stored !== 'object' || stored === null) return typeof stored === 'number' ? sameNumbers(stored, read) : stored === read;
  if (typeof read !== 'object' || read === null || Array.isArray(stored) !== Array.isArray(read)) return false;
  return Object.entries(stored).every(([k, v]) => Object.hasOwn(read, k) && sameAll(v, (read as Bag)[k]));
}

export const writeData = (data: PostData): string => JSON.stringify(data);
