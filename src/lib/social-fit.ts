// Fitting words into the pictures of a social post (issue #277). A picture is saved as it is, so a line that wraps by
// surprise can't be put right afterwards: widths are the fonts' own, letter by letter, not an average. Pure.
import type { FontKey } from './design-data.ts';
import { cutWhole } from './social-rules.ts';

/** The smallest words a picture starts with: 34 pixels on a picture 1080 wide, in % of its width. */
export const READABLE = 3.15;

/** Widths of the characters 32 to 126 in 1/100 em, two base-36 digits each, measured in a browser (the heaviest weight). */
const WIDTHS: Partial<Record<FontKey, string>> = {
  outfit: '0j0t1a1v1p1x1y0p0v0v1d1l0t1b0u131v121l1k1p1k1m1h1l1m0t0s1l1l1l1e24211t1x241q1n27210u1i1z1l2e22291r2a1u1n1s1z202t201x1p0z130z1b1f0x1o1o1e1o1j181n1m0r0s1j0r2g1m1m1o1o191a141i1i271i1i1d0z0u0z1l',
  dmserif: '0m0y171k1i2g210n1111181j0u0y0u0z1f0z1i1i1i1i1h1d1f1i0u0u1j1j1j1f2g1t1o1p1t1k1i1u1y0v171u1i281u1v1l1v1r1h1r1t1s2l1q1n1k0z0y0z1j1i141g1n1e1m1f0z1i1m0s0t1n0t2g1m1j1m1l1918111l1h271l1i1b0y0r0y1j',
  worksans: '0t0v191x1t2m1t0p14141n1p0t1h0t1b1t181o1o1t1n1q1p1r1q0v0v1p1p1p1p2m1w1x1x201s1q21230w1q1y1p2j23221v221x1t1u1z1x2s1v1u1s141b141q1i1e1m1r1l1r1m161k1q0u0u1r0x2n1q1o1r1r171i181q1l2i1n1l1g160w161o',
  sourcesans: '0k0y1i1h1h2e1v0u0z0z1a1h0u0y0u0y1h1h1h1h1h1h1h1h1h1h0u0u1h1h1h1b2j1m1p1n1s1j1h1s1w0v1f1q1g251v1x1o1x1q1k1k1v1k2a1l1h1j0z0y0z1h1e1k1h1m1b1m1g0z1i1m0s0s1j0t2e1m1k1m1m1419131l1h261g1h1a0z0r0z1h',
  lora: '0r0q0x2g1n2j1v0j0u0u1i1h0p1c0o1y1s151i1k1j1i1m1b1m1m0p0r1h1h1h1f281v1v1x241r1m2429131a201p2q26251s251x1o1t241z2u1y1v1p131y132b2c1h1h1m1g1o1i111k1r0x0v1o0w2k1s1l1p1m1c1d161q1i2a1j1k1g110q111h',
  caveat: '0p0l0o1k191o1l0c0x0x11190k0x0k0x1919191919181c1919180k0k191919121t1g1h1c1n1i1b1e1m150w1f17211q1f1b1e1j1e1a1d1d201h1f1h0x0x0x191910191911150y0u111c0k0m120i1l1a111212100z0y110y1g0z0z0w0x0x0x19',
};
const LETTERS = Object.fromEntries(Object.entries(WIDTHS).map(([font, all]) => [font, all.match(/../g)!.map((v) => Number.parseInt(v, 36) / 100)])) as Partial<Record<FontKey, number[]>>;

export interface TextStyle { font: FontKey; upper: boolean; ls: number; lh: number }

/** How wide the words are on one line, in em. Accented letters are as wide as their plain ones; unknown ones count wide. */
export function widthOf(text: string, style: TextStyle): number {
  const table = LETTERS[style.font];
  let w = 0;
  for (const ch of (style.upper ? text.toUpperCase() : text).normalize('NFD')) {
    const c = ch.codePointAt(0)!;
    if (c >= 0x300 && c <= 0x36f) continue;
    w += (table?.[c - 32] ?? (c < 0x2000 ? 0.85 : c < 0x2030 ? (c === 0x2014 || c === 0x2026 ? 1.05 : 0.6) : 1.05)) + style.ls;
  }
  return w * 1.03;
}

/** Lines the words take at `size` in a box `width` wide (both in % of the picture's width), breaking where a browser would. */
export function linesOf(text: string, style: TextStyle, size: number, width: number): number {
  let lines = 0;
  for (const paragraph of text.split('\n')) {
    let used = 0;
    lines++;
    for (const word of paragraph.match(/[^\s-]*[\s-]|[^\s-]+$/g) ?? []) {
      const w = widthOf(word.trimEnd(), style) * size;
      if (used && used + w > width) { lines++; used = 0; }
      if (w > width) { const over = Math.ceil(w / width) - 1; lines += over; used = w - over * width; continue; }
      used += widthOf(word, style) * size;
    }
  }
  return lines;
}

const fits = (text: string, style: TextStyle, size: number, width: number, room: number, line: boolean): boolean => {
  if (line) return widthOf(text.replace(/\s+/g, ' '), style) * size <= width && size * style.lh <= room;
  const longest = Math.max(0, ...text.split(/[\s-]+/).map((w) => widthOf(w, style)));
  return longest * size <= width && linesOf(text, style, size, width) * size * style.lh <= room;
};

/** The biggest size up to `most` at which the words fit without a word broken in two. `line`: on one line. */
export function fitWords(text: string, style: TextStyle, width: number, room: number, most: number, line = false): number {
  // Smaller words never need more lines, so the first step that fits is found by halves.
  let low = 0, high = Math.max(0, Math.ceil((most - 1.2) / 0.05));
  while (low < high) {
    const step = (low + high) >> 1;
    if (fits(text, style, most - step * 0.05, width, room, line)) high = step; else low = step + 1;
  }
  return Math.max(1.2, Math.floor((most - low * 0.05) * 100 + 1e-6) / 100);
}

/** The words, or as many of them as fit every box at the readable size: whole sentences if that is most of it, else words and "…". */
export function shortened(full: string, style: TextStyle, boxes: { w: number; room: number }[], line = false): string {
  // Without the space a cut may have left at the end, each step below takes something away, so the loop always ends.
  const text = full.trim();
  const good = (t: string) => boxes.every((b) => fits(t, style, READABLE, b.w, b.room, line));
  if (good(text)) return text;
  const ends = [...text.matchAll(/[.!?]["”’)]?(?=\s)/g)].map((m) => m.index + m[0].length).reverse();
  let words = text;
  while (words && !good(`${words}…`)) words = /\s/.test(words) ? words.replace(/\s*\S+$/, '') : cutWhole(words, words.length - 1);
  const sentence = ends.find((at) => at <= words.length + 1 && at >= words.length * 0.6 && good(text.slice(0, at)));
  return sentence ? text.slice(0, sentence) : `${words.replace(/[\s,;:–—-]+$/, '')}…`;
}
