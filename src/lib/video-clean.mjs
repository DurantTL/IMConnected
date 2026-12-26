// Uploaded video clips (issue #258): an MP4 is rebuilt from a short list of things, nothing decoded or re-encoded.
//   Kept   one H.264 picture track and, when there is one, one AAC sound track, with their sample tables and edit list.
//   Gone   every other box and track (udta, meta, ilst, GPS, chapters, thumbnails, timecode, extra sound tracks), names,
//          dates, the encoder's name, anything appended, and the SEI (and unknown) units inside the picture samples,
//          where encoders and some cameras write settings, serial numbers and places.
// The movie box is written before the sample data, so it plays before it has all arrived. It reads in blocks and waits
// between them, every step is linear, and every count, size and offset is bounded before it is used.
import fs from 'node:fs/promises';
import { Refused, refuse, reader, writer, u32, box, children, one, need, exact, header, table, layout, soundTrack, topBoxes, checkPlaces, secondsOf } from './audio-clean.mjs';

const BLOCK = 256 * 1024;
const MOOV_MAX = 16 * 1024 * 1024;
const SAMPLES_MAX = 500_000;
const SAMPLE_MAX = 16 * 1024 * 1024;
const NALS_MAX = 20_000;
const PICTURE_MAX = 8192;
/** Slices, parameter sets and delimiters. Everything else (SEI above all) is not needed to show the picture. */
const NAL_KEEP = new Set([1, 2, 3, 4, 5, 7, 8, 9, 13, 19]);

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n & 0xffff); return b; };
const full = (type, flags, ...parts) => box(type, u32(flags), ...parts);

/** avcC as far as its own counts reach. */
function avcc(b) {
  // Baseline, Main, Extended and High: 8 bits and ordinary color. Many phones can't play the others.
  if (exact(b, 7)[0] !== 1 || ![66, 77, 88, 100].includes(b[1])) refuse('codec');
  let at = 5;
  const sets = (count) => {
    for (let i = 0; i < count; i++) {
      if (at + 2 > b.length) refuse();
      at += 2 + b.readUInt16BE(at);
      if (at > b.length) refuse();
    }
  };
  at = 6; sets(b[5] & 0x1f);
  const pictures = exact(b, at + 1)[at]; at += 1; sets(pictures);
  // High carries chroma and depth after the sets, and possibly further sets.
  if (b[1] === 100 && at + 4 <= b.length) { const extra = b[at + 3]; at += 4; sets(extra); }
  return b.subarray(0, at);
}

/** The picture description, written again: size, H.264 settings, pixel shape and color. Nothing that names anything. */
function pictureStsd(b) {
  if (exact(b, 8).readUInt32BE(4) !== 1) refuse('codec');
  const [entry] = children(b.subarray(8));
  if (!entry) refuse('codec');
  if (['hvc1', 'hev1', 'dvh1', 'dvhe'].includes(entry.type)) refuse('hevc');
  if (entry.type !== 'avc1' && entry.type !== 'avc3') refuse('codec');
  const e = exact(entry.body, entry.body.length >= 78 ? entry.body.length : 78);
  const width = e.readUInt16BE(24), height = e.readUInt16BE(26);
  if (!width || !height || width > PICTURE_MAX || height > PICTURE_MAX) refuse();
  const inside = children(e.subarray(78));
  const settings = avcc(need(inside, 'avcC'));
  const pasp = one(inside, 'pasp');
  const colr = one(inside, 'colr');
  const color = colr && colr.length >= 10 && ['nclx', 'nclc'].includes(colr.toString('latin1', 0, 4)) ? colr.subarray(0, colr.toString('latin1', 0, 4) === 'nclx' ? 11 : 10) : null;
  const fixed = Buffer.alloc(78);
  fixed.writeUInt16BE(1, 6); // data reference: this file
  fixed.writeUInt16BE(width, 24);
  fixed.writeUInt16BE(height, 26);
  fixed.writeUInt32BE(0x00480000, 28);
  fixed.writeUInt32BE(0x00480000, 32);
  fixed.writeUInt16BE(1, 40); // one frame a sample
  fixed.writeUInt16BE(0x18, 74);
  fixed.writeInt16BE(-1, 76);
  const extra = [box('avcC', settings), ...(pasp ? [box('pasp', exact(pasp, 8))] : []), ...(color ? [box('colr', color)] : [])];
  return { stsd: full('stsd', 0, u32(1), box(entry.type, fixed, ...extra)), width, height, lengthSize: (settings[4] & 3) + 1 };
}

/** The turn a phone records, as one of four; anything else is shown unturned. */
function turnOf(tkhd) {
  const at = tkhd[0] === 1 ? 52 : 40;
  const [a, b, c, d] = [0, 4, 12, 16].map((i) => tkhd.readInt32BE(at + i) / 65536);
  return a === 0 && b === 1 && c === -1 && d === 0 ? 90 : a === -1 && b === 0 && c === 0 && d === -1 ? 180 : a === 0 && b === -1 && c === 1 && d === 0 ? 270 : 0;
}
function matrix(turn, width, height) {
  const out = Buffer.alloc(36);
  const [a, b, c, d, x, y] = turn === 90 ? [0, 1, -1, 0, height, 0] : turn === 180 ? [-1, 0, 0, -1, width, height] : turn === 270 ? [0, -1, 1, 0, 0, width] : [1, 0, 0, 1, 0, 0];
  [a, b, 0, c, d, 0, x, y].forEach((v, i) => out.writeInt32BE((v * 65536) | 0, i * 4));
  out.writeUInt32BE(0x40000000, 32);
  return out;
}

function duration(b, v0, v1) {
  const n = b[0] === 1 ? Number(b.readBigUInt64BE(v1)) : b.readUInt32BE(v0);
  return n > 0xffffffff ? refuse() : n;
}

/** The picture track: what is kept of it, where its samples are now, and how to write its box once they have moved. */
function pictureTrack(trak) {
  const mdia = children(need(trak, 'mdia'));
  const minf = children(need(mdia, 'minf'));
  const stbl = children(need(minf, 'stbl'));
  const dref = one(children(one(minf, 'dinf') ?? Buffer.alloc(0)), 'dref');
  if (dref) for (const r of children(dref.subarray(8))) if (!(r.body.length >= 4 && r.body[3] & 1)) refuse(); // data kept elsewhere
  const picture = pictureStsd(need(stbl, 'stsd'));
  const where = layout(stbl, SAMPLES_MAX);
  const oldSize = (i) => where.uniform || where.sizes.readUInt32BE(12 + i * 4);

  const tkhd = header(need(trak, 'tkhd'), [84, 96]);
  const long = tkhd[0] === 1;
  const id = tkhd.readUInt32BE(long ? 20 : 12);
  const length = duration(tkhd, 20, 28);
  const turn = turnOf(tkhd);
  const w16 = tkhd.readUInt32BE(long ? 88 : 76) || picture.width * 65536, h16 = tkhd.readUInt32BE(long ? 92 : 80) || picture.height * 65536;
  const width = Math.round(w16 / 65536), height = Math.round(h16 / 65536);
  if (width > PICTURE_MAX || height > PICTURE_MAX) refuse();

  const mdhd = header(need(mdia, 'mdhd'), [24, 36]);
  const scale = mdhd.readUInt32BE(mdhd[0] === 1 ? 20 : 12);
  const seconds = secondsOf(mdhd, scale);
  mdhd.fill(0, mdhd.length - 2);
  const elst = one(children(one(trak, 'edts') ?? Buffer.alloc(0)), 'elst');
  const keep = (type, fn) => { const b = one(stbl, type); return b ? [box(type, fn(b))] : []; };
  const rows = (row) => (b) => table(b, row).out;

  /** `newSizes`: a size for every sample; `offsets`: a place for every chunk. */
  const build = (newSizes, offsets) => {
    const stsz = Buffer.alloc(12 + where.samples * 4);
    stsz.writeUInt32BE(where.samples, 8);
    for (let i = 0; i < where.samples; i++) stsz.writeUInt32BE(newSizes[i], 12 + i * 4);
    const stco = Buffer.alloc(8 + offsets.length * 4);
    stco.writeUInt32BE(offsets.length, 4);
    offsets.forEach((o, i) => stco.writeUInt32BE(o, 8 + i * 4));
    return box('trak',
      full('tkhd', 7, Buffer.alloc(8), u32(id), u32(0), u32(length), Buffer.alloc(16), matrix(turn, width, height), u32(w16), u32(h16)),
      ...(elst ? [box('edts', box('elst', table(elst, elst[0] === 1 ? 20 : 12).out))] : []),
      box('mdia',
        box('mdhd', mdhd),
        full('hdlr', 0, u32(0), Buffer.from('vide'), Buffer.alloc(13)),
        box('minf',
          full('vmhd', 1, Buffer.alloc(8)),
          box('dinf', full('dref', 0, u32(1), box('url ', u32(1)))),
          box('stbl',
            picture.stsd,
            box('stts', table(need(stbl, 'stts'), 8).out),
            box('stsc', where.stsc.out),
            box('stsz', stsz),
            box('stco', stco),
            ...keep('ctts', rows(8)),
            ...keep('stss', rows(4)),
          ))));
  };
  const turned = turn === 90 || turn === 270;
  return { build, places: where.places, samples: where.samples, oldSize, lengthSize: picture.lengthSize, id, seconds, width: turned ? height : width, height: turned ? width : height };
}

/** The sample without the units that are not picture: the same buffer when nothing is dropped. */
function pictureUnits(sample, lengthSize) {
  const kept = [];
  let at = 0, whole = true, size = 0, units = 0;
  while (at + lengthSize <= sample.length) {
    const n = sample.readUIntBE(at, lengthSize);
    const end = at + lengthSize + n;
    if (end > sample.length || ++units > NALS_MAX) refuse();
    if (n && NAL_KEEP.has(sample[at + lengthSize] & 0x1f)) { kept.push(sample.subarray(at, end)); size += end - at; }
    else whole = false;
    at = end;
  }
  if (whole && at === sample.length) return sample;
  return kept.length === 1 ? kept[0] : Buffer.concat(kept, size);
}

/** Reading samples already in the block takes no real wait, so the server's other work is let in every few milliseconds. */
function breather() {
  let since = performance.now(), n = 0;
  return () => {
    if (++n % 32 || performance.now() - since < 10) return null;
    return new Promise((next) => setImmediate(() => { since = performance.now(); next(); }));
  };
}

async function exactly(input, at, n) {
  const b = (await input.view(at, n)).subarray(0, n);
  return b.length === n ? b : refuse('cut');
}

/** The sound track's own refusal of its format (MP3 in an MP4, say) is about the sound, not the picture. */
function ofSound(work) {
  try { return work(); } catch (err) { throw err instanceof Refused && err.reason === 'codec' ? new Refused('sound') : err; }
}

async function cleanMp4(input, output) {
  const head = await input.view(0, 12);
  if (head.length < 12 || head.toString('latin1', 4, 8) !== 'ftyp') refuse('type');
  const brand = head.toString('latin1', 8, 12);
  if (brand === 'qt  ') refuse('mov');
  if (/^(?:hei|hev|mif|msf|avi|crx)/.test(brand)) refuse('type'); // a photo
  const { moov, data } = await topBoxes(input, MOOV_MAX);
  const inside = children(moov);
  if (one(inside, 'mvex')) refuse('fragmented');
  let picture = null, sound = null, soundId = 0, otherPicture = null, otherSound = false;
  for (const t of inside.filter((c) => c.type === 'trak')) {
    const trak = children(t.body);
    const mdia = children(need(trak, 'mdia'));
    const handler = exact(need(mdia, 'hdlr'), 12).toString('latin1', 8, 12);
    if (handler !== 'vide' && handler !== 'soun') continue; // text, timecode, metadata: left out
    const stsd = one(children(one(children(one(mdia, 'minf') ?? Buffer.alloc(0)), 'stbl') ?? Buffer.alloc(0)), 'stsd');
    const codec = stsd && stsd.length >= 16 ? stsd.toString('latin1', 12, 16) : '';
    if (handler === 'soun') {
      if (codec !== 'mp4a') otherSound = true;
      else if (!sound) {
        sound = ofSound(() => soundTrack(trak));
        const h = exact(need(trak, 'tkhd'), 24);
        soundId = h.readUInt32BE(h[0] === 1 ? 20 : 12);
      }
    } else if (codec === 'jpeg' || codec === 'png ') continue; // a thumbnail track
    else if (codec === 'avc1' || codec === 'avc3') picture ??= pictureTrack(trak);
    else otherPicture ??= ['hvc1', 'hev1', 'dvh1', 'dvhe'].includes(codec) ? 'hevc' : 'codec';
  }
  if (!picture) refuse(otherPicture ?? 'novideo');
  if (!sound && otherSound) refuse('sound');

  // Every chunk of both tracks, in the order they lie in the file, so reading only goes forward and they stay interleaved.
  const chunks = [
    ...picture.places.map((p, i) => ({ ...p, track: picture, i })),
    ...(sound ? sound.places.map((p, i) => ({ ...p, track: sound, i })) : []),
  ];
  const { total } = checkPlaces(chunks, data);
  if (total > input.size) refuse();
  chunks.sort((a, b) => a.offset - b.offset);

  // First pass: what every picture sample will measure without its extra units.
  const sizes = new Uint32Array(picture.samples), breathe = breather();
  for (const c of chunks) {
    if (c.track !== picture) { c.size = c.length; continue; }
    let at = c.offset, size = 0;
    for (let s = c.first; s < c.first + c.count; s++) {
      const n = picture.oldSize(s);
      if (n > SAMPLE_MAX) refuse();
      sizes[s] = pictureUnits(await exactly(input, at, n), picture.lengthSize).length;
      size += sizes[s];
      at += n;
      const wait = breathe(); if (wait) await wait;
    }
    c.size = size;
  }

  const ftyp = box('ftyp', Buffer.from('isom'), u32(0x200), Buffer.from('isomiso2avc1mp41'));
  const first = header(need(inside, 'mvhd'), [100, 112]);
  const scale = first.readUInt32BE(first[0] === 1 ? 20 : 12), movieLength = duration(first, 16, 24);
  const nextId = Math.max(picture.id, soundId) + 1; // only the tracks that are kept
  const mvhd = full('mvhd', 0, Buffer.alloc(8), u32(scale), u32(movieLength), u32(0x10000), u16(0x100), Buffer.alloc(10), matrix(0, 0, 0), Buffer.alloc(24), u32(nextId));
  const rebuild = (offsets) => box('moov', mvhd, picture.build(sizes, offsets.picture), ...(sound ? [ofSound(() => sound.build(offsets.sound))] : []));
  const offsets = { picture: new Array(picture.places.length).fill(0), sound: new Array(sound?.places.length ?? 0).fill(0) };
  const moovLength = rebuild(offsets).length;
  let next = ftyp.length + moovLength + 8, written = 0;
  for (const c of chunks) {
    (c.track === picture ? offsets.picture : offsets.sound)[c.i] = next;
    next += c.size;
    written += c.size;
  }
  if (next > 0xffffffff) refuse();
  await output.write(ftyp);
  await output.write(rebuild(offsets));
  await output.write(Buffer.concat([u32(written + 8), Buffer.from('mdat')]));

  // Second pass: copy, gathering small samples into one write. They are copied into one block, so a few bytes kept of a
  // large sample never hold the rest of it in memory.
  const block = Buffer.allocUnsafe(BLOCK);
  let held = 0;
  const flush = async () => { if (held) await output.write(block.subarray(0, held)); held = 0; };
  const put = async (b) => {
    if (held + b.length > BLOCK) await flush();
    if (b.length >= BLOCK) await output.write(b);
    else { b.copy(block, held); held += b.length; }
  };
  for (const c of chunks) {
    let at = c.offset;
    if (c.track === picture) {
      for (let s = c.first; s < c.first + c.count; s++) {
        const n = picture.oldSize(s);
        const out = pictureUnits(await exactly(input, at, n), picture.lengthSize);
        if (out.length !== sizes[s]) refuse('cut'); // the file changed under us
        await put(out);
        at += n;
        const wait = breathe(); if (wait) await wait;
      }
    } else for (let left = c.length; left;) {
      const n = Math.min(BLOCK, left);
      await put(await exactly(input, at, n));
      at += n;
      left -= n;
    }
  }
  await flush();
  return { seconds: picture.seconds, width: picture.width, height: picture.height, sound: !!sound };
}

/**
 * Write the cleaned copy of the clip at `from` to `to` (which must not exist).
 * Returns { ok: true, seconds, width, height, sound, bytes, sha256 } or { ok: false, reason } with reason 'type' (not an MP4),
 * 'mov', 'unreadable', 'cut', 'hevc', 'codec' (not H.264 every phone can play), 'sound' (not AAC),
 * 'novideo' or 'fragmented'. Disk errors are thrown. `to` is removed on any failure.
 *
 * @returns {Promise<{ ok: true, seconds: number, width: number, height: number, sound: boolean, bytes: number, sha256: string } | { ok: false, reason: string }>}
 */
export async function cleanVideo(from, to) {
  const source = await fs.open(from, 'r');
  let target = null;
  try {
    const { size } = await source.stat();
    target = await fs.open(to, 'wx', 0o600);
    const output = writer(target);
    const out = await cleanMp4(reader(source, size), output);
    return { ok: true, ...out, seconds: Math.max(1, Math.round(out.seconds)), ...output.result() };
  } catch (err) {
    if (target) await fs.rm(to, { force: true });
    if (err instanceof Refused) return { ok: false, reason: err.reason };
    if (err instanceof RangeError) return { ok: false, reason: 'unreadable' };
    throw err;
  } finally {
    await source.close();
    await target?.close();
  }
}
