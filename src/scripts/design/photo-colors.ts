// The colors in a photo (issue #273), for the starting ideas and the color swatches. Read in the browser from the draft's
// own photo; nothing is sent anywhere.
import { DEFAULT_PALETTE } from '../../lib/design-data';
import { channels, toHex } from '../../lib/design-color';

export function readColors(image: HTMLImageElement): string[] | null {
  const canvas = document.createElement('canvas');
  canvas.width = 64; canvas.height = 40;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  try { ctx.drawImage(image, 0, 0, 64, 40); } catch { return null; }
  const data = ctx.getImageData(0, 0, 64, 40).data;
  const buckets = new Map<number, number[]>();
  for (let i = 0; i < data.length; i += 4) {
    const k = ((data[i] >> 5) << 6) | ((data[i + 1] >> 5) << 3) | (data[i + 2] >> 5);
    const b = buckets.get(k) ?? [0, 0, 0, 0];
    b[0] += data[i]; b[1] += data[i + 1]; b[2] += data[i + 2]; b[3]++;
    buckets.set(k, b);
  }
  const found = [...buckets.values()].map((b) => [b[0] / b[3], b[1] / b[3], b[2] / b[3], b[3]])
    .sort((a, b) => weight(b) - weight(a));
  const picked: number[][] = [];
  for (const c of found) {
    if (picked.length < 6 && picked.every((p) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) > 58)) picked.push(c);
  }
  if (!picked.length) return null;
  // The darkest first, then the others as they rank.
  const dark = [...picked].sort((a, b) => a[0] + a[1] + a[2] - b[0] - b[1] - b[2])[0];
  const colors = [dark, ...picked.filter((p) => p !== dark)].map((p) => toHex(p.slice(0, 3)));
  const main = colors[0];
  const accent = colors.find((c) => c !== main && spread(c) > 60) ?? DEFAULT_PALETTE[2];
  return [main, colors[1] ?? accent, colors[2] ?? DEFAULT_PALETTE[1], colors[3] ?? DEFAULT_PALETTE[3], colors[4] ?? DEFAULT_PALETTE[4]];
}
const weight = (c: number[]) => Math.sqrt(c[3]) * (1 + (Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2])) / 70);
const spread = (hex: string) => Math.max(...channels(hex)) - Math.min(...channels(hex));
