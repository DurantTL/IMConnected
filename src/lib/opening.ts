// A design as a story's opening (issue #274): the published snapshot, what it needs to be shown, and its public markup.
// Pure (also read by the tests). The snapshot is taken at publish, so later edits in Studio don't change a live page.
//
// One set of elements serves both sizes: the Website places on wide screens and the Phone places on narrow ones are CSS
// rules, so every word is in the page once. Words that only repeat (the story's title said in the header, a second layer
// with the same words, the little phone screen) are drawn by CSS from an attribute and hidden from screen readers.
import { DEVICES, INK, SHAPES, WHITE, SIZES, readDesign, type Design, type FontKey, type Layer, type PhotoLayer, type TextLayer } from './design-data.ts';
import { countLines, fitSize, placed, tallness, weightOf } from './design-layout.ts';
import { layerStyle, shapeSvg, textStyle } from './design-render.ts';

export interface Opening {
  /** The design it was taken from. */
  id: number;
  design: Design;
  /** The story's photo address for each media_key the design names. */
  photos: Record<string, string>;
  /** The first photo's key when it was published (the phone screen shows it). */
  lead: string;
  /** The story's title and summary when it was published; null in a snapshot that does not say. */
  title: string | null;
  dek: string | null;
  newer: boolean;
}

export const openingJson = (o: { id: number; design: Design; photos: Record<string, string>; lead: string; title: string; dek: string }): string =>
  JSON.stringify({ v: 1, id: o.id, design: o.design, photos: o.photos, lead: o.lead, title: o.title, dek: o.dek });

/** Lenient: anything unreadable is no opening. */
export function readOpening(json: unknown): Opening | null {
  if (typeof json !== 'string' || !json) return null;
  try {
    const v = JSON.parse(json) as { v?: unknown; id?: unknown; design?: unknown; photos?: unknown; lead?: unknown; title?: unknown; dek?: unknown };
    if (!v || typeof v !== 'object' || !Number.isInteger(v.id) || !v.design || !v.photos || typeof v.photos !== 'object') return null;
    const read = readDesign(JSON.stringify(v.design));
    const photos = Object.fromEntries(Object.entries(v.photos as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string' && !!e[1]));
    return { id: v.id as number, design: read.design, photos, lead: typeof v.lead === 'string' ? v.lead : '', title: typeof v.title === 'string' ? v.title : null, dek: typeof v.dek === 'string' ? v.dek : null, newer: v.v !== 1 || read.newer };
  } catch {
    return null;
  }
}

/** The keys a design draws as photos; '' is a box with no photo. */
export const photoBoxes = (design: Design): string[] => [...(design.bg.photo ? [design.bg.key] : []), ...design.layers.flatMap((l) => (l.type === 'photo' ? [l.key] : []))];

/** The story photos the opening shows, or null when it can't be shown (the page then has the ordinary opening). */
export function openingPhotos(opening: Opening, storyPhotos: readonly string[]): string[] | null {
  if (opening.newer) return null;
  const boxes = photoBoxes(opening.design);
  const phone = opening.design.layers.some((l) => l.type === 'phone') && opening.lead ? [opening.lead] : [];
  const has = (key: string) => !!key && storyPhotos.includes(opening.photos[key] ?? '');
  // A background with no photo chosen is just the page's color.
  if (![...boxes.filter((k, i) => !(i === 0 && opening.design.bg.photo && !k)), ...phone].every(has)) return null;
  return [...new Set(boxes.filter(Boolean).map((k) => opening.photos[k]))];
}

/** The words without what typing them in another program changes: spaces, curly or straight quotes, kinds of dash, one-letter dots. */
const plain = (s: string): string => s.normalize('NFC').replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'").replace(/[\u201c\u201d\u201e\u201f\u2033]/g, '"')
  .replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\u2026/g, '...').replace(/\u00ad/g, '').replace(/\s+/g, ' ').trim();
export const sameWords = (a: string, b: string): boolean => plain(a) === plain(b);
/** A block of words in a design holds this many letters at most, so a longer summary is cut there. */
const MOST_WORDS = 500;
const isWords = (text: string, story: string): boolean => sameWords(text, story) || sameWords(text, story.slice(0, MOST_WORDS));

/**
 * Words in the design that are no longer the story's: a block made for the title or the summary that says something else,
 * or any block that said the title, the summary or a word of the title when it was published (`was`) and does not now.
 * Old words must not stay on a page after a correction, so a design with any of these does not open the story.
 */
export function oldWords(design: Design, story: { title: string; dek: string }, was: { title: string | null; dek: string | null } = { title: null, dek: null }): ('title' | 'summary')[] {
  const found = new Set<'title' | 'summary'>();
  const has = (title: string, word: string) => plain(title).toLocaleLowerCase().match(/[\p{L}\p{N}’']+/gu)?.some((w) => w.startsWith(word)) ?? false;
  for (const layer of design.layers) {
    if (layer.type !== 'text' || !layer.text.trim()) continue;
    if (layer.role === 'title' ? !isWords(layer.text, story.title || 'Untitled story') : was.title !== null && isWords(layer.text, was.title) && !isWords(layer.text, story.title)) found.add('title');
    if (layer.role === 'summary' ? !isWords(layer.text, story.dek) : was.dek && isWords(layer.text, was.dek) && !isWords(layer.text, story.dek)) found.add('summary');
    const word = plain(layer.text).toLocaleLowerCase();
    if (layer.role === 'word' && was.title !== null && has(was.title, word) && !has(story.title, word)) found.add('title');
  }
  return [...found];
}

/** A heading must be seen: it is the page's title only when its layer is solid and on the page in both sizes. */
const plainlyThere = (layer: TextLayer): boolean => layer.op >= 0.6 && (['wide', 'phone'] as const).every((size) => {
  const p = placed(layer, size);
  return p.x > -5 && p.x + p.w / 2 < 100 && p.y > -2 && p.y < 90 && p.s >= 2;
});

export interface Said { title: number | null; dek: number | null; quiet: Set<number> }

/** Which layer is the page's h1 or summary, and which layers only repeat words that are already there. */
export function said(design: Design, title: string, dek: string): Said {
  const out: Said = { title: null, dek: null, quiet: new Set() };
  const heard: string[] = [];
  const words = (s: string) => s.replace(/\s+/g, ' ').trim().toLocaleLowerCase();
  const texts = design.layers.filter((l): l is TextLayer => l.type === 'text' && !!l.text.trim());
  const heading = texts.find((l) => sameWords(l.text, title) && plainlyThere(l));
  const summary = dek ? texts.find((l) => l !== heading && sameWords(l.text, dek) && plainlyThere(l)) : undefined;
  out.title = heading?.id ?? null;
  out.dek = summary?.id ?? null;
  for (const layer of texts) {
    if (layer === heading || layer === summary) continue;
    const mine = words(layer.text);
    // The title is in the page either way (as the header's h1 or the layer above), and so is the summary.
    if (mine === words(title) || mine === words(dek) || heard.includes(mine) || (layer.role === 'word' && words(title).split(' ').includes(mine))) out.quiet.add(layer.id);
    heard.push(mine);
  }
  return out;
}

export interface OpeningStory {
  title: string;
  dek: string;
  /** Alt text by photo address. */
  alts: Record<string, string>;
}

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** An attribute that keeps the line breaks. */
const attr = (s: string): string => esc(s).replace(/\n/g, '&#10;');
const n = (v: number): string => String(Math.round((Number.isFinite(v) ? v : 0) * 100) / 100);
const zoomed = (px: number, py: number, z: number): string => `object-position:${n(px)}% ${n(py)}%;transform:scale(${n(z)});transform-origin:${n(px)}% ${n(py)}%`;

/** No words of an opening are smaller than this, in rem: they follow the reader's own text size. */
const SMALLEST = { heading: 1.25, words: 0.9375 } as const;

/** The largest a block's words can be, in cqw, and still fit the room they were given. */
function roomiest(layer: TextLayer, size: 'wide' | 'phone'): number {
  const room = layer.room ?? countLines(layer.text, layer, layer.s, layer.w) * layer.s * layer.lh;
  return Math.max(layer.s, Math.min(fitSize(layer.text, layer, layer.w, Math.min(room, (100 - layer.y) * tallness(size)), 100), 100));
}

/** The rules that differ between sizes, for one layer. `at` is the layer's own selector. */
function layerRules(source: Layer, size: 'wide' | 'phone', at: string, heading: boolean): string {
  const layer = placed(source, size);
  let out = `${at}{${layerStyle(layer)}}`;
  if (layer.type === 'text') out += `${at}>.ds-words{${textStyle(layer)};font-size:max(${n(layer.s)}cqw,${SMALLEST[heading ? 'heading' : 'words']}rem)}`;
  else if (layer.type === 'shape') out += `${at}>.ds-shape{aspect-ratio:1/${n(layer.h)}}`;
  else if (layer.type === 'photo') out += `${at} .ds-frame{aspect-ratio:1/${n(layer.h)}}`;
  else {
    const w = layer.w;
    out += `${at} .ds-device{border-radius:${n(w * 0.13)}cqw;padding:${n(w * 0.035)}cqw}${at} .ds-screen{border-radius:${n(w * 0.1)}cqw}`
      + `${at} .ds-pad{padding:${n(w * 0.06)}cqw}${at} .ds-ptitle{font-size:${n(w * 0.085)}cqw}${at} .ds-pdek{font-size:${n(w * 0.05)}cqw;margin-top:${n(w * 0.04)}cqw}`;
  }
  return out;
}

/** The fonts the page needs, as font keys with the weights used. */
export function openingFonts(design: Design): Map<FontKey, Set<number>> {
  const out = new Map<FontKey, Set<number>>();
  const add = (font: FontKey, weight: number) => out.set(font, (out.get(font) ?? new Set()).add(weight));
  for (const layer of design.layers) {
    if (layer.type === 'text' && layer.text.trim()) for (const size of ['wide', 'phone'] as const) add(layer.font, weightOf(layer.font, placed(layer, size).s));
    if (layer.type === 'phone') { add('fraunces', 700); add('sourcesans', 400); }
  }
  return out;
}

/** The narrowest a box may be and still have the Website layout. */
export const PHONE_BELOW = 620;

/** The markup and the CSS of an opening. `shown` is openingPhotos()'s answer. */
export function renderOpening(opening: Opening, story: OpeningStory): { html: string; css: string; says: Said } {
  const design = opening.design;
  const says = said(design, story.title, story.dek);
  const spoken = new Set<string>();
  const alt = (url: string) => { if (spoken.has(url)) return ''; spoken.add(url); return story.alts[url] ?? ''; };
  const link = (url: string, style: string) => {
    const text = alt(url);
    // Every photo can be enlarged, as on any story; a repeat of one is only decoration.
    const img = `<img src="${esc(url)}" alt="${esc(text)}" draggable="false" style="${style}">`;
    return `<a href="${esc(url)}" data-photo${text.trim() ? '' : ' aria-label="Enlarge story photo"'}>${img}</a>`;
  };

  const bg = design.bg;
  const behind = bg.photo && bg.key ? `<div class="ds-bg">${link(opening.photos[bg.key], zoomed(bg.px, bg.py, bg.z))}<div class="ds-dim" style="background:${bg.dimColor};opacity:${n(bg.dim)}"></div></div>` : '';

  const body = (layer: Layer): string => {
    if (layer.type === 'text') {
      if (says.quiet.has(layer.id)) return `<div class="ds-words ds-drawn" aria-hidden="true" data-words="${attr(layer.text)}"></div>`;
      const tag = says.title === layer.id ? 'h1' : says.dek === layer.id ? 'p' : 'div';
      return `<${tag} class="ds-words"${says.dek === layer.id ? ' data-says="dek"' : ''}>${esc(layer.text)}</${tag}>`;
    }
    if (layer.type === 'shape') return `<div class="ds-shape">${shapeSvg(SHAPES[layer.shape].d, layer.color)}</div>`;
    if (layer.type === 'photo') return photo(layer);
    const src = opening.photos[opening.lead];
    return `<div class="ds-device" aria-hidden="true" style="aspect-ratio:1/${n(DEVICES[layer.device].ratio)};background:${layer.color}"><div class="ds-screen" style="background:${WHITE};color:${INK}"><div class="ds-scroll" style="transform:translateY(-${n(layer.scroll * 0.6)}%)">`
      + `${src ? `<img src="${esc(src)}" alt="" style="width:100%;aspect-ratio:4/3;object-fit:cover">` : ''}<div class="ds-pad">`
      + `<div class="ds-ptitle ds-drawn" data-words="${attr(story.title)}"></div><div class="ds-pdek ds-drawn" data-words="${attr(story.dek)}"></div>`
      + `${'<i class="ds-line"></i>'.repeat(9)}</div></div></div></div>`;
  };
  const photo = (layer: PhotoLayer): string => {
    const id = `opening-m${layer.id}`;
    const cut = layer.mask === 'rect' ? '' : `clip-path:url(#${id});`;
    const frame = layer.border ? `padding:${n(layer.border)}cqw;background:${WHITE};${layer.mask === 'rect' ? 'box-shadow:0 .5cqw 1.6cqw rgb(0 0 0 / .28);' : ''}` : '';
    const clip = layer.mask === 'rect' ? '' : `<svg width="0" height="0" aria-hidden="true" focusable="false" class="ds-defs"><clipPath id="${id}" clipPathUnits="objectBoundingBox"><path transform="scale(.01)" d="${SHAPES[layer.mask as Exclude<typeof layer.mask, 'rect'>].d}"/></clipPath></svg>`;
    return `${clip}<div class="ds-frame" style="${frame}${cut}"><div class="ds-crop">${link(opening.photos[layer.key], zoomed(layer.px, layer.py, layer.z))}</div></div>`;
  };

  const layers = design.layers.map((l) => `<div class="ds-layer" data-layer="${l.id}">${body(l)}</div>`).join('');

  // The same opening as ordinary text and photos: for paper, and for a screen where words of a readable size don't fit the
  // design (a narrow one, or large text). Not shown and not read out otherwise. A block that doesn't fit moves under the
  // design by itself; without its title the design says too little, so then all of it steps aside.
  const whole = says.title;
  const texts = design.layers.filter((l): l is TextLayer => l.type === 'text' && !!l.text.trim());
  const plainPhotos = [...new Set(photoBoxes(design).filter(Boolean).map((k) => opening.photos[k]))];
  const ordinary = `<div class="opening-ordinary">`
    + (whole === null ? '' : `<p class="opening-title on-whole on-paper" role="heading" aria-level="1">${esc(story.title)}</p>`)
    + texts.filter((l) => l.id !== whole && !says.quiet.has(l.id)).map((l) => `<p class="${says.dek === l.id ? 'opening-dek on-whole on-paper' : 'opening-words on-whole'}" data-for="${l.id}">${esc(says.dek === l.id ? story.dek : l.text)}</p>`).join('')
    + plainPhotos.map((url) => `<img class="on-whole on-paper" src="${esc(url)}" alt="${esc(story.alts[url] ?? '')}">`).join('')
    + '</div>';
  const steps = (size: 'wide' | 'phone'): string => texts.map((source) => {
    const layer = placed(source, size);
    const heading = says.title === layer.id;
    const below = n((SMALLEST[heading ? 'heading' : 'words'] * 100) / roomiest(layer, size));
    const range = size === 'phone' ? `(max-width:${PHONE_BELOW}px)` : `(min-width:${PHONE_BELOW}.02px)`;
    return `@container opening ${range} and (max-width:${below}rem){${heading
      ? '#opening-canvas{display:none}.opening-ordinary>.on-whole{display:block}'
      : `#opening-canvas [data-layer="${layer.id}"]{display:none}.opening-ordinary>[data-for="${layer.id}"]{display:block}`}}`;
  }).join('');
  const rules = (size: 'wide' | 'phone') => `#opening-canvas{aspect-ratio:${SIZES[size].w}/${SIZES[size].h}}`
    + design.layers.map((l) => layerRules(l, size, `#opening-canvas [data-layer="${l.id}"]`, says.title === l.id)).join('');
  return {
    html: `<div class="opening-design"><div class="ds-canvas" id="opening-canvas" style="background:${bg.color}">${behind}${layers}</div>${ordinary}</div>`,
    css: `${rules('wide')}@container opening (max-width:${PHONE_BELOW}px){${rules('phone')}}${steps('wide')}${steps('phone')}`,
    says,
  };
}
