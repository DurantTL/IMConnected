// A design drawn as a picture in the browser (issue #274). The same markup and the same stylesheet as the editor are put in
// an SVG with the fonts and photos inside it, and the browser draws that onto a canvas: so words wrap, turn, blend and are
// cut out exactly as on screen. Nothing is sent anywhere.
import canvasCss from '../../styles/admin-design-canvas.css?raw';
import { FONTS, SIZES, type Design, type Layer, type SizeKey } from '../../lib/design-data';
import { weightOf, placed } from '../../lib/design-layout';
import { renderDesign } from '../../lib/design-render';

const FILES = import.meta.glob('../../assets/design-fonts/*.woff2', { query: '?url', import: 'default', eager: true }) as Record<string, string>;

/** The full size of a picture, in pixels. */
export const PIXELS: Record<SizeKey, number> = { wide: 1920, phone: 1080, cover: 1650, tall: 1080, square: 1080, mail: 1200, link: 1200 };
export const fullSize = (size: SizeKey): { w: number; h: number } => ({ w: PIXELS[size], h: Math.round((PIXELS[size] * SIZES[size].h) / SIZES[size].w) });

export interface Source {
  design: Design;
  story: { title: string; summary: string; key: string };
  /** The address of a draft photo by key. */
  photo: (key: string) => string | null;
}

export class PictureError extends Error {}
const stopped = (signal?: AbortSignal) => { if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError'); };

const dataUrl = (blob: Blob): Promise<string> => new Promise((done, fail) => {
  const reader = new FileReader();
  reader.onload = () => done(String(reader.result));
  reader.onerror = () => fail(reader.error);
  reader.readAsDataURL(blob);
});

const loaded = async (src: string): Promise<HTMLImageElement> => {
  const image = new Image();
  image.src = src;
  await image.decode();
  return image;
};

const held = new Map<string, Promise<string>>();
/** A photo as a data address, no larger than a picture can use. */
function inline(url: string, signal?: AbortSignal): Promise<string> {
  let found = held.get(url);
  if (!found) {
    found = (async () => {
      const answer = await fetch(url, { signal, credentials: 'same-origin' });
      if (!answer.ok || !(answer.headers.get('content-type') ?? '').startsWith('image/')) throw new Error('not a photo');
      const blob = await answer.blob();
      const object = URL.createObjectURL(blob);
      try {
        const image = await loaded(object);
        const scale = 3200 / Math.max(image.naturalWidth, image.naturalHeight);
        if (scale >= 1) return dataUrl(blob);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(image.naturalWidth * scale);
        canvas.height = Math.round(image.naturalHeight * scale);
        canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL(blob.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.92);
      } finally {
        URL.revokeObjectURL(object);
      }
    })();
    held.set(url, found);
    found.catch(() => held.delete(url));
  }
  return found;
}

/** @font-face rules, with the files inside, for the weights this design draws. */
async function fonts(design: Design, size: SizeKey, signal?: AbortSignal): Promise<string> {
  const used = new Set<string>();
  for (const layer of design.layers) {
    if (layer.type === 'text') { const at = placed(layer, size) as typeof layer; used.add(`${at.font}-${weightOf(at.font, at.s)}`); }
    if (layer.type === 'phone') { used.add('fraunces-700'); used.add('sourcesans-400'); }
  }
  let css = '';
  for (const entry of used) {
    const [key, weight] = entry.split('-') as [keyof typeof FONTS, string];
    const url = FILES[`../../assets/design-fonts/${FONTS[key].file}-latin-${weight}-normal.woff2`];
    if (!url) continue;
    let data = held.get(url);
    if (!data) {
      data = fetch(url, { signal }).then((r) => { if (!r.ok) throw new Error('font'); return r.blob(); }).then(dataUrl);
      held.set(url, data);
      data.catch(() => held.delete(url));
    }
    css += `@font-face{font-family:'ds-${key}';font-weight:${weight};font-style:normal;src:url('${await data}') format('woff2')}`;
  }
  return css;
}

export interface DrawOptions {
  signal?: AbortSignal;
  /** Draw only these layers; with `background` false the rest is transparent (the video's parts). */
  only?: Layer[];
  background?: boolean;
}

/** Draws the design `width` pixels wide. */
export async function drawDesign(source: Source, size: SizeKey, width: number, options: DrawOptions = {}): Promise<HTMLCanvasElement> {
  const { signal } = options;
  const height = Math.round((width * SIZES[size].h) / SIZES[size].w);
  const design: Design = options.only ? { ...source.design, layers: options.only, bg: options.background ? source.design.bg : { ...source.design.bg, photo: false } } : source.design;
  const keys = new Set<string>([design.bg.photo ? design.bg.key : '', ...design.layers.map((l) => (l.type === 'photo' ? l.key : l.type === 'phone' ? source.story.key : ''))].filter(Boolean));
  const photos = new Map<string, string>();
  for (const key of keys) {
    const url = source.photo(key);
    if (!url) continue;
    try {
      photos.set(key, await inline(url, signal));
    } catch (error) {
      stopped(signal);
      throw new PictureError('A photo in this design could not be loaded, so no picture was made. Check your connection and try again.');
    }
  }
  let faces: string;
  try {
    faces = await fonts(design, size, signal);
  } catch {
    stopped(signal);
    throw new PictureError('A font could not be loaded, so no picture was made. Check your connection and try again.');
  }
  stopped(signal);
  const html = renderDesign(design, size, { id: 'pic', photo: (key) => photos.get(key) ?? null, story: source.story });
  // Read into a detached document (nothing loads), then written out again as XML, which is what SVG needs.
  const node = new DOMParser().parseFromString(html, 'text/html').body.firstElementChild!;
  if (options.only && !options.background) (node as HTMLElement).style.background = 'transparent';
  const markup = new XMLSerializer().serializeToString(node);
  // What the dashboard's own page would otherwise hand down to the words.
  const page = 'div.ds-page{margin:0;padding:0;font:16px/1.5 system-ui,sans-serif;letter-spacing:normal;text-align:start;text-transform:none;font-kerning:auto}';
  const style = `${faces}${page}${canvasCss}`.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject x="0" y="0" width="${width}" height="${height}">`
    + `<div xmlns="http://www.w3.org/1999/xhtml" class="ds-page" style="width:${width}px;height:${height}px;overflow:hidden"><style>${style}</style>${markup}</div></foreignObject></svg>`;
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const paint = canvas.getContext('2d')!;
  try {
    const image = await loaded(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
    paint.drawImage(image, 0, 0);
    // The first painting can come before the fonts inside are ready.
    await new Promise((done) => setTimeout(done, 150));
    paint.clearRect(0, 0, width, height);
    paint.drawImage(image, 0, 0);
    // A browser that keeps such a picture to itself (it can't be saved) says so here.
    paint.getImageData(0, 0, 1, 1);
  } catch {
    throw new PictureError('This browser could not make the picture. Try an up to date Chrome, Edge or Firefox on a computer.');
  }
  stopped(signal);
  return canvas;
}

export const toBlob = (canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> =>
  new Promise((done, fail) => canvas.toBlob((blob) => (blob ? done(blob) : fail(new PictureError('This browser could not save the picture.'))), type, quality));
