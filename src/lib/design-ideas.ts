// The eight starting ideas and the saved templates (issue #273). Pure; the server draws them without JavaScript and the
// editor makes the same ones with the colors it reads from the photo. Each size is laid out on its own: a box for every
// layer, and words are made as large as their box allows, so a long title is never cut or laid over the summary. The
// boxes leave room for a title of 90 characters and a summary of 200 at 2.2% of the width or more, in every size.
import {
  DEFAULT_PALETTE, DESIGN_VERSION, INK, SHADE, WHITE, clamp,
  type AlignKey, type BlendKey, type Design, type FontKey, type IdeaKey, type Layer, type MaskKey, type Place, type RoleKey, type ShapeKey, type SizeKey, type TextLayer,
} from './design-data.ts';
import { countLines, fitSize, tallness } from './design-layout.ts';
import { textOn } from './design-color.ts';

export interface StoryWords { title: string; summary: string; site: string }
/** What "Your words" says in a template and on a new block. */
export const YOUR_WORDS = 'Your words';
const roleWords = (role: RoleKey, story: StoryWords, own = ''): string => {
  const text = role === 'title' ? story.title || 'Untitled story' : role === 'summary' ? story.summary : role === 'word' ? firstWord(story.title) : role === 'site' ? story.site : own || YOUR_WORDS;
  return text.slice(0, 500);
};
const firstWord = (title: string): string => title.match(/[\p{L}\p{N}’']+/u)?.[0]?.slice(0, 20) || 'Story';

/** x, y, width, then for words: room in % of the canvas height and the largest size; for others: height over width. */
type Box = [x: number, y: number, w: number, a?: number, most?: number];
type Boxes = { wide: Box; phone: Box; cover?: Box; tall?: Box; square?: Box };
const OTHER_SIZES = ['phone', 'cover', 'tall', 'square'] as const;
const boxFor = (boxes: Boxes, size: SizeKey): Box => (size === 'wide' ? boxes.wide : (boxes as Partial<Record<SizeKey, Box>>)[size] ?? boxes.phone);

interface Common { r?: number; op?: number; blend?: BlendKey }
type Part =
  | (Common & { text: RoleKey; font: FontKey; color: string; align?: AlignKey; lh?: number; ls?: number; upper?: boolean; boxes: Boxes })
  | (Common & { photo: MaskKey; border?: number; z?: number; px?: number; boxes: Boxes })
  | (Common & { shape: ShapeKey; color: string; boxes: Boxes });

interface Idea { bg: { color: string; photo: boolean; dim: number }; parts: Part[] }
type Palette = readonly string[];

const all = (color: string): Idea['bg'] => ({ color, photo: false, dim: 0 });

const IDEA: Record<IdeaKey, (p: Palette) => Idea> = {
  type: () => ({ bg: { color: INK, photo: true, dim: 0.5 }, parts: [
    { text: 'title', font: 'archivo', color: WHITE, lh: 0.98, boxes: { wide: [5, 33, 90, 62, 9.6], phone: [5, 26, 90, 68, 12.5], tall: [5, 30, 90, 60, 13.5], square: [5, 29, 90, 65, 10] } },
    { text: 'summary', font: 'sourcesans', color: WHITE, lh: 1.35, boxes: { wide: [5, 7, 84, 23, 2.7], phone: [5, 6, 88, 17, 4], tall: [5, 10, 88, 17, 4.4], square: [5, 5, 88, 21, 3.2] } },
  ] }),
  collage: (p) => ({ bg: all(p[1]), parts: [
    { shape: 'blob', color: p[0], boxes: { wide: [52, -8, 56, 1], phone: [14, 46, 100, 1], square: [20, 46, 90, 1] } },
    { photo: 'rect', r: 4, border: 1.1, boxes: { wide: [46, 16, 47, 0.75], phone: [19, 51, 64, 0.75], square: [25, 52, 52, 0.75] } },
    { shape: 'star', color: p[2], r: 12, boxes: { wide: [85, 66, 11, 1], phone: [78, 85, 16, 1], square: [76, 80, 14, 1] } },
    { text: 'title', font: 'fraunces', color: textOn(p[1]), lh: 1, boxes: { wide: [5, 8, 38, 48, 6.2], phone: [6, 5, 88, 31, 9.6], tall: [6, 7, 88, 28, 10.4], square: [6, 5, 88, 32, 7.7] } },
    { text: 'summary', font: 'sourcesans', color: textOn(p[1]), lh: 1.3, boxes: { wide: [5, 59, 38, 38, 2.6], phone: [6, 38, 84, 11, 3.8], tall: [6, 39, 84, 11, 4.1], square: [6, 39, 84, 11, 3] } },
  ] }),
  poster: (p) => ({ bg: { color: p[0], photo: true, dim: 0.25 }, parts: [
    { shape: 'rect', color: p[0], boxes: { wide: [0, 70, 100, 0.18], phone: [0, 68, 100, 0.42], tall: [0, 68, 100, 0.6], square: [0, 68, 100, 0.34] } },
    { text: 'title', font: 'bebas', color: textOn(p[0]), align: 'center', ls: 0.02, lh: 1.02, boxes: { wide: [6, 73, 88, 25, 5.6], phone: [6, 70, 88, 28, 9.4], tall: [6, 70, 88, 27, 10.2], square: [6, 70, 88, 28, 7.5] } },
    { text: 'site', font: 'bebas', color: WHITE, align: 'center', ls: 0.14, lh: 1.1, boxes: { wide: [20, 5, 60, 12, 3.2], phone: [15, 4, 70, 10, 5], tall: [15, 5, 70, 10, 5.4], square: [15, 4, 70, 11, 4] } },
  ] }),
  circle: (p) => ({ bg: all(p[0]), parts: [
    { photo: 'arch', boxes: { wide: [52, 10, 43, 1], phone: [20, 49, 60, 1], square: [26, 50, 48, 1] } },
    { shape: 'ring', color: p[1], op: 0.9, boxes: { wide: [46, 54, 20, 1], phone: [8, 79, 22, 1], square: [8, 78, 18, 1] } },
    { text: 'title', font: 'dmserif', color: textOn(p[0]), lh: 1.05, boxes: { wide: [5, 10, 43, 46, 6], phone: [6, 5, 88, 29, 9.4], tall: [6, 7, 88, 27, 10.2], square: [6, 5, 88, 31, 7.5] } },
    { text: 'summary', font: 'sourcesans', color: textOn(p[0]), lh: 1.3, boxes: { wide: [5, 59, 40, 38, 2.6], phone: [6, 37, 84, 11, 3.8], tall: [6, 40, 84, 9, 4.1], square: [6, 38, 84, 11, 3] } },
  ] }),
  split: (p) => ({ bg: { color: p[0], photo: true, dim: 0 }, parts: [
    { shape: 'rect', color: p[0], boxes: { wide: [0, 0, 46, 1.23], phone: [0, 0, 100, 0.64], cover: [0, 0, 100, 0.68], tall: [0, 0, 100, 0.91], square: [0, 0, 100, 0.51] } },
    { text: 'title', font: 'outfit', color: textOn(p[0]), lh: 1.04, boxes: { wide: [4, 8, 39, 46, 5.4], phone: [6, 5, 88, 29, 9.2], tall: [6, 7, 88, 27, 10], square: [6, 4, 88, 31, 7.4] } },
    { text: 'summary', font: 'worksans', color: textOn(p[0]), lh: 1.3, boxes: { wide: [4, 57, 39, 40, 2.6], phone: [6, 37, 72, 11, 3.8], tall: [6, 40, 72, 9, 4.1], square: [6, 37, 72, 12, 3] } },
    { shape: 'arrow', color: p[1], boxes: { wide: [48, 80, 9, 1], phone: [80, 40, 14, 1], square: [80, 39, 14, 1] } },
  ] }),
  quiet: () => ({ bg: all('#f7f3ea'), parts: [
    { photo: 'rect', boxes: { wide: [32, 6, 36, 0.68], phone: [15, 7, 70, 0.76], tall: [15, 10, 70, 0.9], square: [22, 7, 56, 0.72] } },
    { text: 'title', font: 'cormorant', color: '#22303a', align: 'center', lh: 1.04, boxes: { wide: [8, 53, 84, 22, 4.8], phone: [8, 54, 84, 28, 8.4], tall: [8, 55, 84, 27, 9], square: [8, 51, 84, 30, 6.7] } },
    { text: 'summary', font: 'lora', color: '#4a5a64', align: 'center', lh: 1.3, boxes: { wide: [12, 76, 76, 22, 2.5], phone: [12, 83, 76, 16, 3.5], tall: [12, 83, 76, 15, 3.8], square: [10, 82, 80, 17, 2.8] } },
  ] }),
  hand: (p) => ({ bg: all('#fffdf8'), parts: [
    { photo: 'rect', r: -5, border: 1.2, boxes: { wide: [6, 12, 40, 0.75], phone: [6, 5, 60, 0.75], square: [10, 5, 48, 0.75] } },
    { photo: 'rect', r: 6, border: 1.2, z: 2, px: 70, boxes: { wide: [28, 46, 26, 0.75], phone: [47, 29, 44, 0.75], square: [52, 27, 35, 0.75] } },
    { text: 'title', font: 'caveat', color: p[0], lh: 1, boxes: { wide: [57, 7, 39, 42, 7], phone: [8, 58, 84, 21, 10.4], tall: [8, 57, 84, 22, 11.2], square: [8, 56, 84, 23, 8] } },
    { shape: 'wave', color: p[1], boxes: { wide: [58, 50, 24, 0.25], phone: [8, 80, 34, 0.25], tall: [8, 80, 34, 0.25], square: [8, 80, 26, 0.25] } },
    { text: 'summary', font: 'nunito', color: '#22303a', lh: 1.3, boxes: { wide: [57, 62, 40, 36, 2.6], phone: [8, 87, 84, 12, 3.6], tall: [8, 86, 84, 13, 3.9], square: [8, 86, 84, 13, 2.9] } },
  ] }),
  echo: (p) => ({ bg: { color: p[0], photo: true, dim: 0.2 }, parts: [
    { text: 'word', font: 'archivo', color: WHITE, blend: 'overlay', upper: true, lh: 0.95, ls: -0.02, boxes: { wide: [-1, 20, 102, 45, 34], phone: [-1, 18, 102, 40, 34] } },
    { shape: 'rect', color: INK, boxes: { wide: [5, 70, 62, 0.25], phone: [5, 66, 90, 0.36], square: [5, 68, 90, 0.28] } },
    { text: 'title', font: 'archivo', color: WHITE, lh: 1.08, boxes: { wide: [8, 72, 56, 23, 3.4], phone: [9, 68, 82, 21, 6.8], tall: [9, 68, 82, 19, 7.2], square: [9, 70, 82, 23, 5.4] } },
  ] }),
};

/** A starting idea filled with this story's words and photo. */
export function makeIdea(key: IdeaKey, story: StoryWords, photo: string, palette: Palette = DEFAULT_PALETTE): Design {
  const p = [0, 1, 2, 3].map((i) => palette[i] ?? DEFAULT_PALETTE[i]);
  const idea = IDEA[key](p);
  const layers: Layer[] = idea.parts.map((part, index) => {
    const base = { id: index + 1, r: part.r ?? 0, op: part.op ?? 1, blend: part.blend ?? 'normal' } as const;
    const at: Partial<Record<SizeKey, Place>> = {};
    if ('text' in part) {
      const style = { font: part.font, upper: !!part.upper, ls: part.ls ?? 0, lh: part.lh ?? 1 };
      const words = roleWords(part.text, story);
      const fitted = (size: SizeKey): Place => {
        const [x, y, w, high = 20, most = 5] = boxFor(part.boxes, size);
        const room = high * tallness(size);
        // The single huge word must stay on one line whatever its letters are: a wider allowance per letter.
        const big = part.text === 'word' ? clamp('s', Math.min(most, w / (Math.max(2, words.length) * 0.77))) : fitSize(words, style, w, room, most);
        return { x, y, w, r: base.r, s: big, room: Math.round(room * 100) / 100 };
      };
      for (const size of OTHER_SIZES) at[size] = fitted(size);
      const wide = fitted('wide');
      return { ...base, ...style, type: 'text', text: words, role: part.text, color: part.color, align: part.align ?? 'left', x: wide.x, y: wide.y, w: wide.w, s: wide.s!, room: wide.room, at };
    }
    const sized = (size: SizeKey): Place => {
      const [x, y, w, h = 1] = boxFor(part.boxes, size);
      return { x, y, w, r: base.r, h };
    };
    for (const size of OTHER_SIZES) at[size] = sized(size);
    const wide = sized('wide');
    const spot = { x: wide.x, y: wide.y, w: wide.w, h: wide.h!, at };
    return 'photo' in part
      ? { ...base, ...spot, type: 'photo', key: photo, z: part.z ?? 1, px: part.px ?? 50, py: 50, mask: part.photo, border: part.border ?? 0 }
      : { ...base, ...spot, type: 'shape', shape: part.shape, color: part.color };
  });
  return { v: DESIGN_VERSION, idea: key, bg: { ...idea.bg, key: photo, z: 1, px: 50, py: 50, dimColor: SHADE }, layers };
}

/**
 * A design with the story taken out: every block of words is replaced by its place-holder and no photo is named. The room
 * each block had is kept, so another story's title is made to fit it.
 */
export function toTemplate(design: Design): Design {
  const t = structuredClone(design);
  t.bg.key = '';
  for (const layer of t.layers) {
    if (layer.type === 'photo') layer.key = '';
    if (layer.type !== 'text') continue;
    const room = (width: number, size: number) => Math.min(400, Math.max(1, Math.round(countLines(layer.text, layer, size, width) * size * layer.lh * 100) / 100));
    layer.room ??= room(layer.w, layer.s);
    for (const place of Object.values(layer.at ?? {})) place.room ??= room(place.w, place.s ?? layer.s);
    layer.text = layer.role === 'other' ? YOUR_WORDS : '';
  }
  return t;
}

/** A saved template filled with a story: its title, summary and first photo. */
export function fromTemplate(template: Design, story: StoryWords, photo: string): Design {
  const d = structuredClone(template);
  d.bg.key = photo;
  for (const layer of d.layers) if (layer.type === 'photo') layer.key = photo;
  return withStoryWords(d, story);
}

/** The design with the story's title and summary, as they are now, in the blocks made for them, sized to the room they had. */
export function withStoryWords(design: Design, story: StoryWords): Design {
  const d = structuredClone(design);
  for (const layer of d.layers) {
    if (layer.type !== 'text') continue;
    const text = roleWords(layer.role, story, layer.text);
    if (layer.text === text) continue; // blocks that already say it keep their size
    layer.text = text;
    if (layer.role === 'other') continue;
    const fit = (spot: { w: number; s?: number; room?: number }, most: number) => (spot.room ? fitSize(layer.text, layer as TextLayer, spot.w, spot.room, most) : most);
    for (const place of Object.values(layer.at ?? {})) place.s = fit(place, place.s ?? layer.s);
    layer.s = fit(layer, layer.s);
  }
  return d;
}
