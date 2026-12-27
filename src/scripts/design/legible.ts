// Can the words be read? (issue #273) The page under each block of words is painted onto a small canvas the way the
// renderer draws it (color, photo, shade, shapes, photos, their blends), and the pixels where the lines sit are compared
// before and after the words' color is laid on. What can't be painted here (a phone screen, a photo still loading, other
// words) is marked on a second canvas, and words that lie there are "unsure", never "ok".
import { DEVICES, SHAPES, WHITE, type BlendKey, type Design, type SizeKey, type TextLayer, type MaskKey } from '../../lib/design-data';
import { placed, tallness } from '../../lib/design-layout';
import { contrast, toHex } from '../../lib/design-color';

const WIDTH = 240;
/** The box the renderer draws where a photo is missing (admin-design-canvas.css). */
const NO_PHOTO = '#dfe5e8';
type Ctx = CanvasRenderingContext2D;
export type Picture = HTMLImageElement | 'loading' | null;
export interface WordsRead { layer: TextLayer; state: 'ok' | 'hard' | 'unsure' }

function cover(ctx: Ctx, image: HTMLImageElement, w: number, h: number, z: number, px: number, py: number) {
  const scale = Math.max(w / image.naturalWidth, h / image.naturalHeight);
  const sw = w / scale, sh = h / scale;
  const sx = (image.naturalWidth - sw) * (px / 100), sy = (image.naturalHeight - sh) * (py / 100);
  ctx.save();
  ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip();
  ctx.translate(w * px / 100, h * py / 100);
  ctx.scale(z, z);
  ctx.translate(-w * px / 100, -h * py / 100);
  ctx.drawImage(image, sx, sy, sw, sh, 0, 0, w, h);
  ctx.restore();
}

const paper = (height: number): Ctx | null => {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH; canvas.height = height;
  return canvas.getContext('2d', { willReadFrequently: true });
};
const blendOf = (blend: BlendKey): GlobalCompositeOperation => (blend === 'normal' ? 'source-over' : blend);

/** Every block of words that has any on the page, in order. `board` is the drawn canvas element. */
export function readWords(design: Design, size: SizeKey, board: HTMLElement, image: (key: string) => Picture): WordsRead[] {
  const height = Math.round(WIDTH * tallness(size));
  const ctx = paper(height), doubt = paper(height), over = paper(height);
  const area = board.getBoundingClientRect();
  if (!ctx || !doubt || !over || !area.width) return [];
  const bg = design.bg;
  ctx.fillStyle = bg.color;
  ctx.fillRect(0, 0, WIDTH, height);
  // The renderer draws photo and shade only when a photo is named.
  if (bg.photo && bg.key) {
    const back = image(bg.key);
    if (back === 'loading') doubt.fillRect(0, 0, WIDTH, height);
    else if (back) cover(ctx, back, WIDTH, height, bg.z, bg.px, bg.py);
    else { ctx.fillStyle = NO_PHOTO; ctx.fillRect(0, 0, WIDTH, height); }
    ctx.globalAlpha = bg.dim; ctx.fillStyle = bg.dimColor; ctx.fillRect(0, 0, WIDTH, height); ctx.globalAlpha = 1;
  }
  const out: WordsRead[] = [];
  for (const source of design.layers) {
    const layer = placed(source, size);
    if (layer.type === 'text') {
      const words = board.querySelector(`[data-layer="${layer.id}"] .ds-words`);
      if (!words || !layer.text.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(words);
      const lines = [...range.getClientRects()].map((r) => ({ x: (r.left - area.left) / area.width * WIDTH, y: (r.top - area.top) / area.height * height, w: r.width / area.width * WIDTH, h: r.height / area.height * height }));
      // The words' color laid on as the browser lays it, blend and strength included; all lines at once, so none counts twice.
      over.globalCompositeOperation = 'copy'; over.globalAlpha = 1;
      over.drawImage(ctx.canvas, 0, 0);
      over.globalCompositeOperation = blendOf(layer.blend); over.globalAlpha = layer.op; over.fillStyle = layer.color;
      over.beginPath();
      for (const r of lines) over.rect(r.x, r.y, r.w, r.h);
      over.fill();
      const [under, shown, doubts] = [ctx, over, doubt].map((c) => c.getImageData(0, 0, WIDTH, height).data);
      const limit = layer.s >= 2.6 ? 3 : 4.5;
      let low = 0, unsure = 0, all = 0;
      for (const r of lines) for (let a = 0.08; a < 1; a += 0.12) for (let b = 0.2; b < 1; b += 0.3) {
        const x = Math.floor(r.x + r.w * a), y = Math.floor(r.y + r.h * b);
        if (x < 0 || y < 0 || x >= WIDTH || y >= height) continue;
        const i = (y * WIDTH + x) * 4;
        all++;
        if (doubts[i + 3] > 60) unsure++;
        else if (contrast(toHex([shown[i], shown[i + 1], shown[i + 2]]), toHex([under[i], under[i + 1], under[i + 2]])) < limit) low++;
      }
      if (!all) continue;
      const hard = low / all > 0.18;
      // One huge word mixed into the photo is a texture; the title says it again. It is left to the person's eye.
      const texture = layer.role === 'word' && layer.blend !== 'normal';
      out.push({ layer: source as TextLayer, state: hard && !texture ? 'hard' : hard || unsure / all > 0.18 ? 'unsure' : 'ok' });
      // Words laid over these can't be judged by one color.
      doubt.globalCompositeOperation = 'source-over'; doubt.globalAlpha = 1;
      for (const r of lines) doubt.fillRect(r.x, r.y + r.h * 0.22, r.w, r.h * 0.56);
      continue;
    }
    const x = layer.x / 100 * WIDTH, y = layer.y / 100 * height, w = layer.w / 100 * WIDTH;
    const h = w * (layer.type === 'phone' ? DEVICES[layer.device].ratio : layer.h);
    for (const c of [ctx, doubt]) {
      c.save();
      c.translate(x + w / 2, y + h / 2);
      c.rotate(layer.r * Math.PI / 180);
      c.translate(-w / 2, -h / 2);
      c.globalAlpha = layer.op;
    }
    ctx.globalCompositeOperation = blendOf(layer.blend);
    /** Paints one area; `known` clears what was in doubt there, as far as the area covers it. */
    const paint = (path: Path2D, color: string, known = true) => {
      ctx.fillStyle = color;
      ctx.fill(path, 'evenodd');
      if (known && layer.blend !== 'normal') return;
      doubt.globalCompositeOperation = known ? 'destination-out' : 'source-over';
      doubt.fill(path, 'evenodd');
    };
    const box = (inset: number, round = 0) => { const p = new Path2D(); p.roundRect(inset, inset, Math.max(0, w - 2 * inset), Math.max(0, h - 2 * inset), round); return p; };
    if (layer.type === 'shape') {
      const path = new Path2D();
      path.addPath(new Path2D(SHAPES[layer.shape].d), new DOMMatrix([w / 100, 0, 0, h / 100, 0, 0]));
      paint(path, layer.color);
    } else if (layer.type === 'phone') {
      paint(box(0, w * 0.13), layer.color);
      paint(box(w * 0.035, w * 0.1), WHITE, false);
    } else {
      if (layer.mask !== 'rect') {
        const path = new Path2D();
        path.addPath(new Path2D(SHAPES[layer.mask as Exclude<MaskKey, 'rect'>].d), new DOMMatrix([w / 100, 0, 0, h / 100, 0, 0]));
        ctx.clip(path); doubt.clip(path);
      }
      const edge = layer.border / 100 * WIDTH;
      const photo = layer.key ? image(layer.key) : null;
      if (edge) { const ring = box(0); ring.addPath(box(edge)); paint(ring, WHITE); }
      if (photo === 'loading') paint(box(edge), NO_PHOTO, false);
      else if (photo) {
        ctx.save();
        ctx.translate(edge, edge);
        cover(ctx, photo, Math.max(1, w - 2 * edge), Math.max(1, h - 2 * edge), layer.z, layer.px, layer.py);
        ctx.restore();
        if (layer.blend === 'normal') { doubt.globalCompositeOperation = 'destination-out'; doubt.fill(box(edge)); }
      } else paint(box(edge), NO_PHOTO);
    }
    ctx.restore(); doubt.restore();
  }
  return out;
}
