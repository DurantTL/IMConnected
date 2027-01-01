#!/usr/bin/env node
// Video in stories (issue #258): the cleaner, the captions, the module rules, the built server and a browser. Every clip and
// picture is made up here from bytes (real H.264, as raw macroblocks); nothing is downloaded. Synthetic data only, in a
// throwaway DATA_DIR. npm run build first.
// [PORT=31400] [MAIN_DIR=<built previous release>] [PLAYWRIGHT_ROOT=<folder>] [CHROMIUM_PATH=<browser>] [CHROMIUM_NO_SANDBOX=1] [SHOTS=<folder>] node scripts/test-story-video.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { cleanVideo } from '../src/lib/video-clean.mjs';
import { cleanCaptions, captionsText } from '../src/lib/captions.ts';
import { normalizeStoryBlocks, escapeStoryBlocks, unescapeStoryBlockPlainText, storyBlocksToMarkdown, storyBlockPhotos, mapStoryPhotos } from '../src/lib/story-blocks.ts';
import { allowSlowUploads } from '../src/lib/slow-uploads.ts';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { createMediaArchive, extractMediaArchive } from '../src/lib/db/backup-core.mjs';
import { withoutEntranceScript } from './without-entrance-script.mjs';
import { findPlaywright } from './test-browser.mjs';
import { previewAnswer } from './preview-answer.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require_ = process.env.PLAYWRIGHT_ROOT ? createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'package.json')) : createRequire(import.meta.url);
const { chromium } = findPlaywright('this suite') ?? process.exit(0);
const PORT = Number(process.env.PORT || 31400);
const STUDIO = 'synthetic-studio-token-0123456789abcdef';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-video-'));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-video-files-'));
const shots = process.env.SHOTS ? path.resolve(process.env.SHOTS) : '';
if (shots) fs.mkdirSync(shots, { recursive: true });
let checks = 0;
const check = (label, condition, extra = '') => { assert.ok(condition, `${label} ${extra}`); checks++; console.log(`PASS ${label}`); };
const sha = (b) => createHash('sha256').update(b).digest('hex');

// ---- made-up H.264 ----
const SECRET = 'SECRET-41.0N-93.0W-camera-serial';
function bits() {
  const out = []; let cur = 0, n = 0;
  const bit = (b) => { cur = (cur << 1) | b; if (++n === 8) { out.push(cur); cur = 0; n = 0; } };
  const u = (v, len) => { for (let i = len - 1; i >= 0; i--) bit((v >> i) & 1); };
  const ue = (v) => { const x = v + 1, len = 32 - Math.clz32(x); u(0, len - 1); u(x, len); };
  return { u, ue, align: () => { while (n) bit(0); }, byte: (b) => u(b, 8), done: () => { bit(1); while (n) bit(0); return Buffer.from(out); } };
}
/** Start-code emulation prevention, then the NAL header. */
function nal(header, rbsp) {
  const out = [header]; let zeros = 0;
  for (const b of rbsp) { if (zeros >= 2 && b <= 3) { out.push(3); zeros = 0; } out.push(b); zeros = b === 0 ? zeros + 1 : 0; }
  return Buffer.from(out);
}
const MB_W = 8, MB_H = 5; // 128 x 80
const WIDTH = MB_W * 16, HEIGHT = MB_H * 16;
const sps = () => { const w = bits(); w.byte(66); w.byte(0xc0); w.byte(30); w.ue(0); w.ue(0); w.ue(2); w.ue(1); w.u(0, 1); w.ue(MB_W - 1); w.ue(MB_H - 1); w.u(1, 1); w.u(1, 1); w.u(0, 1); w.u(0, 1); return nal(0x67, w.done()); };
const pps = () => { const w = bits(); w.ue(0); w.ue(0); w.u(0, 1); w.u(0, 1); w.ue(0); w.ue(0); w.ue(0); w.u(0, 1); w.u(0, 2); w.ue(0); w.ue(0); w.ue(0); w.u(0, 1); w.u(0, 1); w.u(0, 1); return nal(0x68, w.done()); };
/** One whole picture, every macroblock sent as it is (I_PCM), in a shade that moves. */
function picture(i) {
  const w = bits();
  w.ue(0); w.ue(7); w.ue(0); w.u(0, 4); w.ue(i % 2); w.u(0, 1); w.u(0, 1); w.ue(0);
  for (let m = 0; m < MB_W * MB_H; m++) {
    w.ue(25); w.align();
    for (let p = 0; p < 256; p++) w.byte(40 + ((m * 11 + i * 9) % 180));
    for (let p = 0; p < 64; p++) w.byte(110);
    for (let p = 0; p < 64; p++) w.byte(150);
  }
  return nal(0x65, w.done());
}
const sized = (unit) => Buffer.concat([u32(unit.length), unit]);
const sei = () => sized(nal(0x06, Buffer.concat([Buffer.from([5, 32]), Buffer.from(SECRET), Buffer.from([0x80])])));

// ---- made-up MP4 ----
function u32(n) { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; }
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const box = (type, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]); };
const full = (type, ...parts) => box(type, u32(0), ...parts);
const times = () => Buffer.concat([u32(0xdeadbeef), u32(0xdeadbeef)]);
const matrix = (turn) => { const [a, b, c, d] = turn === 90 ? [1, 0, 0, 0].map((_, i) => [0, 1, -1, 0][i]) : [1, 0, 0, 1]; const out = Buffer.alloc(36); [a, b, 0, c, d, 0, 0, 0].forEach((v, i) => out.writeInt32BE(v * 65536, i * 4)); out.writeUInt32BE(0x40000000, 32); return out; };
const FRAMES = 60, PER_CHUNK = 6, RATE = 10; // 6 seconds
const picSample = (i) => Buffer.concat([sei(), sized(picture(i))]);
const sndSample = (i) => Buffer.alloc(20 + (i % 3), (i % 200) + 1);
const desc = (tag, body) => Buffer.concat([Buffer.from([tag, body.length]), body]);
const esds = () => full('esds', desc(3, Buffer.concat([Buffer.from([0, 0, 0]), desc(4, Buffer.concat([Buffer.from([0x40, 0x15, 0, 0, 0, 0, 1, 0xf4, 0, 0, 1, 0xf4, 0]), desc(5, Buffer.from([0x12, 0x10]))])), desc(6, Buffer.from([2]))])));

function entry(codec) {
  const fixed = Buffer.alloc(78);
  fixed.writeUInt16BE(1, 6); fixed.writeUInt16BE(WIDTH, 24); fixed.writeUInt16BE(HEIGHT, 26);
  fixed.writeUInt32BE(0x00480000, 28); fixed.writeUInt32BE(0x00480000, 32); fixed.writeUInt16BE(1, 40);
  fixed.write(SECRET.slice(0, 30), 43); fixed.writeUInt16BE(0x18, 74); fixed.writeInt16BE(-1, 76);
  const s = sps(), p = pps();
  return box(codec, fixed, box('avcC', Buffer.from([1, 66, 0xc0, 30, 0xff, 0xe1]), u16(s.length), s, Buffer.from([1]), u16(p.length), p), box('uuid', Buffer.from(SECRET)));
}
/**
 * ftyp, free, then moov and mdat in either order and junk after. `extra` boxes go into moov; `codec` renames the picture
 * entry; `sound` adds an AAC (or `soundCodec`) track, interleaved.
 */
function mp4({ moovFirst = false, codec = 'avc1', sound = false, soundCodec = 'mp4a', turn = 0, brand = 'isom', video = true, extra = [], wide = false, shade = 0 } = {}) {
  const tracks = [];
  if (video) tracks.push({ kind: 'vide', count: FRAMES, per: PER_CHUNK, sample: (i) => picSample(i + shade), duration: 1, scale: RATE });
  if (sound) tracks.push({ kind: 'soun', count: 40, per: 4, sample: sndSample, duration: 1024, scale: 8000 });
  for (const t of tracks) t.samples = Array.from({ length: t.count }, (_, i) => t.sample(i));
  const chunks = [];
  for (let c = 0; c < Math.max(...tracks.map((t) => t.count / t.per), 0); c++) for (const t of tracks) if (c * t.per < t.count) chunks.push({ t, body: Buffer.concat(t.samples.slice(c * t.per, (c + 1) * t.per)) });
  const trak = (t, id, offsets) => box('trak',
    full('tkhd', times(), u32(id), u32(0), u32(6000), Buffer.alloc(16), matrix(t.kind === 'vide' ? turn : 0), u32(t.kind === 'vide' ? WIDTH * 65536 : 0), u32(t.kind === 'vide' ? HEIGHT * 65536 : 0)),
    box('mdia',
      full('mdhd', times(), u32(t.scale), u32(t.count * t.duration), u16(0x55c4), u16(0)),
      full('hdlr', u32(0), Buffer.from(t.kind), Buffer.alloc(12), Buffer.from(SECRET + '\0')),
      box('minf',
        t.kind === 'vide' ? full('vmhd', Buffer.alloc(8)) : full('smhd', Buffer.alloc(4)),
        box('dinf', full('dref', u32(1), box('url ', u32(1)))),
        box('stbl',
          full('stsd', u32(1), t.kind === 'vide' ? entry(codec) : box(soundCodec, Buffer.alloc(6), u16(1), Buffer.alloc(8), u16(2), u16(16), Buffer.alloc(4), u32(8000 * 65536), esds())),
          full('stts', u32(1), u32(t.count), u32(t.duration)),
          full('stsc', u32(1), u32(1), u32(t.per), u32(1)),
          full('stsz', u32(0), u32(t.count), ...t.samples.map((s) => u32(s.length))),
          wide ? full('co64', u32(offsets.length), ...offsets.map((o) => Buffer.concat([u32(0), u32(o)]))) : full('stco', u32(offsets.length), ...offsets.map(u32)),
          ...(t.kind === 'vide' ? [full('stss', u32(t.count), ...t.samples.map((_, i) => u32(i + 1)))] : [])))),
    box('udta', box('\xa9xyz', Buffer.from(SECRET))));
  const moov = (offsetsOf) => box('moov',
    full('mvhd', times(), u32(1000), u32(6000), Buffer.alloc(80)),
    ...tracks.map((t, i) => trak(t, i + 1, offsetsOf(t))),
    box('udta', box('meta', u32(0), box('ilst', box('covr', Buffer.from(SECRET))))), ...extra);
  const ftyp = box('ftyp', Buffer.from(brand), u32(0), Buffer.from('isomavc1'));
  const free = box('free', Buffer.from(SECRET));
  const empty = () => new Map(tracks.map((t) => [t, chunks.filter((c) => c.t === t).map(() => 0)]));
  const zeros = empty();
  const length = moov((t) => zeros.get(t)).length;
  let at = ftyp.length + free.length + (moovFirst ? length : 0) + 8;
  const real = new Map(tracks.map((t) => [t, []]));
  for (const c of chunks) { real.get(c.t).push(at); at += c.body.length; }
  const m = moov((t) => real.get(t));
  const mdat = box('mdat', ...chunks.map((c) => c.body));
  return Buffer.concat([ftyp, free, ...(moovFirst ? [m, mdat] : [mdat, m]), Buffer.from('trailing ' + SECRET)]);
}

/** The samples of each track of a file, read through its own tables. */
function tracksOf(file) {
  const kids = (b) => { const out = []; for (let at = 0; at + 8 <= b.length;) { const size = b.readUInt32BE(at); out.push({ type: b.toString('latin1', at + 4, at + 8), body: b.subarray(at + 8, at + size) }); at += size; } return out; };
  const get = (b, ...names) => names.reduce((x, n) => kids(x).find((k) => k.type === n).body, b);
  return kids(get(file, 'moov')).filter((c) => c.type === 'trak').map((c) => {
    const stbl = get(c.body, 'mdia', 'minf', 'stbl');
    const stco = get(stbl, 'stco'), stsz = get(stbl, 'stsz'), stsc = get(stbl, 'stsc');
    const per = stsc.readUInt32BE(12), count = stsz.readUInt32BE(8), samples = [];
    for (let k = 0, n = 0; k < stco.readUInt32BE(4); k++) { let at = stco.readUInt32BE(8 + k * 4); for (let i = 0; i < per && n < count; i++, n++) { const size = stsz.readUInt32BE(12 + n * 4); samples.push(file.subarray(at, at + size)); at += size; } }
    return { handler: get(c.body, 'mdia', 'hdlr').toString('latin1', 8, 12), samples };
  });
}
const PICTURES = Buffer.concat(Array.from({ length: FRAMES }, (_, i) => sized(picture(i)))); // without the SEI units
const SOUNDS = Buffer.concat(Array.from({ length: 40 }, (_, i) => sndSample(i)));

function png(width, height, shade) {
  const crc = (b) => { let c, r = 0xffffffff; for (const x of b) { c = (r ^ x) & 255; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; r = c ^ (r >>> 8); } return (r ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([u32(data.length), body, u32(crc(body))]); };
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set([shade, (x * 255 / width) | 0, (y * 255 / height) | 0], y * (width * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', Buffer.concat([u32(width), u32(height), Buffer.from([8, 2, 0, 0, 0])])), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

let n = 0;
const temp = (bytes) => { const p = path.join(work, `in-${++n}`); fs.writeFileSync(p, bytes); return p; };
const clean = async (bytes) => { const from = temp(bytes), to = from + '.out'; const r = await cleanVideo(from, to); return { ...r, out: r.ok ? fs.readFileSync(to) : null, to }; };
async function longestStall(run) {
  let last = performance.now(), worst = 0;
  const timer = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - last - 5); last = now; }, 5);
  try { await run(); } finally { clearInterval(timer); }
  return worst;
}

// ---- the cleaner ----
for (const moovFirst of [true, false]) {
  for (const [sound, wide] of [[false, false], [true, false], [true, true]]) {
    const r = await clean(mp4({ moovFirst, sound, wide }));
    const where = `moov ${moovFirst ? 'before' : 'after'} mdat${sound ? ', with sound' : ''}${wide ? ', co64' : ''}`;
    check(`${where}: accepted with size and length`, r.ok && r.width === WIDTH && r.height === HEIGHT && Math.round(r.seconds) === 6 && r.sound === sound && r.sha256 === sha(r.out), JSON.stringify([r.ok, r.reason, r.width, r.seconds]));
    const t = tracksOf(r.out);
    check(`${where}: every sample is found through the new offsets, the SEI gone and the rest byte for byte`, Buffer.concat(t[0].samples).equals(PICTURES) && (!sound || Buffer.concat(t[1].samples).equals(SOUNDS)) && t.length === (sound ? 2 : 1));
    check(`${where}: moov first, no names, dates, udta, meta, uuid, free boxes or trailing data`, r.out.indexOf('moov') < r.out.indexOf('mdat') && !r.out.includes('SECRET') && !r.out.includes(u32(0xdeadbeef)) && !['udta', 'ilst', 'uuid', 'free'].some((x) => r.out.includes(Buffer.from(x))));
    check(`${where}: cleaning again gives the same file`, (await clean(r.out)).sha256 === r.sha256);
  }
}
{
  const r = await clean(mp4({ turn: 90 }));
  check('a phone\'s turn is kept and the size is reported as seen', r.ok && r.width === HEIGHT && r.height === WIDTH, `${r.width}x${r.height} ${r.reason}`);
  const extra = [box('trak', box('mdia', full('hdlr', u32(0), Buffer.from('tmcd'), Buffer.alloc(13)))), box('trak', box('mdia', full('hdlr', u32(0), Buffer.from('meta'), Buffer.from(SECRET))))];
  const x = await clean(mp4({ extra }));
  check('timecode and metadata tracks are left out', x.ok && tracksOf(x.out).length === 1 && !x.out.includes('SECRET'), x.reason);
}
function edit(b, change) { change(b); return b; }
{
  const long = await clean(edit(mp4(), (b) => b.writeUInt32BE(0xffffffff, b.indexOf('mdhd') + 20)));
  check('a length of "unknown" is stored as a second, not as a number too large to keep', long.ok && long.seconds === 1, `${long.seconds} ${long.reason}`);
}
const png64 = png(64, 36, 1);
for (const [label, bytes, reason] of [
  ['text', Buffer.from('not a video at all '.repeat(200)), 'type'],
  ['a PNG', png64, 'type'],
  ['an HEIC photo', box('ftyp', Buffer.from('heic'), u32(0)), 'type'],
  ['a MOV', mp4({ brand: 'qt  ' }), 'mov'],
  ['HEVC', mp4({ codec: 'hvc1' }), 'hevc'],
  ['VP9', mp4({ codec: 'vp09' }), 'codec'],
  ['sound that is not AAC', mp4({ sound: true, soundCodec: 'ac-3' }), 'sound'],
  ['MP3 sound in an MP4', edit(mp4({ sound: true }), (b) => { const at = b.indexOf(Buffer.from([0x40, 0x15, 0, 0, 0, 0, 1, 0xf4])); b[at] = 0x6b; }), 'sound'],
  ['10-bit H.264, which many phones can\'t play', edit(mp4(), (b) => { b[b.indexOf('avcC') + 5] = 110; }), 'codec'],
  ['sound only', mp4({ video: false, sound: true }), 'novideo'],
  ['a fragmented file', mp4({ extra: [box('mvex', full('trex', Buffer.alloc(20)))] }), 'fragmented'],
  ['cut in the picture data', mp4({ moovFirst: true }).subarray(0, 20000), 'cut'],
  ['cut before its moov', mp4().subarray(0, 30000), 'cut'],
  ['a box that claims to be huge', Buffer.concat([box('ftyp', Buffer.from('isom'), u32(0)), u32(0x7fffffff), Buffer.from('moov')]), 'cut'],
  ['a moov of nonsense', Buffer.concat([box('ftyp', Buffer.from('isom'), u32(0)), box('moov', Buffer.alloc(64, 0xff)), box('mdat', Buffer.alloc(100))]), 'unreadable'],
  ['an empty file', Buffer.alloc(0), 'type'],
]) {
  const r = await clean(bytes);
  check(`refused: ${label}, and no output is left`, !r.ok && r.reason === reason && !fs.existsSync(r.to), `${r.ok} ${r.reason}`);
}
{
  const base = mp4({ sound: true, moovFirst: true });
  for (let at = 0; at < 4000; at += 41) await clean(base.subarray(0, at));
  for (let i = 0; i < 300; i++) {
    const b = Buffer.from(base);
    b[(i * 97) % 2200] ^= 1 << (i % 8);
    const r = await clean(b);
    if (r.ok) assert.ok(r.out.length <= base.length + 200);
  }
  check('cut-off and bit-flipped files are answered, never thrown', true);
}
{ // Hostile and large files never hold the server's one thread for long.
  const MB = 1024 * 1024;
  const many = (count, body) => Buffer.concat([u32(count), body]);
  const hostile = (stbl) => Buffer.concat([box('ftyp', Buffer.from('isom'), u32(0)), box('moov', full('mvhd', Buffer.alloc(96)), box('trak', full('tkhd', Buffer.alloc(80)), box('mdia', full('mdhd', Buffer.alloc(20)), full('hdlr', u32(0), Buffer.from('vide'), Buffer.alloc(13)), box('minf', box('stbl', full('stsd', u32(1), entry('avc1')), ...stbl))))), box('mdat', Buffer.alloc(8 * MB, 1))]);
  const cases = {
    'half a million samples': () => hostile([full('stts', u32(1), u32(500000), u32(1)), full('stsc', u32(1), u32(1), u32(500000), u32(1)), full('stsz', u32(16), u32(500000)), full('stco', many(1, u32(1000)))]),
    'a huge table of nothing': () => hostile([full('stts', many(1500000, Buffer.alloc(12 * MB))), full('stsc', u32(1), u32(1), u32(1), u32(1)), full('stsz', u32(8), u32(1)), full('stco', u32(1), u32(900))]),
    'millions of tiny units in one sample': () => hostile([full('stts', u32(1), u32(1), u32(1)), full('stsc', u32(1), u32(1), u32(1), u32(1)), full('stsz', u32(8 * MB), u32(1)), full('stco', u32(1), u32(2000))]),
    'a 15 MB moov': () => Buffer.concat([box('ftyp', Buffer.from('isom'), u32(0)), box('moov', Buffer.alloc(15 * MB)), box('mdat', Buffer.alloc(8))]),
    '100,000 empty boxes': () => Buffer.concat([box('ftyp', Buffer.from('isom'), u32(0)), Buffer.concat(Array.from({ length: 100000 }, () => box('free')))]),
  };
  // Samples that really are there, so both passes run over all of them.
  const real = (n, size) => {
    const make = (at) => Buffer.concat([box('ftyp', Buffer.from('isom'), u32(0)), box('moov', full('mvhd', Buffer.alloc(96)), box('trak', full('tkhd', Buffer.alloc(80)), box('mdia', full('mdhd', Buffer.alloc(20)), full('hdlr', u32(0), Buffer.from('vide'), Buffer.alloc(13)), box('minf', box('stbl', full('stsd', u32(1), entry('avc1')), full('stts', u32(1), u32(n), u32(1)), full('stsc', u32(1), u32(1), u32(n), u32(1)), full('stsz', u32(size === 0 ? 0 : size), u32(n), ...(size === 0 ? [Buffer.alloc(n * 4)] : [])), full('stco', u32(1), u32(at)))))))]);
    return Buffer.concat([make(make(0).length + 8), box('mdat', size ? Buffer.concat(Array.from({ length: n }, () => Buffer.concat([u32(size - 4), Buffer.from([0x65]), Buffer.alloc(size - 5)]))) : Buffer.alloc(8))]);
  };
  cases['half a million empty samples that are there'] = () => real(500000, 0);
  cases['half a million tiny samples that are there'] = () => real(500000, 5);
  for (const [label, make] of Object.entries(cases)) {
    const from = temp(make()), to = from + '.out';
    let done;
    const worst = await longestStall(async () => { done = await cleanVideo(from, to); });
    if (/that are there/.test(label)) check(`${label}: accepted, so the whole path was measured`, done.ok, done.reason);
    check(`${label}: longest stall ${worst.toFixed(0)} ms`, worst < 150);
    fs.rmSync(from); fs.rmSync(to, { force: true });
  }
}

// ---- captions ----
const VTT = 'WEBVTT\nKind: captions\n\nSTYLE\n::cue { color: red }\n\nNOTE ' + SECRET + '\n\nintro\n00:00.500 --> 00:02.000 line:0 position:10%\n<v Nobody>Hello <b>there</b> & welcome\n\n00:00:03.000 --> 00:00:04.000\n&lt;script&gt;alert(1)&lt;/script&gt;\n';
const vtt = cleanCaptions(VTT);
check('captions: VTT keeps timed plain text, drops styles, notes, settings and tags, and escapes', vtt === 'WEBVTT\n\n00:00:00.500 --> 00:00:02.000\nHello there &amp; welcome\n\n00:00:03.000 --> 00:00:04.000\n&lt;script&gt;alert(1)&lt;/script&gt;\n', JSON.stringify(vtt));
check('captions: cleaning twice changes nothing', cleanCaptions(vtt) === vtt);
for (const [label, bytes] of [['Windows', Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nJos\u00e9 Mu\u00f1oz\n', 'latin1')], ['UTF-16', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nJosé Muñoz\n', 'utf16le')])], ['UTF-8', Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nJosé Muñoz\n')]]) check(`captions: accents survive a file saved as ${label}`, cleanCaptions(captionsText(bytes)).endsWith('\nJosé Muñoz\n'), captionsText(bytes));
check('captions: SRT becomes VTT', cleanCaptions('1\r\n00:00:01,000 --> 00:00:02,500\r\n{\\an8}First <i>line</i>\r\nSecond\r\n') === 'WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nFirst line\nSecond\n');
for (const [label, text] of [['no cue', 'just words'], ['a bad time', '00:00:xx --> 00:00:02.000\nx'], ['an end before its start', '00:00:05.000 --> 00:00:02.000\nx'], ['a very long line', `00:00:01.000 --> 00:00:02.000\n${'y'.repeat(600)}`], ['too many cues', '00:00:01.000 --> 00:00:02.000\nx\n\n'.repeat(2001)], ['too big', 'x'.repeat(300 * 1024)]]) {
  check(`captions refused: ${label}`, cleanCaptions(text) === null);
}
for (const hostile of ['<'.repeat(250_000), `00:00:01.000 --> 00:00:02.000\n${'<'.repeat(200_000)}`, '00:00:01.000 --> 00:00:02.000' + ' '.repeat(200_000) + 'x', '\n'.repeat(250_000)]) {
  const t = performance.now();
  cleanCaptions(hostile);
  check(`captions: a hostile file is answered in ${(performance.now() - t).toFixed(0)} ms`, performance.now() - t < 150);
}

// ---- how long a body may take ----
{
  const server = http.createServer({ requestTimeout: 400, headersTimeout: 400, connectionsCheckingInterval: 50 }, (req, res) => { req.on('error', () => {}); req.resume().on('end', () => res.end('ok')); });
  allowSlowUploads(server);
  await new Promise((s) => server.listen(PORT + 7, s));
  const slowly = (url) => new Promise((resolve) => {
    const req = http.request({ port: PORT + 7, path: url, method: 'POST' }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', () => resolve('cut off'));
    let left = 10; const timer = setInterval(() => { if (left-- && !req.destroyed) req.write('x'); else { clearInterval(timer); req.end(); } }, 100);
  });
  const [video, other] = await Promise.all([slowly('/api/admin/drafts/12/video'), slowly('/api/admin/drafts/12/save')]);
  check('a video may take longer than the server gives other requests', video === 200 && other === 'cut off', `${video} ${other}`);
  server.closeAllConnections(); server.close();
}

// ---- module rules ----
const KEY = 'a'.repeat(64) + '.mp4', CAP = 'b'.repeat(64) + '.vtt';
const clipBlock = (more = {}) => ({ id: 'clip', type: 'clip', label: 'Synthetic clip', caption: 'Made for a test', credit: 'Synthetic camera', transcript: 'Words that were said.', file: KEY, ...more });
{
  const [b] = normalizeStoryBlocks([clipBlock({ captions: CAP, loop: true, wide: true, seconds: 6, bytes: 100, vw: 128, vh: 80, photoId: 3 })]);
  check('rules: a valid clip is kept as typed', b.file === KEY && b.captions === CAP && b.loop && b.wide && b.photoId === 3 && b.vw === 128);
  for (const [label, more, pattern] of [['a path as the file', { file: '../../x.mp4' }, /./], ['a link instead', { url: 'https://example.org/a.mp4', file: undefined, photoId: undefined }, /./], ['other captions', { captions: 'x.vtt' }, /./], ['a long title', { label: 'x'.repeat(201) }, /title/i], ['a long credit', { credit: 'x'.repeat(121) }, /credit/i]]) {
    let out, error = '';
    try { out = normalizeStoryBlocks([clipBlock(more)])[0]; } catch (e) { error = e.message; }
    check(`rules: ${label} is refused or left out`, error ? pattern.test(error) : !JSON.stringify(out).includes('..') && !(out.url ?? '').includes('a.mp4') && out.captions !== 'x.vtt', `${error} ${JSON.stringify(out)}`);
  }
  assert.throws(() => normalizeStoryBlocks([clipBlock({ top: true }), clipBlock({ id: 'two', top: true })]));
  const [inSection] = (() => { try { return normalizeStoryBlocks([{ id: 's', type: 'section', content: [[clipBlock({ top: true, wide: true })]] }]); } catch { return [null]; } })();
  check('rules: one clip at the top, and none inside a column', inSection === null);
  const poster = normalizeStoryBlocks([clipBlock({ photoId: 7 })]);
  check('rules: the poster is one of the draft\'s photos, listed and mapped with the others', storyBlockPhotos(poster).length === 1 && storyBlockPhotos(normalizeStoryBlocks([clipBlock()])).length === 0 && mapStoryPhotos(poster, () => undefined)[0]?.type === 'clip');
  const hostile = normalizeStoryBlocks([clipBlock({ label: '<b>t</b>', caption: '<i>c</i>', credit: '<u>k</u>', transcript: '<script>x</script>' })]);
  const escaped = escapeStoryBlocks(hostile);
  check('rules: every text is escaped on write and comes back as typed; the transcript is not in the body', !JSON.stringify(escaped).includes('<') && JSON.stringify(unescapeStoryBlockPlainText(escaped)) === JSON.stringify(hostile) && !storyBlocksToMarkdown(hostile).includes('script'));
}

// ---- built server ----
const logs = [];
{ const seed = openDatabase(scratch); runMigrations(seed, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations'))); seed.prepare('INSERT INTO app_state(key,value,updated_at) VALUES(?,?,?)').run('git_adopted_at', new Date().toISOString(), Date.now()); seed.close(); }
const servers = [];
async function start(port, extra = {}, root = ROOT) {
  const base = `http://localhost:${port}`;
  const server = spawn(process.execPath, ['dist/server/entry.mjs'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env,
    HOST: '127.0.0.1', PORT: String(port), DATA_DIR: scratch, SITE_URL: base, AUTH_SECRET: 'synthetic-video-auth-' + 'x'.repeat(40),
    RESEND_API_KEY: '', EMAIL_API_URL: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', PUBLISH_TOKEN: STUDIO, AGENT_API_TOKEN: '', TURNSTILE_SECRET_KEY: '', ...extra } });
  server.stdout.on('data', (d) => logs.push(String(d))); server.stderr.on('data', (d) => logs.push(String(d)));
  servers.push(server);
  for (let i = 0; i < 150; i++) { try { if ((await fetch(base + '/admin/login')).status === 200) return { base, server }; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  throw new Error('server did not start');
}
const stop = async (s) => { if (s.server.exitCode === null) { s.server.kill(); await new Promise((r) => s.server.once('exit', r)); } };

let browser, db;
try {
  const main = await start(PORT);
  const BASE = main.base;
  db = new DatabaseSync(path.join(scratch, 'imconnected.db'));
  db.exec('PRAGMA busy_timeout = 5000');
  const now = Date.now();
  const person = (email, role, access = null) => {
    const id = Number(db.prepare("INSERT INTO users(email,name,role,status,created_at,updated_at) VALUES (?,?,?,'active',?,?)").run(email, email.split('@')[0], role, now, now).lastInsertRowid);
    if (access) db.prepare('UPDATE users SET access=?, role_id=? WHERE id=?').run(access, null, id);
    const token = randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO sessions(id,user_id,created_at,last_seen_at,expires_at,mfa_passed) VALUES(?,?,?,?,?,1)').run(sha(token), id, now, now, now + 3600_000);
    return { id, token, cookie: `__Host-imc_session=${token}` };
  };
  const admin = person('video-admin@example.invalid', 'admin');
  const editor = person('video-editor@example.invalid', 'editor');
  const writer = person('video-writer@example.invalid', 'editor', 'contributor');
  const headers = (who, extra = {}) => ({ Origin: BASE, ...(who ? { Cookie: who.cookie } : {}), ...extra });
  const post = (url, values, who = admin, base = BASE) => { const form = new FormData(); for (const [k, v] of Object.entries(values)) form.set(k, v instanceof Blob ? v : String(v)); return fetch(base + url, { method: 'POST', headers: { ...headers(who), Origin: base }, body: form, redirect: 'manual' }); };
  const get = (url, who = admin, extra = {}, method = 'GET', base = BASE) => fetch(base + url, { method, headers: { ...(who ? { Cookie: who.cookie } : {}), ...extra }, redirect: 'manual' });
  const upload = (draftId, bytes, who = admin, { captions, fields: more = {}, json = true, base = BASE } = {}) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(more)) form.set(k, v);
    if (captions !== undefined) form.set('captions', new Blob([captions]), 'words.srt');
    if (bytes) form.set('video', new Blob([bytes], { type: 'application/x-nonsense' }), 'whatever.exe');
    return fetch(`${base}/api/admin/drafts/${draftId}/video`, { method: 'POST', headers: { ...headers(who), Origin: base, Accept: json ? 'application/json' : 'text/html' }, body: form, redirect: 'manual' });
  };
  const newDraft = async (who = admin) => Number((await post('/api/admin/drafts/new', {}, who)).headers.get('location').split('/').pop());
  const row = (id) => db.prepare('SELECT * FROM drafts WHERE id=?').get(id);
  const fields = (id, blocks, title, more = {}) => ({ version: row(id).updated_at, title, author: 'Synthetic Editor', section: 'news', area: 'conference', date: new Date().toISOString().slice(0, 10), body: storyBlocksToMarkdown(blocks), photoLayout: 'one', storyBlocks: JSON.stringify(blocks), ...more });
  const save = (id, blocks, title, who = admin, more = {}) => post(`/api/admin/drafts/${id}/save`, fields(id, blocks, title, more), who);
  const publish = (id) => post(`/api/admin/drafts/${id}/publish`, { version: row(id).updated_at });
  const addPhoto = async (id, bytes) => { const form = new FormData(); form.set('version', String(row(id).updated_at)); form.set('op', 'upload'); form.append('photos', new Blob([bytes], { type: 'image/png' }), 'p.png'); const r = await fetch(`${BASE}/api/admin/drafts/${id}/photos`, { method: 'POST', headers: headers(admin), body: form, redirect: 'manual' }); assert.ok(r.status === 303, `photo ${r.status}`); return db.prepare('SELECT id FROM draft_photos WHERE draft_id=? ORDER BY id DESC LIMIT 1').get(id).id; };
  const text = { id: 'intro', type: 'text', text: 'A synthetic story with a video, long enough to publish. It was made up for a test and names nobody.' };
  const videoDir = path.join(scratch, 'uploads', 'video');
  const stored = () => (fs.existsSync(videoDir) ? fs.readdirSync(videoDir) : []);

  // A story without video first: it is compared with the previous release's page further down.
  const plainId = await newDraft();
  await save(plainId, [text], 'Synthetic story without video');
  await publish(plainId);
  const plainSlug = row(plainId).slug;
  check('a plain story publishes', !!plainSlug);

  // ---- upload ----
  const draft = await newDraft();
  const original = mp4({ sound: true });
  const cleaned = (await clean(original)).out;
  let r = await upload(draft, original);
  const first = await r.json();
  check('a clip uploads whatever its name and declared type, and is stored cleaned', r.status === 200 && first.ok && first.file === `${sha(cleaned)}.mp4` && first.bytes === cleaned.length && first.width === WIDTH && first.height === HEIGHT && first.seconds === 6 && fs.readFileSync(path.join(videoDir, first.file)).equals(cleaned), JSON.stringify(first));
  check('nothing else is left in the upload folder, and the draft did not change', stored().join() === first.file && JSON.parse(row(draft).story_blocks || '[]').length === 0);
  r = await upload(draft, original);
  check('sending it again (a lost answer) gives the same name and one row', (await r.json()).file === first.file && db.prepare('SELECT COUNT(*) n FROM draft_video').get().n === 1);
  r = await upload(draft, null, admin, { captions: '1\n00:00:00,500 --> 00:00:03,000\nA made-up caption <b>bold</b>\n' });
  const words = await r.json();
  check('captions upload on their own and are stored as plain WebVTT', r.status === 200 && words.captions.endsWith('.vtt') && fs.readFileSync(path.join(videoDir, words.captions), 'utf8') === 'WEBVTT\n\n00:00:00.500 --> 00:00:03.000\nA made-up caption bold\n', JSON.stringify(words));
  check('the audit entry holds the draft and a size, no file name', /^\{"bytes":\d+\}$/.test(db.prepare("SELECT detail FROM audit_log WHERE action='draft.video_upload' LIMIT 1").get().detail));
  for (const [label, bytes, more, pattern] of [['text', Buffer.from('hello '.repeat(100)), {}, /MP4/], ['HEVC', mp4({ codec: 'hvc1' }), {}, /HEVC|High Efficiency/], ['MOV', mp4({ brand: 'qt  ' }), {}, /MOV|QuickTime/i], ['AC-3 sound', mp4({ sound: true, soundCodec: 'ac-3' }), {}, /AAC/], ['bad captions', null, { captions: 'nothing timed here' }, /caption/i]]) {
    r = await upload(draft, bytes, admin, more);
    const answer = await r.json();
    check(`refused with a plain reason: ${label}`, r.status === 400 && pattern.test(answer.error) && !stored().some((f) => f.endsWith('.tmp')), answer.error);
  }
  r = await upload(draft, Buffer.alloc(96 * 1024 * 1024));
  check('96 MB is refused while arriving and nothing is kept', r.status === 413 && /95 MB/.test((await r.json()).error) && stored().length === 2);
  {
    // About 90 MB of picture: other requests keep being answered while it is received and cleaned.
    const big = Buffer.concat([box('ftyp', Buffer.from('isom'), u32(0)), box('mdat', Buffer.alloc(90 * 1024 * 1024, 7))]);
    const n90 = 900, size = 100 * 1024;
    big.fill(0, 24);
    for (let i = 0; i < n90; i++) { big.writeUInt32BE(size - 4, 24 + i * size); big[28 + i * size] = 0x65; }
    const moov = box('moov', full('mvhd', times(), u32(1000), u32(1000), Buffer.alloc(80)), box('trak', full('tkhd', times(), u32(1), u32(0), u32(1000), Buffer.alloc(16), matrix(0), u32(WIDTH * 65536), u32(HEIGHT * 65536)), box('mdia', full('mdhd', times(), u32(1500), u32(n90), u16(0x55c4), u16(0)), full('hdlr', u32(0), Buffer.from('vide'), Buffer.alloc(13)), box('minf', box('stbl', full('stsd', u32(1), entry('avc1')), full('stts', u32(1), u32(n90), u32(1)), full('stsc', u32(1), u32(1), u32(n90), u32(1)), full('stsz', u32(size), u32(n90)), full('stco', u32(1), u32(24)))))));
    const nearly = await newDraft();
    // The form is made before timing: copying 90 MB into it would hold this test's own thread, not the server's.
    const form = new FormData();
    form.set('video', new Blob([big, moov]), 'big.mp4');
    // The other requests are timed in a thread of their own: sending 90 MB keeps this one busy.
    const pinger = new Worker(`const { parentPort, workerData } = require('node:worker_threads'); let done = false, worst = 0; parentPort.on('message', () => { done = true; });
      (async () => { while (!done) { const t = performance.now(); await (await fetch(workerData)).arrayBuffer(); worst = Math.max(worst, performance.now() - t); await new Promise((s) => setTimeout(s, 10)); } parentPort.postMessage(worst); })();`, { eval: true, workerData: BASE + '/admin/login' });
    await new Promise((s) => setTimeout(s, 300));
    const started = performance.now();
    r = await fetch(`${BASE}/api/admin/drafts/${nearly}/video`, { method: 'POST', headers: { ...headers(admin), Accept: 'application/json' }, body: form });
    const worst = await new Promise((s) => { pinger.once('message', s); pinger.postMessage('stop'); });
    await pinger.terminate();
    const got = await r.json();
    check(`a 90 MB clip goes through the built server in ${((performance.now() - started) / 1000).toFixed(1)} s, and other requests keep being answered (slowest ${worst.toFixed(0)} ms)`, r.status === 200 && got.bytes > 89e6 && worst < 300, `${r.status} ${got.error ?? ''}`);
    db.prepare('DELETE FROM draft_video WHERE draft_id=?').run(nearly);
    fs.rmSync(path.join(videoDir, got.file));
  }
  const fake = 'f'.repeat(64) + '.mp4';
  db.prepare('INSERT INTO draft_video (draft_id,file,bytes,seconds,width,height,user_id,created_at) VALUES (?,?,?,?,?,?,?,?)').run(plainId, fake, 600 * 1024 * 1024, 1, 1, 1, admin.id, Date.now());
  r = await upload(draft, mp4({ shade: 1 }));
  check('the daily limit is said plainly', r.status === 413 && /today/.test((await r.json()).error));
  db.prepare('UPDATE draft_video SET user_id=NULL, bytes=? WHERE file=?').run(10 * 1024 * 1024 * 1024, fake);
  r = await upload(draft, mp4({ shade: 2 }));
  check('the total limit is said plainly', r.status === 413 && /full/.test((await r.json()).error));
  db.prepare('DELETE FROM draft_video WHERE file=?').run(fake);
  {
    const low = await start(PORT + 1, { STORY_SYNC_TEST: '1', VIDEO_TEST_FREE_BYTES: '1000' });
    r = await upload(draft, mp4({ shade: 3 }), admin, { base: low.base });
    check('a nearly full disk refuses an upload', r.status === 507 && /disk/.test((await r.json()).error));
    await stop(low);
  }

  // ---- who may ----
  r = await upload(draft, mp4(), null);
  check('signed out: refused', r.status === 401 || r.status === 303, String(r.status));
  r = await upload(draft, mp4(), writer);
  check('someone who may not see the draft gets the answer a missing one gets', r.status === 404 && (await get(`/api/admin/drafts/${draft}/video?file=${first.file}`, writer)).status === 404);
  r = await fetch(`${BASE}/api/admin/drafts/${draft}/video`, { method: 'POST', headers: { Cookie: admin.cookie, Origin: 'https://evil.example' }, body: new FormData() });
  check('a post from another site is refused', r.status === 403);
  {
    const own = await newDraft(writer);
    r = await upload(own, mp4({ shade: 4 }), writer);
    check('a contributor uploads to their own draft', r.status === 200);
    db.prepare("UPDATE drafts SET review_state='submitted' WHERE id=?").run(own);
    r = await upload(own, mp4({ shade: 5 }), writer);
    check('a draft sent for review takes nothing from its writer (403)', r.status === 403);
    const other = await newDraft();
    r = await save(other, [text, clipBlock({ file: first.file })], 'Borrowed');
    check('a draft cannot use another draft\'s clip or captions by name', r.status === 400 && /not available for this draft/.test((await r.json()).error) && (await save(other, [text, clipBlock({ file: undefined, captions: words.captions })], 'Borrowed')).status === 400);
    check('nor play it', (await get(`/api/admin/drafts/${other}/video?file=${first.file}`)).status === 404);
    await save(other, [{ ...text, text: `A name typed in the words: ${first.file}` }], 'Typed');
    await save(other, [{ ...text, text: `Again ${first.file}` }], 'Typed again');
    check('a typed name opens nothing', (await get(`/api/admin/drafts/${other}/video?file=${first.file}`)).status === 404);
  }
  r = await get(`/api/admin/drafts/${draft}/video?file=${first.file}`);
  check('the dashboard plays the draft file through a guarded, uncached route', r.status === 200 && r.headers.get('content-type') === 'video/mp4' && /no-store/.test(r.headers.get('cache-control')) && r.headers.get('x-content-type-options') === 'nosniff' && Buffer.from(await r.arrayBuffer()).equals(cleaned));

  // ---- the module, saving and publishing ----
  const photoA = await addPhoto(draft, png(1280, 720, 30));
  const photoB = await addPhoto(draft, png(640, 360, 200));
  const loopClip = (await (await upload(draft, mp4({ shade: 7 }))).json());
  const story = [text,
    clipBlock({ id: 'main', file: first.file, captions: words.captions, photoId: photoB, wide: true, label: 'Synthetic fair', caption: 'At a made-up fair', credit: 'Synthetic camera', transcript: 'First zebrafinch paragraph.\n\nSecond <b>paragraph</b>.' }),
    { id: 'sec', type: 'section', content: [[{ id: 'col', type: 'clip', file: loopClip.file, label: 'Synthetic loop', loop: true, caption: '', transcript: '' }], [{ id: 'tx', type: 'text', text: 'Beside it.' }]] },
    { id: 'pic', type: 'image', photoId: photoA }];
  r = await save(draft, story, 'Synthetic moving pictures');
  check('the module saves: captions, poster, wider, loop inside a column', r.status === 200, r.status === 200 ? '' : await r.text());
  const preview = await previewAnswer(await post(`/admin/drafts/${draft}/preview`, fields(draft, story, 'Synthetic moving pictures')));
  check('the private preview plays the guarded address and escapes the words', preview.doc.includes(`/api/admin/drafts/${draft}/video?file=${first.file}`) && preview.doc.includes('&lt;b&gt;paragraph') && !preview.doc.includes('<b>paragraph') && preview.doc.includes('.story-clip{'));
  const editorPage = await (await get(`/admin/drafts/${draft}`)).text();
  check('the editor says captions are missing, as advice only, and offers a plain form without JavaScript', editorPage.includes('id="video-advice"') && /<form class="ed-card ed-audio-plain"[^>]*\/video"/.test(editorPage) && editorPage.includes('data-add-module="video"'));
  const reviewer = person('video-reviewer@example.invalid', 'admin');
  db.prepare("UPDATE drafts SET review_state='submitted', review_version=updated_at WHERE id=?").run(draft);
  const review = await (await get(`/admin/review?draft=${draft}`, reviewer)).text();
  db.prepare("UPDATE drafts SET review_state='draft' WHERE id=?").run(draft);
  check('the Review screen shows the players and the same advice', review.includes('data-clip-module') && review.includes(`/api/admin/drafts/${draft}/video?file=`) && review.includes('A video has no captions'));
  check('unpublished video has no public address', (await get(`/media/stories/nothing/${first.file}`, null)).status === 404 && (await get(`/uploads/video/${first.file}`, null)).status === 404 && (await get(`/media/uploads/video/${first.file}`, null)).status === 404);

  {
    const bad = await newDraft();
    const a = await (await upload(bad, mp4({ shade: 8 }))).json();
    const b = await (await upload(bad, mp4({ shade: 9 }))).json();
    await save(bad, [text, clipBlock({ id: 'x1', file: a.file }), clipBlock({ id: 'x2', file: b.file })], 'Synthetic failing publish');
    fs.rmSync(path.join(videoDir, b.file));
    r = await publish(bad);
    const media = path.join(scratch, 'media', 'stories');
    const left = fs.existsSync(media) ? fs.readdirSync(media, { recursive: true }).filter((f) => String(f).includes(a.file)) : [];
    check('a missing clip stops the publish, and the file already copied is removed', /video_missing/.test(r.headers.get('location') ?? '') && !row(bad).slug && left.length === 0, `${r.status} ${r.headers.get('location')} ${left}`);
  }

  r = await publish(draft);
  const slug = row(draft).slug;
  check('the story publishes', r.status === 303 && !!slug, r.headers.get('location'));
  const url = `/media/stories/${slug}/${first.file}`, capUrl = `/media/stories/${slug}/${words.captions}`;
  const media = path.join(scratch, 'media', 'stories', slug);
  check('the clips and captions are copied under the story', fs.readFileSync(path.join(media, first.file)).equals(cleaned) && fs.existsSync(path.join(media, loopClip.file)) && fs.existsSync(path.join(media, words.captions)));
  const range = async (value, method = 'GET') => { const res = await get(url, null, value ? { Range: value } : {}, method); return { res, body: Buffer.from(await res.arrayBuffer()) }; };
  let a = await range();
  check('public file: type, nosniff, ETag, ranges announced, cached briefly', a.res.status === 200 && a.body.equals(cleaned) && a.res.headers.get('content-type') === 'video/mp4' && a.res.headers.get('accept-ranges') === 'bytes' && a.res.headers.get('x-content-type-options') === 'nosniff' && /max-age=300/.test(a.res.headers.get('cache-control')) && !!a.res.headers.get('etag'));
  a = await range('bytes=100-199');
  check('a range gives 206 with exactly those bytes', a.res.status === 206 && a.body.equals(cleaned.subarray(100, 200)) && a.res.headers.get('content-range') === `bytes 100-199/${cleaned.length}`);
  check('a range past the end is 416', (await range(`bytes=${cleaned.length}-`)).res.status === 416);
  r = await get(capUrl, null);
  check('captions are served as WebVTT from the site', r.status === 200 && /^text\/vtt/.test(r.headers.get('content-type')) && (await r.text()).startsWith('WEBVTT'));
  check('traversal and other names stay 404', (await get(`/media/stories/${slug}/..%2f..%2fimconnected.db`, null)).status === 404 && (await get(`/media/stories/${slug}/x.mp4`, null)).status === 404);

  const page = async (s) => (await get(`/stories/${s}/`, null)).text();
  const articleOf = (html) => html.slice(html.indexOf('<article'), html.indexOf('</article>'));
  let html = await page(slug);
  let article = articleOf(html);
  const tags = article.match(/<video [^>]*>/g) ?? [];
  check('story page: native players; with a poster nothing loads before Play; captions from the site; wider than the text', tags.length === 2 && /controls playsinline preload="none"/.test(tags[0]) && /poster="\/media\/stories\//.test(tags[0]) && article.includes(`src="${url}"`) && article.includes(`<track kind="captions" srclang="en" label="Captions" src="${capUrl}">`) && article.includes('story-clip-wide'), tags.join());
  check('the loop is muted and looping with a Pause button; without a poster only its details load', /preload="metadata"[^>]*muted loop data-loop/.test(tags[1]) && article.includes('class="story-clip-pause" hidden>Pause video'));
  check('title, caption, credit and the escaped transcript', article.includes('Synthetic fair') && article.includes('Video: Synthetic camera') && /<details class="story-clip-transcript">[\s\S]*Second &lt;b&gt;paragraph/.test(article));
  check('its styles and script are on this page only', html.includes('.story-clip{') && html.includes('story-clip-pause') && !(await page(plainSlug)).includes('story-clip'));
  const feed = await (await get('/stories.json', null)).json();
  const item = feed.stories.find((s) => s.id === slug);
  check('stories.json: version unchanged, blocks carry the file, with addresses added', feed.version === 1 && item.storyBlocks[1].file === first.file && new URL(item.storyBlocks[1].src).pathname === url && new URL(item.storyBlocks[1].captionsSrc).pathname === capUrl);
  for (const q of ['zebrafinch', 'fair']) {
    let found = null;
    for (let i = 0; i < 40; i++) { const res = await (await get(`/api/search?q=${q}`, null)).json(); if (res.ok) { found = res; break; } await new Promise((s) => setTimeout(s, 200)); }
    check(`search finds "${q}"`, found.results.some((h) => h.url.includes(slug)), JSON.stringify(found).slice(0, 300));
  }

  // ---- instead of the main photo, and story designs ----
  const lead = await newDraft();
  await addPhoto(lead, png(1600, 900, 90));
  const leadClip = await (await upload(lead, mp4({ shade: 10 }))).json();
  const leadStory = [text, clipBlock({ id: 'lead', file: leadClip.file, top: true, label: '', caption: 'In place of the photo', credit: '', transcript: '' })];
  await save(lead, leadStory, 'Synthetic video first', admin, { storyDesign: 'feature' });
  const leadEditor = await (await get(`/admin/drafts/${lead}`)).text();
  check('Feature with a clip instead of the photo: the editor says the page uses Standard', leadEditor.includes('A video is shown instead of the main photo'));
  await publish(lead);
  const leadSlug = row(lead).slug;
  html = await page(leadSlug); article = articleOf(html);
  check('"instead of the main photo": the clip is under the headline with that photo as its poster, once, and the photo is not shown again', (article.match(/<video /g) ?? []).length === 1 && article.indexOf('<video') < article.indexOf('id="article-body"') && /poster="\/media\/stories\/[^"]+\.png"/.test(article) && (article.match(/<img /g) ?? []).length === 1 && article.includes('story-clip-still') && !/class="opener"|design-feature/.test(html), `${(article.match(/<img [^>]*>/g) ?? []).join()}`);
  const home = await (await get('/', null)).text();
  check('cards and sharing keep the poster picture', new RegExp(`/media/stories/${leadSlug}/[^"]+\\.png`).test(home) && new RegExp(`property="og:image"[^>]*/media/stories/${leadSlug}/`).test(html));
  {
    const event = await newDraft();
    await addPhoto(event, png(900, 1200, 10));
    const clip = await (await upload(event, mp4({ shade: 11 }))).json();
    await save(event, [text, clipBlock({ id: 'ev', file: clip.file, top: true })], 'Synthetic announcement with video', admin, { announcementKind: 'announcement' });
    await publish(event);
    const out = articleOf(await page(row(event).slug));
    check('announcements keep their flyer whole and show the clip where it is in the story', out.indexOf('<video') > out.indexOf('id="article-body"') && /<img /.test(out), row(event).slug);
  }

  // ---- unpublish, bring back, reopen, revisions, bulk edit ----
  await post('/api/admin/stories/unpublish', { slug });
  check('unpublished: the addresses are 404', (await get(url, null)).status === 404 && (await get(capUrl, null)).status === 404);
  check('the draft can still play it', (await get(`/api/admin/drafts/${draft}/video?file=${first.file}`)).status === 200);
  r = await publish(draft);
  check('live again: it is back', (await get(url, null)).status === 200, r.headers.get('location'));
  const before = db.prepare('SELECT story_blocks FROM stories WHERE slug=?').get(slug).story_blocks;
  await post('/api/admin/stories/edit', { slug });
  fs.rmSync(path.join(videoDir, first.file));
  check('a reopened draft plays the published copy', (await get(`/api/admin/drafts/${draft}/video?file=${first.file}`)).status === 200);
  await save(draft, JSON.parse(row(draft).story_blocks), 'Synthetic moving pictures');
  r = await publish(draft);
  // The clips and their posters, exactly. (A plain image with no description gains the title as one on reopening, as before this issue.)
  const clipsOf = (json) => JSON.stringify(JSON.parse(json).filter((x) => x.type !== 'image'));
  check('republished unchanged: the same clip modules and posters', r.status === 303 && clipsOf(db.prepare('SELECT story_blocks FROM stories WHERE slug=?').get(slug).story_blocks) === clipsOf(before), r.headers.get('location'));
  {
    const story2 = db.prepare('SELECT * FROM stories WHERE slug=?').get(slug);
    const kept = story2.story_blocks;
    const bulk = await post('/admin/bulk', { action: 'editstory', slug, step: 'run', tick_section: '1', e_section: 'features|' });
    const moved = db.prepare('SELECT * FROM stories WHERE slug=?').get(slug);
    check('bulk edit moves the story and leaves the modules alone', moved.section === 'features' && moved.story_blocks === kept, `${bulk.status} ${moved.section}`);
  }
  await post('/api/admin/stories/edit', { slug });
  await save(draft, [text], 'Synthetic moving pictures');
  const revisions = await (await get(`/api/admin/drafts/${draft}/revisions`)).json();
  r = await post(`/api/admin/drafts/${draft}/revisions`, { version: row(draft).updated_at, revisionId: revisions.revisions[0].id });
  check('restoring an earlier save brings the clip back', r.status === 200 && JSON.parse(row(draft).story_blocks).some((x) => x.file === first.file), await r.text());

  // ---- no JavaScript, simple pages ----
  {
    const d = await newDraft();
    const version = row(d).updated_at;
    await save(d, [text], 'Synthetic two editors');
    r = await upload(d, mp4({ shade: 12 }), admin, { json: false, fields: { version: String(version) } });
    check('no JavaScript, an older version: said as a conflict and nothing is added', /e=conflict/.test(r.headers.get('location') ?? '') && !row(d).story_blocks.includes('clip'), r.headers.get('location'));
    r = await upload(d, mp4({ shade: 12 }), admin, { json: false, captions: '00:00:01.000 --> 00:00:02.000\nTyped', fields: { version: String(row(d).updated_at), video_title: 'Plain form', video_caption: 'No script', video_credit: 'Nobody', video_transcript: 'Typed words', video_top: '1' } });
    const b = JSON.parse(row(d).story_blocks)[1];
    check('no JavaScript: the module is added with everything typed and the captions', r.status === 303 && /n=video_added/.test(r.headers.get('location')) && b?.type === 'clip' && b.label === 'Plain form' && b.credit === 'Nobody' && b.transcript === 'Typed words' && b.top === true && b.captions.endsWith('.vtt') && b.file.endsWith('.mp4'), `${r.headers.get('location')} ${row(d).story_blocks}`);
    r = await post('/admin/pages', { title: 'Synthetic page' });
    const id = Number(r.headers.get('location').split('/').pop());
    const p = db.prepare('SELECT * FROM pages WHERE id=?').get(id);
    await post(`/api/admin/pages/${id}/save`, { version: p.updated_at, title: 'Synthetic page', storyBlocks: JSON.stringify([clipBlock()]) });
    check('simple pages do not take uploaded clips', !JSON.stringify(db.prepare('SELECT * FROM pages WHERE id=?').get(id)).includes(KEY));
  }

  // ---- media storage ----
  {
    r = await get('/admin/storage');
    let body = await r.text();
    for (let i = 0; i < 20 && body.includes('Still counting'); i++) { await new Promise((s) => setTimeout(s, 300)); body = await (await get('/admin/storage')).text(); }
    check('Media storage shows photos, audio, video, uploads and what is left', r.status === 200 && ['Photos', 'Audio', 'Video and captions', 'Uploads', 'Free space', 'Videos', 'left', '95 MB'].every((w) => body.includes(w)), String(r.status));
    check('it is read only', !/<form[^>]*action="\/(?:api\/)?admin\/storage/.test(body));
    check('administrators only', (await get('/admin/storage', editor)).status === 403 && (await get('/admin/storage', writer)).status === 403 && (await get('/admin/storage', null)).status === 302);
    const modern = person('video-modern@example.invalid', 'admin');
    db.prepare('UPDATE users SET new_dashboard = 1 WHERE id = ?').run(modern.id);
    check('Settings lists it, its search and quick search find it, and Help explains it', (await (await get('/admin/settings', modern)).text()).includes('/admin/storage') && (await (await get('/admin/find?q=storage', modern)).text()).includes('/admin/storage') && (await (await get('/admin/help', modern)).text()).includes('/admin/storage'));
  }

  // ---- Studio over a story with clips ----
  {
    await publish(draft);
    const before = clipsOf(row(draft).story_blocks), n = () => db.prepare('SELECT COUNT(*) n FROM draft_revisions WHERE draft_id=?').get(draft).n, had = n();
    const story = db.prepare('SELECT * FROM stories WHERE slug=?').get(slug);
    const answer = await fetch(BASE + '/api/publish', { method: 'POST', headers: { Authorization: `Bearer ${STUDIO}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ newsletter: { name: 'Synthetic', issueDate: story.date }, stories: [{ ref: 'a', title: story.title, section: story.section, area: story.area, author: story.author, date: story.date, body: 'Studio text, plain and synthetic, long enough to take.' }] }) });
    const said = await answer.json();
    const kept = db.prepare('SELECT payload FROM draft_revisions WHERE draft_id=? ORDER BY id DESC LIMIT 1').get(draft);
    check('a Studio publish puts its text in place, and the clips stay in the draft\'s history', answer.status === 200 && said.stories[0].slug === slug && n() === had + 1 && clipsOf(JSON.stringify(JSON.parse(kept.payload).fields.storyBlocks)) === before && before.includes(first.file), JSON.stringify([answer.status, said, n(), had]).slice(0, 600));
    await post('/api/admin/stories/edit', { slug });
    // Studio sent no photos, so a poster is gone, as the answer says; the clips and their captions are not.
    const filesOf = (json) => JSON.stringify(JSON.parse(json).filter((x) => x.type === 'clip').map((x) => [x.file, x.captions, x.label]));
    const back = await post(`/api/admin/drafts/${draft}/revisions`, { version: row(draft).updated_at, revisionId: (await (await get(`/api/admin/drafts/${draft}/revisions`)).json()).revisions.find((x) => x.editor === 'Former editor or Studio').id });
    check('...where a person can bring them back, and they still play', back.status === 200 && filesOf(row(draft).story_blocks) === filesOf(before) && (await get(`/api/admin/drafts/${draft}/video?file=${first.file}`)).status === 200, await back.text());
    await publish(draft);
  }

  // ---- backup, sweep ----
  {
    const out = fs.mkdtempSync(path.join(work, 'backup-')), back = fs.mkdtempSync(path.join(work, 'restore-'));
    await createMediaArchive(scratch, path.join(out, 'media.tar.gz'));
    await extractMediaArchive(path.join(out, 'media.tar.gz'), back);
    const same = (rel) => fs.readFileSync(path.join(back, rel)).equals(fs.readFileSync(path.join(scratch, rel)));
    check('a backup restores the uploads and the published copies byte for byte', same(`uploads/video/${loopClip.file}`) && same(`media/stories/${slug}/${first.file}`) && same(`media/stories/${slug}/${words.captions}`));
    const old = new Date(Date.now() - 3 * 86400_000);
    const orphan = 'c'.repeat(64) + '.mp4';
    fs.writeFileSync(path.join(videoDir, orphan), 'synthetic');
    for (const f of stored()) fs.utimesSync(path.join(videoDir, f), old, old);
    const again = await start(PORT + 2);
    await get('/admin', admin, {}, 'GET', again.base);
    await new Promise((s) => setTimeout(s, 700));
    check('the sweep removes old files nothing mentions, never one a draft or story uses', !stored().includes(orphan) && stored().includes(loopClip.file) && stored().includes(words.captions));
    await stop(again);
  }

  // ---- the previous release on this database ----
  if (process.env.MAIN_DIR) {
    const old = await start(PORT + 3, {}, path.resolve(process.env.MAIN_DIR));
    const swap = (s) => s.replaceAll(old.base, BASE).replaceAll(`localhost:${PORT + 3}`, `localhost:${PORT}`);
    const bare = (s) => withoutEntranceScript(s).replace(/(\/_astro\/[\w@.-]+?)\.[A-Za-z0-9_-]{8}\.(js|css)/g, '$1.$2');
    const mine = await page(plainSlug);
    const theirs = swap(await (await get(`/stories/${plainSlug}/`, null, {}, 'GET', old.base)).text());
    check('a story without video renders byte for byte as the previous release renders it (built file hashes aside)', bare(mine) === bare(theirs), `${mine.length} ${theirs.length}`);
    const rolled = await get(`/stories/${slug}/`, null, {}, 'GET', old.base);
    const body = await rolled.text();
    check('rolled back: the story shows its text and the clip titles, with no player', rolled.status === 200 && body.includes('A synthetic story with a video') && body.includes('Synthetic fair') && !body.includes('<video'));
    const kept = () => [db.prepare('SELECT story_blocks FROM stories WHERE slug=?').get(slug).story_blocks, row(draft).story_blocks].join();
    const was = kept();
    r = await post(`/api/admin/drafts/${draft}/save`, fields(draft, [text], 'Rolled back'), admin, old.base);
    await post('/api/admin/stories/edit', { slug }, admin, old.base);
    check('rolled back: saving is refused and the modules are never rewritten', r.status >= 300 && kept() === was, String(r.status));
    await stop(old);
  } else console.log('SKIP rollback and byte-for-byte comparison (set MAIN_DIR to a built checkout of the previous release)');

  // ---- browser ----
  const launch = () => chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  browser = await launch();
  const shot = async (p, name, options = {}) => { if (shots) await p.screenshot({ path: path.join(shots, `${name}.png`), ...options }); };
  const contextFor = async (who, width, more = {}) => {
    const context = await browser.newContext({ viewport: { width, height: width < 600 ? 780 : 900 }, ignoreHTTPSErrors: true, ...more });
    if (who) await context.addCookies([{ name: '__Host-imc_session', value: who.token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
    return context;
  };
  // A readers' page: a clip, a loop far below it and a recording-like second clip.
  const watch = await newDraft();
  const posterId = await addPhoto(watch, png(640, 400, 220));
  const c1 = await (await upload(watch, mp4({ shade: 13, sound: false }))).json();
  const c2 = await (await upload(watch, mp4({ shade: 14 }))).json();
  const cap = await (await upload(watch, null, admin, { captions: '00:00:00.000 --> 00:00:05.000\nA made-up caption' })).json();
  const filler = (id) => ({ id, type: 'text', text: Array.from({ length: 14 }, (_, i) => `Made-up paragraph ${i + 1} so the page scrolls well past the videos.`).join('\n\n') });
  await save(watch, [text,
    clipBlock({ id: 'w1', file: c1.file, captions: cap.captions, photoId: posterId, label: 'First synthetic clip', transcript: 'Synthetic transcript line one.' }),
    filler('f1'), clipBlock({ id: 'w2', file: c2.file, loop: true, label: 'Synthetic loop', transcript: '', caption: 'Waves, made up' }), filler('f2'),
    clipBlock({ id: 'w3', file: c2.file, label: 'Third synthetic clip', transcript: '' })], 'Synthetic watching page');
  await publish(watch);
  const watchUrl = `${BASE}/stories/${row(watch).slug}/`;
  const loop = (p) => p.locator('video[data-loop]');
  const paused = (p, i) => p.evaluate((i) => document.querySelectorAll('video')[i].paused, i);
  const until = async (p, fn, arg) => p.waitForFunction(fn, arg, { timeout: 8000 }).then(() => true, () => false);
  for (const width of [390, 1280]) {
    const context = await contextFor(null, width);
    const p = await context.newPage();
    const errors = [], asked = [];
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('request', (q) => asked.push(q.url()));
    await p.goto(watchUrl, { waitUntil: 'networkidle' });
    check(`${width}: before Play the first clip and the off-screen loop have asked for nothing`, !asked.some((u) => u.includes(c1.file)), asked.filter((u) => u.includes('.mp4')).join());
    check(`${width}: nor for its captions file`, !asked.some((u) => u.includes('.vtt')), asked.filter((u) => u.includes('.vtt')).join());
    check(`${width}: no sideways scrolling`, await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await p.locator('figure.story-clip').first().scrollIntoViewIfNeeded();
    await shot(p, `story-video-${width}`);
    await loop(p).scrollIntoViewIfNeeded();
    check(`${width}: the silent loop starts when it is on screen`, await until(p, () => { const v = document.querySelector('video[data-loop]'); return !v.paused && v.currentTime > 0; }), JSON.stringify(await p.evaluate(() => { const v = document.querySelector('video[data-loop]'); return [v.paused, v.readyState, v.error?.message]; })));
    const pause = p.locator('.story-clip-pause');
    const size = await pause.boundingBox();
    check(`${width}: with a Pause button of at least 44px`, (await pause.textContent()) === 'Pause video' && size.height >= 44 && size.width >= 44);
    await shot(p, `story-loop-${width}`);
    await p.evaluate(() => window.scrollTo(0, 0));
    check(`${width}: it stops off screen`, await until(p, () => document.querySelector('video[data-loop]').paused));
    await loop(p).scrollIntoViewIfNeeded();
    check(`${width}: and starts again`, await until(p, () => !document.querySelector('video[data-loop]').paused));
    await pause.focus(); await p.keyboard.press('Enter');
    check(`${width}: Pause from the keyboard`, await until(p, () => document.querySelector('video[data-loop]').paused && document.querySelector('.story-clip-pause').textContent === 'Play video'), JSON.stringify([await paused(p, 1), await pause.textContent()]));
    await p.evaluate(() => window.scrollTo(0, 0)); await p.waitForTimeout(300); await loop(p).scrollIntoViewIfNeeded(); await p.waitForTimeout(500);
    check(`${width}: and it stays paused after scrolling away and back`, await paused(p, 1));
    await pause.click();
    await p.evaluate(() => document.querySelectorAll('video')[0].play());
    await p.evaluate(() => document.querySelectorAll('video')[2].play());
    await p.waitForTimeout(300);
    check(`${width}: only one video with sound controls plays; the muted loop is left alone`, await paused(p, 0) && !(await paused(p, 2)));
    if (await p.locator('[data-listen-start]').isVisible()) {
      await p.evaluate(() => window.scrollTo(0, 0));
      await p.locator('[data-listen-start]').click();
      check(`${width}: "Listen to this story" pauses the videos with sound`, await paused(p, 0) && await paused(p, 2));
    }
    check(`${width}: after Play the captions are on, from the site`, await until(p, () => document.querySelector('video').textTracks[0]?.mode === 'showing' && document.querySelector('video track').readyState === 2) && asked.some((u) => u.startsWith(BASE) && u.endsWith('.vtt')));
    await p.emulateMedia({ media: 'print' });
    await p.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    check(`${width}: print shows the poster, caption and transcript, not the player`, await p.locator('.story-clip-still').first().isVisible() && await p.getByText('Synthetic transcript line one.').isVisible() && await p.getByText('Waves, made up').isVisible() && !(await p.locator('video').first().isVisible()));
    check(`${width}: no script errors`, errors.length === 0, errors.join());
    await context.close();
    const lc = await contextFor(null, width);
    const lp = await lc.newPage();
    await lp.goto(`${BASE}/stories/${leadSlug}/`, { waitUntil: 'networkidle' });
    await shot(lp, `story-video-instead-of-photo-${width}`);
    await lc.close();
  }
  for (const [label, more, script] of [['reduced motion', { reducedMotion: 'reduce' }, null], ['Save-Data', {}, () => Object.defineProperty(navigator, 'connection', { value: { saveData: true }, configurable: true })]]) {
    const context = await contextFor(null, 390, more);
    if (script) await context.addInitScript(script);
    const p = await context.newPage();
    await p.goto(watchUrl, { waitUntil: 'networkidle' });
    await loop(p).scrollIntoViewIfNeeded();
    await p.waitForTimeout(800);
    check(`${label}: the loop does not start by itself and offers Play`, await paused(p, 1) && (await p.locator('.story-clip-pause').textContent()) === 'Play video');
    await p.locator('.story-clip-pause').click();
    check(`${label}: and plays when asked`, await until(p, () => !document.querySelector('video[data-loop]').paused));
    await context.close();
  }
  {
    const context = await contextFor(null, 360, { javaScriptEnabled: false });
    const p = await context.newPage();
    await p.goto(watchUrl, { waitUntil: 'networkidle' });
    await p.locator('.story-clip-transcript summary').first().click();
    check('without JavaScript at 360px: players with controls, transcript, no sideways scrolling', await p.locator('video[controls]').count() === 3 && await p.getByText('Synthetic transcript line one.').isVisible() && await p.locator('.story-clip-pause').isHidden() && await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await context.close();
  }
  // The editors.
  const clipPath = path.join(work, 'clip.mp4');
  fs.writeFileSync(clipPath, mp4({ shade: 15 }));
  for (const width of [1280, 390]) {
    const context = await contextFor(admin, width);
    const p = await context.newPage();
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('dialog', (d) => d.accept());
    const d = await newDraft();
    await save(d, [text], `Synthetic editor ${width}`);
    await p.goto(`${BASE}/admin/drafts/${d}`, { waitUntil: 'networkidle' });
    await p.getByRole('tab', { name: 'Modules' }).click();
    await p.locator('[data-library-group="media"] > summary').click();
    await p.locator('[data-add-module="video"]').click();
    const box = p.locator('#module-fields');
    check(`${width}: Video offers a link or a short clip, and says which suits long videos`, await box.getByRole('radio', { name: 'Add a link (YouTube or Vimeo)' }).isVisible() && await box.getByRole('radio', { name: 'Upload a short clip' }).isVisible() && /YouTube or Vimeo/.test(await box.textContent()));
    await box.getByRole('radio', { name: 'Upload a short clip' }).check();
    const file = () => box.locator('[data-module-field="video-file"]');
    await file().setInputFiles({ name: 'bad.mp4', mimeType: 'video/mp4', buffer: mp4({ codec: 'hvc1' }) });
    await box.getByRole('button', { name: 'Upload video' }).click();
    const error = box.getByRole('alert').filter({ hasText: /HEVC|High Efficiency/ });
    check(`${width}: an upload error is shown in the module`, await error.waitFor().then(() => true, () => false));
    await error.scrollIntoViewIfNeeded();
    await shot(p, `editor-upload-error-${width}`);
    await file().setInputFiles(clipPath);
    await box.getByRole('button', { name: 'Upload video' }).click();
    await box.locator('video').waitFor();
    await box.locator('[data-module-field="label"]').fill('Editor clip');
    await box.getByRole('button', { name: 'Use this frame as the poster' }).waitFor();
    await p.waitForFunction(() => document.querySelector('#module-fields video').readyState >= 2);
    await box.getByRole('button', { name: 'Use this frame as the poster' }).click();
    await p.waitForFunction(() => document.querySelector('#module-fields [data-module-field="photoId"]')?.value, null, { timeout: 15000 });
    check(`${width}: a frame picked in the browser becomes a photo of the draft and the poster`, db.prepare('SELECT COUNT(*) n FROM draft_photos WHERE draft_id=?').get(d).n === 1);
    await p.waitForTimeout(1500); // the new photo's card arrives and the fields are drawn again
    await box.locator('[data-module-field="captions-file"]').setInputFiles({ name: 'c.vtt', mimeType: 'text/vtt', buffer: Buffer.from('WEBVTT\n\n00:00.000 --> 00:02.000\nEditor captions\n') });
    await box.getByRole('button', { name: 'Upload captions' }).click();
    await box.getByRole('button', { name: 'Remove captions' }).waitFor();
    await box.locator('[data-module-field="transcript"]').fill('Typed in the editor.');
    await box.locator('[data-module-field="wide"]').check();
    await p.locator(width < 1024 ? '#mobile-save-btn' : '#save-btn').click();
    await p.waitForFunction(() => /Last saved/.test(document.getElementById('save-status').textContent));
    const saved = JSON.parse(row(d).story_blocks)[1];
    check(`${width}: uploaded, described and saved through the module`, saved.type === 'clip' && saved.file.endsWith('.mp4') && saved.captions.endsWith('.vtt') && saved.label === 'Editor clip' && saved.wide === true && saved.photoId > 0 && saved.transcript === 'Typed in the editor.', row(d).story_blocks);
    await box.locator('video').scrollIntoViewIfNeeded();
    await shot(p, `editor-module-${width}`);
    await box.getByRole('button', { name: 'Remove video' }).click();
    check(`${width}: removing shows the upload again`, await file().count() === 1);
    await p.getByRole('tab', { name: 'Modules' }).click();
    await p.getByRole('button', { name: 'Undo module change' }).click();
    await p.getByRole('tab', { name: 'Module settings' }).click();
    check(`${width}: Undo brings the video back`, await box.locator('video').count() === 1);
    await p.getByRole('button', { name: 'Try the new editor' }).click();
    const frame = p.frameLocator('iframe.cv-frame');
    await frame.getByText('Editor clip').first().waitFor({ timeout: 20000 });
    check(`${width}: the canvas shows the video's part`, await frame.getByRole('group', { name: /^Video, part/ }).count() >= 1);
    await shot(p, `canvas-${width}`);
    await frame.getByRole('group', { name: /^Video, part/ }).first().press('Enter');
    await p.locator('#module-fields [data-module-field="caption"]').fill('From the canvas');
    await p.locator(width < 1024 ? '#mobile-save-btn' : '#save-btn').click();
    await p.waitForFunction(() => /Last saved/.test(document.getElementById('save-status').textContent));
    check(`${width}: a change from the new editor is saved in the same module list`, row(d).story_blocks.includes('From the canvas'));
    check(`${width}: no script errors in the editors`, errors.length === 0, errors.join());
    await p.evaluate(() => localStorage.clear());
    await p.goto(`${BASE}/admin/storage`, { waitUntil: 'networkidle' });
    check(`${width}: the storage screen does not scroll sideways`, await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await shot(p, `storage-${width}`, { fullPage: true });
    await context.close();
  }
  console.log(`\n${checks} checks passed`);
} catch (err) {
  console.error(err);
  console.error(logs.join('').slice(-4000)); console.error(logs.join('').split('\n').filter((l) => /STALL|SLOW/.test(l)).join('\n'));
  process.exitCode = 1;
} finally {
  await browser?.close();
  db?.close();
  for (const s of servers) s.kill();
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.rmSync(work, { recursive: true, force: true });
}
