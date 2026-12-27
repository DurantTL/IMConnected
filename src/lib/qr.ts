// A small QR code maker (issue #280), so no code is ever made by an outside service. Byte mode, error correction level M,
// the smallest version that fits, and the mask with the lowest penalty of the eight (ISO/IEC 18004). Pure and
// import-free, so a test can load it. scripts/test-campaign-links.mjs reads what it makes with a decoder of its own.

export interface Qr {
  version: number;
  mask: number;
  size: number;
  /** modules[row][column]: true is dark. The quiet zone is not included. */
  modules: boolean[][];
}

/** Error correction codewords per block, and blocks, of level M for versions 1 to 40. */
const ECC = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28];
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49];

/** Modules left for codewords after the finder, timing, alignment, format and version patterns. */
function rawModules(version: number): number {
  let n = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const align = Math.floor(version / 7) + 2;
    n -= (25 * align - 10) * align - 55;
    if (version >= 7) n -= 36;
  }
  return n;
}
const dataBytes = (version: number): number => Math.floor(rawModules(version) / 8) - ECC[version - 1] * BLOCKS[version - 1];
const countBits = (version: number): number => (version < 10 ? 8 : 16);

// ---------- Reed-Solomon over GF(256), polynomial 0x11d ----------
function multiply(a: number, b: number): number {
  let out = 0;
  for (let i = 7; i >= 0; i--) {
    out = (out << 1) ^ ((out >>> 7) * 0x11d);
    out ^= ((b >>> i) & 1) * a;
  }
  return out;
}
function divisor(degree: number): number[] {
  const out = new Array<number>(degree).fill(0);
  out[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      out[j] = multiply(out[j], root);
      if (j + 1 < degree) out[j] ^= out[j + 1];
    }
    root = multiply(root, 2);
  }
  return out;
}
function remainder(data: number[], by: number[]): number[] {
  const out = new Array<number>(by.length).fill(0);
  for (const byte of data) {
    const factor = byte ^ (out.shift() as number);
    out.push(0);
    by.forEach((v, i) => { out[i] ^= multiply(v, factor); });
  }
  return out;
}

/** The data codewords of one version, with their error correction, interleaved as they are written. */
function codewords(bytes: Uint8Array, version: number): number[] {
  const bits: number[] = [];
  const put = (value: number, length: number) => { for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  put(4, 4);
  put(bytes.length, countBits(version));
  for (const b of bytes) put(b, 8);
  const room = dataBytes(version) * 8;
  put(0, Math.min(4, room - bits.length));
  put(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < room; pad ^= 0xec ^ 0x11) put(pad, 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((n, b) => (n << 1) | b, 0));

  const blocks = BLOCKS[version - 1], ecc = ECC[version - 1];
  const total = Math.floor(rawModules(version) / 8);
  const short = blocks - (total % blocks), shortData = Math.floor(total / blocks) - ecc;
  const by = divisor(ecc);
  const parts: number[][] = [], checks: number[][] = [];
  for (let i = 0, at = 0; i < blocks; i++) {
    const part = data.slice(at, at + shortData + (i < short ? 0 : 1));
    at += part.length;
    parts.push(part);
    checks.push(remainder(part, by));
  }
  const out: number[] = [];
  for (let i = 0; i <= shortData; i++) for (const p of parts) if (i < p.length) out.push(p[i]);
  for (let i = 0; i < ecc; i++) for (const c of checks) out.push(c[i]);
  return out;
}

/** The rows and columns of the centres of the alignment patterns. */
function alignments(version: number): number[] {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
  const out = [6];
  for (let pos = version * 4 + 10; out.length < count; pos -= step) out.splice(1, 0, pos);
  return out;
}

const MASKS: ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** How hard a symbol is to read: the four penalty rules, lower is better. */
function penalty(m: boolean[][]): number {
  const size = m.length;
  let score = 0, dark = 0;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < size; i++) {
      let line = '';
      for (let j = 0; j < size; j++) line += (pass ? m[j][i] : m[i][j]) ? '1' : '0';
      // Five or more alike in a row.
      for (let j = 0, run = 1; j < size; j++, run++) {
        if (j + 1 < size && line[j + 1] === line[j]) continue;
        if (run >= 5) score += run - 2;
        run = 0;
      }
      // Something that looks like a finder pattern, with light on one side (the quiet zone counts).
      const wide = `0000${line}0000`;
      for (let j = wide.indexOf('1011101'); j >= 0; j = wide.indexOf('1011101', j + 1)) {
        if (wide.slice(j - 4, j) === '0000' || wide.slice(j + 7, j + 11) === '0000') score += 40;
      }
    }
  }
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (m[r][c]) dark++;
      if (r + 1 < size && c + 1 < size && m[r][c] === m[r][c + 1] && m[r][c] === m[r + 1][c] && m[r][c] === m[r + 1][c + 1]) score += 3;
    }
  }
  // Ten for every whole 5% the dark share is away from half.
  return score + 10 * Math.max(0, Math.ceil(Math.abs(dark * 20 - size * size * 10) / (size * size)) - 1);
}

/** The QR code of a text (as UTF-8). Throws when it is longer than the largest code holds (2,331 bytes). */
export function encodeQr(text: string): Qr {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= 40 && 4 + countBits(version) + bytes.length * 8 > dataBytes(version) * 8) version++;
  if (version > 40) throw new RangeError('Too long for a QR code.');
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (r: number, c: number, dark: boolean) => { modules[r][c] = dark; fixed[r][c] = true; };

  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [r0, c0] of [[3, 3], [3, size - 4], [size - 4, 3]]) {
    for (let dr = -4; dr <= 4; dr++) {
      for (let dc = -4; dc <= 4; dc++) {
        const r = r0 + dr, c = c0 + dc, d = Math.max(Math.abs(dr), Math.abs(dc));
        if (r >= 0 && r < size && c >= 0 && c < size) set(r, c, d !== 2 && d !== 4);
      }
    }
  }
  const centres = alignments(version), last = centres.length - 1;
  centres.forEach((r, i) => centres.forEach((c, j) => {
    // Not where a finder pattern already is.
    if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
  }));
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) === 1, a = size - 11 + (i % 3), b = Math.floor(i / 3);
      set(b, a, dark);
      set(a, b, dark);
    }
  }
  /** The 15 format bits (level M is 00) in both places, with the module that is always dark. */
  const format = (mask: number) => {
    let rem = mask;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = ((mask << 10) | rem) ^ 0x5412;
    const bit = (i: number) => ((bits >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(i, 8, bit(i));
    set(7, 8, bit(6));
    set(8, 8, bit(7));
    set(8, 7, bit(8));
    for (let i = 9; i < 15; i++) set(8, 14 - i, bit(i));
    for (let i = 0; i < 8; i++) set(8, size - 1 - i, bit(i));
    for (let i = 8; i < 15; i++) set(size - 15 + i, 8, bit(i));
    set(size - 8, 8, true);
  };
  format(0);

  const data = codewords(bytes, version);
  let at = 0;
  // Two columns at a time from the right, up and down in turn, stepping over the vertical timing column.
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let i = 0; i < size; i++) {
      const r = ((right + 1) & 2) === 0 ? size - 1 - i : i;
      for (const c of [right, right - 1]) {
        if (fixed[r][c]) continue;
        if (at < data.length * 8) modules[r][c] = ((data[at >>> 3] >>> (7 - (at & 7))) & 1) === 1;
        at++;
      }
    }
  }

  const flip = (mask: number) => {
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (!fixed[r][c] && MASKS[mask](r, c)) modules[r][c] = !modules[r][c];
  };
  let best = 0, lowest = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    flip(mask);
    format(mask);
    const score = penalty(modules);
    if (score < lowest) { best = mask; lowest = score; }
    flip(mask);
  }
  flip(best);
  format(best);
  return { version, mask: best, size, modules };
}

/** The quiet zone around a code, in modules. */
export const QUIET = 4;

const escape = (v: string): string => v.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);

/**
 * The code as an SVG picture: always black on white with the four module quiet zone, whatever the page around it.
 * `width` is the width and height written into it (for a download: "50mm"); without it the page's styles size it.
 */
export function qrSvg(qr: Qr, title: string, width?: string): string {
  const all = qr.size + QUIET * 2;
  let d = '';
  qr.modules.forEach((row, r) => {
    for (let c = 0; c < row.length; c++) {
      if (!row[c]) continue;
      let end = c + 1;
      while (end < row.length && row[end]) end++;
      d += `M${c + QUIET} ${r + QUIET}h${end - c}v1h-${end - c}z`;
      c = end - 1;
    }
  });
  const sized = width ? ` width="${width}" height="${width}"` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${all} ${all}"${sized} shape-rendering="crispEdges" role="img" aria-label="${escape(title)}"><title>${escape(title)}</title><rect width="${all}" height="${all}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

/** The rows as 0s and 1s, for the browser to draw a PNG from. */
export const qrRows = (qr: Qr): string => qr.modules.map((row) => row.map((v) => (v ? '1' : '0')).join('')).join(',');
