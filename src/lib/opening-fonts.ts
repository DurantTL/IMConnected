// The design fonts' addresses, so a story page loads only the ones its opening uses (issue #274). The same files as
// admin-design-fonts.css; server only (Vite turns each import into the built file's address).
import { FONTS, type FontKey } from './design-data';

const FILES = import.meta.glob('../assets/design-fonts/*.woff2', { query: '?url', import: 'default', eager: true }) as Record<string, string>;

export function fontFaces(used: Map<FontKey, Set<number>>): string {
  let out = '';
  for (const [key, weights] of used) for (const weight of weights) {
    const url = FILES[`../assets/design-fonts/${FONTS[key].file}-latin-${weight}-normal.woff2`];
    if (url) out += `@font-face{font-family:'ds-${key}';font-style:normal;font-weight:${weight};font-display:swap;src:url('${url}') format('woff2')}`;
  }
  return out;
}
