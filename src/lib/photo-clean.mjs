// Removes hidden information (GPS position, camera data, XMP, IPTC, comments, appended files) from JPG, PNG, WebP and
// AVIF photos WITHOUT re-encoding: the compressed picture data is copied byte for byte. Kept: what changes how the picture
// looks (orientation, ICC profile, JFIF/Adobe markers, gamma and colour chunks, animation and alpha).
//
// Pure and dependency free (also used by scripts/import-git-stories.mjs). Every function is linear in the size of the file,
// never recurses deeper than a fixed depth and never throws for any input.
//
// The result is a PLAN: the parts of the original to keep plus the few bytes that replace others, so a stored file can be
// cleaned while it is streamed without holding a second copy of it.
import { sniffImage } from './image-formats.mjs';

/** Shown to a person whose photo is refused. */
export const UNCLEAN_MESSAGE = 'We couldn’t remove the hidden information (such as where it was taken) from this photo, so it was not accepted. The file may be damaged. Open it, save a new copy, and try that.';

// Limits. Cleaning runs on the server's one thread, so every step is linear (or n log n) in the file and the counts are
// capped well above anything a camera or editor writes: the work for any 10 MB file stays in the tens of milliseconds.
/** Too many pieces: they would make the plan itself large. */
const MAX_PARTS = 10_000;
/** JPEG segments, PNG and WebP chunks. */
const MAX_UNITS = 50_000;
/** AVIF: boxes walked, items, item extents, items that are metadata, and boxes that hold item data. */
const MAX_BOXES = 5000;
const MAX_ITEMS = 1000;
const MAX_EXTENTS = 4000;
const MAX_METADATA_ITEMS = 32;
const MAX_HOLDERS = 64;
const MAX_ORIENTATION_ENTRIES = 1000;

class Unclean extends Error {}
const refuse = (why) => { throw new Unclean(why); };

/** A range of the original, one byte repeated, or new bytes. @typedef {{ from: number, to: number } | { repeat: number, byte: number } | { data: Uint8Array }} Part */

const u16 = (b, i) => (b[i] << 8) | b[i + 1];
const u32 = (b, i) => ((b[i] << 24) >>> 0) + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
const u32le = (b, i) => ((b[i + 3] << 24) >>> 0) + ((b[i + 2] << 16) | (b[i + 1] << 8) | b[i]);
const tag = (b, i) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
const starts = (b, i, text) => {
  if (i + text.length > b.length) return false;
  for (let k = 0; k < text.length; k++) if (b[i + k] !== text.charCodeAt(k)) return false;
  return true;
};
const be32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
const ascii = (s) => Array.from(s, (c) => c.charCodeAt(0));
const equalAt = (b, from, to, data) => {
  if (to - from !== data.length) return false;
  for (let i = 0; i < data.length; i++) if (b[from + i] !== data[i]) return false;
  return true;
};

/** Collects the parts in order; neighbouring ranges are merged. */
function writer() {
  /** @type {Part[]} */
  const parts = [];
  const push = (p) => {
    if (parts.length >= MAX_PARTS) refuse('too many pieces');
    parts.push(p);
  };
  return {
    parts,
    keep(from, to) {
      if (to <= from) return;
      const last = parts[parts.length - 1];
      if (last && 'to' in last && last.to === from) last.to = to;
      else push({ from, to });
    },
    add(bytes) { push({ data: Uint8Array.from(bytes) }); },
    repeat(n, byte) { if (n > 0) push({ repeat: n, byte }); },
  };
}

// ---- orientation ----

/** The EXIF orientation (1-8) of a TIFF block at b[from, to), or 1. */
function tiffOrientation(b, from, to) {
  if (to - from < 14) return 1;
  const little = b[from] === 0x49 && b[from + 1] === 0x49;
  if (!little && !(b[from] === 0x4d && b[from + 1] === 0x4d)) return 1;
  const r16 = (i) => (little ? b[i] | (b[i + 1] << 8) : u16(b, i));
  const r32 = (i) => (little ? u32le(b, i) : u32(b, i));
  // As strict as the browsers: a damaged block they ignore must not start turning the picture once it is rewritten.
  if (r16(from + 2) !== 42) return 1;
  const ifd = from + r32(from + 4);
  if (ifd + 2 > to || ifd < from + 8) return 1;
  const count = Math.min(r16(ifd), MAX_ORIENTATION_ENTRIES);
  for (let k = 0; k < count; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 12 > to) break;
    if (r16(e) !== 0x0112) continue;
    const v = r16(e + 2) === 3 && r32(e + 4) === 1 ? r16(e + 8) : 1; // one SHORT, or it is not read
    return v >= 1 && v <= 8 ? v : 1;
  }
  return 1;
}

/** A TIFF block holding only the orientation (26 bytes), or with no entry at all (14 bytes) when it is 1. */
const minimalTiff = (o) => (o === 1
  ? [...ascii('MM'), 0, 42, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0]
  : [...ascii('MM'), 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, 0, 0, 0, 0]);

const EXIF_HEAD = [...ascii('Exif'), 0, 0];
const exifTiffStart = (b, from, to) => (to - from >= 6 && starts(b, from, 'Exif') && b[from + 4] === 0 && b[from + 5] === 0 ? from + 6 : from);

// ---- JPEG ----

// Application segments whose start says they are metadata, not picture data, wherever they are.
const METADATA_STARTS = ['Exif\0', 'http://ns.adobe.com/', 'Photoshop 3.0\0', 'MPF\0', 'JFXX\0'];
/** Where the compressed data of a scan ends: the next marker that is not a stuffed byte, a restart or a fill byte. */
function scanEnd(b, from) {
  const n = b.length;
  // A plain loop: a file made of 0xFF 0x00 pairs would cost millions of native searches.
  for (let i = from; i + 1 < n; i++) {
    if (b[i] !== 0xff) continue;
    const next = b[i + 1];
    if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) i++;
    else if (next !== 0xff) return i;
  }
  return n;
}

/**
 * After a scan has started, is there a real segment here? A damaged byte in the picture data can look like a marker, and
 * dropping what follows would damage the picture further, so anything doubtful is picture data and is kept: an unknown
 * marker, a length that does not fit, or a segment not followed by another marker.
 */
function realSegment(b, marker, at, end) {
  if (marker >= 0xe0 || marker === 0xde || marker === 0xdf || (marker >= 0xc0 && marker <= 0xcf) || (marker >= 0xda && marker <= 0xdd)) {
    if (marker >= 0xe0 && marker <= 0xef && METADATA_STARTS.some((t) => starts(b, at + 4, t))) return true;
    if (end > b.length) return false;
    if (marker === 0xda) return end - at >= 8 && end - at === 8 + 2 * b[at + 4] && b[at + 4] >= 1 && b[at + 4] <= 4;
    return end === b.length || b[end] === 0xff;
  }
  return false;
}

function jpeg(b) {
  const n = b.length;
  const out = writer();
  out.keep(0, 2);
  let pos = 2;
  let units = 0;
  let scanned = false;
  let ended = false;
  let exifSeen = false;
  /** Compressed data from `from` on; returns where the next marker is. */
  const data = (from, to) => {
    out.keep(from, to);
    pos = to;
  };
  while (pos < n) {
    if (++units > MAX_UNITS) refuse('too many segments');
    // Bytes that are not part of any segment are skipped by decoders; they are not copied.
    if (b[pos] !== 0xff) {
      let next = pos + 1;
      while (next < n && b[next] !== 0xff) next++;
      pos = next;
      continue;
    }
    let at = pos;
    while (b[at + 1] === 0xff) at++; // fill bytes
    if (at + 1 >= n) { if (scanned) out.keep(pos, n); break; }
    const marker = b[at + 1];
    if (marker === 0x00) { pos = at + 2; continue; }
    if (marker === 0xd9) { out.keep(at, at + 2); ended = true; break; } // anything after the picture is dropped
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      out.keep(at, at + 2);
      pos = at + 2;
      if (scanned) data(pos, scanEnd(b, pos)); // what follows a stray marker is still picture data
      continue;
    }
    const len = at + 3 < n ? u16(b, at + 2) : 0;
    const end = at + 2 + len;
    // Application segments, comments and the reserved JPGn markers (F0 to FD, which decoders do not know) are dropped.
    const droppable = marker >= 0xe0 && marker <= 0xfe;
    if (scanned && (len < 2 || !realSegment(b, marker, at, end))) {
      out.keep(pos, at + 2);
      data(at + 2, scanEnd(b, at + 2));
      continue;
    }
    if (end > n) {
      if (scanned) break; // a metadata segment cut off at the end of the file
      refuse('broken segment');
    }
    if (len < 2) {
      if (!droppable) refuse('broken segment');
      pos = at + 4; // decoders skip nothing more, and what follows is skipped as stray bytes
      continue;
    }
    const body = at + 4;
    if (marker === 0xe0) {
      // JFIF is kept as its 16 fixed bytes: a thumbnail (which can show the picture before it was cropped) or any other
      // extra bytes are left out. JFXX is a thumbnail.
      if (starts(b, body, 'JFIF\0')) {
        if (len > 16) out.add([0xff, 0xe0, 0, 16, ...b.subarray(body, body + 12), 0, 0]);
        else out.keep(at, end);
      }
    } else if (marker === 0xe1) {
      if (!exifSeen && starts(b, body, 'Exif\0')) {
        exifSeen = true; // browsers read the first EXIF block only
        const o = tiffOrientation(b, body + 6, end); // browsers need "Exif\0" and skip the next byte
        if (o !== 1) {
          const small = [0xff, 0xe1, 0, 34, ...EXIF_HEAD, ...minimalTiff(o)];
          if (equalAt(b, at, end, small)) out.keep(at, end);
          else out.add(small);
        }
      }
    } else if (marker === 0xe2) {
      if (starts(b, body, 'ICC_PROFILE\0')) out.keep(at, end);
    } else if (marker === 0xee) {
      if (starts(b, body, 'Adobe')) out.keep(at, end);
    } else if (!droppable) {
      out.keep(at, end);
    } // else: every other application segment (IPTC/Photoshop, MPF and HDR gain maps, C2PA, maker data) and comments
    pos = end;
    if (marker === 0xda) scanned = true;
    if (marker === 0xda || (scanned && end < n && b[end] !== 0xff)) data(end, scanEnd(b, end));
  }
  if (!ended && !scanned) refuse('no picture');
  return out.parts;
}

// ---- PNG ----

const PNG_KEEP = new Set(['CgBI', 'IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'cHRM', 'gAMA', 'iCCP', 'sBIT', 'sRGB', 'cICP', 'mDCv', 'cLLi', 'bKGD', 'hIST', 'pHYs', 'sPLT', 'acTL', 'fcTL', 'fdAT']);
let crcTable;
function crc32(bytes) {
  crcTable ??= Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  let c = 0xffffffff;
  for (const x of bytes) c = crcTable[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function png(b) {
  const n = b.length;
  if (!(b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a)) refuse('signature');
  const out = writer();
  out.keep(0, 8);
  let pos = 8;
  let units = 0;
  let header = false;
  let oriented = false;
  while (pos + 8 <= n) {
    if (++units > MAX_UNITS) refuse('too many chunks');
    const len = u32(b, pos);
    const type = tag(b, pos + 4);
    const end = pos + 12 + len;
    if (type === 'IEND') { out.keep(pos, Math.min(end, n)); return header ? out.parts : refuse('no header'); }
    if (end > n || !/^[A-Za-z]{4}$/.test(type)) refuse('broken chunk');
    if (!header && type !== 'CgBI') {
      if (type !== 'IHDR' || len !== 13) refuse('no header');
      header = true;
    }
    if (type === 'eXIf') {
      const o = oriented ? 1 : tiffOrientation(b, exifTiffStart(b, pos + 8, pos + 8 + len), pos + 8 + len);
      oriented = true;
      if (o !== 1) {
        const body = [...ascii('eXIf'), ...minimalTiff(o)];
        const small = [...be32(body.length - 4), ...body, ...be32(crc32(body))];
        if (equalAt(b, pos, end, small)) out.keep(pos, end);
        else out.add(small);
      }
    } else if (PNG_KEEP.has(type)) {
      // Everything else goes, private "critical" chunks too: a decoder that does not know one cannot show the picture at
      // all, so leaving it out makes nothing look worse. (CgBI, Apple's variant, is in the list: Safari needs it.)
      out.keep(pos, end);
    }
    pos = end;
  }
  if (!header) refuse('no header');
  return out.parts; // cut off between chunks, or a few stray bytes: what is left is dropped
}

// ---- WebP ----

const WEBP_KEEP = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);
const FRAME_KEEP = new Set(['VP8 ', 'VP8L', 'ALPH']);

function webp(b) {
  const n = b.length;
  const end = Math.min(n, 8 + u32le(b, 4));
  if (end < 12) refuse('size');
  let units = 0;
  const chunks = (from, to) => {
    const list = [];
    let pos = from;
    while (pos + 8 <= to) {
      if (++units > MAX_UNITS) refuse('too many chunks');
      const size = u32le(b, pos + 4);
      if (pos + 8 + size > to) refuse('broken chunk');
      list.push({ type: tag(b, pos), pos, data: pos + 8, size, end: Math.min(to, pos + 8 + size + (size & 1)) });
      pos = list[list.length - 1].end;
    }
    return list;
  };
  const all = chunks(12, end);
  let orientation = 1;
  const exif = all.find((c) => c.type === 'EXIF');
  const extended = all.some((c) => c.type === 'VP8X' && c.size >= 10);
  if (exif && extended) orientation = tiffOrientation(b, exifTiffStart(b, exif.data, exif.data + exif.size), exif.data + exif.size);

  const body = writer();
  let length = 0;
  const keep = (from, to) => { body.keep(from, to); length += to - from; };
  const add = (bytes) => { body.add(bytes); length += bytes.length; };
  const pad = (c) => { if (c.size & 1 && c.end === c.data + c.size) add([0]); };
  for (const c of all) {
    if (c.type === 'EXIF') {
      if (c === exif && orientation !== 1) {
        const small = [...ascii('EXIF'), ...le32(26), ...minimalTiff(orientation)];
        if (equalAt(b, c.pos, c.end, small)) keep(c.pos, c.end);
        else add(small);
      }
      continue;
    }
    if (!WEBP_KEEP.has(c.type)) continue;
    if (c.type === 'VP8X' && c.size >= 1) {
      const flags = (b[c.data] & ~0x0c) | (orientation !== 1 ? 0x08 : 0);
      if (flags === b[c.data]) keep(c.pos, c.end);
      else { keep(c.pos, c.data); add([flags]); keep(c.data + 1, c.end); }
      pad(c);
      continue;
    }
    if (c.type === 'ANMF' && c.size >= 16) {
      const inner = chunks(c.data + 16, c.data + c.size);
      const good = inner.filter((x) => FRAME_KEEP.has(x.type));
      const whole = good.length === inner.length && (inner.length ? inner[inner.length - 1].end : c.data + 16) === c.data + c.size;
      if (!whole) {
        const size = 16 + good.reduce((sum, x) => sum + 8 + x.size + (x.size & 1), 0);
        add([...ascii('ANMF'), ...le32(size)]);
        keep(c.data, c.data + 16);
        for (const x of good) { keep(x.pos, x.end); pad(x); }
        continue;
      }
    }
    keep(c.pos, c.end);
    pad(c);
  }
  const head = [...ascii('RIFF'), ...le32(length + 4), ...ascii('WEBP')];
  const out = writer();
  if (equalAt(b, 0, 12, head)) out.keep(0, 12);
  else out.add(head);
  for (const p of body.parts) 'from' in p ? out.keep(p.from, p.to) : out.parts.push(p);
  return out.parts;
}

// ---- AVIF ----

// Offsets inside the file must not move, so nothing is removed from the middle: metadata is overwritten where it is, at
// the same length. Only data appended after the last box is cut off.

const TOP_KEEP = new Set(['ftyp', 'meta', 'mdat', 'moov', 'moof', 'mfra', 'pdin', 'styp', 'sidx']);

function avif(b) {
  let units = 0;
  let extentTotal = 0;
  let metadataItems = 0;
  /** @type {{ at: number, len: number, data: Uint8Array | null, fill: number }[]} */
  const edits = [];
  const items = []; // every stored item's extents: { meta: bool, from, to }
  const holders = []; // where item data may be: the payload of each mdat and idat box
  const boxAt = (pos, to) => {
    if (pos + 8 > to) return null;
    let size = u32(b, pos), header = 8;
    const type = tag(b, pos + 4);
    if (size === 1) {
      if (pos + 16 > to || u32(b, pos + 8) !== 0) return null;
      size = u32(b, pos + 12); header = 16;
    } else if (size === 0) size = to - pos;
    if (size < header || pos + size > to) return null;
    return { type, pos, data: pos + header, end: pos + size };
  };
  const boxes = (from, to) => {
    const list = [];
    for (let pos = from; pos < to;) {
      if (++units > MAX_BOXES) refuse('too many boxes');
      const box = boxAt(pos, to);
      if (!box) refuse('broken box');
      list.push(box);
      pos = box.end;
    }
    return list;
  };
  /** Turn a box into an empty `free` box of the same size. */
  const blank = (box) => {
    edits.push({ at: box.pos + 4, len: 4, data: Uint8Array.from(ascii('free')), fill: 0 });
    edits.push({ at: box.data, len: box.end - box.data, data: null, fill: 0 });
  };

  /** A reader over [from, to) that refuses to run past its end. */
  const reader = (from, to) => {
    let at = from;
    const take = (size) => {
      if (size > 8 || at + size > to) refuse('broken item table');
      let v = 0;
      for (let i = 0; i < size; i++) v = v * 256 + b[at++];
      return v;
    };
    const text = () => {
      const zero = b.indexOf(0, at);
      const stop = zero < 0 || zero > to ? to : zero;
      const s = String.fromCharCode(...b.subarray(at, Math.min(stop, at + 100)));
      at = Math.min(to, stop + 1);
      return s;
    };
    return { take, text, skip(size) { if (at + size > to) refuse('broken item table'); at += size; }, get at() { return at; } };
  };

  const meta = (box) => {
    if (box.data + 4 > box.end) refuse('broken meta');
    const children = boxes(box.data + 4, box.end);
    for (const c of children) if (['uuid', 'udta', 'free', 'skip'].includes(c.type)) blank(c);
    const iinf = children.find((c) => c.type === 'iinf');
    const iloc = children.find((c) => c.type === 'iloc');
    const idat = children.find((c) => c.type === 'idat');
    if (idat) holders.push({ from: idat.data, to: idat.end });
    if (holders.length > MAX_HOLDERS) refuse('too many data boxes');
    // Item properties can describe the picture in words or carry vendor data: their contents are blanked where they are.
    for (const c of children) {
      if (c.type !== 'iprp') continue;
      for (const container of boxes(c.data, c.end)) {
        if (container.type !== 'ipco') continue;
        for (const property of boxes(container.data, container.end)) {
          const from = property.type === 'udes' ? property.data : property.type === 'uuid' ? property.data + 16 : property.end;
          if (from < property.end) edits.push({ at: from, len: property.end - from, data: null, fill: 0 });
        }
      }
    }
    if (!iloc) return;
    const kinds = new Map(); // item id -> 'exif' | 'text'
    if (iinf) {
      const head = reader(iinf.data, iinf.end);
      const version = head.take(1); head.skip(3); head.take(version === 0 ? 2 : 4);
      for (const entry of boxes(head.at, iinf.end)) {
        if (entry.type !== 'infe') continue;
        const r = reader(entry.data, entry.end);
        const v = r.take(1); r.skip(3);
        const id = r.take(v === 3 ? 4 : 2);
        r.skip(2);
        if (v >= 2) {
          const type = String.fromCharCode(r.take(1), r.take(1), r.take(1), r.take(1));
          if (type === 'Exif') kinds.set(id, 'exif');
          else if (type === 'mime' || type === 'uri ') kinds.set(id, 'text');
        } else {
          r.text();
          if (/xml|rdf|xmp/i.test(r.text())) kinds.set(id, 'text');
        }
      }
    }
    const r = reader(iloc.data, iloc.end);
    const version = r.take(1); r.skip(3);
    if (version > 2) refuse('unknown item table');
    const a = r.take(1), c = r.take(1);
    const offsetSize = a >> 4, lengthSize = a & 15, baseSize = c >> 4, indexSize = version ? c & 15 : 0;
    const count = r.take(version < 2 ? 2 : 4);
    if (count > MAX_ITEMS) refuse('too many items');
    const found = new Set();
    for (let i = 0; i < count; i++) {
      const id = r.take(version < 2 ? 2 : 4);
      const method = version ? r.take(2) & 15 : 0;
      const external = r.take(2) !== 0;
      const base = r.take(baseSize);
      const extentCount = r.take(2);
      const kind = kinds.get(id);
      if (kind && ++metadataItems > MAX_METADATA_ITEMS) refuse('too many metadata items');
      if ((extentTotal += extentCount) > MAX_EXTENTS) refuse('too many extents');
      const extents = [];
      for (let k = 0; k < extentCount; k++) {
        r.take(indexSize);
        const offset = r.take(offsetSize), length = r.take(lengthSize);
        if (external || method > 1) { if (kind && !external) refuse('metadata stored indirectly'); continue; }
        if (method === 1 && !idat) refuse('missing item data');
        const from = (method === 1 ? idat.data : 0) + base + offset;
        const to = length ? from + length : from;
        if (kind && !length) refuse('metadata of unknown length');
        if (to > (method === 1 ? idat.end : b.length)) refuse('item outside the file');
        extents.push({ from, to });
      }
      if (kind) found.add(id);
      for (const e of extents) items.push({ meta: !!kind, from: e.from, to: e.to });
      if (!kind || !extents.length) continue;
      const total = extents.reduce((sum, e) => sum + e.to - e.from, 0);
      let fill = 0x20, head = [];
      if (kind === 'exif') {
        // The item starts with the offset of the TIFF block; decoders check that one is there, so an empty one is left.
        const whole = new Uint8Array(Math.min(total, 70_000));
        let at = 0;
        for (const e of extents) { const piece = b.subarray(e.from, Math.min(e.to, e.from + whole.length - at)); whole.set(piece, at); at += piece.length; }
        const skip = whole.length >= 4 ? 4 + u32(whole, 0) : whole.length;
        const o = skip < whole.length ? tiffOrientation(whole, skip, whole.length) : 1;
        head = [0, 0, 0, 0, ...minimalTiff(o)];
        if (head.length > total) head = [];
        fill = 0;
      }
      let at = 0;
      for (const e of extents) {
        const size = e.to - e.from;
        const piece = head.slice(at, at + size);
        at += size;
        if (piece.length) edits.push({ at: e.from, len: piece.length, data: Uint8Array.from(piece), fill: 0 });
        edits.push({ at: e.from + piece.length, len: size - piece.length, data: null, fill });
      }
    }
    for (const id of kinds.keys()) if (!found.has(id)) refuse('metadata with no location');
  };

  const movie = (box, depth) => {
    for (const c of boxes(box.data, box.end)) {
      if (c.type === 'udta' || c.type === 'meta' || c.type === 'uuid') blank(c);
      else if (depth < 3 && (c.type === 'trak' || c.type === 'mdia')) movie(c, depth + 1);
    }
  };

  let cut = b.length;
  const seen = new Set();
  for (let pos = 0; pos < b.length;) {
    if (++units > MAX_BOXES) refuse('too many boxes');
    const box = boxAt(pos, b.length);
    if (!box || !/^[\x20-\x7e]{4}$/.test(box.type)) { cut = pos; break; }
    seen.add(box.type);
    if (box.type === 'mdat' && holders.push({ from: box.data, to: box.end }) > MAX_HOLDERS) refuse('too many data boxes');
    if (box.type === 'meta') meta(box);
    else if (box.type === 'moov') movie(box, 0);
    else if (!TOP_KEEP.has(box.type)) blank(box);
    pos = box.end;
  }
  if (!seen.has('ftyp') || !(seen.has('meta') || seen.has('moov'))) refuse('not a picture');
  // Picture data must not be inside what is overwritten or cut off.
  const pictures = items.filter((i) => !i.meta && i.to > i.from).sort((x, y) => x.from - y.from);
  edits.sort((x, y) => x.at - y.at);
  if (items.some((i) => i.to > cut)) refuse('item outside the file'); // so what is left parses the same way again
  // Metadata is only ever overwritten inside a data box, never over the file's own tables.
  // Data boxes never overlap, so the only one that can hold an extent is the last that starts at or before it.
  holders.sort((x, y) => x.from - y.from);
  const held = (i) => {
    let low = 0, high = holders.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (holders[mid].from <= i.from) low = mid + 1;
      else high = mid;
    }
    return low > 0 && i.to <= holders[low - 1].to;
  };
  if (items.some((i) => i.meta && i.to > i.from && !held(i))) refuse('metadata outside the data boxes');
  let done = 0, p = 0, reach = 0;
  const out = writer();
  for (const e of edits) {
    if (!e.len) continue;
    while (p < pictures.length && pictures[p].from < e.at + e.len) reach = Math.max(reach, pictures[p++].to);
    if (reach > e.at) refuse('metadata shares its place with the picture');
    if (e.at < done || e.at + e.len > cut) refuse('overlapping metadata');
    done = e.at + e.len;
  }
  done = 0;
  for (const e of edits) {
    if (!e.len) continue;
    // Already what it would be written as (a cleaned file): keep it, so cleaning twice changes nothing.
    let same = true;
    if (e.data) same = equalAt(b, e.at, e.at + e.len, e.data);
    else for (let i = e.at; i < e.at + e.len; i++) if (b[i] !== e.fill) { same = false; break; }
    if (same) continue;
    out.keep(done, e.at);
    if (e.data) out.add(e.data);
    else out.repeat(e.len, e.fill);
    done = e.at + e.len;
  }
  out.keep(done, cut);
  return out.parts;
}

// ---- the API ----

const CLEANERS = { jpg: jpeg, png, webp, avif };

/**
 * What to keep of an image. `changed` is false when the file has nothing to remove (send or store it as it is).
 * @param {Uint8Array} bytes
 * @returns {{ ok: true, ext: 'jpg' | 'png' | 'webp' | 'avif', changed: boolean, size: number, parts: Part[] } | { ok: false, reason: 'type' | 'unclean' }}
 */
export function planClean(bytes) {
  const ext = sniffImage(bytes);
  if (!ext) return { ok: false, reason: 'type' };
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    const parts = CLEANERS[ext](b);
    const size = parts.reduce((sum, p) => sum + ('from' in p ? p.to - p.from : 'repeat' in p ? p.repeat : p.data.length), 0);
    const changed = !(parts.length === 1 && 'from' in parts[0] && parts[0].from === 0 && parts[0].to === b.length);
    return { ok: true, ext, changed, size, parts };
  } catch {
    // Unclean, or anything unexpected: either way it cannot be vouched for.
    return { ok: false, reason: 'unclean' };
  }
}

/** @param {Uint8Array} bytes @param {Part[]} parts @param {number} size */
export function applyPlan(bytes, parts, size) {
  const out = Buffer.alloc(size);
  let at = 0;
  for (const p of parts) {
    if ('from' in p) { out.set(bytes.subarray(p.from, p.to), at); at += p.to - p.from; }
    else if ('repeat' in p) { out.fill(p.byte, at, at + p.repeat); at += p.repeat; }
    else { out.set(p.data, at); at += p.data.length; }
  }
  return out;
}

/**
 * The one door for a photo coming in: its real type and its bytes with the hidden information removed. The same bytes
 * object is returned when there was nothing to remove.
 * @param {Uint8Array} bytes
 * @returns {{ ok: true, ext: 'jpg' | 'png' | 'webp' | 'avif', bytes: Uint8Array, changed: boolean } | { ok: false, reason: 'type' | 'unclean' }}
 */
export function cleanImage(bytes) {
  const plan = planClean(bytes);
  if (!plan.ok) return plan;
  return { ok: true, ext: plan.ext, changed: plan.changed, bytes: plan.changed ? applyPlan(bytes, plan.parts, plan.size) : bytes };
}

export class UncleanPhotoError extends Error {
  constructor() {
    super(UNCLEAN_MESSAGE);
    this.name = 'UncleanPhotoError';
  }
}

/** For the functions that write photo files: the clean bytes, or an error. Never lets an unclean photo through. */
export function mustClean(bytes) {
  const r = cleanImage(bytes);
  if (!r.ok) throw new UncleanPhotoError();
  return r.bytes;
}

// Traces of the metadata kinds this module removes, in any format.
const TRACES = ['Exif\0', 'eXIf', 'EXIF', 'XMP ', '<x:xmpmeta', 'ns.adobe.com', 'Photoshop 3.0', 'II*\0', 'MM\0*', 'tEXt', 'zTXt', 'iTXt'];

/**
 * Only for a file that was stored before cleaning existed and cannot be parsed: may it still be sent as it is? Only when
 * nothing in it looks like metadata.
 */
export function hasMetadataTraces(bytes) {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return TRACES.some((t) => b.indexOf(t, 0, 'latin1') >= 0);
}
