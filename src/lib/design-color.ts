// Contrast, for the words on a design (issue #273). Pure.
import { INK, WHITE } from './design-data.ts';

export const channels = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export const toHex = (q: readonly number[]): string => '#' + q.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');
const light = (hex: string): number => {
  const [r, g, b] = channels(hex).map((v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: string, b: string): number => {
  const [x, y] = [light(a), light(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
/** Dark or white words, whichever reads better on this color. */
export const textOn = (hex: string): string => (contrast(hex, INK) > contrast(hex, WHITE) ? INK : WHITE);
