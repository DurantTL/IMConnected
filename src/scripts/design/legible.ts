// Can the words be read? (issue #273) The page under each block of words is painted onto a small canvas (color, photo,
// shade, and the shapes and photos beneath), and the pixels where the lines sit are compared with the words' color.
import { SHAPES, type Design, type SizeKey, type TextLayer, type MaskKey } from '../../lib/design-data';
import { placed, tallness } from '../../lib/design-layout';
import { channels, contrast, toHex } from '../../lib/design-color';

const WIDTH = 240;

function cover(ctx: CanvasRenderingContext2D, image: HTMLImageElement, w: number, h: number, z: number, px: number, py: number) {
  const scale = Math.max(w / image.naturalWidth, h / image.naturalHeight);
  const sw = w / scale, sh = h / scale;
  const sx = (image.naturalWidth - sw) * (px / 100), sy = (image.naturalHeight - sh) * (py / 100);
  ctx.save();
  ctx.translate(w * px / 100, h * py / 100);
  ctx.scale(z, z);
  ctx.translate(-w * px / 100, -h * py / 100);
  ctx.drawImage(image, sx, sy, sw, sh, 0, 0, w, h);
  ctx.restore();
}

/** The first block of words that is hard to read, or null. `board` is the drawn canvas element. */
export function hardToRead(design: Design, size: SizeKey, board: HTMLElement, image: (key: string) => HTMLImageElement | null): TextLayer | null {
  const height = Math.round(WIDTH * tallness(size));
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH; canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const area = board.getBoundingClientRect();
  if (!ctx || !area.width) return null;
  const bg = design.bg;
  ctx.fillStyle = bg.color;
  ctx.fillRect(0, 0, WIDTH, height);
  const back = bg.photo ? image(bg.key) : null;
  if (back) cover(ctx, back, WIDTH, height, bg.z, bg.px, bg.py);
  if (bg.photo) {
    ctx.globalAlpha = bg.dim; ctx.fillStyle = bg.dimColor; ctx.fillRect(0, 0, WIDTH, height); ctx.globalAlpha = 1;
  }
  for (const source of design.layers) {
    const layer = placed(source, size);
    const x = layer.x / 100 * WIDTH, y = layer.y / 100 * height, w = layer.w / 100 * WIDTH;
    if (layer.type === 'text') {
      const words = board.querySelector(`[data-layer="${layer.id}"] .ds-words`);
      if (!words || layer.blend !== 'normal' || !layer.text.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(words);
      let low = 0, all = 0;
      const limit = layer.s >= 2.6 ? 3 : 4.5;
      for (const rect of range.getClientRects()) {
        for (let a = 0.08; a < 1; a += 0.12) {
          for (let b = 0.2; b < 1; b += 0.3) {
            const sx = Math.floor((rect.left + rect.width * a - area.left) / area.width * WIDTH);
            const sy = Math.floor((rect.top + rect.height * b - area.top) / area.height * height);
            if (sx < 0 || sy < 0 || sx >= WIDTH || sy >= height) continue;
            const [r, g, bl] = ctx.getImageData(sx, sy, 1, 1).data;
            const under = toHex([r, g, bl]);
            const shown = toHex(channels(layer.color).map((v, i) => v * layer.op + [r, g, bl][i] * (1 - layer.op)));
            all++;
            if (contrast(shown, under) < limit) low++;
          }
        }
      }
      if (all && low / all > 0.18) return source as TextLayer;
      continue;
    }
    if (layer.type === 'phone') continue;
    const h = w * layer.h;
    ctx.save();
    ctx.globalAlpha = layer.op;
    ctx.translate(x + w / 2, y + h / 2);
    ctx.rotate(layer.r * Math.PI / 180);
    ctx.translate(-w / 2, -h / 2);
    if (layer.type === 'shape') {
      ctx.scale(w / 100, h / 100);
      ctx.fillStyle = layer.color;
      ctx.fill(new Path2D(SHAPES[layer.shape].d), 'evenodd');
    } else {
      const photo = image(layer.key);
      if (layer.mask !== 'rect') {
        const path = new Path2D();
        path.addPath(new Path2D(SHAPES[layer.mask as Exclude<MaskKey, 'rect'>].d), new DOMMatrix([w / 100, 0, 0, h / 100, 0, 0]));
        ctx.clip(path);
      }
      ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip();
      if (photo) cover(ctx, photo, w, h, layer.z, layer.px, layer.py);
    }
    ctx.restore();
  }
  return null;
}
