// Uploaded recordings (issue #257): what a file is, is decided by its bytes, and everything that is not sound is left
// behind. Nothing is decoded or re-encoded: MP3 frames and AAC samples are copied byte for byte.
//   MP3  the frames only. ID3v1/v2, APE, Lyrics3, cover art, junk and trailing data are not copied.
//   M4A  rebuilt as ftyp + moov + mdat from a short list of boxes, each cut to the length it says it has, with names and
//        dates blanked; mdat holds only the sound track's chunks, and stco/co64 point at their new places.
// Pure apart from the two file paths given. It reads in blocks and waits between them, so a large file never holds the
// server's one thread for long; every step is linear.
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';

const BLOCK = 256 * 1024;
/** What may be skipped in an MP3 besides tags (junk between frames and after them) before the file is not trusted. */
const JUNK_MAX = 12 * 1024 * 1024;
const MOOV_MAX = 8 * 1024 * 1024;
const SAMPLES_MAX = 2_000_000;
const CHUNKS_MAX = 100_000;
const BOXES_MAX = 2000;

export class Refused extends Error {
  constructor(reason) { super(reason); this.reason = reason; }
}
export const refuse = (reason = 'unreadable') => { throw new Refused(reason); };

/** Positional reads through one block, for code that walks forward. */
export function reader(handle, size) {
  let start = 0, data = Buffer.alloc(0);
  /** At least `n` bytes from `at` (fewer only at the end of the file). */
  async function view(at, n) {
    if (at < start || at + n > start + data.length) {
      const want = Math.max(0, Math.min(size - at, Math.max(n, BLOCK)));
      const buffer = Buffer.allocUnsafe(want);
      let got = 0;
      while (got < want) {
        const { bytesRead } = await handle.read(buffer, got, want - got, at + got);
        if (!bytesRead) break;
        got += bytesRead;
      }
      start = at;
      data = buffer.subarray(0, got);
    }
    return data.subarray(at - start);
  }
  return { view, size };
}

/** Output with a running hash of everything written. */
export function writer(handle) {
  const hash = createHash('sha256');
  let bytes = 0;
  return {
    async write(buffer) {
      hash.update(buffer);
      let done = 0;
      while (done < buffer.length) done += (await handle.write(buffer, done, buffer.length - done, bytes + done)).bytesWritten;
      bytes += buffer.length;
    },
    result: () => ({ bytes, sha256: hash.digest('hex') }),
  };
}

// ---- MP3 ----

const BITRATES = { 1: [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], 2: [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] };
const RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

/** A layer III frame header at `b[i]`, or null. `kind` is what every following frame must share. */
function frameAt(b, i) {
  if (i + 4 > b.length || b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return null;
  const version = (b[i + 1] >> 3) & 3, layer = (b[i + 1] >> 1) & 3, rateIndex = b[i + 2] >> 4, sample = (b[i + 2] >> 2) & 3;
  if (version === 1 || layer !== 1 || rateIndex === 0 || rateIndex === 15 || sample === 3) return null;
  const rate = RATES[version][sample];
  const bitrate = BITRATES[version === 3 ? 1 : 2][rateIndex - 1] * 1000;
  const length = Math.floor(((version === 3 ? 144 : 72) * bitrate) / rate) + ((b[i + 2] >> 1) & 1);
  return { kind: (version << 4) | sample, length, rate, samples: version === 3 ? 1152 : 576, mono: b[i + 3] >> 6 === 3, version };
}

/** The bytes an ID3v2 or APEv2 tag starting at `b[0]` takes, or 0. */
function tagLength(b) {
  if (b.length >= 10 && b.toString('latin1', 0, 3) === 'ID3' && b[3] < 0xff && b[4] < 0xff && !((b[6] | b[7] | b[8] | b[9]) & 0x80)) {
    return 10 + ((b[6] << 21) | (b[7] << 14) | (b[8] << 7) | b[9]) + (b[5] & 0x10 ? 10 : 0);
  }
  if (b.length >= 32 && b.toString('latin1', 0, 8) === 'APETAGEX') return 32 + (b.readUInt32LE(20) & 0x20000000 ? b.readUInt32LE(12) : 0);
  return 0;
}

/** Where the sound can end: the tags kept at the end of a file are cut off first, so nothing inside them reads as a frame. */
async function beforeEndTags(input) {
  let end = input.size;
  for (let round = 0; round < 8; round++) {
    const was = end;
    const last = async (n) => (end >= n ? (await input.view(end - n, n)).subarray(0, n) : Buffer.alloc(0));
    if ((await last(128)).toString('latin1', 0, 3) === 'TAG') end -= 128;
    if ((await last(227)).toString('latin1', 0, 4) === 'TAG+') end -= 227;
    const ape = await last(32);
    if (ape.length && ape.toString('latin1', 0, 8) === 'APETAGEX') {
      const length = ape.readUInt32LE(12) + (ape.readUInt32LE(20) & 0x80000000 ? 32 : 0);
      if (length >= 32 && length <= end) end -= length;
    }
    const lyrics = (await last(15)).toString('latin1');
    if (lyrics.endsWith('LYRICS200') && /^\d{6}/.test(lyrics) && Number(lyrics.slice(0, 6)) + 15 <= end) end -= Number(lyrics.slice(0, 6)) + 15;
    if (end === was) break;
  }
  return end;
}

async function cleanMp3(input, output) {
  const end = await beforeEndTags(input);
  let at = 0, junk = 0, frames = 0, seconds = 0, first = null;
  for (let tags = 0; tags < 16; tags++) {
    const length = tagLength(await input.view(at, 32));
    if (!length) break;
    at += length;
  }
  while (at + 4 <= end) {
    // Room for the largest frame and the header after it, so a candidate can always be checked.
    const block = await input.view(at, Math.min(BLOCK, end - at));
    const limit = Math.min(block.length, end - at);
    const lastBlock = at + limit >= end;
    let i = 0, run = 0;
    const flush = async (upTo) => { if (upTo > run) await output.write(block.subarray(run, upTo)); };
    while (i + 4 <= limit) {
      const f = frameAt(block, i);
      const fits = f && (!first || f.kind === first.kind);
      if (fits && i + f.length > limit) break; // cut by the block, or a last frame cut off by the end of the file
      if (fits) {
        // In step: the next frame follows at once. Out of step (junk before this one) it must be followed by another.
        const next = frameAt(block, i + f.length);
        const sure = (first && run < i) || (next && next.kind === f.kind) || (lastBlock && i + f.length >= limit - 3) || frames > 0 && run < i;
        if (sure) {
          if (!first) first = f;
          if (frames === 0) {
            const side = f.version === 3 ? (f.mono ? 17 : 32) : f.mono ? 9 : 17;
            const mark = block.toString('latin1', i + 4 + side, i + 8 + side);
            if (mark !== 'Xing' && mark !== 'Info') seconds += f.samples / f.rate;
          } else seconds += f.samples / f.rate;
          frames++;
          i += f.length;
          continue;
        }
        if (!next && i + f.length + 4 > limit && !lastBlock) break;
      }
      // Not a frame here: keep what is in step so far and look further on.
      await flush(i);
      const skip = tagLength(block.subarray(i));
      if (skip) i += skip;
      else {
        let j = block.indexOf(0xff, i + 1);
        if (j < 0 || j > limit) j = limit;
        junk += j - i;
        i = j;
      }
      run = i;
      if (junk > JUNK_MAX) refuse();
    }
    await flush(Math.min(i, limit));
    if (i === 0 || (lastBlock && i + 4 > limit)) {
      if (i === 0 && !lastBlock) refuse(); // never happens with a block this size; never loop
      at += i;
      break;
    }
    at += i;
    if (lastBlock && i < limit) { at = end; break; } // a cut-off last frame is left behind
  }
  if (frames < 3) refuse();
  if (end - at > JUNK_MAX) refuse();
  return { ext: 'mp3', seconds };
}

// ---- MP4 (M4A) ----

export const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
export const box = (type, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]);
};

/** The boxes directly inside `b`. Anything that does not add up refuses the file. */
export function children(b) {
  const out = [];
  let at = 0;
  while (at + 8 <= b.length) {
    const size = b.readUInt32BE(at);
    if (size < 8 || at + size > b.length || out.length >= BOXES_MAX) refuse();
    out.push({ type: b.toString('latin1', at + 4, at + 8), body: b.subarray(at + 8, at + size) });
    at += size;
  }
  return out;
}
export const one = (list, type) => list.find((c) => c.type === type)?.body;
export const need = (list, type) => one(list, type) ?? refuse();
/** `b` cut to `n` bytes: never more than the box's own fields say it holds. */
export const exact = (b, n) => (b.length >= n ? b.subarray(0, n) : refuse());

/** mvhd, tkhd and mdhd with their creation and change times blanked. */
export function header(b, sizes) {
  const version = exact(b, 4)[0];
  if (version > 1) refuse();
  const out = Buffer.from(exact(b, sizes[version]));
  out.fill(0, 4, 4 + (version ? 16 : 8));
  return out;
}

/** A full box holding a count and that many rows of `row` bytes. */
export function table(b, row) {
  const count = exact(b, 8).readUInt32BE(4);
  if (count > SAMPLES_MAX) refuse();
  return { count, out: exact(b, 8 + count * row) };
}

/** One MPEG-4 descriptor at `at`: its tag, body and where the next starts. */
function descriptor(b, at) {
  if (at + 2 > b.length) refuse();
  const tag = b[at++];
  let length = 0;
  for (let i = 0; i < 4; i++) {
    if (at >= b.length) refuse();
    const byte = b[at++];
    length = (length << 7) | (byte & 0x7f);
    if (!(byte & 0x80)) break;
  }
  if (at + length > b.length) refuse();
  return { tag, body: b.subarray(at, at + length), next: at + length };
}
const describe = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag, body.length]), body]);
};

/** The decoder settings, written again from the few values a player needs. AAC only. */
function esds(b) {
  const es = descriptor(exact(b, b.length), 4);
  if (es.tag !== 3 || es.body.length < 3 || es.body[2] & 0x40) refuse(); // a URL flag points outside the file
  const flags = es.body[2];
  let at = 3 + (flags & 0x80 ? 2 : 0) + (flags & 0x20 ? 2 : 0);
  const config = descriptor(es.body, at);
  if (config.tag !== 4 || config.body.length < 13) refuse();
  if (![0x40, 0x66, 0x67, 0x68].includes(config.body[0])) refuse('codec');
  const specific = config.body.length > 13 ? descriptor(config.body, 13) : null;
  if (specific && (specific.tag !== 5 || specific.body.length > 64)) refuse();
  const inner = describe(4, Buffer.from([config.body[0], 0x15]), config.body.subarray(2, 13), ...(specific ? [describe(5, specific.body)] : []));
  return box('esds', u32(0), describe(3, Buffer.from([0, 0, 0]), inner, describe(6, Buffer.from([2]))));
}

function stsd(b) {
  if (exact(b, 8).readUInt32BE(4) !== 1) refuse('codec');
  const [entry] = children(b.subarray(8));
  if (!entry || entry.type !== 'mp4a') refuse('codec');
  const e = entry.body;
  const version = exact(e, 28).readUInt16BE(8);
  if (version > 1) refuse('codec');
  const inside = children(e.subarray(version ? 44 : 28));
  const wave = one(inside, 'wave');
  const settings = one(inside, 'esds') ?? (wave && one(children(wave), 'esds'));
  if (!settings) refuse('codec');
  const fixed = Buffer.alloc(28);
  fixed.writeUInt16BE(1, 6); // data reference: this file
  e.copy(fixed, 16, 16, 20); // channels and sample size
  e.copy(fixed, 24, 24, 28); // sample rate
  return box('stsd', u32(0), u32(1), box('mp4a', fixed, esds(settings)));
}

/** Where a track's samples are: the size table, and each chunk's place with the samples it holds. */
export function layout(stbl, most = SAMPLES_MAX) {
  if (one(stbl, 'stz2')) refuse();
  const stsz = need(stbl, 'stsz');
  const uniform = exact(stsz, 12).readUInt32BE(4), samples = stsz.readUInt32BE(8);
  if (!samples || samples > most) refuse();
  const sizes = uniform ? stsz.subarray(0, 12) : exact(stsz, 12 + samples * 4);
  const stsc = table(need(stbl, 'stsc'), 12);
  const wide = !one(stbl, 'stco');
  const chunks = table(need(stbl, wide ? 'co64' : 'stco'), wide ? 8 : 4);
  if (!chunks.count || chunks.count > CHUNKS_MAX || !stsc.count) refuse();
  const places = [];
  let sample = 0, run = 0;
  for (let c = 0; c < chunks.count; c++) {
    while (run + 1 < stsc.count && stsc.out.readUInt32BE(8 + (run + 1) * 12) <= c + 1) run++;
    if (run === 0 && stsc.out.readUInt32BE(8) !== 1) refuse();
    const per = stsc.out.readUInt32BE(8 + run * 12 + 4);
    if (!per || sample + per > samples) refuse();
    let length = 0;
    if (uniform) length = uniform * per;
    else for (let i = sample; i < sample + per; i++) length += sizes.readUInt32BE(12 + i * 4);
    const offset = wide ? Number(chunks.out.readBigUInt64BE(8 + c * 8)) : chunks.out.readUInt32BE(8 + c * 4);
    places.push({ offset, length, first: sample, count: per });
    sample += per;
  }
  if (sample !== samples) refuse();
  return { uniform, samples, sizes, stsc, places };
}

/** The length a media header states, or 0 when it says "unknown" or anything longer than a day (it is only shown). */
export function secondsOf(mdhd, scale) {
  const n = mdhd[0] === 1 ? Number(mdhd.readBigUInt64BE(24)) : mdhd.readUInt32BE(16);
  const seconds = scale && !(mdhd[0] !== 1 && n === 0xffffffff) ? n / scale : 0;
  return seconds <= 86_400 ? seconds : 0;
}

/** A sound track: its rebuilt boxes, and where its chunks are in the old file. `offsets` are filled in by the caller. */
export function soundTrack(trak) {
  const mdia = children(need(trak, 'mdia'));
  const minf = children(need(mdia, 'minf'));
  const stbl = children(need(minf, 'stbl'));
  const dref = one(children(one(minf, 'dinf') ?? Buffer.alloc(0)), 'dref');
  if (dref) for (const r of children(dref.subarray(8))) if (!(r.body.length >= 4 && r.body[3] & 1)) refuse(); // data kept elsewhere
  const { sizes, stsc, places } = layout(stbl);

  const mdhd = header(need(mdia, 'mdhd'), [24, 36]);
  const long = mdhd[0] === 1;
  const scale = mdhd.readUInt32BE(long ? 20 : 12);
  const seconds = secondsOf(mdhd, scale);
  mdhd.fill(0, mdhd.length - 2); // pre_defined
  const elst = one(children(one(trak, 'edts') ?? Buffer.alloc(0)), 'elst');
  const keep = (type, fn) => { const b = one(stbl, type); return b ? [box(type, fn(b))] : []; };
  const rows = (row) => (b) => table(b, row).out;

  const build = (offsets) => {
    const stco = Buffer.alloc(8 + offsets.length * 4);
    stco.writeUInt32BE(offsets.length, 4);
    offsets.forEach((o, i) => stco.writeUInt32BE(o, 8 + i * 4));
    return box('trak',
      box('tkhd', header(need(trak, 'tkhd'), [84, 96])),
      ...(elst ? [box('edts', box('elst', table(elst, elst[0] === 1 ? 20 : 12).out))] : []),
      box('mdia',
        box('mdhd', mdhd),
        box('hdlr', u32(0), u32(0), Buffer.from('soun'), Buffer.alloc(13)),
        box('minf',
          box('smhd', Buffer.alloc(8)),
          box('dinf', box('dref', u32(0), u32(1), box('url ', u32(1)))),
          box('stbl',
            stsd(need(stbl, 'stsd')),
            box('stts', table(need(stbl, 'stts'), 8).out),
            box('stsc', stsc.out),
            box('stsz', sizes),
            box('stco', stco),
            ...keep('ctts', rows(8)),
            ...keep('stss', rows(4)),
          ))));
  };
  return { build, places, seconds };
}

/** The top-level boxes: the movie box (whole, at most `moovMax`) and where the sample data lies. Nothing else is read. */
export async function topBoxes(input, moovMax) {
  let at = 0, moov = null, boxes = 0;
  const data = [];
  while (at + 8 <= input.size) {
    const head = await input.view(at, 16);
    let size = head.readUInt32BE(0), start = 8;
    const type = head.toString('latin1', 4, 8);
    if (size === 1 && head.length >= 16) { size = Number(head.readBigUInt64BE(8)); start = 16; }
    else if (size === 0) size = input.size - at;
    if (++boxes > BOXES_MAX) refuse();
    if (size < start || at + size > input.size) {
      // Junk after a whole file is left behind; a cut-off box that matters refuses it.
      if (moov && data.length && !['mdat', 'moov', 'moof'].includes(type)) break;
      refuse('cut');
    }
    if (type === 'moof') refuse('fragmented');
    if (type === 'mdat') data.push({ start: at + start, end: at + size });
    if (type === 'moov') {
      if (moov || size > moovMax) refuse();
      moov = Buffer.from((await input.view(at + start, size - start)).subarray(0, size - start));
    }
    at += size;
  }
  if (!moov || !data.length) refuse('cut');
  return { moov, data };
}

/** Every chunk must lie inside the sample data and no two may share bytes, so a copy is never larger than the file. */
export function checkPlaces(places, data) {
  const ordered = [...places].sort((a, b) => a.offset - b.offset);
  let d = 0, reached = 0, total = 0;
  data.sort((a, b) => a.start - b.start);
  for (const p of ordered) {
    while (d < data.length && data[d].end < p.offset + p.length) d++;
    if (d >= data.length || p.offset < data[d].start || p.offset < reached) refuse('cut');
    reached = p.offset + p.length;
    total += p.length;
  }
  return { ordered, total };
}

async function cleanMp4(input, output, copyFrom) {
  const { moov, data } = await topBoxes(input, MOOV_MAX);
  const inside = children(moov);
  if (one(inside, 'mvex')) refuse('fragmented');
  let track = null, trackSource = null;
  for (const t of inside.filter((c) => c.type === 'trak')) {
    const trak = children(t.body);
    const mdia = children(need(trak, 'mdia'));
    const handler = exact(need(mdia, 'hdlr'), 12).toString('latin1', 8, 12);
    if (handler === 'soun' && !track) { track = soundTrack(trak); trackSource = trak; }
    if (handler === 'vide') {
      const table_ = one(children(one(children(one(mdia, 'minf') ?? Buffer.alloc(0)), 'stbl') ?? Buffer.alloc(0)), 'stsd');
      // Pictures shown beside a recording (chapter art) are simply left out; a film is refused.
      if (!table_ || table_.length < 16 || !['jpeg', 'png '].includes(table_.toString('latin1', 12, 16))) refuse('video');
    }
  }
  if (!track || !trackSource) refuse();

  const places = track.places;
  const { total } = checkPlaces(places, data);

  const ftyp = box('ftyp', Buffer.from('M4A '), u32(0), Buffer.from('M4A mp42isom'));
  const movie = header(need(inside, 'mvhd'), [100, 112]);
  const rebuild = (offsets) => box('moov', box('mvhd', movie), track.build(offsets));
  const moovLength = rebuild(places.map(() => 0)).length;
  let next = ftyp.length + moovLength + 8;
  const offsets = places.map((p) => { const o = next; next += p.length; return o; });
  if (next > 0xffffffff) refuse();
  await output.write(ftyp);
  await output.write(rebuild(offsets));
  await output.write(Buffer.concat([u32(total + 8), Buffer.from('mdat')]));
  // Chunks that lie side by side are copied together.
  for (let i = 0; i < places.length;) {
    let from = places[i].offset, length = places[i].length;
    for (i++; i < places.length && places[i].offset === from + length && length < BLOCK; i++) length += places[i].length;
    while (length) {
      const part = (await copyFrom.view(from, Math.min(BLOCK, length))).subarray(0, length);
      if (!part.length) refuse('cut');
      await output.write(part);
      from += part.length;
      length -= part.length;
    }
  }
  return { ext: 'm4a', seconds: track.seconds };
}

/** MP4 by its `ftyp`; MP3 by an ID3 tag or a frame at (or after a little padding from) the start. Null otherwise. */
export function audioKind(head) {
  // A photo from a phone (HEIC, AVIF) starts the same way.
  if (head.length >= 12 && head.toString('latin1', 4, 8) === 'ftyp') return /^(?:hei|hev|mif|msf|avi)/.test(head.toString('latin1', 8, 12)) ? null : 'm4a';
  if (head.toString('latin1', 0, 3) === 'ID3') return 'mp3';
  let i = 0;
  while (i < head.length && i < 4096 && head[i] === 0) i++;
  return frameAt(head, i) ? 'mp3' : null;
}

/**
 * Write the cleaned copy of the recording at `from` to `to` (which must not exist).
 * Returns { ok: true, ext, seconds, bytes, sha256 } or { ok: false, reason } with reason 'type' (not MP3 or M4A),
 * 'unreadable', 'cut', 'codec' (not AAC), 'video' or 'fragmented'. Disk errors are thrown. `to` is removed on any failure.
 *
 * @returns {Promise<{ ok: true, ext: 'mp3' | 'm4a', seconds: number, bytes: number, sha256: string } | { ok: false, reason: string }>}
 */
export async function cleanAudio(from, to) {
  const source = await fs.open(from, 'r');
  let target = null;
  try {
    const { size } = await source.stat();
    const input = reader(source, size);
    const kind = audioKind(await input.view(0, 8192));
    if (!kind) return { ok: false, reason: 'type' };
    target = await fs.open(to, 'wx', 0o600);
    const output = writer(target);
    const out = kind === 'mp3' ? await cleanMp3(input, output) : await cleanMp4(input, output, reader(source, size));
    return { ok: true, ext: out.ext, seconds: Math.max(1, Math.round(out.seconds)), ...output.result() };
  } catch (err) {
    if (target) await fs.rm(to, { force: true });
    // A field read past a box, or a number too large to be one, is a file that can't be read.
    if (err instanceof Refused) return { ok: false, reason: err.reason };
    if (err instanceof RangeError) return { ok: false, reason: 'unreadable' };
    throw err;
  } finally {
    await source.close();
    await target?.close();
  }
}
