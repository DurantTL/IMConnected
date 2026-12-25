// Hostile picture files, up to 10 MB, built to make a parser work as hard as possible (used by test-photo-privacy.mjs).
const u16 = (n) => [(n >> 8) & 255, n & 255];
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const le32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const TEN = 10 << 20;
const repeat = (piece, total = TEN) => Buffer.alloc(Math.floor(total / piece.length) * piece.length, Buffer.from(piece));
const jpg = (...parts) => Buffer.concat([Buffer.from([0xff, 0xd8]), ...parts.map((p) => Buffer.from(p))]);
const SOS = [0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0];
const EOI = [0xff, 0xd9];
const png = (...parts) => Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', Buffer.alloc(13, 1)), ...parts, pngChunk('IEND')]);
const pngChunk = (type, data = Buffer.alloc(0)) => Buffer.concat([u32(data.length), Buffer.from(type), data, Buffer.alloc(4)]);
const webp = (...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from('RIFF'), le32(body.length + 4), Buffer.from('WEBP'), body]); };
const riffChunk = (type, data = Buffer.alloc(0)) => Buffer.concat([Buffer.from(type), le32(data.length), data, Buffer.alloc(data.length & 1)]);
const box = (type, ...data) => { const body = Buffer.concat(data); return Buffer.concat([u32(body.length + 8), Buffer.from(type), body]); };
const full = (v = 0) => Buffer.from([v, 0, 0, 0]);
const FTYP = box('ftyp', Buffer.from('avif'), u32(0), Buffer.from('avif'));

/** AVIF whose item table names `items` metadata items of `extents` extents each, with `mdats` empty data boxes. */
function table(items, extents, mdats, type = 'mime') {
  const infe = [];
  for (let i = 1; i <= items; i++) infe.push(box('infe', full(2), Buffer.from(u16(i)), Buffer.from(u16(0)), Buffer.from(type), Buffer.from('\0a\0')));
  const build = (off) => {
    const loc = [];
    for (let i = 1; i <= items; i++) {
      const e = Buffer.alloc(extents * 8);
      for (let k = 0; k < extents; k++) { e.writeUInt32BE(off, k * 8); e.writeUInt32BE(1, k * 8 + 4); }
      loc.push(Buffer.from(u16(i)), Buffer.from(u16(0)), Buffer.from(u16(extents)), e);
    }
    return box('meta', full(), box('iinf', full(), Buffer.from(u16(items)), ...infe), box('iloc', full(), Buffer.from([0x44, 0]), Buffer.from(u16(items)), ...loc));
  };
  const empty = repeat(box('mdat'), mdats * 8);
  const off = FTYP.length + build(0).length + empty.length + 8;
  return Buffer.concat([FTYP, build(off), empty, box('mdat', Buffer.alloc(16))]);
}
/** One metadata item filling almost the whole file: the most bytes to overwrite. */
function hugeItem(type) {
  const size = TEN - 4096;
  const build = (off) => box('meta', full(), box('iinf', full(), Buffer.from(u16(1)), box('infe', full(2), Buffer.from(u16(1)), Buffer.from(u16(0)), Buffer.from(type), Buffer.from('\0a\0'))),
    box('iloc', full(), Buffer.from([0x44, 0]), Buffer.from(u16(1)), Buffer.from(u16(1)), Buffer.from(u16(0)), Buffer.from(u16(1)), u32(off), u32(size)));
  return Buffer.concat([FTYP, build(FTYP.length + build(0).length + 8), box('mdat', Buffer.alloc(size, 7))]);
}
const meta = (...children) => Buffer.concat([FTYP, box('meta', full(), ...children), box('mdat', Buffer.alloc(16))]);

/** name -> () => file. */
export const HOSTILE = {
  'jpg all 0xFF': () => jpg(Buffer.alloc(TEN - 2, 0xff)),
  'jpg restart markers': () => jpg(repeat([0xff, 0xd0])),
  'jpg empty comments': () => jpg(repeat([0xff, 0xfe, 0, 2])),
  'jpg stuffed pairs in a scan': () => jpg(SOS, repeat([0xff, 0x00]), EOI),
  'jpg fill bytes in a scan': () => jpg(SOS, Buffer.alloc(TEN - 100, 0xff), EOI),
  'jpg unknown markers in a scan': () => jpg(SOS, repeat([0xff, 0x05]), EOI),
  'jpg false segments in a scan': () => jpg(SOS, repeat([0xff, 0xe1, 0, 4, 1, 2]), EOI),
  'jpg many scans': () => jpg(repeat([...SOS, 1]), EOI),
  'jpg stray bytes and stuffing': () => jpg([0xff, 0xfe, 0, 2], repeat([1, 0xff, 0x00])),
  'jpg many thumbnails': () => jpg(repeat([0xff, 0xe0, 0, 20, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 1, 1, 0, 0, 0, 0]), EOI),
  'jpg many EXIF blocks': () => jpg(repeat([0xff, 0xe1, 0, 8, 0x45, 0x78, 0x69, 0x66, 0, 0]), EOI),
  'png empty chunks': () => png(repeat(pngChunk('teSt'))),
  'png empty data chunks': () => png(repeat(pngChunk('IDAT'), 45_000 * 12)),
  'png many EXIF chunks': () => png(repeat(pngChunk('eXIf', Buffer.from('MM\0*\0\0\0\x08\0\0', 'latin1')))),
  'png one huge text chunk': () => png(pngChunk('tEXt', Buffer.alloc(TEN - 100, 65)), pngChunk('IDAT')),
  'webp empty chunks': () => webp(repeat(riffChunk('junk'))),
  'webp one frame of chunks': () => webp(riffChunk('ANMF', Buffer.concat([Buffer.alloc(16), repeat(riffChunk('junk'), TEN - 100)]))),
  'webp many frames': () => webp(repeat(riffChunk('ANMF', Buffer.concat([Buffer.alloc(16), riffChunk('junk'), riffChunk('ALPH')])))),
  'avif one item, many extents, many data boxes': () => table(1, 49_000, 95_000),
  'avif within the limits': () => table(32, 125, 63, 'Exif'),
  'avif many items': () => table(1000, 4, 63),
  'avif many boxes': () => Buffer.concat([FTYP, box('meta', full()), repeat(box('free'), TEN - 100)]),
  'avif many properties': () => meta(box('iprp', box('ipco', repeat(box('udes', full(), Buffer.from('abcd')), 4900 * 16)))),
  'avif huge table': () => meta(box('iinf', full(), Buffer.from(u16(1))), box('iloc', full(1), Buffer.from([0x44, 0]), Buffer.from(u16(65535)), Buffer.alloc(TEN - 1000))),
  'avif huge XMP item': () => hugeItem('mime'),
  'avif huge EXIF item': () => hugeItem('Exif'),
};
