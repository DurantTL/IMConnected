#!/usr/bin/env node
// Campaign links and QR codes (issue #280), against the BUILT server: (1) the rules, (2) the QR maker, read back with a
// decoder written here from the standard, (3) off: nothing anywhere, and public pages as the release before sends them,
// (4) making, renaming, archiving and deleting links, refusals and reach, (5) arrivals, counted from a browser too,
// (6) downloads, axe, 360px, keyboard and no JavaScript, (7) the migration on a database of the release before, which
// then runs on it. Throwaway DATA_DIR, synthetic data only, no network, no email.
//   npm run build
//   node scripts/test-campaign-links.mjs     # from the repo root; PORT (default 28460)
// OLD_ROOT is an already built earlier release (for the comparison and the upgrade). Browser parts need playwright
// (PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1) and AXE_JS. SHOTS=<folder> saves screenshots.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, readMigrationsFromDir, runMigrations } from '../src/lib/db/db-core.mjs';
import * as C from '../src/lib/campaign-link-rules.ts';
import { cleanTags, addDays } from '../src/lib/audience-rules.ts';
import { encodeQr, qrSvg, qrRows } from '../src/lib/qr.ts';
import * as P7 from '../src/lib/permissions.ts';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 28460), BASE = `http://localhost:${PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-campaigns-'));
const SHOTS = process.env.SHOTS || '';
const OLD = process.env.OLD_ROOT || '';
const PUBLISH = 'synthetic-publish-' + 'p'.repeat(32);
const AGENT_UA = 'Mozilla/5.0 (X11; Linux x86_64) Synthetic/1.0 Safari/537.36';
/** A name that stands in for a person's: it must never reach the log or the audit entries. */
const SECRET_NAME = 'Zebulon Quillfeather handout';
let passes = 0, fails = 0, db, browser, server;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${String(extra).slice(0, 600)}`); } return ok; };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(100); } return false; }
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());

// ================= a QR decoder of its own =================
// From ISO/IEC 18004: its own tables of blocks, alignment positions and level M format words, so a mistake in the
// maker's arithmetic can't hide in here. It reads a whole symbol or says what is wrong.
const BLOCK_TABLE = `10,1,16|16,1,28|26,1,44|18,2,32|24,2,43|16,4,27|18,4,31|22,2,38,2,39|22,3,36,2,37|26,4,43,1,44|30,1,50,4,51|22,6,36,2,37|22,8,37,1,38|24,4,40,5,41|24,5,41,5,42|28,7,45,3,46|28,10,46,1,47|26,9,43,4,44|26,3,44,11,45|26,3,41,13,42|26,17,42|28,17,46|28,4,47,14,48|28,6,45,14,46|28,8,47,13,48|28,19,46,4,47|28,22,45,3,46|28,3,45,23,46|28,21,45,7,46|28,19,47,10,48|28,2,46,29,47|28,10,46,23,47|28,14,46,21,47|28,14,46,23,47|28,12,47,26,48|28,6,47,34,48|28,29,46,14,47|28,13,46,32,47|28,40,47,7,48|28,18,47,31,48`.split('|').map((v) => v.split(',').map(Number));
const ALIGN = ['', '', '6,18', '6,22', '6,26', '6,30', '6,34', '6,22,38', '6,24,42', '6,26,46', '6,28,50', '6,30,54', '6,32,58', '6,34,62', '6,26,46,66', '6,26,48,70', '6,26,50,74', '6,30,54,78', '6,30,56,82', '6,30,58,86', '6,34,62,90', '6,28,50,72,94', '6,26,50,74,98', '6,30,54,78,102', '6,28,54,80,106', '6,32,58,84,110', '6,30,58,86,114', '6,34,62,90,118', '6,26,50,74,98,122', '6,30,54,78,102,126', '6,26,52,78,104,130', '6,30,56,82,108,134', '6,34,60,86,112,138', '6,30,58,86,114,142', '6,34,62,90,118,146', '6,30,54,78,102,126,150', '6,24,50,76,102,128,154', '6,28,54,80,106,132,158', '6,32,58,84,110,136,162', '6,26,54,82,110,138,166', '6,30,58,86,114,142,170'].map((v) => v.split(',').map(Number));
/** How many bytes each version holds at level M in byte mode. */
const CAPACITY = [14, 26, 42, 62, 84, 106, 122, 152, 180, 213, 251, 287, 331, 362, 412, 450, 504, 560, 624, 666, 711, 779, 857, 911, 997, 1059, 1125, 1190, 1264, 1370, 1452, 1538, 1628, 1722, 1809, 1911, 1989, 2099, 2213, 2331];
const FORMATS_M = ['101010000010010', '101000100100101', '101111001111100', '101101101001011', '100010111111001', '100000011001110', '100111110010111', '100101010100000'];
const EXP = new Array(512), LOG = new Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = EXP[i + 255] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
const gmul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

/** The modules that carry no data, built from the standard's description of the symbol. */
function functionMap(version) {
  const size = version * 4 + 17;
  const map = Array.from({ length: size }, () => new Array(size).fill(false));
  const fill = (r, c, h, w) => { for (let i = r; i < r + h; i++) for (let j = c; j < c + w; j++) map[i][j] = true; };
  fill(0, 0, 9, 9); fill(0, size - 8, 9, 8); fill(size - 8, 0, 8, 9);
  fill(6, 0, 1, size); fill(0, 6, size, 1);
  if (version > 1) for (const r of ALIGN[version]) for (const c of ALIGN[version]) {
    if ((r === 6 && c === 6) || (r === 6 && c === ALIGN[version].at(-1)) || (r === ALIGN[version].at(-1) && c === 6)) continue;
    fill(r - 2, c - 2, 5, 5);
  }
  if (version >= 7) { fill(0, size - 11, 6, 3); fill(size - 11, 0, 3, 6); }
  return map;
}
const unmask = [(i, j) => (i + j) % 2 === 0, (i) => i % 2 === 0, (i, j) => j % 3 === 0, (i, j) => (i + j) % 3 === 0, (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
  (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0, (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0, (i, j) => (((i + j) % 2) + ((i * j) % 3)) % 2 === 0];

/** The penalty of a symbol, counted the straightforward way. */
function score(m) {
  const n = m.length;
  let total = 0, dark = 0;
  const lines = [...Array(n).keys()].flatMap((i) => [m[i].map((v) => (v ? 1 : 0)).join(''), m.map((row) => (row[i] ? 1 : 0)).join('')]);
  for (const line of lines) {
    for (const same of line.match(/0+|1+/g)) if (same.length >= 5) total += 3 + same.length - 5;
    const wide = `0000${line}0000`;
    for (let i = 0; i + 7 <= wide.length; i++) if (wide.slice(i, i + 7) === '1011101' && (wide.slice(Math.max(0, i - 4), i) === '0000' || wide.slice(i + 7, i + 11) === '0000')) total += 40;
  }
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    dark += m[r][c] ? 1 : 0;
    if (r < n - 1 && c < n - 1 && [m[r][c + 1], m[r + 1][c], m[r + 1][c + 1]].every((v) => v === m[r][c])) total += 3;
  }
  const percent = (dark * 100) / (n * n);
  let k = 0; while (percent < 50 - 5 * (k + 1) || percent > 50 + 5 * (k + 1)) k++;
  return total + 10 * k;
}

/** matrix[row][column] of booleans -> { text, version, mask }. Throws on anything out of place. */
function decodeQr(m) {
  const size = m.length, version = (size - 17) / 4;
  const need = (ok, what) => { if (!ok) throw new Error(what); };
  need(Number.isInteger(version) && version >= 1 && version <= 40 && m.every((row) => row.length === size), `size ${size}`);
  const at = (r, c) => (m[r][c] ? 1 : 0);
  for (const [r0, c0] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
      if (r0 + r < 0 || r0 + r >= size || c0 + c < 0 || c0 + c >= size) continue;
      const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
      need(at(r0 + r, c0 + c) === (ring === 2 || ring === 4 ? 0 : 1), `finder ${r0},${c0}`);
    }
  }
  for (let i = 8; i < size - 8; i++) need(at(6, i) === (i % 2 === 0 ? 1 : 0) && at(i, 6) === (i % 2 === 0 ? 1 : 0), `timing ${i}`);
  if (version > 1) for (const r of ALIGN[version]) for (const c of ALIGN[version]) {
    if ((r < 9 && c < 9) || (r < 9 && c > size - 10) || (r > size - 10 && c < 9)) continue;
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) need(at(r + dr, c + dc) === (Math.max(Math.abs(dr), Math.abs(dc)) === 1 ? 0 : 1), `alignment ${r},${c}`);
  }
  need(at(size - 8, 8) === 1, 'the dark module');
  // Format information, both copies, most significant bit first.
  const first = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]].map(([r, c]) => at(r, c)).join('');
  const second = [...Array(7).keys()].map((i) => at(size - 1 - i, 8)).concat([...Array(8).keys()].map((i) => at(8, size - 8 + i))).join('');
  need(first === second, `the two format copies differ ${first} ${second}`);
  const mask = FORMATS_M.indexOf(first);
  need(mask >= 0, `not a level M format word: ${first}`);
  if (version >= 7) {
    let a = 0, b = 0;
    for (let i = 17; i >= 0; i--) {
      a = a * 2 + at(Math.floor(i / 3), size - 11 + (i % 3));
      b = b * 2 + at(size - 11 + (i % 3), Math.floor(i / 3));
    }
    need(a === b, 'the two version copies differ');
    need(a >>> 12 === version, `version field ${a >>> 12}`);
    let rest = a; for (let i = 17; i >= 12; i--) if (rest & (1 << i)) rest ^= 0x1f25 << (i - 12);
    need(rest === 0, 'version check bits');
  }
  const fixed = functionMap(version);
  const bits = [];
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2, upward = !upward) {
    if (col === 6) col--;
    for (let n = 0; n < size; n++) {
      const r = upward ? size - 1 - n : n;
      for (const c of [col, col - 1]) if (!fixed[r][c]) bits.push(at(r, c) ^ (unmask[mask](r, c) ? 1 : 0));
    }
  }
  const [ec, g1, d1, g2 = 0, d2 = 0] = BLOCK_TABLE[version - 1];
  const lengths = [...Array(g1).fill(d1), ...Array(g2).fill(d2)];
  const total = lengths.reduce((a, b) => a + b, 0) + ec * lengths.length;
  need(Math.floor(bits.length / 8) === total, `${Math.floor(bits.length / 8)} codewords in the symbol, ${total} expected`);
  const words = [...Array(total).keys()].map((i) => parseInt(bits.slice(i * 8, i * 8 + 8).join(''), 2));
  const blocks = lengths.map(() => []);
  let k = 0;
  for (let i = 0; i < Math.max(d1, d2); i++) lengths.forEach((len, b) => { if (i < len) blocks[b].push(words[k++]); });
  for (let i = 0; i < ec; i++) blocks.forEach((block) => block.push(words[k++]));
  for (const block of blocks) {
    for (let s = 0; s < ec; s++) need(block.reduce((sum, word) => gmul(sum, EXP[s]) ^ word, 0) === 0, 'a Reed-Solomon syndrome is not zero');
  }
  const data = blocks.flatMap((block, i) => block.slice(0, lengths[i]));
  const stream = data.map((w) => w.toString(2).padStart(8, '0')).join('');
  let p = 0;
  const take = (n) => { const v = parseInt(stream.slice(p, p + n), 2); p += n; return v; };
  need(take(4) === 4, 'not byte mode');
  const length = take(version < 10 ? 8 : 16);
  const bytes = Buffer.from([...Array(length).keys()].map(() => take(8)));
  const ending = stream.slice(p, p + Math.min(4, stream.length - p));
  need(/^0*$/.test(ending), 'terminator');
  p += ending.length;
  p += (8 - (p % 8)) % 8;
  for (let i = 0; p < stream.length; i++) need(take(8) === (i % 2 ? 0x11 : 0xec), 'padding');
  return { text: bytes.toString('utf8'), version, mask };
}

/** A PNG (8 bit, not interlaced) as { width, height, dark(x, y) }. */
function readPng(buf) {
  if (buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('not a PNG');
  let at = 8, width = 0, height = 0, channels = 0;
  const data = [];
  while (at < buf.length) {
    const length = buf.readUInt32BE(at), type = buf.toString('ascii', at + 4, at + 8), body = buf.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[body[9]]; if (body[8] !== 8 || body[12] !== 0 || !channels) throw new Error('unexpected PNG kind'); }
    if (type === 'IDAT') data.push(body);
    at += length + 12;
  }
  const raw = zlib.inflateSync(Buffer.concat(data)), stride = width * channels, out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? out[y * stride + x - channels] : 0, b = y ? out[(y - 1) * stride + x] : 0, c = y && x >= channels ? out[(y - 1) * stride + x - channels] : 0;
      const p = a + b - c, paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      out[y * stride + x] = (raw[y * (stride + 1) + 1 + x] + [0, a, b, (a + b) >> 1, paeth][filter]) & 255;
    }
  }
  return { width, height, value: (x, y) => out[y * stride + x * channels] };
}
/** The modules of a PNG of a code with its four module quiet zone, checking that every module is one flat square. */
function matrixOfPng(buf) {
  const png = readPng(buf);
  let start = 0; while (png.value(start, start) > 128) start++;
  const k = start / 4, all = png.width / k, size = all - 8;
  if (!Number.isInteger(k) || !Number.isInteger(all) || png.width !== png.height) throw new Error(`module ${k}, width ${png.width}`);
  const dark = (r, c) => png.value(Math.floor((c + 0.5) * k), Math.floor((r + 0.5) * k)) < 128;
  for (let r = 0; r < all; r++) for (let c = 0; c < all; c++) {
    if (r >= 4 && r < 4 + size && c >= 4 && c < 4 + size) continue;
    if (dark(r, c)) throw new Error('something dark in the quiet zone');
  }
  return { width: png.width, matrix: [...Array(size).keys()].map((r) => [...Array(size).keys()].map((c) => dark(r + 4, c + 4))) };
}
/** The modules of the SVG the server or the page draws. */
function matrixOfSvg(svg) {
  const all = Number(/viewBox="0 0 (\d+) \1"/.exec(svg)?.[1]);
  if (!all || !new RegExp(`<rect width="${all}" height="${all}" fill="#fff"/>`).test(svg) || !/<path d="[^"]*" fill="#000"\/>/.test(svg)) throw new Error('not black on white');
  const matrix = Array.from({ length: all - 8 }, () => new Array(all - 8).fill(false));
  for (const [, x, y, w] of /<path d="([^"]*)"/.exec(svg)[1].matchAll(/M(\d+) (\d+)h(\d+)v1h-\3z/g)) {
    if (+x < 4 || +y < 4 || +x + +w > all - 4 || +y > all - 5) throw new Error('a dark module in the quiet zone');
    for (let i = 0; i < +w; i++) matrix[y - 4][+x - 4 + i] = true;
  }
  return matrix;
}
const reads = (matrix, text) => { try { const d = decodeQr(matrix); return d.text === text ? d : `read ${d.text.slice(0, 80)}`; } catch (err) { return err.message; } };

// ================= the rules =================
function rules() {
  section('the rules');
  const [poster] = C.PLACES;
  check('five places, each with its own source and medium', C.PLACES.map((p) => p.key).join() === 'poster,bulletin,email,social,other' && new Set(C.PLACES.map((p) => p.source)).size === 5);
  for (const [name, tag] of [['Winter concert poster', 'winter-concert-poster'], ['  Café Night — Fall 2026! ', 'cafe-night-fall-2026'], ['Kids’ Sabbath', 'kids-sabbath'], ['***', ''], ['A'.repeat(80), 'a'.repeat(40)], [`${'word '.repeat(12)}`, 'word-word-word-word-word-word-word-word']]) {
    check(`a tag from “${name.slice(0, 20)}”`, C.slugTag(name) === tag, C.slugTag(name));
  }
  check('every tag made or allowed is stored by the counter as written', ['winter-concert', 'vbs-2027', 'camp_meeting.2027', '2026-12-01', 'july-14-2026'].every((t) => C.tagProblem(poster, t) === null && C.PLACES.every((p) => cleanTags(p.source, p.medium, t).join() === [p.source, p.medium, t].join())));
  for (const [tag, why] of [['', 'Give the link'], ['x'.repeat(41), '40 characters'], ['Spring', 'small letters'], ['two words', 'No spaces'], ['a&b', 'small letters'], ['<b>', 'small letters'], ['515-555-0123', 'not counted'], ['call-5155550123', 'not counted'], ['jane.doe.gmail.com', 'not counted'], ['janedoeatgmail', 'not counted']]) {
    check(`tag “${tag.slice(0, 20)}” is refused, saying why`, C.tagProblem(poster, tag)?.includes(why), C.tagProblem(poster, tag));
  }
  const own = new Set(['stories.example.org', 'localhost']);
  for (const [address, path_] of [['/', '/'], ['/news/', '/news'], ['/stories/a-b/?utm_source=x#top', '/stories/a-b'], ['https://stories.example.org/stories/a-b/', '/stories/a-b'], ['http://www.stories.example.org/news', '/news'], ['stories.example.org/pages/about/', '/pages/about'], ['HTTPS://STORIES.EXAMPLE.ORG/news/', '/news'], [`${BASE}/news/`, '/news']]) {
    check(`an address of this site: ${address}`, C.readSiteAddress(address, own) === path_, C.readSiteAddress(address, own));
  }
  for (const address of ['', 'news', 'https://example.org/news/', 'https://stories.example.org.evil.example/news', 'https://evil.example/?u=https://stories.example.org/', '//evil.example/news', '/\\evil.example', 'javascript:alert(1)', 'data:text/html,x', 'ftp://stories.example.org/a', 'https://user@stories.example.org/news', '/a b', `/${'a'.repeat(300)}`]) {
    check(`not an address of this site: ${address.slice(0, 40)}`, C.readSiteAddress(address, own) === null, C.readSiteAddress(address, own));
  }
  check('the link is a plain address with the three words', C.linkAddress('https://s.example.org', '/stories/a', 'poster', 'print', 'fall') === 'https://s.example.org/stories/a/?utm_source=poster&utm_medium=print&utm_campaign=fall' && C.linkAddress('https://s.example.org', '/', 'link', 'other', 'x') === 'https://s.example.org/?utm_source=link&utm_medium=other&utm_campaign=x');
  check('the short address is host and page', C.shortAddress('https://www.s.example.org', '/stories/a') === 's.example.org/stories/a' && C.shortAddress('https://s.example.org', '/') === 's.example.org');
  check('small numbers are not given', C.arrivalsWords(0, 3) === 'No arrivals yet' && C.arrivalsWords(1, 3) === 'Fewer than 3' && C.arrivalsWords(2, 3) === 'Fewer than 3' && C.arrivalsWords(3, 3) === '3' && C.arrivalsWords(1234, 3) === '1,234');
}

// ================= the QR maker =================
function codes() {
  section('the QR maker, read back');
  const rand = (n) => [...randomBytes(n)].map((b) => 'abcdefghijklmnopqrstuvwxyz0123456789/?&=-._%:'[b % 45]).join('');
  const masks = new Set(), bad = [];
  const lengths = new Set([...Array(260).keys(), ...CAPACITY.flatMap((c) => [c, c + 1]).filter((n) => n <= 2331)]);
  for (const n of lengths) {
    const text = rand(n);
    const qr = encodeQr(text);
    const want = CAPACITY.findIndex((c) => n <= c) + 1;
    const got = reads(qr.modules, text);
    if (typeof got === 'string' || qr.version !== want || got.mask !== qr.mask || qr.size !== qr.modules.length) bad.push(`${n}: v${qr.version} (want ${want}) ${typeof got === 'string' ? got : ''}`);
    masks.add(qr.mask);
  }
  check(`${lengths.size} lengths, every version boundary included, decode to the same words in the smallest version`, bad.length === 0, bad.slice(0, 5).join(' ; '));
  check('versions 1 to 40 were all made', new Set([...lengths].map((n) => encodeQr('x'.repeat(n)).version)).size === 40);
  check('all eight masks are chosen somewhere', masks.size === 8, [...masks].sort().join());
  let longer = false; try { encodeQr('x'.repeat(2332)); } catch (err) { longer = err instanceof RangeError; }
  check('more than a code holds is refused', longer);
  for (const text of ['', 'Ünïcode café — ✓ 😀', 'https://stories.imadventist.org/stories/2026-11-02-a-long-synthetic-slug-for-a-poster/?utm_source=bulletin&utm_medium=print&utm_campaign=spring-camp']) {
    check(`reads back: ${text.slice(0, 40) || '(empty)'}`, typeof reads(encodeQr(text).modules, text) === 'object', reads(encodeQr(text).modules, text));
  }
  // The mask chosen is the one with the lowest penalty of the eight, counted again here.
  const wrong = [];
  for (const n of [1, 20, 75, 150, 300]) {
    const qr = encodeQr(rand(n));
    const fixed = functionMap(qr.version);
    const scores = [...Array(8).keys()].map((mask) => {
      const m = qr.modules.map((row, r) => row.map((v, c) => (fixed[r][c] ? v : v !== unmask[qr.mask](r, c) !== unmask[mask](r, c))));
      // The format words of that mask, in both places.
      const bits = FORMATS_M[mask];
      [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]].forEach(([r, c], i) => { m[r][c] = bits[i] === '1'; });
      for (let i = 0; i < 7; i++) m[qr.size - 1 - i][8] = bits[i] === '1';
      for (let i = 0; i < 8; i++) m[8][qr.size - 8 + i] = bits[7 + i] === '1';
      return score(m);
    });
    if (scores[qr.mask] !== Math.min(...scores)) wrong.push(`${n}: chose ${qr.mask} of ${scores.join()}`);
  }
  check('the mask chosen has the lowest penalty', wrong.length === 0, wrong.join(' ; '));
  const qr = encodeQr('https://example.org/?a=1&b=2');
  const svg = qrSvg(qr, 'QR code for <“A & B”>', 2000);
  check('the SVG is black on white with its quiet zone, and reads back', typeof reads(matrixOfSvg(svg), 'https://example.org/?a=1&b=2') === 'object' && svg.includes(`viewBox="0 0 ${qr.size + 8} ${qr.size + 8}"`) && svg.includes('width="2000"'));
  check('a name in it is escaped', svg.includes('&lt;“A &amp; B”&gt;') && !svg.includes('<“'));
  check('the rows the page draws from are the modules', qrRows(qr).split(',').every((row, r) => row === qr.modules[r].map(Number).join('')));
}

// ================= server helpers =================
async function start(root, dir, extra = {}) {
  await stop();
  server = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: dir, SITE_URL: BASE, AUTH_SECRET: 'synthetic-campaigns-' + 's'.repeat(40), RESEND_API_KEY: '', EMAIL_API_URL: '', PUBLISH_TOKEN: PUBLISH, TURNSTILE_SECRET_KEY: '', DISCORD_WEBHOOK_URL: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', SCHEDULE_CHECK_MS: '3600000', TRUST_PROXY: 'true', AUDIENCE_FLUSH_MS: '100', NODE_OPTIONS: '--require ' + path.join(ROOT, 'scripts/test-dns-preload.cjs'), NO_PROXY: 'localhost,127.0.0.1', ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => logs.push(String(d))); server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { await fetch(`${BASE}/admin/login`); return true; } catch { await sleep(200); } }
  throw new Error('the server did not start: ' + logs.join('').slice(-2000));
}
async function stop() {
  if (!server) return;
  const s = server; server = undefined;
  if (s.exitCode !== null || s.signalCode !== null) return;
  const done = new Promise((r) => s.once('exit', r));
  s.kill('SIGTERM');
  const killer = setTimeout(() => s.kill('SIGKILL'), 5000);
  await done; clearTimeout(killer);
}
const P = {};
function person(key, role = 'editor', { roleId = null, access = 'full', sections = [], groups = [] } = {}) {
  const now = Date.now(), token = randomBytes(32).toString('base64url');
  const id = Number(run("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)", `${key}@e2e-mail.com`, `Synthetic ${key}`, role, access, now, now, now).lastInsertRowid);
  if (roleId) run('UPDATE users SET role_id = ? WHERE id = ?', roleId, id);
  for (const s of sections) run('INSERT INTO user_sections (user_id, section) VALUES (?, ?)', id, s);
  for (const g of groups) run('INSERT INTO user_groups (user_id, group_key) VALUES (?, ?)', id, g);
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', createHash('sha256').update(token).digest('hex'), id, now, now, now + 10 * 86_400_000, now);
  P[key] = { id, token };
}
async function req(who, method, url, fields, { headers = {}, origin } = {}) {
  const h = { 'User-Agent': AGENT_UA, ...(who ? { Cookie: `__Host-imc_session=${P[who].token}` } : {}) };
  if (method !== 'GET') h.Origin = origin ?? BASE;
  let body;
  if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers: { ...h, ...headers }, body, redirect: 'manual' });
  const bytes = Buffer.from(await res.arrayBuffer());
  return { status: res.status, text: bytes.toString('utf8'), bytes, loc: res.headers.get('location') ?? '', headers: res.headers };
}
const get = (url, who) => req(who, 'GET', url);
const post = (url, fields, who = 'admin', o) => req(who, 'POST', url, { page_user: String(P[who]?.id ?? 0), ...fields }, o);
const unescape = (v) => v.replace(/&#38;|&amp;/g, '&').replace(/&#39;/g, "'").replace(/&#34;|&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const alertOf = (r) => unescape(/<p class="admin-error" role="alert"[^>]*>([\s\S]*?)<\/p>/.exec(r.text)?.[1] ?? '');
const LINKS = '/admin/audience/links';
const linkRow = (id) => one('SELECT * FROM audience_links WHERE id = ?', id);
const live = () => Number(one('SELECT COUNT(*) n FROM audience_links WHERE deleted_at IS NULL').n);
/** Make a link with the form; the id of the new one, or the answer. */
async function make(fields, who = 'admin') {
  const r = await post(LINKS, { name: 'Synthetic link', page: '/', address: '', place: 'poster', tag: '', ...fields }, who);
  const id = Number(/\/links\/(\d+)\?n=made$/.exec(r.loc)?.[1] ?? 0);
  return { ...r, id };
}
const features = (on) => run("INSERT INTO feature_settings (id, version, config, updated_at) VALUES (1, 1, ?1, 1) ON CONFLICT (id) DO UPDATE SET config = ?1, version = version + 1", JSON.stringify({ on }));
const arrive = (day, source, medium, campaign, views) => run('INSERT INTO audience_campaigns (day, source, medium, campaign, views) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET views = views + excluded.views', day, source, medium, campaign, views);

const S = {};
async function seedStories() {
  for (const [date, title, sec, area] of [['2026-11-02', 'synthetic harvest', 'news', 'conference'], ['2026-11-03', 'synthetic camp', 'youth', 'pathfinders'], ['2026-11-04', 'synthetic hike', 'features', '']]) {
    const slugTitle = title.replaceAll('-', ' ');
    const r = await fetch(`${BASE}/api/publish`, { method: 'POST', headers: { Authorization: `Bearer ${PUBLISH}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ newsletter: { name: 'Synthetic', issueDate: date }, stories: [{ ref: 'a', title: slugTitle, section: sec, area: area || undefined, author: 'Synthetic Author', body: 'Synthetic Studio text that is long enough to read.', photos: [] }] }) });
    if (!r.ok) throw new Error(`publish: ${r.status} ${await r.text()}`);
  }
  [S.news, S.youth, S.features] = q("SELECT slug FROM stories WHERE slug LIKE '2026-11-0%synthetic%' ORDER BY date").map((r) => r.slug);
}

// ================= off =================
const PUBLIC = ['/', '/news/', '/youth/', '/submit/', '/search/', '/stories.json', '/rss.xml', '/api/navigation', '/not-a-page/'];
async function off() {
  section('switched off');
  const dir = path.join(scratch, 'data');
  await start(ROOT, dir);
  db = openDatabase(dir);
  await get('/');
  check('the archived stories are taken in first', await until(() => !!one("SELECT 1 FROM app_state WHERE key = 'git_adopted_at'"), 60000));
  await seedStories();
  person('admin', 'admin');
  if (OLD) {
    // Both read the same database; the one thing that differs between asks is the time of asking.
    const pages = [...PUBLIC, `/stories/${S.news}/`];
    const same = (r) => r.text.replace(/"generated":\s*"[^"]*"/, '');
    const oldDir = path.join(scratch, 'compare');
    fs.cpSync(dir, oldDir, { recursive: true });
    db.close();
    await stop();
    await start(ROOT, oldDir);
    const now = {};
    for (const p of pages) now[p] = await get(p);
    await start(OLD, oldDir);
    for (const p of pages) {
      const was = await get(p);
      check(`${p} is byte for byte what the release before sends`, now[p].status === was.status && same(now[p]) === same(was), `${was.status} ${now[p].status} ${was.bytes.length} ${now[p].bytes.length}`);
    }
    await start(ROOT, dir);
    db = openDatabase(dir);
  } else console.log('-- OLD_ROOT not set: no comparison of public pages');
  for (const url of [LINKS, `${LINKS}/1`, `${LINKS}/1/print`, `${LINKS}/1/qr.svg`]) check(`${url} is not there while visitor numbers are off`, (await get(url, 'admin')).status === 404);
  check('nor can a link be made', (await make({})).status === 404 && live() === 0);
  const rows = (await get('/admin/published', 'admin')).text;
  check('and no row offers one', !rows.includes('campaign link') && !(await get('/admin/content', 'admin')).text.includes('campaign link'));
  return dir;
}

// ================= making and keeping links =================
async function links() {
  section('switched on: making links');
  features(['visitors', 'groups']);
  await sleep(1200);
  let r = await get(LINKS, 'admin');
  check('an empty list with the form, the tabs and nothing else', r.status === 200 && r.text.includes('New link') && r.text.includes('Make the link') && r.text.includes('aria-label="Audience tools"') && !r.text.includes('class="cl-list"'), r.status);
  check('the Audience screen has the tabs too', (await get('/admin/audience', 'admin')).text.includes('href="/admin/audience/links"'));
  check('the pages offered are live ones of this site', r.text.includes(`value="/stories/${S.news}/"`) && r.text.includes('value="/news/"') && r.text.includes('value="/"'));
  r = await get(`${LINKS}?page=/stories/${S.youth}/`, 'admin');
  check('a story’s button opens the form with that story chosen', new RegExp(`value="/stories/${S.youth}/" selected`).test(r.text));
  check('rows of live stories offer it', (await get('/admin/published', 'admin')).text.includes(`href="/admin/audience/links?page=/stories/${S.news}/#new"`) && (await get('/admin/content', 'admin')).text.includes(`page=/stories/${S.news}/#new`));

  const a = await make({ name: 'Winter concert poster', page: `/stories/${S.news}/` });
  const row = linkRow(a.id);
  check('a link is made, its tag from the name', a.status === 303 && row?.path === `/stories/${S.news}` && row.campaign === 'winter-concert-poster' && row.source === 'poster' && row.medium === 'print' && row.since === today() && row.version === 1, JSON.stringify(row));
  const url = `${BASE}/stories/${S.news}/?utm_source=poster&utm_medium=print&utm_campaign=winter-concert-poster`;
  r = await get(`${LINKS}/${a.id}?n=made`, 'admin');
  check('its page shows the link, a code of it, the downloads and no arrivals yet', r.status === 200 && unescape(r.text).includes(url) && r.text.includes('Download SVG (for print)') && r.text.includes('Download PNG') && r.text.includes('Printable page') && r.text.includes('No arrivals yet') && r.text.includes('not a person'));
  const drawn = /<svg [\s\S]*?<\/svg>/g.exec(r.text.slice(r.text.indexOf('id="cl-qr"')))[0];
  check('the code on the page reads as the link', typeof reads(matrixOfSvg(drawn), url) === 'object', reads(matrixOfSvg(drawn), url));
  r = await get(`${LINKS}/${a.id}/qr.svg`, 'admin');
  check('the SVG download reads as the link', r.status === 200 && r.headers.get('content-type').startsWith('image/svg+xml') && r.headers.get('content-disposition') === 'attachment; filename="qr-winter-concert-poster.svg"' && r.headers.get('cache-control').includes('no-store') && typeof reads(matrixOfSvg(r.text), url) === 'object', `${r.status} ${r.headers.get('content-disposition')} ${reads(matrixOfSvg(r.text), url)}`);
  r = await get(`${LINKS}/${a.id}/print`, 'admin');
  check('the printable page has the code, the name and the short address', r.status === 200 && /<h1[^>]*>Winter concert poster<\/h1>/.test(r.text) && r.text.includes(`localhost:${PORT}/stories/${S.news}<`) && typeof reads(matrixOfSvg(/<svg [\s\S]*?<\/svg>/.exec(r.text)[0]), url) === 'object');
  check('the link itself is a page that opens', (await get(url.slice(BASE.length))).status === 200);

  const b = await make({ name: 'Bulletin note', page: '/', address: `${BASE}/news/?x=1#top`, place: 'bulletin', tag: 'fall-bulletin' });
  check('a pasted address of this site wins, and the typed tag is kept', linkRow(b.id)?.path === '/news' && linkRow(b.id).campaign === 'fall-bulletin' && linkRow(b.id).medium === 'print', JSON.stringify(linkRow(b.id)));
  const same = await make({ name: 'Winter concert poster', place: 'email' });
  check('the same tag for another kind of place is another link', same.id > 0 && linkRow(same.id).source === 'email');

  section('what is refused');
  const count = live();
  const refused = async (name, fields, words, status = 400) => {
    const r = await make(fields);
    check(`${name} is refused and says why`, r.status === status && alertOf(r).includes(words) && live() === count, `${r.status} ${alertOf(r)}`);
    return r;
  };
  await refused('no name', { name: '  ' }, 'Give the link a name');
  await refused('a very long name', { name: 'x'.repeat(121) }, '120 characters');
  await refused('another website', { address: 'https://example.org/news/' }, 'Other websites');
  await refused('a protocol-relative address', { address: '//example.org/x' }, 'Other websites');
  await refused('a page that is not there', { address: '/stories/made-up/' }, 'readers can open now');
  await refused('a dashboard address', { address: '/admin/' }, 'readers can open now');
  await refused('an unknown place', { place: 'radio' }, 'Choose where');
  await refused('a tag with spaces', { tag: 'two words' }, 'No spaces');
  await refused('a telephone number as tag', { tag: '515-555-0123' }, 'not counted');
  await refused('a tag made from a name that can’t be one', { name: 'Call 515-555-0123' }, 'from the name');
  await refused('a name no tag can be made from', { name: '!!!' }, 'from the name');
  const dup = await refused('the same three words again', { name: 'Winter concert poster', tag: 'winter-concert-poster' }, 'choose a different tag', 409);
  check('and what was typed stays', dup.text.includes('value="Winter concert poster"') && dup.text.includes('value="winter-concert-poster"'));
  r = await make({ name: SECRET_NAME });
  S.secret = r.id;
  r = await post(LINKS, { name: 'x', page: '/', place: 'poster', page_user: '999' });
  check('a page opened by someone else saves nothing', r.status === 409 && live() === count + 1, r.status);
  r = await post(LINKS, { name: 'x', page: '/', place: 'poster' }, 'admin', { origin: 'https://example.org' });
  check('a form from another site saves nothing', r.status === 403 && live() === count + 1, r.status);

  section('renaming, archiving, deleting');
  const act = (id, action, more = {}, who = 'admin') => post(`${LINKS}/${id}`, { action, version: String(linkRow(id)?.version ?? 1), ...more }, who);
  r = await act(a.id, 'rename', { name: 'Winter concert, lobby' });
  check('the name changes; the page, words and link do not', r.status === 303 && linkRow(a.id).name === 'Winter concert, lobby' && linkRow(a.id).campaign === 'winter-concert-poster' && linkRow(a.id).version === 2);
  r = await act(a.id, 'rename', { name: 'Old tab', version: '1' });
  check('an old version changes nothing and keeps what was typed', r.status === 409 && linkRow(a.id).name === 'Winter concert, lobby' && r.text.includes('value="Old tab"') && alertOf(r).includes('Someone else'));
  check('an empty name is refused', (await act(a.id, 'rename', { name: ' ' })).status === 400);
  check('an unknown action is refused', (await act(a.id, 'retarget', { path: '/' })).status === 400 && linkRow(a.id).version === 2);
  await act(b.id, 'archive');
  r = await get(LINKS, 'admin');
  check('archived links leave the list and are found under Archived', !r.text.includes('Bulletin note') && r.text.includes('Archived links (1)') && (await get(`${LINKS}?show=archived`, 'admin')).text.includes('Bulletin note'));
  check('its code still downloads and its page still opens', (await get(`${LINKS}/${b.id}/qr.svg`, 'admin')).status === 200 && (await get('/news/?utm_source=bulletin&utm_medium=print&utm_campaign=fall-bulletin')).status === 200);
  await act(b.id, 'restore');
  check('and comes back', (await get(LINKS, 'admin')).text.includes('Bulletin note') && linkRow(b.id).archived_at === null);
  r = await get(`${LINKS}?q=concert`, 'admin');
  check('search by name', r.text.includes('Winter concert, lobby') && !r.text.includes('Bulletin note'));
  r = await get(`${LINKS}?place=bulletin`, 'admin');
  check('filter by place', r.text.includes('Bulletin note') && !r.text.includes('Winter concert, lobby') && r.text.includes('1 link.'));
  r = await get(`${LINKS}/${b.id}?confirm=delete`, 'admin');
  check('deleting asks first, saying a printed code keeps working', r.text.includes('A printed code keeps working') && linkRow(b.id).deleted_at === null);
  r = await act(b.id, 'delete');
  check('deleted: gone from the screens, only its three words kept', r.status === 303 && r.loc === `${LINKS}?n=deleted` && linkRow(b.id).name === '' && linkRow(b.id).path === '' && linkRow(b.id).campaign === 'fall-bulletin' && (await get(`${LINKS}/${b.id}`, 'admin')).status === 404 && (await get(`${LINKS}/${b.id}/qr.svg`, 'admin')).status === 404 && (await get(`${LINKS}/${b.id}/print`, 'admin')).status === 404 && (await act(b.id, 'restore')).status === 404);
  check('the printed code still opens its page', (await get('/news/?utm_source=bulletin&utm_medium=print&utm_campaign=fall-bulletin')).status === 200);
  r = await make({ name: 'Another', place: 'bulletin', tag: 'fall-bulletin' });
  check('its words can’t be taken by a new link', r.status === 409 && alertOf(r).includes('since deleted'));
  for (const id of ['0', '999999', 'abc', '1.5']) check(`no link ${id}`, (await get(`${LINKS}/${id}`, 'admin')).status === 404);

  section('the limit');
  const have = live();
  db.exec('BEGIN');
  for (let i = have; i < 500; i++) run("INSERT INTO audience_links (name, path, place, source, medium, campaign, since, created_at, updated_at) VALUES (?, '/', 'other', 'link', 'other', ?, ?, ?, ?)", `Synthetic filler ${i}`, `filler-${i}`, today(), i, i);
  db.exec('COMMIT');
  r = await make({ name: 'One too many' });
  check('500 links and no more', r.status === 409 && alertOf(r).includes('500 links') && live() === 500, `${r.status} ${alertOf(r)}`);
  r = await get(LINKS, 'admin');
  check('the list is paged', r.text.split('class="cl-code"').length - 1 === 50 && r.text.includes('Page 1 of 10') && (await get(`${LINKS}?p=10`, 'admin')).text.includes('Page 10 of 10'));
  run("DELETE FROM audience_links WHERE name LIKE 'Synthetic filler%'");
  return a.id;
}

// ================= who may =================
async function reach(adminLink) {
  section('who may see and make which links');
  person('editor');
  person('writer', 'editor', { access: 'contributor' });
  person('youth', 'editor', { access: 'section', sections: ['youth'] });
  run("INSERT INTO site_groups (key, name, position) VALUES ('synthetic-north', 'Synthetic North', 1)");
  person('comm', 'editor', { access: 'contributor', roleId: 'communicator', groups: ['synthetic-north'] });
  run("UPDATE stories SET group_key = 'synthetic-north', rev = rev + 1 WHERE slug = ?", S.features);
  run("INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES ('r_numbers', 'Synthetic numbers only', 0, 1, 1, 1), ('r_linker', 'Synthetic links without numbers', 0, 1, 1, 1), ('r_small', 'Synthetic narrow', 0, 1, 1, 1)");
  const grant = (role, p, scope = 'all') => run('INSERT INTO role_permissions (role_id, permission, scope) VALUES (?, ?, ?)', role, p, scope);
  grant('r_numbers', 'audience.view'); grant('r_linker', 'audience.links');
  grant('r_small', 'audience.view'); grant('r_small', 'audience.links', 'sections');
  person('numbers', 'editor', { access: 'contributor', roleId: 'r_numbers' });
  person('linker', 'editor', { access: 'contributor', roleId: 'r_linker' });
  person('small', 'editor', { access: 'contributor', roleId: 'r_small', sections: ['news'] });
  await sleep(1200);
  check('an editor sees every link', (await get(LINKS, 'editor')).text.includes('Winter concert, lobby') && (await get(`${LINKS}/${adminLink}`, 'editor')).status === 200);
  for (const who of ['writer', 'numbers', 'linker']) {
    for (const url of [LINKS, `${LINKS}/${adminLink}`, `${LINKS}/${adminLink}/print`, `${LINKS}/${adminLink}/qr.svg`]) check(`${who}: ${url} is refused`, (await get(url, who)).status === 403, (await get(url, who)).status);
    check(`${who}: can’t make one`, (await make({ name: `By ${who}` }, who)).status === 403);
  }
  check('someone with numbers only sees no tabs', !(await get('/admin/audience', 'numbers')).text.includes('/admin/audience/links'));
  check('a visitor is sent to sign in', (await get(LINKS)).status === 302 && (await get(`${LINKS}/${adminLink}/qr.svg`)).status === 302);

  let r = await get(LINKS, 'youth');
  check('a section editor starts with none of the others', r.status === 200 && !r.text.includes('Winter concert, lobby') && !r.text.includes(SECRET_NAME) && r.text.includes(`value="/stories/${S.youth}/"`) && !r.text.includes(`value="/stories/${S.news}/"`) && !r.text.includes('value="/news/"'));
  for (const url of [`${LINKS}/${adminLink}`, `${LINKS}/${adminLink}/print`, `${LINKS}/${adminLink}/qr.svg`]) check(`another section’s link is not found: ${url}`, (await get(url, 'youth')).status === 404);
  for (const action of ['rename', 'archive', 'delete']) check(`nor can they ${action} it`, (await post(`${LINKS}/${adminLink}`, { action, name: 'Taken', version: String(linkRow(adminLink).version) }, 'youth')).status === 404 && linkRow(adminLink).deleted_at === null && linkRow(adminLink).name === 'Winter concert, lobby');
  for (const address of [`/stories/${S.news}/`, '/', '/news/']) {
    r = await make({ name: 'Not mine', address }, 'youth');
    check(`they can’t make a link to ${address}`, r.status === 400 && alertOf(r).includes('your own sections'), `${r.status} ${alertOf(r)}`);
  }
  check('rows offer it on their stories only', (await get('/admin/published', 'youth')).text.includes(`page=/stories/${S.youth}/#new`) && !(await get('/admin/published', 'youth')).text.includes(`page=/stories/${S.news}/#new`));
  arrive(today(), 'poster', 'print', 'made-elsewhere', 40);
  r = await make({ name: 'Made elsewhere', address: `/stories/${S.youth}/` }, 'youth');
  check('they can’t read another link’s arrivals by taking its words', r.status === 409 && alertOf(r).includes('made elsewhere'), `${r.status} ${alertOf(r)}`);
  const y = await make({ name: 'Youth flyer', address: `/stories/${S.youth}/` }, 'youth');
  check('they make a link to their own story and see it', y.id > 0 && (await get(`${LINKS}/${y.id}`, 'youth')).status === 200 && (await get(LINKS, 'youth')).text.includes('Youth flyer'));
  r = await get(`${LINKS}?download=1`, 'youth');
  check('their spreadsheet holds only theirs', r.text.includes('Youth flyer') && !r.text.includes('Winter concert'));
  const c = await make({ name: 'North card', address: `/stories/${S.features}/` }, 'comm');
  check('a communicator: their group’s story', c.id > 0 && (await get(`${LINKS}/${c.id}`, 'comm')).status === 200 && (await get(`${LINKS}/${y.id}`, 'comm')).status === 404 && (await get(`${LINKS}/${c.id}`, 'youth')).status === 404);
  check('numbers for all and links for sections: links of their sections only', (await get(`${LINKS}/${adminLink}`, 'small')).status === 200 && (await get(`${LINKS}/${y.id}`, 'small')).status === 404);
  // The story moves out of their section: so does the link.
  run("UPDATE stories SET section = 'news', area = 'conference', rev = rev + 1 WHERE slug = ?", S.youth);
  await sleep(1200);
  check('a link follows its story’s section', (await get(`${LINKS}/${y.id}`, 'youth')).status === 404);
  run("UPDATE stories SET section = 'youth', area = 'pathfinders', rev = rev + 1 WHERE slug = ?", S.youth);

  section('what is written down');
  const audit = q("SELECT action, target, detail FROM audit_log WHERE action LIKE 'audience.link%'");
  check('every change is in the audit log', ['create', 'rename', 'archive', 'restore', 'delete'].every((a) => audit.some((e) => e.action === `audience.link_${a}`)), audit.map((e) => e.action).join());
  const written = JSON.stringify(audit);
  check('with ids and field names only', audit.every((e) => /^audience_link:\d+$/.test(e.target)) && !/Winter|Youth flyer|Bulletin note|concert|fall-bulletin|stories|utm|Zebulon|zebulon/.test(written), written.slice(0, 300));
  return y.id;
}

// ================= arrivals =================
async function results(adminLink) {
  section('arrivals');
  const w = ['poster', 'print', 'winter-concert-poster'];
  const shown = async (days = 28) => /<p class="au-number">([^<]*)<\/p>/.exec((await get(`${LINKS}/${adminLink}?days=${days}`, 'admin')).text)?.[1];
  run('DELETE FROM audience_campaigns');
  // Some page views, so the Audience screen has numbers to show at all.
  run("INSERT OR REPLACE INTO audience_pages (day, path, views) VALUES (?, '/', 50)", today());
  run('UPDATE audience_links SET since = ? WHERE id = ?', addDays(today(), -400), adminLink);
  check('none', (await shown()) === 'No arrivals yet');
  arrive(today(), ...w, 2);
  check('two are fewer than 3', (await shown()) === 'Fewer than 3');
  arrive(addDays(today(), -3), ...w, 5);
  arrive(addDays(today(), -20), ...w, 100);
  arrive(addDays(today(), -60), ...w, 1000);
  arrive(addDays(today(), -200), ...w, 10000);
  arrive(today(), 'poster', 'print', 'another-poster', 9999);
  arrive(today(), 'email', 'print', w[2], 9999);
  for (const [days, n] of [[7, '7'], [28, '107'], [90, '1,107'], [365, '11,107']]) check(`${days} days: ${n}`, (await shown(days)) === n, await shown(days));
  run('UPDATE audience_links SET since = ? WHERE id = ?', addDays(today(), -5), adminLink);
  check('only from the day the link was made', (await shown(90)) === '7', await shown(90));
  run('UPDATE audience_links SET since = ? WHERE id = ?', addDays(today(), -90), adminLink);
  let r = await get(`${LINKS}?days=7`, 'admin');
  check('the list shows them', new RegExp('Winter concert, lobby[\\s\\S]{0,400}<p class="cl-result">7 arrivals</p>').test(r.text) && r.text.includes('No arrivals yet'));
  r = await get('/admin/audience?days=7', 'admin');
  check('the campaign table of the Audience screen names it, linked, with its words', r.text.includes(`href="/admin/audience/links/${adminLink}?days=7">Winter concert, lobby</a>`) && r.text.includes('Campaign: winter-concert-poster') && r.text.includes('another-poster'));
  r = await get('/admin/audience?days=7&download=campaigns', 'admin');
  check('and its spreadsheet has the name', r.text.includes('Source,Medium,Campaign,Arrivals,Link name') && r.text.includes('poster,print,winter-concert-poster,7,"Winter concert, lobby"'), r.text);
  r = await get('/admin/audience?days=7', 'numbers');
  check('without the right to links only the words are shown', r.status === 200 && r.text.includes('winter-concert-poster') && !r.text.includes('Winter concert') && !(await get('/admin/audience?days=7&download=campaigns', 'numbers')).text.includes('Winter'));
  const formula = await make({ name: '=HYPERLINK("http://example.org","x")', tag: 'formula-check' });
  r = await get(`${LINKS}?download=1&days=7`, 'admin');
  check('the spreadsheet of links: names, links, arrivals, and no formula', r.status === 200 && r.headers.get('content-disposition').includes('campaign-links-') && r.text.startsWith('\uFEFFName,Used on,Campaign tag,') && r.text.includes("\"'=HYPERLINK(\"\"http://example.org\"\",\"\"x\"\")\"") && r.text.includes('"Winter concert, lobby",Poster,winter-concert-poster,poster,print,synthetic harvest') && r.text.includes(',No arrivals yet,'), r.text.slice(0, 600));
  run('DELETE FROM audience_links WHERE id = ?', formula.id);
  run("UPDATE stories SET draft = 1, rev = rev + 1 WHERE slug = ?", S.news);
  await start(ROOT, path.join(scratch, 'data'));
  r = await get(`${LINKS}/${adminLink}`, 'admin');
  check('a page that left the site is said so; the link stays', r.status === 200 && r.text.includes('not on the site now') && r.text.includes('winter-concert-poster'));
  run("UPDATE stories SET draft = 0, rev = rev + 1 WHERE slug = ?", S.news);
  await start(ROOT, path.join(scratch, 'data'));
}

// ================= the browser =================
async function inBrowser(adminLink) {
  const { chromium } = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || '/opt/node-tools', 'node_modules') + '/')('playwright');
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  section('a visit on the link is counted');
  run('DELETE FROM audience_campaigns');
  for (let i = 0; i < 3; i++) {
    const context = await browser.newContext({ userAgent: AGENT_UA });
    await context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false }));
    const tab = await context.newPage();
    await tab.goto(`${BASE}/stories/${S.news}/?utm_source=poster&utm_medium=print&utm_campaign=winter-concert-poster`);
    await until(() => Number(one("SELECT COALESCE(SUM(views), 0) n FROM audience_campaigns WHERE campaign = 'winter-concert-poster'").n) === i + 1);
    await context.close();
  }
  check('three visits, three arrivals on the link', /<p class="au-number">3</.test((await get(`${LINKS}/${adminLink}?days=7`, 'admin')).text));

  section('axe, widths, keyboard, downloads, no JavaScript');
  // Made-up numbers and links for the screens.
  for (const [i, [name, place, address, n]] of [['Bulletin, first Sabbath', 'bulletin', '/', 46], ['Monthly email', 'email', '/news/', 2], ['Fall social post', 'social', `/stories/${S.youth}/`, 0]].entries()) {
    const made = await make({ name, place, address });
    if (n) arrive(addDays(today(), -i), C.readPlace(place).source, C.readPlace(place).medium, C.slugTag(name), n);
    check(`${name} made`, made.id > 0, alertOf(made));
  }
  arrive(addDays(today(), -1), 'poster', 'print', 'winter-concert-poster', 211);
  const open = async (width, { dark = false, js = true, who = 'admin' } = {}) => {
    run('UPDATE users SET color_scheme = ? WHERE id = ?', dark ? 'dark' : 'light', P[who].id);
    const context = await browser.newContext({ viewport: { width, height: 900 }, javaScriptEnabled: js, colorScheme: dark ? 'dark' : 'light', reducedMotion: 'reduce', acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] });
    await context.addCookies([{ name: '__Host-imc_session', value: P[who].token, domain: 'localhost', path: '/', secure: true, httpOnly: true }]);
    return context;
  };
  const shot = async (tab, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await tab.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }); } };
  const axe = process.env.AXE_JS ? fs.readFileSync(process.env.AXE_JS, 'utf8') : '';
  check('axe is there to run', !!axe);
  const violations = async (tab, where) => {
    await tab.evaluate(axe);
    return tab.evaluate(async (scope) => (await window.axe.run(document.querySelector(scope), { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`), where);
  };
  const SCREENS = [['list', LINKS], ['link', `${LINKS}/${adminLink}`], ['confirm', `${LINKS}/${adminLink}?confirm=delete`], ['audience', '/admin/audience?days=7']];
  for (const newer of [0, 1]) {
    run('UPDATE users SET new_dashboard = ? WHERE id = ?', newer, P.admin.id);
    for (const dark of [false, true]) {
      const context = await open(1280, { dark }), tab = await context.newPage();
      for (const [name, url] of SCREENS) {
        await tab.goto(BASE + url);
        if (axe) { const bad = await violations(tab, 'main'); check(`axe ${newer ? 'new' : 'old'} dashboard, ${dark ? 'dark' : 'light'}, ${name}`, bad.length === 0, bad.join(' ; ')); }
        if (name !== 'confirm' && newer) { await tab.reload(); await shot(tab, `${name}-1280-${dark ? 'dark' : 'light'}`); }
      }
      if (dark) check('a code stays black on white in dark mode', await tab.goto(BASE + `${LINKS}/${adminLink}`).then(() => tab.evaluate(() => getComputedStyle(document.querySelector('.cl-code svg rect')).fill === 'rgb(255, 255, 255)' && getComputedStyle(document.querySelector('.cl-code svg path')).fill === 'rgb(0, 0, 0)')));
      await context.close();
    }
  }
  for (const width of [360, 390]) {
    const context = await open(width), tab = await context.newPage();
    for (const [name, url] of [...SCREENS.slice(0, 3), ['print', `${LINKS}/${adminLink}/print`]]) {
      await tab.goto(BASE + url);
      const wide = await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(`${width}px: ${name} does not scroll sideways`, wide <= 0, `${wide} ${await tab.evaluate(() => [...document.querySelectorAll('main, main *')].filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 1).slice(0, 6).map((e) => `${e.tagName}.${e.getAttribute('class')} ${Math.round(e.getBoundingClientRect().width)}`).join(' | '))}`);
      const small = await tab.evaluate(() => [...document.querySelectorAll('main a, main button, main select, main input:not([type=hidden]), .bar a, .bar button')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && !e.closest('p:not(.au-save)') && (b.height < 43.5 || b.width < 43.5); }).map((e) => `${e.tagName} ${e.textContent.trim().slice(0, 30)} ${e.getBoundingClientRect().height}`));
      check(`${width}px: ${name} has 44px targets`, small.length === 0, small.join(' | '));
      if (width === 390) await shot(tab, `${name}-390`);
    }
    await context.close();
  }

  let context = await open(1280), tab = await context.newPage();
  const errors = [];
  tab.on('pageerror', (e) => errors.push(e.message));
  await tab.goto(`${BASE}${LINKS}/${adminLink}/print`);
  if (axe) { const bad = await violations(tab, 'body'); check('axe: the print page', bad.length === 0, bad.join(' ; ')); }
  await shot(tab, 'print-1280');
  await tab.emulateMedia({ media: 'print' });
  check('on paper the buttons are gone', !(await tab.isVisible('.bar')) && (await tab.isVisible('.code svg')));
  await shot(tab, 'print-on-paper');
  await tab.emulateMedia({ media: 'screen' });

  await tab.goto(`${BASE}${LINKS}/${adminLink}`);
  const url = `${BASE}/stories/${S.news}/?utm_source=poster&utm_medium=print&utm_campaign=winter-concert-poster`;
  const download = async (click) => { const [file] = await Promise.all([tab.waitForEvent('download'), click()]); return { name: file.suggestedFilename(), bytes: fs.readFileSync(await file.path()) }; };
  const png = await download(() => tab.click('button:has-text("Download PNG")'));
  let got; try { const read = matrixOfPng(png.bytes); got = read.width >= 1000 ? reads(read.matrix, url) : `only ${read.width}px`; } catch (err) { got = err.message; }
  check('the PNG is at least 1000px, with a clear quiet zone, and reads as the link', png.name === 'qr-winter-concert-poster.png' && typeof got === 'object', `${png.name} ${got}`);
  const svg = await download(() => tab.click('a:has-text("Download SVG")'));
  check('the SVG saved by the browser reads as the link', svg.name === 'qr-winter-concert-poster.svg' && typeof reads(matrixOfSvg(svg.bytes.toString()), url) === 'object', svg.name);
  await tab.click('button:has-text("Copy link")');
  check('Copy puts the link on the clipboard and says so', (await tab.evaluate(() => navigator.clipboard.readText())) === url && (await tab.textContent('#cl-said')) === 'Link copied.');

  await tab.goto(BASE + LINKS);
  await tab.fill('#cl-name', 'Camp Meeting Poster!');
  check('the tag follows the name', (await tab.inputValue('#cl-tag')) === 'camp-meeting-poster');
  await tab.fill('#cl-tag', 'camp');
  await tab.fill('#cl-name', 'Camp Meeting 2027');
  check('until someone writes their own', (await tab.inputValue('#cl-tag')) === 'camp');
  // By keyboard alone, from the name to the new link.
  await tab.focus('#cl-name');
  for (let i = 0; i < 6 && (await tab.evaluate(() => document.activeElement.textContent.trim())) !== 'Make the link'; i++) await tab.keyboard.press('Tab');
  await Promise.all([tab.waitForURL(/n=made/), tab.keyboard.press('Enter')]);
  check('a link is made with the keyboard', !!one("SELECT 1 FROM audience_links WHERE campaign = 'camp' AND name = 'Camp Meeting 2027'"));
  check('no errors in the pages', errors.length === 0, errors.join());
  await context.close();

  context = await open(1280, { js: false }); tab = await context.newPage();
  await tab.goto(BASE + LINKS);
  check('without JavaScript no button that needs it is shown', (await tab.locator('button[data-copy]:visible').count()) === 0 && (await tab.locator('.cl-code svg').count()) > 0);
  await tab.fill('#cl-name', 'No script link');
  await tab.selectOption('#cl-place', 'social');
  await tab.fill('#cl-address', '/news/');
  await Promise.all([tab.waitForURL(/n=made/), tab.click('button:has-text("Make the link")')]);
  const noJs = one("SELECT id FROM audience_links WHERE name = 'No script link'").id;
  check('a link is made, renamed, archived and deleted by plain forms', linkRow(noJs).campaign === 'no-script-link');
  await tab.fill('#cl-rename', 'No script, renamed');
  await Promise.all([tab.waitForURL(/n=rename/), tab.click('button:has-text("Save name")')]);
  await Promise.all([tab.waitForURL(/n=archive/), tab.click('button:has-text("Archive")')]);
  await tab.click('a:has-text("Delete")');
  await Promise.all([tab.waitForURL(/n=deleted/), tab.click('button:has-text("Delete the link")')]);
  check('...all of them', linkRow(noJs).deleted_at !== null);
  const [file] = await Promise.all([tab.waitForEvent('download'), tab.click('.cl-list a:has-text("Download code")')]);
  check('the code downloads without JavaScript', file.suggestedFilename().endsWith('.svg'));
  await context.close();
  run('UPDATE users SET color_scheme = ?, new_dashboard = 1 WHERE id = ?', 'light', P.admin.id);
  context = await open(1280, { who: 'youth' }); tab = await context.newPage();
  await tab.goto(`${BASE}${LINKS}`);
  await shot(tab, 'list-section-editor-1280');
  await context.close();
}

// ================= the migration =================
/** Nobody loses or gains the right to give someone a built-in role. */
function seeding() {
  section('who may give which role, before and after the migration');
  db?.close();
  const dir = path.join(scratch, 'data-roles');
  db = openDatabase(dir);
  const all = readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations'));
  runMigrations(db, all.filter((m) => m.name < '089'));
  const own = (role) => q('SELECT permission p, scope s FROM role_permissions WHERE role_id = ?', role);
  const made = [];
  const make = (name, rights) => {
    const role = `r_m_${made.length}`; made.push([role, name]);
    run('INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES (?, ?, 0, 1, 1, 1)', role, `Synthetic ${name}`);
    for (const [p, sc] of new Map([...rights, ['people.manage', 'all']])) run('INSERT INTO role_permissions (role_id, permission, scope) VALUES (?, ?, ?)', role, p, sc);
  };
  for (const from of ['editor', 'section', 'communicator', 'contributor']) {
    const rights = own(from), scoped = rights.filter((x) => x.s !== 'all').map((x) => x.p);
    make(`${from} as it is`, rights.map((x) => [x.p, x.s]));
    make(`${from} for all`, rights.map((x) => [x.p, 'all']));
    make(`${from} less one`, rights.filter((x) => x.p !== 'stories.reject').map((x) => [x.p, 'all']));
    if (!scoped.length) continue;
    make(`${from}, one of them for all`, rights.map((x) => [x.p, x.p === scoped[0] ? 'all' : x.s]));
    make(`${from}, all but one for all`, rights.map((x) => [x.p, x.p === scoped.at(-1) ? x.s : 'all']));
  }
  const was = process.env.DATA_DIR; process.env.DATA_DIR = dir;
  const LEVEL = { editor: 'full', section: 'section', contributor: 'contributor', communicator: 'contributor' };
  const reaches = [{ sections: [], groups: [] }, { sections: ['news'], groups: ['north'] }, { sections: ['news', 'youth'], groups: ['north', 'south'] }];
  const judge = () => {
    const who = (id, role, at) => ({ id, role: 'editor', status: 'active', access: LEVEL[role] ?? 'contributor', roleId: role, rolePermissions: own(role).map((x) => [x.p, x.s]), extras: [], sections: at.sections, groups: at.groups, groupsStored: at.groups });
    return new Map(made.flatMap(([role, name]) => reaches.flatMap((mine, i) => Object.keys(LEVEL).flatMap((target) => reaches.map((theirs, j) => [`${name} (${i}) may give ${target} (${j})`, P7.holdsAll(who(9, role, mine), who(10, target, theirs))])))));
  };
  const could = judge();
  runMigrations(db, all.filter((m) => m.name.startsWith('089')));
  const can = judge(), changed = [...could].filter(([k, v]) => can.get(k) !== v).map(([k, v]) => `${k}: was ${v}`);
  check(`who may give which built-in role is as before for ${made.length} kinds of manager (${could.size} cases, ${[...could.values()].filter(Boolean).length} allowed)`, changed.length === 0 && [...could.values()].filter(Boolean).length > 50, changed.join(' ; '));
  const got = Object.fromEntries(q("SELECT r.name n, p.scope s FROM role_permissions p JOIN roles r ON r.id = p.role_id WHERE p.permission = 'audience.links' AND r.builtin = 0").map((x) => [x.n.replace('Synthetic ', ''), x.s]));
  check('nobody is given a wider reach than their other rights', got['section as it is'] === 'sections' && got['communicator as it is'] === 'group' && got['section for all'] === 'all' && got['editor as it is'] === 'all' && !Object.keys(got).some((n) => n.startsWith('contributor') || n === 'editor less one'), JSON.stringify(got));
  if (was === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = was;
}

async function upgrade() {
  if (!OLD) return console.log('-- upgrade: OLD_ROOT not set, skipped');
  section('an upgrade, and the earlier release on the newer database');
  db.close();
  const dir = path.join(scratch, 'data-old');
  await start(OLD, dir);
  db = openDatabase(dir);
  await seedStories();
  person('admin', 'admin');
  run("INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES ('r_full', 'Synthetic manager', 0, 1, 1, 1), ('r_small', 'Synthetic helper', 0, 1, 1, 1)");
  run("INSERT INTO role_permissions (role_id, permission, scope) SELECT 'r_full', permission, scope FROM role_permissions WHERE role_id = 'editor' UNION SELECT 'r_full', 'people.manage', 'all'");
  run("INSERT INTO role_permissions (role_id, permission, scope) VALUES ('r_small', 'people.manage', 'all'), ('r_small', 'stories.write', 'all')");
  const before = (await get(`/stories/${S.news}/`)).status;
  await start(ROOT, dir);
  const grants = q("SELECT role_id || ':' || scope g FROM role_permissions WHERE permission = 'audience.links' ORDER BY role_id").map((x) => x.g).join();
  // The manager held all of the Editor's role before visitor numbers existed: 087 gives them those first, then 089.
  check('089 seeds the built-in roles, and a manager who holds all of one of them', grants === 'admin:all,communicator:group,editor:all,r_full:all,section:sections', grants);
  features(['visitors']);
  await sleep(1200);
  const made = await make({ name: 'Upgrade link', page: `/stories/${S.news}/` });
  check('a link is made on the upgraded database', made.id > 0, alertOf(made));
  await start(OLD, dir);
  check('the earlier release runs on the newer database', (await get(`/stories/${S.news}/`)).status === before && (await get('/')).status === 200 && (await get('/admin', 'admin')).status === 200 && (await get('/admin/editors', 'admin')).status === 200 && (await get('/admin/roles', 'admin')).status === 200);
  check('the link’s own address opens there too, and the link is kept', (await get(`/stories/${S.news}/?utm_source=poster&utm_medium=print&utm_campaign=upgrade-link`)).status === 200 && live() === 1);
}

// ================= run =================
try {
  rules();
  codes();
  await off();
  const adminLink = await links();
  await reach(adminLink);
  await results(adminLink);
  await inBrowser(adminLink);
  await stop();
  seeding();
  await upgrade();
  const log = logs.join('');
  check('no link’s name, address or words reached the log', !/Zebulon|Winter concert|utm_campaign|winter-concert/.test(log), (log.match(/.*(Zebulon|Winter concert|utm_campaign|winter-concert).*/) || [''])[0]);
  check('and nothing went wrong', !/Unhandled|TypeError|ReferenceError/.test(log), (log.match(/.*(Unhandled|TypeError|ReferenceError).*/) || [''])[0]);
} catch (err) {
  fails++;
  console.log('FAIL  the suite stopped', err?.stack ?? err);
  console.log(logs.join('').slice(-3000));
} finally {
  await browser?.close();
  await stop();
  db?.close();
  if (!process.env.KEEP) fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
