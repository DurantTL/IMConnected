// Pixel size of an uploaded photo, read from the file's own header (issue #193). Dimensions are not stored in the database:
// reading a few header bytes of one file on a story page (which is then cached) is cheap, needs no backfill and works for
// every photo, however it arrived. Sizes are as a browser displays them: only Chromium was checked (Safari and Firefox were
// not). It turns a JPEG by the first EXIF block only, a PNG by an eXIf chunk placed before the image data, and ignores EXIF
// rotation in WebP. An AVIF rotation (`irot`) is applied as the format defines it (not checked against a browser).
// Server only. Nothing is decoded; anything unreadable is null.
import fs from 'node:fs';

export interface ImageSize { width: number; height: number }
type Read = (at: number, length: number) => Buffer;

/** EXIF orientations 5 to 8 turn the picture a quarter turn. `data` starts at the TIFF header. */
function quarterTurn(data: Buffer): boolean {
  if (data.length < 14 || !['II', 'MM'].includes(data.toString('latin1', 0, 2))) return false;
  const little = data.toString('latin1', 0, 2) === 'II';
  const u16 = (at: number) => (little ? data.readUInt16LE(at) : data.readUInt16BE(at));
  const u32 = (at: number) => (little ? data.readUInt32LE(at) : data.readUInt32BE(at));
  const ifd = u32(4);
  if (ifd + 2 > data.length) return false;
  for (let i = 0, n = u16(ifd); i < n && ifd + 2 + i * 12 + 10 <= data.length; i++) {
    const entry = ifd + 2 + i * 12;
    if (u16(entry) === 0x0112) { const o = u16(entry + 8); return o >= 5 && o <= 8; }
  }
  return false;
}

function jpeg(read: Read): ImageSize | null {
  let turned = false, exif = false;
  for (let at = 2, i = 0; i < 500; i++) {
    const head = read(at, 4);
    if (head.length < 4 || head[0] !== 0xff) return null;
    const marker = head[1];
    if (marker === 0xff) { at += 1; continue; } // fill byte
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { at += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = head.readUInt16BE(2);
    if (length < 2) return null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const sof = read(at + 4, 5);
      if (sof.length < 5) return null;
      const height = sof.readUInt16BE(1), width = sof.readUInt16BE(3);
      return turned ? { width: height, height: width } : { width, height };
    }
    if (marker === 0xe1) {
      const segment = read(at + 4, Math.min(length - 2, 65533));
      if (!exif && segment.toString('latin1', 0, 6) === 'Exif\0\0') { exif = true; turned = quarterTurn(segment.subarray(6)); }
    }
    at += 2 + length;
  }
  return null;
}

function webp(read: Read): ImageSize | null {
  const b = read(0, 30);
  if (b.length < 30) return null;
  const chunk = b.toString('latin1', 12, 16);
  if (chunk === 'VP8 ') return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  if (chunk === 'VP8L') {
    if (b[20] !== 0x2f) return null;
    const bits = b.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk !== 'VP8X') return null;
  return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
}

function png(read: Read): ImageSize | null {
  const b = read(0, 24);
  if (b.length < 24 || b.toString('latin1', 12, 16) !== 'IHDR') return null;
  const width = b.readUInt32BE(16), height = b.readUInt32BE(20);
  for (let at = 8, i = 0; i < 500; i++) {
    const head = read(at, 8);
    if (head.length < 8) break;
    const length = head.readUInt32BE(0), type = head.toString('latin1', 4, 8);
    if (type === 'IDAT' || type === 'IEND') break;
    if (type === 'eXIf') return quarterTurn(read(at + 8, Math.min(length, 65536))) ? { width: height, height: width } : { width, height };
    at += 12 + length;
  }
  return { width, height };
}

/** AVIF: the largest `ispe` (the picture, not its thumbnail) inside meta/iprp/ipco, turned by `irot`. */
function avif(read: Read): ImageSize | null {
  for (let at = 0, i = 0; i < 50; i++) {
    const head = read(at, 16);
    if (head.length < 8) return null;
    let size = head.readUInt32BE(0), skip = 8;
    if (size === 1) { if (head.length < 16) return null; size = Number(head.readBigUInt64BE(8)); skip = 16; }
    if (head.toString('latin1', 4, 8) === 'meta') {
      const meta = read(at + skip + 4, Math.min(Math.max(0, size - skip - 4), 1 << 20));
      let best: ImageSize | null = null, turn = 0;
      for (let p = meta.indexOf('ispe'); p >= 0; p = meta.indexOf('ispe', p + 4)) {
        if (p + 16 > meta.length) break;
        const width = meta.readUInt32BE(p + 8), height = meta.readUInt32BE(p + 12);
        if (!best || width * height > best.width * best.height) best = { width, height };
      }
      const r = meta.indexOf('irot');
      if (r >= 4 && meta.readUInt32BE(r - 4) === 9 && r + 4 < meta.length) turn = meta[r + 4] & 3;
      return best && turn % 2 ? { width: best.height, height: best.width } : best;
    }
    if (size < skip) return null;
    at += size;
  }
  return null;
}

function parse(read: Read): ImageSize | null {
  const b = read(0, 32);
  if (b.length < 16) return null;
  if (b[0] === 0xff && b[1] === 0xd8) return jpeg(read);
  if (b.readUInt32BE(0) === 0x89504e47) return png(read);
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return webp(read);
  if (b.toString('latin1', 4, 8) === 'ftyp') return avif(read);
  return null;
}

/** The size in a whole image held in memory (tests). */
export const imageSizeOfBytes = (bytes: Buffer): ImageSize | null => sane(() => parse((at, length) => bytes.subarray(at, at + length)));

function sane(run: () => ImageSize | null): ImageSize | null {
  try {
    const s = run();
    return s && s.width > 0 && s.height > 0 ? s : null;
  } catch { return null; }
}

const cache = new Map<string, ImageSize | null>();

export function imageSize(file: string): ImageSize | null {
  let fd: number | undefined;
  try {
    const stat = fs.statSync(file);
    const key = `${file}\0${stat.size}\0${stat.mtimeMs}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    fd = fs.openSync(file, 'r');
    const open = fd;
    const size = sane(() => parse((at, length) => {
      const out = Buffer.alloc(Math.max(0, Math.min(length, stat.size - at)));
      return out.subarray(0, out.length ? fs.readSync(open, out, 0, out.length, at) : 0);
    }));
    if (cache.size >= 500) cache.delete(cache.keys().next().value!);
    cache.set(key, size);
    return size;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
