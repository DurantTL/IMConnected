// A design drawn as a picture in the browser (issue #274). The markup is the editor's own (design-render.ts) with its own
// stylesheet: it is laid out out of sight, read back (where every box, line of words and photo lies) and drawn on a canvas.
// So the renderer stays the one place that says how a design looks, and words break where they break on screen. Nothing is
// drawn through an SVG: Safari paints those before the photos inside are ready. Nothing is sent anywhere.
import canvasCss from '../../styles/design-canvas.css?raw';
import { FONTS, SIZES, type Design, type FontKey, type SizeKey } from '../../lib/design-data';
import { weightOf, placed } from '../../lib/design-layout';
import { renderDesign, type ScreenLook } from '../../lib/design-render';

const FILES = import.meta.glob('../../assets/design-fonts/*.woff2', { query: '?url', import: 'default', eager: true }) as Record<string, string>;

/** The full size of a picture, in pixels. */
export const PIXELS: Record<SizeKey, number> = { wide: 1920, phone: 1080, cover: 1650, tall: 1080, square: 1080, mail: 1200, link: 1200 };
export const fullSize = (size: SizeKey): { w: number; h: number } => ({ w: PIXELS[size], h: Math.round((PIXELS[size] * SIZES[size].h) / SIZES[size].w) });

export interface Source {
  design: Design;
  story: { title: string; summary: string; key: string; look?: ScreenLook };
  /** The address of a draft photo by key. */
  photo: (key: string) => string | null;
}

export class PictureError extends Error {}
const PHOTO_FAILED = 'A photo in this design could not be loaded, so no picture was made. Check your connection and try again.';
const FONT_FAILED = 'A font could not be loaded, so no picture was made. Check your connection and try again.';
const CANVAS_FAILED = 'This browser could not make the picture. Try an up to date Chrome, Edge, Firefox or Safari.';
const stopped = (signal?: AbortSignal) => { if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError'); };

type Ctx = CanvasRenderingContext2D;
function sheet(w: number, h: number): Ctx {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w)); canvas.height = Math.max(1, Math.round(h));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new PictureError(CANVAS_FAILED);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return ctx;
}
/** Gives a canvas's memory back at once, rather than when the browser gets to it. */
const release = (canvas: HTMLCanvasElement) => { canvas.width = 0; canvas.height = 0; };

// ---------- fonts ----------
/** Every font the design draws, ready in the page. The page's own faces are used, so they are the editor's. */
async function loadFonts(source: Source, size: SizeKey, signal?: AbortSignal): Promise<void> {
  const used = new Map<string, { font: FontKey; weight: number; text: string }>();
  const add = (font: FontKey, weight: number, text: string) => {
    const key = `${font}-${weight}`;
    used.set(key, { font, weight, text: (used.get(key)?.text ?? '') + text });
  };
  for (const layer of source.design.layers) {
    if (layer.type === 'text' && layer.text.trim()) { const at = placed(layer, size); add(at.font, weightOf(at.font, at.s), at.upper ? at.text + at.text.toUpperCase() : at.text); }
    if (layer.type === 'phone') { add('fraunces', 700, source.story.title || 'Untitled story'); add('sourcesans', 400, source.story.summary || ' '); }
  }
  for (const { font, weight, text } of used.values()) {
    const name = `${weight} 40px 'ds-${font}'`;
    try {
      const faces = await document.fonts.load(name, text);
      if (faces.length || !/[a-z]/i.test(text)) continue;
    } catch { /* tried once more below: a face that failed once is never asked for again by itself */ }
    stopped(signal);
    try {
      const url = FILES[`../../assets/design-fonts/${FONTS[font].file}-latin-${weight}-normal.woff2`];
      const answer = await fetch(url, { signal });
      if (!answer.ok) throw new Error('font');
      const face = new FontFace(`ds-${font}`, await answer.arrayBuffer(), { weight: String(weight) });
      document.fonts.add(await face.load());
    } catch {
      stopped(signal);
      throw new PictureError(FONT_FAILED);
    }
  }
}

// ---------- photos ----------
const held = new Map<string, Promise<Blob>>();
/** The photo's file, kept (as it came, not decoded) for the next picture. */
function fileOf(url: string, signal?: AbortSignal): Promise<Blob> {
  let found = held.get(url);
  if (!found) {
    found = fetch(url, { signal, credentials: 'same-origin' }).then((answer) => {
      if (!answer.ok || !(answer.headers.get('content-type') ?? '').startsWith('image/')) throw new Error('not a photo');
      return answer.blob();
    });
    held.set(url, found);
    found.catch(() => held.delete(url));
  }
  return found;
}

/** Is there a picture on it? A browser that draws a photo before it has decoded it leaves the canvas empty. */
function drawn(canvas: HTMLCanvasElement, solid: boolean): boolean {
  const small = sheet(8, 8);
  small.drawImage(canvas, 0, 0, 8, 8);
  const alpha = small.getImageData(0, 0, 8, 8).data.filter((_, i) => i % 4 === 3);
  return solid ? alpha.every((a) => a > 250) : alpha.some((a) => a > 0);
}

interface Photo { canvas: HTMLCanvasElement; w: number; h: number }
/** The most pixels one photo is kept at (what a phone can hold several of). */
const MOST = 12_000_000;
/** The photo, decoded and no larger than it will be drawn. `scale` answers how large that is, from its own size. */
async function decode(file: Blob, scale: (w: number, h: number) => number, signal?: AbortSignal): Promise<Photo> {
  const url = URL.createObjectURL(file);
  const image = new Image();
  try {
    image.src = url;
    await image.decode();
    const w = image.naturalWidth, h = image.naturalHeight;
    if (!w || !h) throw new Error('no size');
    const k = Math.min(1, scale(w, h), Math.sqrt(MOST / (w * h)));
    const to = { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
    for (let attempt = 0; ; attempt++) {
      stopped(signal);
      // Halved step by step: one big step leaves jagged edges in some browsers.
      let from: HTMLImageElement | HTMLCanvasElement = image, at = { w, h };
      do {
        const next = { w: Math.max(to.w, Math.ceil(at.w / 2)), h: Math.max(to.h, Math.ceil(at.h / 2)) };
        const step = sheet(next.w, next.h);
        step.drawImage(from, 0, 0, next.w, next.h);
        if (from instanceof HTMLCanvasElement) release(from);
        from = step.canvas; at = next;
      } while (at.w > to.w || at.h > to.h);
      if (drawn(from as HTMLCanvasElement, file.type === 'image/jpeg')) return { canvas: from as HTMLCanvasElement, w, h };
      release(from as HTMLCanvasElement);
      if (attempt === 4) throw new Error('not drawn');
      await new Promise((done) => setTimeout(done, 60 * (attempt + 1)));
      await image.decode();
    }
  } finally {
    URL.revokeObjectURL(url);
    image.removeAttribute('src');
  }
}

// ---------- reading the layout ----------
interface Line { text: string; x: number; y: number; w: number; letters: { text: string; x: number }[] | null }
interface Words { font: string; size: number; color: string; spacing: string; lines: Line[] }
/** One element of the laid-out design, in layout pixels, with what it draws. */
interface Piece {
  layer: number; ground: boolean;
  x: number; y: number; w: number; h: number;
  turn: { matrix: DOMMatrix; x: number; y: number } | null;
  op: number; blend: GlobalCompositeOperation;
  cut: Path2D | null;
  shadow: { color: string; x: number; y: number; blur: number } | null;
  fill: string; radius: number; hide: boolean;
  dash: { width: number; color: string } | null;
  shape: { path: Path2D; color: string } | null;
  photo: { key: string; px: number; py: number } | null;
  words: Words[];
  parts: Piece[];
  /** The content of a phone screen, which a video may move (PaintOptions.roll). */
  rolls: boolean;
}

const EMPTY = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
const px = (value: string): number => Number.parseFloat(value) || 0;
const clear = (color: string): boolean => color === 'transparent' || /^rgba\(.*,\s*0\)$/.test(color);
/** A path drawn in a 100 by 100 box, laid over this box. */
const over = (d: string, r: DOMRect): Path2D => {
  const path = new Path2D();
  path.addPath(new Path2D(d), new DOMMatrix([r.width / 100, 0, 0, r.height / 100, r.x, r.y]));
  return path;
};

/** The lines of a text as the browser broke them, each with where it starts and its baseline. */
function readWords(node: Text, style: CSSStyleDeclaration): Words {
  const parent = node.parentElement!;
  const range = document.createRange();
  // How far below the top of a letter's box the baseline is, asked of the browser itself.
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;left:0;top:0;width:auto;white-space:nowrap;text-align:left';
  const foot = document.createElement('span');
  foot.style.cssText = 'display:inline-block;width:0;height:0';
  probe.append('x', foot);
  parent.append(probe);
  range.selectNodeContents(probe.firstChild!);
  const drop = foot.getBoundingClientRect().bottom - range.getBoundingClientRect().top;
  probe.remove();

  const height = px(style.lineHeight) || px(style.fontSize);
  const spacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing;
  const apart = px(spacing) !== 0 && !('letterSpacing' in CanvasRenderingContext2D.prototype);
  const upper = style.textTransform === 'uppercase';
  const lines: Line[] = [];
  let line: Line | null = null, top = 0, from = 0;
  const text = node.data;
  const close = (end: number) => {
    if (!line) return;
    // The space at the end stays: some letters are drawn differently before one.
    const words = text.slice(from, end);
    line.text = upper ? words.toUpperCase() : words;
    if (words.trim()) lines.push(line);
    line = null;
  };
  for (let i = 0; i < text.length;) {
    const letter = String.fromCodePoint(text.codePointAt(i)!);
    const next = i + letter.length;
    if (letter === '\n') { close(i); i = next; continue; }
    range.setStart(node, i); range.setEnd(node, next);
    const r = range.getClientRects()[0];
    if (r) {
      if (line && Math.abs(r.top - top) > height * 0.3) close(i);
      if (!line) { line = { text: '', x: r.left, y: r.top + drop, w: 0, letters: apart ? [] : null }; top = r.top; from = i; }
      // Right to left, later letters are further left: the line is from its leftmost to its rightmost letter.
      if (letter.trim()) { const right = Math.max(line.x + line.w, r.right); line.x = Math.min(line.x, r.left); line.w = right - line.x; }
      if (line.letters) {
        const shown = upper ? letter.toUpperCase() : letter;
        if (r.width > 0.01 || !line.letters.length) line.letters.push({ text: shown, x: r.left });
        else line.letters[line.letters.length - 1].text += shown;
      }
    }
    i = next;
  }
  close(text.length);
  return { font: `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`, size: px(style.fontSize), color: style.color, spacing, lines };
}

function readPiece(element: Element, root: ShadowRoot, turns: Map<Element, Piece['turn']>): Piece {
  const style = getComputedStyle(element);
  const r = element.getBoundingClientRect();
  const isImage = element instanceof HTMLImageElement;
  const cutBy = /url\(["']?#([\w-]+)["']?\)/.exec(style.clipPath)?.[1];
  const cutPath = cutBy ? root.getElementById(cutBy)?.querySelector('path')?.getAttribute('d') : null;
  const shadow = style.boxShadow && style.boxShadow !== 'none' ? /^((?:rgba?|color|oklab)\([^)]*\))\s+(.*)$/.exec(style.boxShadow) : null;
  const [sx = 0, sy = 0, blur = 0] = shadow ? shadow[2].split(/\s+/).map(px) : [];
  const [atX = 50, atY = 50] = isImage ? style.objectPosition.split(/\s+/).map(px) : [];
  const piece: Piece = {
    layer: Number(element.getAttribute('data-layer') ?? 0), ground: element.classList.contains('ds-bg'),
    x: r.x, y: r.y, w: r.width, h: r.height,
    turn: turns.get(element) ?? null,
    op: Number(style.opacity), blend: style.mixBlendMode === 'normal' ? 'source-over' : (style.mixBlendMode as GlobalCompositeOperation),
    cut: cutPath ? over(cutPath, r) : null,
    shadow: shadow ? { color: shadow[1], x: sx, y: sy, blur } : null,
    fill: clear(style.backgroundColor) ? '' : style.backgroundColor, radius: px(style.borderTopLeftRadius), hide: style.overflowX === 'hidden',
    dash: style.borderTopStyle === 'dashed' ? { width: px(style.borderTopWidth), color: style.borderTopColor } : null,
    shape: null,
    photo: isImage ? { key: element.getAttribute('data-key') ?? '', px: atX, py: atY } : null,
    words: [], parts: [], rolls: element.classList.contains('ds-scroll'),
  };
  if (element instanceof SVGElement) {
    const path = element.querySelector(':scope > path');
    if (path) piece.shape = { path: over(path.getAttribute('d')!, r), color: path.getAttribute('fill')! };
    return piece;
  }
  for (const child of [...element.childNodes]) {
    if (child instanceof Text) { if (child.data.trim()) piece.words.push(readWords(child, style)); }
    else if (child instanceof Element && !child.classList.contains('ds-defs')) piece.parts.push(readPiece(child, root, turns));
  }
  return piece;
}

/** Lays the design out `width` pixels wide, out of sight, and reads it back. */
function readLayout(source: Source, size: SizeKey, width: number): Piece {
  const html = renderDesign(source.design, size, { id: 'pic', story: source.story, photo: (key) => (source.photo(key) ? `${EMPTY}#${key}` : null) });
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:${Math.ceil((width * SIZES[size].h) / SIZES[size].w)}px;overflow:hidden;visibility:hidden;pointer-events:none;z-index:-1`;
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${canvasCss}</style><style>*{transform:none!important}</style>${html}`;
  for (const image of root.querySelectorAll('img')) image.setAttribute('data-key', image.src.split('#')[1] ?? '');
  document.body.append(host);
  try {
    const canvas = root.querySelector('.ds-canvas')!;
    // The turns and zooms are read first and then taken off, so every box is measured lying straight.
    const straight = root.querySelectorAll('style')[1];
    straight.disabled = true;
    const turns = new Map<Element, Piece['turn']>();
    const read = [...canvas.querySelectorAll('*')].map((element) => ({ element, style: getComputedStyle(element) }))
      .filter(({ style }) => style.transform && style.transform !== 'none')
      .map(({ element, style }) => ({ element, matrix: new DOMMatrix(style.transform), origin: style.transformOrigin.split(' ').map(px) }));
    straight.disabled = false;
    for (const { element, matrix, origin } of read) {
      const r = element.getBoundingClientRect();
      turns.set(element, { matrix, x: r.x + origin[0], y: r.y + origin[1] });
    }
    return readPiece(canvas, root, turns);
  } finally {
    host.remove();
  }
}

// ---------- drawing ----------
function box(ctx: Ctx, p: Piece): void {
  ctx.beginPath();
  if (!p.radius) { ctx.rect(p.x, p.y, p.w, p.h); return; }
  const r = Math.min(p.radius, p.w / 2, p.h / 2);
  ctx.moveTo(p.x + r, p.y);
  ctx.arcTo(p.x + p.w, p.y, p.x + p.w, p.y + p.h, r);
  ctx.arcTo(p.x + p.w, p.y + p.h, p.x, p.y + p.h, r);
  ctx.arcTo(p.x, p.y + p.h, p.x, p.y, r);
  ctx.arcTo(p.x, p.y, p.x + p.w, p.y, r);
  ctx.closePath();
}

/** Where a layer can leave marks, in picture pixels: its box, words that reach out of it, and shadows. */
function reach(p: Piece, matrix: DOMMatrix, out: { x: number; y: number }[] = []): { x: number; y: number }[] {
  const m = p.turn ? matrix.translate(p.turn.x, p.turn.y).multiply(p.turn.matrix).translate(-p.turn.x, -p.turn.y) : matrix;
  const more = p.shadow ? p.shadow.blur + Math.abs(p.shadow.y) + Math.abs(p.shadow.x) : 0;
  const add = (x: number, y: number, w: number, h: number) => { for (const [a, b] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]]) out.push(m.transformPoint({ x: a, y: b })); };
  add(p.x - more, p.y - more, p.w + more * 2, p.h + more * 2);
  for (const words of p.words) for (const line of words.lines) add(line.x - words.size * 0.6, line.y - words.size * 1.4, line.w + words.size * 1.2, words.size * 2.1);
  if (!p.hide && !p.cut) for (const part of p.parts) reach(part, m, out);
  return out;
}

export interface PaintOptions {
  /** Only these layers, by number. */
  only?: number[];
  /** The page's color and photo; false leaves the rest see-through. */
  background?: boolean;
  /** The one layer as if it did not blend (the video lays it on itself). */
  plain?: boolean;
  /** How far the content of phone screens has moved up, as a share of its height (social videos, issue #277). */
  roll?: number;
}

/** A design ready to be drawn, as often as needed. */
export interface Painter {
  width: number; height: number;
  paint(options?: PaintOptions): HTMLCanvasElement;
  /** One layer on its own small canvas, with its place in the picture; null when none of it is on the page. */
  part(layer: number): { image: HTMLCanvasElement; x: number; y: number } | null;
  /** Gives back the memory the photos take. */
  done(): void;
}

/** The width the editor shows this size at now, so the picture is that very layout, only larger. */
function shownWidth(size: SizeKey): number {
  const canvas = document.querySelector(`[data-design-editor] .ds-canvas[data-size="${size}"]`);
  const width = canvas?.getBoundingClientRect().width ?? 0;
  return width >= 200 ? width : 1200;
}

export async function prepare(source: Source, size: SizeKey, width: number, signal?: AbortSignal): Promise<Painter> {
  const height = Math.round((width * SIZES[size].h) / SIZES[size].w);
  await loadFonts(source, size, signal);
  stopped(signal);
  const laid = shownWidth(size);
  const k = width / laid;
  const top = readLayout(source, size, laid);

  // One photo at a time: only one is ever in memory at its full size.
  const boxes = new Map<string, { w: number; h: number; z: number }[]>();
  const find = (p: Piece) => {
    if (p.photo?.key) boxes.set(p.photo.key, [...(boxes.get(p.photo.key) ?? []), { w: p.w, h: p.h, z: p.turn?.matrix.a ?? 1 }]);
    p.parts.forEach(find);
  };
  find(top);
  const photos = new Map<string, Photo>();
  const done = () => { for (const photo of photos.values()) release(photo.canvas); photos.clear(); };
  try {
    for (const [key, places] of boxes) {
      photos.set(key, await decode(await fileOf(source.photo(key)!, signal), (w, h) => Math.max(...places.map((b) => Math.max(b.w / w, b.h / h) * b.z * k)), signal));
      stopped(signal);
    }
  } catch {
    done();
    stopped(signal);
    throw new PictureError(PHOTO_FAILED);
  }

  const spare: Ctx[] = [];
  function draw(ctx: Ctx, p: Piece, depth: number, options: PaintOptions): void {
    if (p.ground && options.background === false) return;
    if (p.layer && options.only && !options.only.includes(p.layer)) return;
    const blend = options.plain && p.layer ? 'source-over' : p.blend;
    const alone = !p.parts.length && !p.words.length && !p.shadow && !p.photo && !p.shape;
    if (blend !== 'source-over' || (p.op < 1 && !alone)) {
      // Strength and blending count for the layer as a whole, so it is drawn by itself first.
      const own = (spare[depth] ??= sheet(ctx.canvas.width, ctx.canvas.height));
      if (own.canvas.width !== ctx.canvas.width || own.canvas.height !== ctx.canvas.height) { own.canvas.width = ctx.canvas.width; own.canvas.height = ctx.canvas.height; own.imageSmoothingQuality = 'high'; }
      own.setTransform(1, 0, 0, 1, 0, 0);
      own.clearRect(0, 0, own.canvas.width, own.canvas.height);
      own.setTransform(ctx.getTransform());
      draw(own, { ...p, op: 1, blend: 'source-over' }, depth + 1, options);
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = p.op;
      ctx.globalCompositeOperation = blend;
      ctx.drawImage(own.canvas, 0, 0);
      ctx.restore();
      return;
    }
    ctx.save();
    if (p.turn) {
      ctx.translate(p.turn.x, p.turn.y);
      ctx.transform(p.turn.matrix.a, p.turn.matrix.b, p.turn.matrix.c, p.turn.matrix.d, p.turn.matrix.e, p.turn.matrix.f);
      ctx.translate(-p.turn.x, -p.turn.y);
    }
    if (p.cut) ctx.clip(p.cut);
    // Inside the phone screen's own clip, so the glass stays still and what is on it moves.
    if (p.rolls && options.roll) ctx.translate(0, -options.roll * p.h);
    if (p.op < 1) ctx.globalAlpha = p.op;
    if (p.fill && !(p === top && options.background === false)) {
      ctx.save();
      if (p.shadow) {
        // A canvas measures shadows in its own pixels, whatever is turned or enlarged.
        const m = ctx.getTransform();
        ctx.shadowColor = p.shadow.color;
        ctx.shadowBlur = p.shadow.blur * Math.hypot(m.a, m.b);
        ctx.shadowOffsetX = m.a * p.shadow.x + m.c * p.shadow.y;
        ctx.shadowOffsetY = m.b * p.shadow.x + m.d * p.shadow.y;
      }
      ctx.fillStyle = p.fill;
      box(ctx, p);
      ctx.fill();
      ctx.restore();
    }
    if (p.dash) {
      ctx.strokeStyle = p.dash.color;
      ctx.lineWidth = p.dash.width;
      ctx.setLineDash([p.dash.width * 3, p.dash.width * 3]);
      ctx.strokeRect(p.x + p.dash.width / 2, p.y + p.dash.width / 2, p.w - p.dash.width, p.h - p.dash.width);
    }
    if (p.hide || p.photo) { box(ctx, p); ctx.clip(); }
    if (p.shape) { ctx.fillStyle = p.shape.color; ctx.fill(p.shape.path, 'evenodd'); }
    const photo = p.photo && photos.get(p.photo.key);
    if (p.photo && photo) {
      const scale = Math.max(p.w / photo.w, p.h / photo.h);
      const w = photo.w * scale, h = photo.h * scale;
      ctx.drawImage(photo.canvas, p.x + ((p.w - w) * p.photo.px) / 100, p.y + ((p.h - h) * p.photo.py) / 100, w, h);
    }
    for (const words of p.words) {
      ctx.font = words.font;
      ctx.fillStyle = words.color;
      ctx.textBaseline = 'alphabetic';
      ctx.textAlign = 'left';
      ctx.direction = 'ltr';
      // The page looks across spaces when it fits letters together; a canvas does only when asked.
      if ('fontKerning' in ctx) ctx.fontKerning = 'normal';
      if ('textRendering' in ctx) ctx.textRendering = 'optimizeLegibility';
      if ('letterSpacing' in ctx) ctx.letterSpacing = words.spacing;
      for (const line of words.lines) {
        if (line.letters) for (const letter of line.letters) ctx.fillText(letter.text, letter.x, line.y);
        else {
          // Some browsers space letters a hair differently on a canvas: the line is made exactly as long as on the page.
          const wide = ctx.measureText(line.text.trimEnd()).width;
          const fit = wide > 0 ? line.w / wide : 1;
          ctx.save();
          ctx.translate(line.x, line.y);
          if (fit > 0.9 && fit < 1.1) ctx.scale(fit, 1);
          ctx.fillText(line.text, 0, 0);
          ctx.restore();
        }
      }
    }
    for (const part of p.parts) draw(ctx, part, depth, options);
    ctx.restore();
  }

  const paint = (w: number, h: number, x: number, y: number, options: PaintOptions): HTMLCanvasElement => {
    try {
      const ctx = sheet(w, h);
      ctx.setTransform(k, 0, 0, k, -x, -y);
      draw(ctx, top, 0, options);
      return ctx.canvas;
    } catch (error) {
      throw error instanceof PictureError ? error : new PictureError(CANVAS_FAILED);
    }
  };
  return {
    width, height,
    paint: (options = {}) => paint(width, height, 0, 0, options),
    part(layer) {
      const piece = top.parts.find((p) => p.layer === layer);
      if (!piece) return null;
      const points = reach(piece, new DOMMatrix([k, 0, 0, k, 0, 0]));
      const x = Math.max(0, Math.floor(Math.min(...points.map((p) => p.x))) - 2), y = Math.max(0, Math.floor(Math.min(...points.map((p) => p.y))) - 2);
      const w = Math.min(width, Math.ceil(Math.max(...points.map((p) => p.x))) + 2) - x, h = Math.min(height, Math.ceil(Math.max(...points.map((p) => p.y))) + 2) - y;
      return w > 0 && h > 0 ? { image: paint(w, h, x, y, { only: [layer], background: false, plain: true }), x, y } : null;
    },
    done() { done(); for (const ctx of spare) if (ctx) release(ctx.canvas); spare.length = 0; },
  };
}

/** Draws the design `width` pixels wide. */
export async function drawDesign(source: Source, size: SizeKey, width: number, options: { signal?: AbortSignal } = {}): Promise<HTMLCanvasElement> {
  const painter = await prepare(source, size, width, options.signal);
  try {
    return painter.paint();
  } finally {
    painter.done();
  }
}

export const toBlob = (canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> =>
  new Promise((done, fail) => canvas.toBlob((blob) => (blob ? done(blob) : fail(new PictureError('This browser could not save the picture.'))), type, quality));
