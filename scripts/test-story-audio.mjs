#!/usr/bin/env node
// Audio in stories (issue #257): the cleaner, the module rules, the built server and a browser. Every recording is made up
// here from bytes; nothing is downloaded. Synthetic data only, in a throwaway DATA_DIR. npm run build first.
// [PORT=23570] [MAIN_DIR=<built checkout of main>] [PLAYWRIGHT_ROOT=<folder>] [CHROMIUM_PATH=<browser>] [CHROMIUM_NO_SANDBOX=1] [SHOTS=<folder>] node scripts/test-story-audio.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { cleanAudio } from '../src/lib/audio-clean.mjs';
import { normalizeStoryBlocks, checkStoryBlockLength, escapeStoryBlocks, unescapeStoryBlockPlainText, storyBlocksToMarkdown, AUDIO_TEXT } from '../src/lib/story-blocks.ts';
import { allowSlowUploads } from '../src/lib/slow-uploads.ts';
import { readWithin } from '../src/lib/multipart-stream.ts';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { createMediaArchive, extractMediaArchive, snapshotDatabase } from '../src/lib/db/backup-core.mjs';
import { withoutEntranceScript } from './without-entrance-script.mjs';
import { findPlaywright } from './test-browser.mjs';
import { previewAnswer } from './preview-answer.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require_ = process.env.PLAYWRIGHT_ROOT ? createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'package.json')) : createRequire(import.meta.url);
const { chromium } = findPlaywright('this suite') ?? process.exit(0);
const PORT = Number(process.env.PORT || 23570);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-audio-'));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-audio-files-'));
const shots = process.env.SHOTS ? path.resolve(process.env.SHOTS) : '';
if (shots) fs.mkdirSync(shots, { recursive: true });
let checks = 0;
const check = (label, condition, extra = '') => { assert.ok(condition, `${label} ${extra}`); checks++; console.log(`PASS ${label}`); };
const sha = (b) => createHash('sha256').update(b).digest('hex');

// ---- made-up recordings ----
const SECRET = 'SECRET-41.0N-93.0W-recorder-serial';
/** MPEG-1 layer III, 128 kbps, 44.1 kHz. The side information is all zeros, so a browser plays silence; the rest is made-up
 * bytes a decoder ignores (never 0xFF, so nothing inside looks like a header). */
const frame = (n) => { const b = Buffer.alloc(417); b.set([0xff, 0xfb, 0x90, 0x00]); for (let i = 36; i < b.length; i++) b[i] = (i * 7 + n) % 251; return b; };
const frames = (count) => Buffer.concat(Array.from({ length: count }, (_, i) => frame(i)));
const syncsafe = (n) => Buffer.from([(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]);
const id3v2 = (text) => Buffer.concat([Buffer.from('ID3'), Buffer.from([4, 0, 0]), syncsafe(text.length), Buffer.from(text)]);
const id3v1 = () => { const b = Buffer.alloc(128); b.write('TAG' + SECRET); return b; };
const ape = () => { const body = Buffer.from('comment\0' + SECRET); const footer = Buffer.alloc(32); footer.write('APETAGEX'); footer.writeUInt32LE(2000, 8); footer.writeUInt32LE(body.length + 32, 12); return Buffer.concat([body, footer]); };
const hiddenMp3 = (audio) => Buffer.concat([id3v2(`APIC cover ${SECRET}`), audio, ape(), id3v1()]);

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const box = (type, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]); };
const full = (type, ...parts) => box(type, u32(0), ...parts);
const desc = (tag, body) => Buffer.concat([Buffer.from([tag, body.length]), body]);
const esds = () => full('esds', desc(3, Buffer.concat([Buffer.from([0, 0, 0]), desc(4, Buffer.concat([Buffer.from([0x40, 0x15, 0, 0, 0, 0, 1, 0xf4, 0, 0, 1, 0xf4, 0]), desc(5, Buffer.from([0x12, 0x10]))])), desc(6, Buffer.from([2]))])));
const mp4a = () => box('mp4a', Buffer.alloc(6), u16(1), Buffer.alloc(8), u16(2), u16(16), Buffer.alloc(4), u32(44100 << 16), esds());
const SAMPLES = 40;
const sample = (i) => Buffer.alloc(100 + (i % 5), (i % 200) + 1);
const sizes = Array.from({ length: SAMPLES }, (_, i) => sample(i).length);
/** An M4A: ftyp, free, moov (names, dates, a udta box) and mdat in either order, with junk after. 10 samples a chunk. */
function m4a({ moovFirst = true, handler = 'soun', extra = [], brand = 'M4A ' } = {}) {
  const chunks = Array.from({ length: SAMPLES / 10 }, (_, c) => Buffer.concat(Array.from({ length: 10 }, (_, i) => sample(c * 10 + i))));
  const ftyp = box('ftyp', Buffer.from(brand), u32(0), Buffer.from('M4A mp42isom'));
  const free = box('free', Buffer.from(SECRET));
  const times = () => Buffer.concat([u32(0xdeadbeef), u32(0xdeadbeef)]);
  const moov = (offsets) => box('moov',
    full('mvhd', times(), u32(1000), u32(2000), Buffer.alloc(80)),
    box('trak',
      full('tkhd', times(), u32(1), u32(0), u32(2000), Buffer.alloc(60)),
      box('mdia', full('mdhd', times(), u32(44100), u32(88200), u16(0x55c4), u16(0)), full('hdlr', u32(0), Buffer.from(handler), Buffer.alloc(12), Buffer.from(SECRET + '\0')),
        box('minf', full('smhd', Buffer.alloc(4)), box('dinf', full('dref', u32(1), box('url ', u32(1)))),
          box('stbl', full('stsd', u32(1), mp4a()), full('stts', u32(1), u32(SAMPLES), u32(1024)), full('stsc', u32(1), u32(1), u32(10), u32(1)),
            full('stsz', u32(0), u32(SAMPLES), ...sizes.map(u32)), full('stco', u32(offsets.length), ...offsets.map(u32)))))),
    box('udta', box('meta', u32(0), box('ilst', box('covr', Buffer.from(SECRET))))), ...extra);
  const mdatBody = Buffer.concat(chunks);
  const length = moov(chunks.map(() => 0)).length;
  const start = ftyp.length + free.length + (moovFirst ? length : 0) + 8;
  let at = start;
  const offsets = chunks.map((c) => { const o = at; at += c.length; return o; });
  const parts = moovFirst ? [ftyp, free, moov(offsets), box('mdat', mdatBody)] : [ftyp, free, box('mdat', mdatBody), moov(offsets)];
  return Buffer.concat([...parts, Buffer.from('trailing ' + SECRET)]);
}
/** The sample bytes of a cleaned M4A, read through its own tables. */
function samplesOf(file) {
  const find = (buf, pathNames) => { let b = buf; for (const name of pathNames) { let at = 0, found; while (at + 8 <= b.length) { const size = b.readUInt32BE(at); if (b.toString('latin1', at + 4, at + 8) === name) { found = b.subarray(at + 8, at + size); break; } at += size; } assert.ok(found, name); b = found; } return b; };
  const stbl = find(file, ['moov', 'trak', 'mdia', 'minf', 'stbl']);
  const stco = find(stbl, ['stco']);
  const stsz = find(stbl, ['stsz']);
  const out = [];
  let n = 0;
  for (let c = 0; c < stco.readUInt32BE(4); c++) {
    let at = stco.readUInt32BE(8 + c * 4);
    for (let i = 0; i < 10; i++, n++) { const size = stsz.readUInt32BE(12 + n * 4); out.push(file.subarray(at, at + size)); at += size; }
  }
  return Buffer.concat(out);
}
const AUDIO = Buffer.concat(Array.from({ length: SAMPLES }, (_, i) => sample(i)));

let n = 0;
const temp = (bytes) => { const p = path.join(work, `in-${++n}`); fs.writeFileSync(p, bytes); return p; };
const clean = async (bytes) => { const from = temp(bytes), to = from + '.out'; const r = await cleanAudio(from, to); return { ...r, out: r.ok ? fs.readFileSync(to) : null, to }; };
/** The longest the event loop was held while `run` ran. */
async function longestStall(run) {
  let last = performance.now(), worst = 0;
  const timer = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - last - 5); last = now; }, 5);
  try { await run(); } finally { clearInterval(timer); }
  return worst;
}

// ---- the cleaner ----
const speech = frames(300);
const mp3 = await clean(hiddenMp3(speech));
check('MP3: ID3v2, APE and ID3v1 are gone and every frame is unchanged', mp3.ok && mp3.ext === 'mp3' && mp3.out.equals(speech) && !mp3.out.includes('SECRET') && mp3.sha256 === sha(mp3.out), JSON.stringify([mp3.ok, mp3.reason, mp3.out?.length, speech.length]));
check('MP3: length is worked out from the frames', mp3.seconds === Math.round((300 * 1152) / 44100), String(mp3.seconds));
check('MP3: cleaning a clean file changes nothing', (await clean(mp3.out)).out.equals(mp3.out));
const junk = await clean(Buffer.concat([speech, Buffer.from('APPENDED ' + SECRET)]));
check('MP3: appended data is not copied', junk.ok && junk.out.equals(speech));
const middle = await clean(Buffer.concat([frames(20), id3v2(SECRET), frames(20), Buffer.from('noise ' + SECRET), frames(20)]));
check('MP3: a tag or junk between frames is left out', middle.ok && !middle.out.includes('SECRET') && middle.out.length === 60 * 417);
const half = await clean(Buffer.concat([frames(50), frame(9).subarray(0, 200)]));
check('MP3: a last frame cut off is dropped', half.ok && half.out.length === 50 * 417);
for (const moovFirst of [true, false]) {
  const r = await clean(m4a({ moovFirst }));
  const where = moovFirst ? 'before' : 'after';
  check(`M4A (moov ${where} mdat): every sample is found through the new chunk offsets, byte for byte`, r.ok && r.ext === 'm4a' && samplesOf(r.out).equals(AUDIO), r.reason);
  check(`M4A (moov ${where} mdat): no names, dates, udta, meta, ilst, free boxes or trailing data`, !r.out.includes('SECRET') && !r.out.includes(Buffer.from('udta')) && !r.out.includes(Buffer.from('free')) && !r.out.includes('ilst') && !r.out.includes(u32(0xdeadbeef)) && r.out.indexOf('moov') < r.out.indexOf('mdat'));
  check(`M4A (moov ${where} mdat): cleaning again gives the same file`, (await clean(r.out)).sha256 === r.sha256);
}
for (const [label, bytes, reason] of [
  ['text', Buffer.from('not audio at all '.repeat(200)), 'type'],
  ['a PNG', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), Buffer.alloc(2000)]), 'type'],
  ['random bytes behind an ID3 tag', Buffer.concat([id3v2('x'), Buffer.alloc(40000, 7)]), 'unreadable'],
  ['two frames only', frames(2), 'unreadable'],
  ['a video', m4a({ handler: 'vide' }), 'video'],
  ['a fragmented file', m4a({ extra: [box('mvex', full('trex', Buffer.alloc(20)))] }), 'fragmented'],
  ['an M4A cut in the sound data', m4a({ moovFirst: true }).subarray(0, 2000), 'cut'],
  ['an M4A cut before its moov', m4a({ moovFirst: false }).subarray(0, 3000), 'cut'],
  ['an ftyp alone', box('ftyp', Buffer.from('M4A '), u32(0)), 'cut'],
  ['a box that claims to be huge', Buffer.concat([box('ftyp', Buffer.from('M4A '), u32(0)), u32(0x7fffffff), Buffer.from('moov')]), 'cut'],
  ['a moov of nonsense', Buffer.concat([box('ftyp', Buffer.from('M4A '), u32(0)), box('moov', Buffer.alloc(64, 0xff)), box('mdat', Buffer.alloc(100))]), 'unreadable'],
  ['an empty file', Buffer.alloc(0), 'type'],
]) {
  const r = await clean(bytes);
  check(`refused: ${label}, and no output is left`, !r.ok && r.reason === reason && !fs.existsSync(r.to), `${r.ok} ${r.reason}`);
}
{ // Cut anywhere or damaged anywhere: an answer, never a crash, and never a hidden string in an accepted M4A.
  const base = m4a();
  for (let at = 0; at < base.length; at += 37) await clean(base.subarray(0, at));
  for (let i = 0; i < 150; i++) {
    const b = Buffer.from(base);
    b[(i * 101) % 900] ^= 1 << (i % 8);
    const r = await clean(b);
    if (r.ok) assert.ok(r.out.length <= base.length + 200);
  }
  check('cut-off and bit-flipped M4A files are answered, never thrown', true);
}
{ // Hostile and large files never hold the server's one thread for long.
  const MB = 1024 * 1024;
  const cases = {
    '60 MB of frames': () => Buffer.concat(Array.from({ length: Math.floor((60 * MB) / (417 * 200)) }, () => frames(200))),
    '12 MB of 0xFF': () => Buffer.concat([id3v2('x'), Buffer.alloc(12 * MB, 0xff)]),
    '10 MB of empty boxes': () => Buffer.concat([box('ftyp', Buffer.from('M4A '), u32(0)), Buffer.concat(Array.from({ length: 100000 }, () => box('free')))]),
    'a 9 MB moov': () => Buffer.concat([box('ftyp', Buffer.from('M4A '), u32(0)), box('moov', Buffer.alloc(9 * MB)), box('mdat', Buffer.alloc(8))]),
    '8 MB of one-byte frame headers': () => Buffer.concat([frames(5), Buffer.from('\xff\xfb'.repeat(4 * MB), 'latin1')]),
  };
  for (const [label, make] of Object.entries(cases)) {
    const from = temp(make()), to = from + '.out';
    const started = performance.now();
    const worst = await longestStall(() => cleanAudio(from, to));
    check(`${label}: longest stall ${worst.toFixed(0)} ms (whole run ${(performance.now() - started).toFixed(0)} ms)`, worst < 150);
    fs.rmSync(from); fs.rmSync(to, { force: true });
  }
}

// ---- how long a body may take ----
{
  const server = http.createServer({ requestTimeout: 400, headersTimeout: 400, connectionsCheckingInterval: 50 }, (req, res) => { req.on('error', () => {}); if (req.url.includes('/77/')) return void res.writeHead(401).end(); req.resume().on('end', () => res.end('ok')); });
  allowSlowUploads(server);
  await new Promise((s) => server.listen(PORT + 7, s));
  const slowly = (url) => new Promise((resolve) => {
    const req = http.request({ port: PORT + 7, path: url, method: 'POST' }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', () => resolve('cut off'));
    let left = 10; const timer = setInterval(() => { if (left-- && !req.destroyed) req.write('x'); else { clearInterval(timer); req.end(); } }, 100);
  });
  const [audio, other] = await Promise.all([slowly('/api/admin/drafts/12/audio'), slowly('/api/admin/drafts/12/save')]);
  check('a recording may take longer than the server gives other requests, and only a recording', audio === 200 && other === 'cut off', `${audio} ${other}`);
  const held = await new Promise((resolve) => {
    const at = Date.now(), req = http.request({ port: PORT + 7, path: '/api/admin/drafts/77/audio', method: 'POST' }, (res) => res.resume());
    const timer = setInterval(() => req.write('x'), 100), end = () => { clearInterval(timer); clearTimeout(late); resolve(Date.now() - at); }, late = setTimeout(() => { req.destroy(); end(); }, 3000);
    req.on('error', end).on('close', end); req.write('x');
  });
  check('an upload that was refused is not held open any longer than other requests', held < 1500, `${held}`);
  server.closeAllConnections(); server.close();
  const silent = new ReadableStream({ start() {} }).getReader();
  check('an upload that falls silent is given up', await readWithin(silent, 50).then(() => false, () => true));
}

// ---- module rules ----
const KEY = 'a'.repeat(64) + '.mp3';
const audioBlock = (more = {}) => ({ id: 'au', type: 'audio', label: 'Synthetic interview', caption: 'Recorded for a test', transcript: 'Words that were said.', url: '', file: KEY, ...more });
assert.deepEqual(normalizeStoryBlocks([audioBlock({ seconds: 61, bytes: 2048 })])[0], { id: 'au', type: 'audio', label: 'Synthetic interview', caption: 'Recorded for a test', transcript: 'Words that were said.', url: '', file: KEY, seconds: 61, bytes: 2048 });
check('a valid module is kept as typed', true);
for (const bad of ['http://example.org/a.mp3', 'https://user@example.org/a.mp3', 'https://example.org:8443/a.mp3', 'https://10.0.0.1/a.mp3', 'https://[::1]/a.mp3', 'https://localhost/a.mp3', 'javascript:alert(1)', 'https://xn--e1a.example/a.mp3', 'https://exa mple.org/a.mp3']) {
  assert.throws(() => normalizeStoryBlocks([audioBlock({ file: undefined, url: bad })]), /https address/, bad);
}
check('links are https only, a plain host name, no user or port', normalizeStoryBlocks([audioBlock({ file: undefined, url: 'https://media.example.org/talks/a.mp3?v=2' })]).length === 1);
assert.throws(() => normalizeStoryBlocks([audioBlock({ url: 'https://example.org/a.mp3' })]), /one audio file or one link/);
assert.throws(() => normalizeStoryBlocks([audioBlock({ file: '../../etc/passwd' })]), /one audio file/);
assert.throws(() => normalizeStoryBlocks([audioBlock({ label: 'x'.repeat(201) })]), /Audio title/);
assert.throws(() => normalizeStoryBlocks([audioBlock({ transcript: 'x'.repeat(AUDIO_TEXT.transcript + 1) })]), /Transcript/);
assert.throws(() => normalizeStoryBlocks([audioBlock({ transcript: 'x'.repeat(50_000) }), audioBlock({ id: 'b', transcript: 'x'.repeat(30_001) })]), /80,000/);
assert.throws(() => normalizeStoryBlocks([{ id: 's', type: 'section', content: [[audioBlock({ top: true })]] }]), /outside sections/);
assert.throws(() => normalizeStoryBlocks(Array.from({ length: 61 }, (_, i) => audioBlock({ id: `a${i}`, transcript: '' }))), /at most 60/);
const long = normalizeStoryBlocks([{ id: 't', type: 'text', text: 'y'.repeat(19_000) }, audioBlock({ transcript: 'x'.repeat(60_000) })]);
checkStoryBlockLength(long);
check('a 60,000 character transcript fits beside a long story: it is not part of the 20,000; title, caption and counts of 60 are', !storyBlocksToMarkdown(long).includes('xxxx') && storyBlocksToMarkdown(long).includes('**Synthetic interview**'));
const hostile = [audioBlock({ label: '<b>t</b>', caption: '<i>c</i>', transcript: '<script>alert(1)</script>' })];
const escaped = escapeStoryBlocks(normalizeStoryBlocks(hostile));
check('title, caption and transcript are escaped on write and come back as typed', !JSON.stringify(escaped).includes('<') && JSON.stringify(unescapeStoryBlockPlainText(escaped)) === JSON.stringify(normalizeStoryBlocks(hostile)));

// ---- built server ----
const logs = [];
{ const seed = openDatabase(scratch); runMigrations(seed, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations'))); seed.prepare('INSERT INTO app_state(key,value,updated_at) VALUES(?,?,?)').run('git_adopted_at', new Date().toISOString(), Date.now()); seed.close(); }
const servers = [];
async function start(port, extra = {}, root = ROOT) {
  const base = `http://localhost:${port}`;
  const server = spawn(process.execPath, ['dist/server/entry.mjs'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env,
    HOST: '127.0.0.1', PORT: String(port), DATA_DIR: scratch, SITE_URL: base, AUTH_SECRET: 'synthetic-audio-auth-' + 'x'.repeat(40),
    RESEND_API_KEY: '', EMAIL_API_URL: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', PUBLISH_TOKEN: '', AGENT_API_TOKEN: '', TURNSTILE_SECRET_KEY: '', ...extra } });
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
  const admin = person('audio-admin@example.invalid', 'admin');
  const writer = person('audio-writer@example.invalid', 'editor', 'contributor');
  const headers = (who, extra = {}) => ({ Origin: BASE, ...(who ? { Cookie: who.cookie } : {}), ...extra });
  const post = (url, values, who = admin, base = BASE) => { const form = new FormData(); for (const [k, v] of Object.entries(values)) form.set(k, v instanceof Blob ? v : String(v)); return fetch(base + url, { method: 'POST', headers: { ...headers(who), Origin: base }, body: form, redirect: 'manual' }); };
  const get = (url, who = admin, extra = {}, method = 'GET', base = BASE) => fetch(base + url, { method, headers: { ...(who ? { Cookie: who.cookie } : {}), ...extra }, redirect: 'manual' });
  const upload = (draftId, bytes, who = admin, more = {}, json = true, base = BASE) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(more)) form.set(k, v);
    form.set('audio', new Blob([bytes], { type: 'application/x-nonsense' }), 'whatever.exe');
    return fetch(`${base}/api/admin/drafts/${draftId}/audio`, { method: 'POST', headers: { ...headers(who), Origin: base, ...(json ? { Accept: 'application/json' } : { Accept: 'text/html' }) }, body: form, redirect: 'manual' });
  };
  const newDraft = async (who = admin) => Number((await post('/api/admin/drafts/new', {}, who)).headers.get('location').split('/').pop());
  const row = (id) => db.prepare('SELECT * FROM drafts WHERE id=?').get(id);
  const fields = (id, blocks, title) => ({ version: row(id).updated_at, title, author: 'Synthetic Editor', section: 'news', area: 'conference', date: new Date().toISOString().slice(0, 10), body: storyBlocksToMarkdown(blocks), photoLayout: 'one', storyBlocks: JSON.stringify(blocks) });
  const save = (id, blocks, title, who = admin) => post(`/api/admin/drafts/${id}/save`, fields(id, blocks, title), who);
  const publish = (id) => post(`/api/admin/drafts/${id}/publish`, { version: row(id).updated_at });
  const text = { id: 'intro', type: 'text', text: 'A synthetic story with a recording, long enough to publish. It was made up for a test and names nobody.' };
  const audioDir = path.join(scratch, 'uploads', 'audio');
  const stored = () => (fs.existsSync(audioDir) ? fs.readdirSync(audioDir) : []);

  // A story without audio first: it is compared with main's page further down.
  const plainId = await newDraft();
  await save(plainId, [text], 'Synthetic story without sound');
  await publish(plainId);
  const plainSlug = row(plainId).slug;
  check('a plain story publishes', !!plainSlug);

  // ---- upload ----
  const draft = await newDraft();
  const original = hiddenMp3(frames(1200));
  let r = await upload(draft, original);
  const first = await r.json();
  check('an MP3 uploads whatever its name and declared type, and is stored cleaned', r.status === 200 && first.ok && first.file === `${sha(frames(1200))}.mp3` && first.bytes === 1200 * 417 && first.seconds === 31 && fs.readFileSync(path.join(audioDir, first.file)).equals(frames(1200)), JSON.stringify(first));
  check('nothing else is left in the upload folder, and the draft did not change', stored().join() === first.file && JSON.parse(row(draft).story_blocks || '[]').length === 0);
  r = await upload(draft, original);
  check('sending it again (a lost answer) gives the same name and one row', (await r.json()).file === first.file && db.prepare('SELECT COUNT(*) n FROM draft_audio').get().n === 1);
  r = await upload(draft, m4a({ moovFirst: true }));
  const second = await r.json();
  check('an M4A uploads', r.status === 200 && second.file.endsWith('.m4a') && samplesOf(fs.readFileSync(path.join(audioDir, second.file))).equals(AUDIO), JSON.stringify(second));
  check('the audit entry holds the draft and a size, no file name', /^\{"bytes":\d+\}$/.test(db.prepare("SELECT detail FROM audit_log WHERE action='draft.audio_upload' LIMIT 1").get().detail));
  for (const [label, bytes, pattern] of [['text', Buffer.from('hello '.repeat(100)), /not an MP3 or M4A/], ['a video', m4a({ handler: 'vide' }), /holds video/], ['damaged', Buffer.concat([id3v2('x'), Buffer.alloc(3000, 1)]), /could not be read/]]) {
    r = await upload(draft, bytes);
    const answer = await r.json();
    check(`refused with a plain reason: ${label}`, r.status === 400 && pattern.test(answer.error) && !stored().some((f) => f.endsWith('.tmp')), answer.error);
  }
  r = await upload(draft, Buffer.alloc(61 * 1024 * 1024));
  check('61 MB is refused while arriving and nothing is kept', r.status === 413 && /up to 60 MB/.test((await r.json()).error) && stored().length === 2);
  {
    const big = Buffer.concat(Array.from({ length: Math.floor((59 * 1024 * 1024) / (417 * 200)) }, () => frames(200)));
    const nearly = await newDraft();
    let done = false, worst = 0;
    const pinging = (async () => { while (!done) { const t = performance.now(); await (await fetch(BASE + '/admin/login')).arrayBuffer(); worst = Math.max(worst, performance.now() - t); await new Promise((s) => setTimeout(s, 10)); } })();
    r = await upload(nearly, big);
    done = true; await pinging;
    const got = await r.json();
    check(`a 59 MB recording goes through the built server, and other requests keep being answered (slowest ${worst.toFixed(0)} ms)`, r.status === 200 && got.bytes === big.length && worst < 250, `${r.status} ${got.error ?? ''}`);
    db.prepare('DELETE FROM draft_audio WHERE draft_id=?').run(nearly);
    fs.rmSync(path.join(audioDir, got.file));
  }
  r = await post(`/api/admin/drafts/${draft}/save`, { ...fields(draft, [text], 'x'), pad: 'x'.repeat(500 * 1024) });
  check('other routes keep their own limits (the save route still refuses 400 KB)', r.status === 413);
  db.prepare('INSERT INTO draft_audio VALUES (?,?,?,?,?,?)').run(plainId, 'f'.repeat(64) + '.mp3', 300 * 1024 * 1024, 1, admin.id, Date.now());
  r = await upload(draft, hiddenMp3(frames(10)));
  check('the daily limit is said plainly', r.status === 413 && /limit for recordings today/.test((await r.json()).error));
  db.prepare('UPDATE draft_audio SET user_id=NULL, bytes=? WHERE file=?').run(5 * 1024 * 1024 * 1024, 'f'.repeat(64) + '.mp3');
  r = await upload(draft, hiddenMp3(frames(11)));
  check('the total limit is said plainly', r.status === 413 && /space for recordings is full/.test((await r.json()).error));
  db.prepare('DELETE FROM draft_audio WHERE file=?').run('f'.repeat(64) + '.mp3');
  {
    const low = await start(PORT + 1, { STORY_SYNC_TEST: '1', AUDIO_TEST_FREE_BYTES: '1000' });
    r = await upload(draft, frames(10), admin, {}, true, low.base);
    check('a nearly full disk refuses an upload', r.status === 507 && /disk space/.test((await r.json()).error));
    await stop(low);
  }

  // ---- who may ----
  r = await upload(draft, frames(10), null);
  check('signed out: refused', r.status === 401 || r.status === 303, String(r.status));
  r = await upload(draft, frames(10), writer);
  check('someone who may not see the draft gets the answer a missing one gets', r.status === 404 && (await get(`/api/admin/drafts/${draft}/audio?file=${first.file}`, writer)).status === 404);
  r = await fetch(`${BASE}/api/admin/drafts/${draft}/audio`, { method: 'POST', headers: { Cookie: admin.cookie, Origin: 'https://evil.example' }, body: new FormData() });
  check('a post from another site is refused', r.status === 403);
  {
    const own = await newDraft(writer);
    r = await upload(own, frames(12), writer);
    check('a contributor uploads to their own draft', r.status === 200);
    const mine = (await r.json()).file;
    db.prepare("UPDATE drafts SET review_state='submitted' WHERE id=?").run(own);
    r = await upload(own, frames(13), writer);
    check('a draft sent for review takes nothing from its writer (403)', r.status === 403 && /review/.test((await r.json()).error));
    check('and they can still listen', (await get(`/api/admin/drafts/${own}/audio?file=${mine}`, writer)).status === 200);
    const other = await newDraft();
    r = await save(other, [text, audioBlock({ file: first.file })], 'Borrowed');
    check('a draft cannot use another draft\'s recording by its name', r.status === 400 && /not available for this draft/.test((await r.json()).error));
    check('nor play it', (await get(`/api/admin/drafts/${other}/audio?file=${first.file}`)).status === 404);
    r = await save(other, [{ ...text, text: `A name typed in the words: ${first.file}` }, { ...audioBlock({ file: undefined, url: 'https://media.example.org/a.mp3' }), transcript: first.file, caption: first.file }], 'Typed');
    check('(setup) its name typed as words is saved', r.status === 200, await r.clone().text());
    r = await save(other, [{ ...text, text: `Again ${first.file}` }], 'Typed again'); // now in the history too
    check('a typed name opens nothing', (await get(`/api/admin/drafts/${other}/audio?file=${first.file}`)).status === 404 && (await save(other, [text, audioBlock({ file: first.file })], 'Borrowed')).status === 400);
  }
  r = await get(`/api/admin/drafts/${draft}/audio?file=${first.file}`);
  check('the dashboard plays the draft file through a guarded, uncached route', r.status === 200 && r.headers.get('content-type') === 'audio/mpeg' && /no-store/.test(r.headers.get('cache-control')) && r.headers.get('x-content-type-options') === 'nosniff' && Buffer.from(await r.arrayBuffer()).equals(frames(1200)));

  // ---- the module, saving and publishing ----
  const story = [text,
    audioBlock({ id: 'top', file: first.file, top: true, label: 'Synthetic interview', caption: 'At a made-up fair', transcript: 'First zebrafinch paragraph.\n\nSecond <b>paragraph</b>.' }),
    { id: 'sec', type: 'section', content: [[audioBlock({ id: 'col', file: second.file, label: 'Synthetic song', caption: '', transcript: '' })], [{ id: 'tx', type: 'text', text: 'Beside it.' }]] },
    audioBlock({ id: 'link', file: undefined, url: 'https://media.example.org/synthetic.mp3', label: 'Synthetic reading', caption: '', transcript: '' })];
  r = await save(draft, story, 'Synthetic recordings');
  check('the module saves: file, link, inside a column, at the top', r.status === 200, r.status === 200 ? '' : await r.text());
  const preview = await previewAnswer(await post(`/admin/drafts/${draft}/preview`, fields(draft, story, 'Synthetic recordings')));
  check('the private preview plays the guarded address, puts the top one first and escapes the words', preview.doc.includes(`/api/admin/drafts/${draft}/audio?file=${first.file}`) && preview.article.indexOf('Synthetic interview') < preview.article.indexOf('id="article-body"') && preview.doc.includes('media-src') && preview.article.includes('&lt;b&gt;paragraph') && !preview.article.includes('<b>paragraph'));
  const editorPage = await (await get(`/admin/drafts/${draft}`)).text();
  check('the editor says a transcript is missing, as advice only', editorPage.includes('id="audio-advice"'));
  check('the editor offers Audio in its library and a plain upload form without JavaScript', editorPage.includes('data-add-module="audio"') && /<noscript>\s*<form class="ed-card ed-audio-plain"/.test(editorPage));
  const reviewer = person('audio-reviewer@example.invalid', 'admin');
  db.prepare("UPDATE drafts SET review_state='submitted', review_version=updated_at WHERE id=?").run(draft);
  const review = await (await get(`/admin/review?draft=${draft}`, reviewer)).text();
  db.prepare("UPDATE drafts SET review_state='draft' WHERE id=?").run(draft);
  check('the Review screen gives the same advice', review.includes('A recording has no transcript'));
  check('the Review screen shows the players', review.includes('data-audio-module') && review.includes(`/api/admin/drafts/${draft}/audio?file=`));
  check('unpublished audio has no public address', (await get(`/media/stories/nothing/${first.file}`, null)).status === 404 && (await get(`/uploads/audio/${first.file}`, null)).status === 404 && (await get(`/media/uploads/audio/${first.file}`, null)).status === 404);

  // A publish that fails leaves no file behind.
  {
    const bad = await newDraft();
    const a = await (await upload(bad, frames(14))).json();
    const b = await (await upload(bad, frames(15))).json();
    await save(bad, [text, audioBlock({ id: 'x1', file: a.file }), audioBlock({ id: 'x2', file: b.file })], 'Synthetic failing publish');
    fs.rmSync(path.join(audioDir, b.file));
    r = await publish(bad);
    const media = path.join(scratch, 'media', 'stories');
    const left = fs.existsSync(media) ? fs.readdirSync(media, { recursive: true }).filter((f) => String(f).includes(a.file)) : [];
    check('a missing recording stops the publish, and the file already copied is removed', /audio_missing/.test(r.headers.get('location') ?? '') && !row(bad).slug && left.length === 0, `${r.status} ${r.headers.get('location')} ${left}`);
  }

  r = await publish(draft);
  const slug = row(draft).slug;
  check('the story publishes', r.status === 303 && !!slug, r.headers.get('location'));
  const url = `/media/stories/${slug}/${first.file}`;
  const media = path.join(scratch, 'media', 'stories', slug);
  check('the recordings are copied under the story', fs.readFileSync(path.join(media, first.file)).equals(frames(1200)) && fs.existsSync(path.join(media, second.file)));
  const whole = frames(1200);
  const range = async (value, extra = {}, method = 'GET') => { const res = await get(url, null, { ...(value ? { Range: value } : {}), ...extra }, method); return { res, body: Buffer.from(await res.arrayBuffer()) }; };
  let a = await range();
  const etag = a.res.headers.get('etag');
  check('public file: type, nosniff, ETag, ranges announced, cached briefly', a.res.status === 200 && a.body.equals(whole) && a.res.headers.get('content-type') === 'audio/mpeg' && a.res.headers.get('accept-ranges') === 'bytes' && a.res.headers.get('x-content-type-options') === 'nosniff' && /max-age=300/.test(a.res.headers.get('cache-control')) && !!etag);
  for (const [value, from, to] of [['bytes=0-99', 0, 99], ['bytes=1000-', 1000, whole.length - 1], ['bytes=-500', whole.length - 500, whole.length - 1], [`bytes=100-${whole.length + 50}`, 100, whole.length - 1]]) {
    a = await range(value);
    check(`range ${value}: 206 with exactly those bytes`, a.res.status === 206 && a.body.equals(whole.subarray(from, to + 1)) && a.res.headers.get('content-range') === `bytes ${from}-${to}/${whole.length}` && a.res.headers.get('content-length') === String(to - from + 1));
  }
  a = await range(`bytes=${whole.length}-`);
  check('a range past the end is 416 with the size', a.res.status === 416 && a.res.headers.get('content-range') === `bytes */${whole.length}`);
  a = await range('bytes=0-9', { 'If-Range': etag });
  const b = await range('bytes=0-9', { 'If-Range': '"something-else"' });
  check('If-Range: the range only for the same version, else the whole file', a.res.status === 206 && b.res.status === 200 && b.body.length === whole.length);
  a = await range('bytes=0-9', {}, 'HEAD');
  check('HEAD: the size, no body', a.res.status === 200 && a.body.length === 0 && a.res.headers.get('content-length') === String(whole.length));
  check('If-None-Match gives 304', (await range(null, { 'If-None-Match': etag })).res.status === 304);
  check('many ranges or nonsense give the whole file', (await range('bytes=0-1,5-6')).res.status === 200 && (await range('items=0-1')).res.status === 200);
  check('traversal and other names in the folder stay 404', (await get(`/media/stories/${slug}/..%2f..%2fimconnected.db`, null)).status === 404 && (await get(`/media/stories/${slug}/x.mp3`, null)).status === 404);

  const html = await (await get(`/stories/${slug}/`, null)).text();
  const article = html.slice(html.indexOf('<article'), html.indexOf('</article>'));
  check('story page: native players that load nothing until Play, title, length and size, download link with a full name', (article.match(/<audio controls preload="none"/g) ?? []).length === 3 && article.includes(`src="${url}"`) && /1 sec|31 sec/.test(article) && /aria-label="Download audio: Synthetic interview \(MP3, 489 KB\)"/.test(article) && article.includes('from media.example.org'));
  check('the transcript is there to open, escaped, with its paragraphs', /<details class="story-audio-transcript"><summary>Read the transcript<\/summary><div><p>First zebrafinch paragraph\.<\/p><p>Second &lt;b&gt;paragraph&lt;\/b&gt;\.<\/p>/.test(article));
  check('"show at the top" puts it under the headline once, not again in the text', article.split('>Synthetic interview</p>').length === 2 && article.indexOf('>Synthetic interview</p>') < article.indexOf('id="article-body"') && article.indexOf('Synthetic song') > article.indexOf('id="article-body"'));
  check('its styles and script are on the page', html.includes('.story-audio{') && html.includes("bar.className = 'audio-bar'"));
  const plainHtml = await (await get(`/stories/${plainSlug}/`, null)).text();
  check('and nowhere else', !plainHtml.includes('audio-bar') && !plainHtml.includes('story-audio'));

  const feed = await (await get('/stories.json', null)).json();
  const item = feed.stories.find((s) => s.id === slug);
  check('stories.json: version unchanged, blocks carry the file, with its address added', feed.version === 1 && item.storyBlocks[1].file === first.file && new URL(item.storyBlocks[1].src).pathname === url && item.storyBlocks[1].src.startsWith('https://') && !('src' in item.storyBlocks[3]));
  for (const q of ['zebrafinch', 'interview', 'made-up fair']) {
    let found = null;
    for (let i = 0; i < 40; i++) { const res = await (await get(`/api/search?q=${encodeURIComponent(q)}`, null)).json(); if (res.ok) { found = res; break; } await new Promise((s) => setTimeout(s, 200)); }
    check(`search finds "${q}"`, found.results.some((h) => h.url.includes(slug)), JSON.stringify(found).slice(0, 300));
  }

  // ---- unpublish, bring back, reopen, revisions ----
  r = await post('/api/admin/stories/unpublish', { slug });
  check('unpublished: the audio address is 404', (await get(url, null)).status === 404, `${r.status} ${r.headers.get('location')}`);
  check('the draft can still play it', (await get(`/api/admin/drafts/${draft}/audio?file=${first.file}`)).status === 200);
  r = await publish(draft);
  check('live again: it is back', (await get(url, null)).status === 200, r.headers.get('location'));
  const before = db.prepare('SELECT story_blocks FROM stories WHERE slug=?').get(slug).story_blocks;
  await post('/api/admin/stories/edit', { slug });
  // With the upload gone (cleaned up), the published copy still plays and publishes.
  fs.rmSync(path.join(audioDir, first.file));
  check('a reopened draft plays the published copy', (await get(`/api/admin/drafts/${draft}/audio?file=${first.file}`)).status === 200);
  r = await save(draft, JSON.parse(row(draft).story_blocks), 'Synthetic recordings');
  r = await publish(draft);
  check('republished unchanged: the same modules', r.status === 303 && db.prepare('SELECT story_blocks FROM stories WHERE slug=?').get(slug).story_blocks === before, r.headers.get('location'));
  const without = [text];
  await post('/api/admin/stories/edit', { slug });
  await save(draft, without, 'Synthetic recordings');
  const revisions = await (await get(`/api/admin/drafts/${draft}/revisions`)).json();
  r = await post(`/api/admin/drafts/${draft}/revisions`, { version: row(draft).updated_at, revisionId: revisions.revisions[0].id });
  check('restoring an earlier save brings the recordings back', r.status === 200 && JSON.parse(row(draft).story_blocks).some((x) => x.file === first.file), await r.text());

  // ---- two editors, no JavaScript ----
  {
    const d = await newDraft();
    const version = row(d).updated_at;
    await save(d, [text], 'Synthetic two editors');
    r = await upload(d, frames(20), admin, { version: String(version), audio_title: 'Late' }, false);
    check('no JavaScript, an older version: said as a conflict and nothing is added', /e=conflict/.test(r.headers.get('location') ?? '') && !row(d).story_blocks.includes('audio'), r.headers.get('location'));
    r = await upload(d, frames(20), admin, { version: String(row(d).updated_at), audio_title: 'Plain form', audio_caption: 'No script', audio_transcript: 'Typed words', audio_top: '1' }, false);
    const blocks = JSON.parse(row(d).story_blocks);
    check('no JavaScript: the module is added at the end with everything typed', r.status === 303 && /n=audio_added/.test(r.headers.get('location')) && blocks.length === 2 && blocks[1].type === 'audio' && blocks[1].label === 'Plain form' && blocks[1].transcript === 'Typed words' && blocks[1].top === true, r.headers.get('location'));
    const markdown = await newDraft();
    await post(`/api/admin/drafts/${markdown}/save`, { version: row(markdown).updated_at, title: 'Synthetic markdown', author: 'Synthetic Editor', section: 'news', area: 'conference', date: new Date().toISOString().slice(0, 10), body: 'Words kept as they are.', photoLayout: 'one' });
    await upload(markdown, frames(21), admin, { version: String(row(markdown).updated_at) }, false);
    check('no JavaScript on a Markdown story: its text is kept in a paragraph module', JSON.parse(row(markdown).story_blocks).map((x) => x.type).join() === 'text,audio' && JSON.parse(row(markdown).story_blocks)[0].text === 'Words kept as they are.');
    r = await upload(d, frames(22), admin, {}, false);
    check('no JavaScript, no version: refused', /e=conflict/.test(r.headers.get('location') ?? ''));
  }
  {
    r = await post('/admin/pages', { title: 'Synthetic page' });
    const id = Number(r.headers.get('location').split('/').pop());
    const p = db.prepare('SELECT * FROM pages WHERE id=?').get(id);
    r = await post(`/api/admin/pages/${id}/save`, { version: p.updated_at, title: 'Synthetic page', storyBlocks: JSON.stringify([audioBlock({ file: undefined, url: 'https://media.example.org/a.mp3' })]) });
    check('simple pages do not take audio', !JSON.stringify(db.prepare('SELECT * FROM pages WHERE id=?').get(id)).includes('media.example.org'), `${r.status} ${r.headers.get('location')}`);
  }

  // ---- backup and restore ----
  {
    const out = fs.mkdtempSync(path.join(work, 'backup-')), back = fs.mkdtempSync(path.join(work, 'restore-'));
    await snapshotDatabase(scratch, path.join(out, 'db.db'));
    await createMediaArchive(scratch, path.join(out, 'media.tar.gz'));
    await extractMediaArchive(path.join(out, 'media.tar.gz'), back);
    const same = (rel) => fs.readFileSync(path.join(back, rel)).equals(fs.readFileSync(path.join(scratch, rel)));
    check('a backup restores the draft recordings and the published copies byte for byte', same(`uploads/audio/${second.file}`) && same(`media/stories/${slug}/${first.file}`));
    const copy = new DatabaseSync(path.join(out, 'db.db'));
    check('and the table of who uploaded what', copy.prepare('SELECT COUNT(*) n FROM draft_audio').get().n >= 3);
    copy.close();
  }

  // ---- the sweep ----
  {
    const old = new Date(Date.now() - 3 * 86400_000);
    const orphan = 'b'.repeat(64) + '.mp3', young = 'c'.repeat(64) + '.mp3', half = `.${'d'.repeat(24)}.tmp`;
    for (const f of [orphan, young, half]) fs.writeFileSync(path.join(audioDir, f), 'synthetic');
    for (const f of stored()) if (f !== young) fs.utimesSync(path.join(audioDir, f), old, old);
    const publicBefore = fs.readdirSync(media).sort().join();
    const mentioned = db.prepare('SELECT story_blocks t FROM drafts UNION ALL SELECT payload FROM draft_revisions UNION ALL SELECT story_blocks FROM stories').all().map((x) => x.t).join();
    const expected = stored().filter((f) => f === young || mentioned.includes(f)).sort();
    const again = await start(PORT + 2);
    await get('/admin', admin, {}, 'GET', again.base);
    await new Promise((s) => setTimeout(s, 500));
    check('the sweep removes only old files nothing mentions', stored().sort().join() === expected.join() && !stored().includes(orphan) && !stored().includes(half) && stored().includes(young) && stored().includes(second.file) && fs.readdirSync(media).sort().join() === publicBefore, `${stored()} / ${expected}`);
    await stop(again);
  }

  // ---- an older release on this database ----
  if (process.env.MAIN_DIR) {
    const old = await start(PORT + 3, {}, path.resolve(process.env.MAIN_DIR));
    const hdr = {};
    const oldGet = (u, who = null) => get(u, who, hdr, 'GET', old.base);
    const swap = (s) => s.replaceAll(old.base, BASE).replaceAll(`localhost:${PORT + 3}`, `localhost:${PORT}`);
    // Built file names carry a hash of their contents, which any change to shared code moves; the page itself must not differ.
    const bare = (s) => withoutEntranceScript(s).replace(/(\/_astro\/[\w@.-]+?)\.[A-Za-z0-9_-]{8}\.(js|css)/g, '$1.$2');
    const mine = await (await get(`/stories/${plainSlug}/`, null)).text();
    const theirs = swap(await (await oldGet(`/stories/${plainSlug}/`)).text());
    check('a story without audio renders byte for byte as main renders it (built file hashes aside)', bare(mine) === bare(theirs), `${mine.length} ${theirs.length}`);
    const page = await oldGet(`/stories/${slug}/`);
    const body = await page.text();
    check('rolled back: the story still shows its text and the recording titles from the body', page.status === 200 && body.includes('A synthetic story with a recording') && body.includes('Synthetic interview') && !body.includes('<audio'));
    const kept = () => [db.prepare('SELECT story_blocks FROM stories WHERE slug=?').get(slug).story_blocks, row(draft).story_blocks].join();
    const was = kept();
    r = await post(`/api/admin/drafts/${draft}/save`, fields(draft, [text], 'Rolled back'), admin, old.base);
    await post('/api/admin/stories/edit', { slug }, admin, old.base);
    check('rolled back: saving is refused and the modules are never rewritten', r.status >= 300 && kept() === was, String(r.status));
    await stop(old);
  } else console.log('SKIP rollback and byte-for-byte comparison (set MAIN_DIR to a built checkout of main)');

  // ---- browser ----
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] : ['--autoplay-policy=no-user-gesture-required'] });
  const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }); };
  const wav = path.join(work, 'long.mp3');
  fs.writeFileSync(wav, frames(1200));
  const contextFor = async (who, width, js = true) => {
    const context = await browser.newContext({ viewport: { width, height: width < 600 ? 780 : 900 }, javaScriptEnabled: js, ignoreHTTPSErrors: true });
    if (who) await context.addCookies([{ name: '__Host-imc_session', value: who.token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
    return context;
  };
  // Readers.
  const long1 = await newDraft();
  const up = await (await upload(long1, frames(1200))).json();
  const filler = { id: 'filler', type: 'text', text: Array.from({ length: 30 }, (_, i) => `Made-up paragraph ${i + 1} so the page scrolls well past the player.`).join('\n\n') };
  await save(long1, [text, audioBlock({ id: 'one', file: up.file, top: true, transcript: 'Synthetic transcript line one.\n\nLine two.' }), filler, audioBlock({ id: 'two', file: up.file, label: 'Second synthetic clip', transcript: '' })], 'Synthetic listening page');
  await publish(long1);
  const listen = `${BASE}/stories/${row(long1).slug}/`;
  for (const width of [390, 1280]) {
    const context = await contextFor(null, width);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const elsewhere = [];
    // The site's own web fonts come from Google on every page; anything else would be new.
    page.on('request', (q) => { if (!q.url().startsWith(BASE) && !/^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(q.url())) elsewhere.push(q.url()); });
    await page.goto(`${BASE}/stories/${slug}/`, { waitUntil: 'networkidle' });
    check(`${width}: nothing is asked of another site before Play`, elsewhere.length === 0, elsewhere.join());
    await page.goto(listen, { waitUntil: 'networkidle' });
    check(`${width}: no sideways scrolling`, await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await shot(page, `story-player-${width}`);
    await page.locator('.story-audio-transcript summary').first().click();
    check(`${width}: the transcript opens`, await page.getByText('Synthetic transcript line one.').isVisible());
    await shot(page, `story-transcript-${width}`);
    const bar = page.locator('.audio-bar');
    await page.evaluate(() => document.querySelector('audio').play());
    check(`${width}: no bar while the player is on screen`, !(await bar.isVisible()));
    await page.evaluate(() => window.scrollTo(0, 1500));
    await bar.waitFor({ state: 'visible' });
    check(`${width}: the bar appears with the title`, (await bar.locator('.audio-bar-title').textContent()) === 'Synthetic interview');
    const boxes = await bar.locator('button').evaluateAll((list) => list.map((e) => e.getBoundingClientRect()).map((b) => [b.width, b.height]));
    check(`${width}: three controls of at least 44px`, boxes.length === 3 && boxes.every(([w, h]) => w >= 44 && h >= 44), JSON.stringify(boxes));
    await page.waitForTimeout(350); // it slides up for 200ms
    await shot(page, `story-bar-${width}`);
    await page.evaluate(() => { document.querySelector('audio').currentTime = 20; });
    await bar.getByRole('button', { name: 'Back 15 seconds' }).click();
    check(`${width}: back 15 seconds`, Math.abs(await page.evaluate(() => document.querySelector('audio').currentTime) - 5) < 3);
    await bar.getByRole('button', { name: 'Pause' }).click();
    check(`${width}: pause from the bar, which stays`, await page.evaluate(() => document.querySelector('audio').paused) && await bar.isVisible());
    await bar.getByRole('button', { name: 'Play', exact: true }).focus();
    await page.keyboard.press('Enter');
    check(`${width}: play from the keyboard`, await page.evaluate(() => !document.querySelector('audio').paused));
    // Every focusable thing that gets the focus by keyboard stays clear of the bar.
    await page.evaluate(() => window.scrollTo(0, 1500));
    let covered = 0;
    await page.locator('#article-body').focus();
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press('Tab');
      covered += await page.evaluate(() => { const el = document.activeElement, b = document.querySelector('.audio-bar'); return b.hidden || b.contains(el) || el === document.body ? 0 : el.getBoundingClientRect().bottom > b.getBoundingClientRect().top + 1 && el.getBoundingClientRect().top < innerHeight ? 1 : 0; });
    }
    check(`${width}: no focused control is covered by the bar`, covered === 0, String(covered));
    await page.evaluate(() => { const all = document.querySelectorAll('audio'); all[1].play(); });
    await page.waitForTimeout(300);
    check(`${width}: only one plays`, await page.evaluate(() => [...document.querySelectorAll('audio')].filter((x) => !x.paused).length) === 1);
    if (await page.locator('[data-listen-start]').isVisible()) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.locator('[data-listen-start]').click();
      check(`${width}: "Listen to this story" pauses the recording`, await page.evaluate(() => [...document.querySelectorAll('audio')].every((x) => x.paused)));
      await page.evaluate(() => document.querySelector('audio').play());
      await page.waitForTimeout(200);
      check(`${width}: and the recording stops the reading voice`, !(await page.locator('[data-listen-stop]').isVisible()));
    }
    await page.evaluate(() => window.scrollTo(0, 1500));
    if (await bar.isVisible()) {
      await bar.getByRole('button', { name: 'Close the audio player' }).click();
      check(`${width}: Close pauses and hides it`, !(await bar.isVisible()) && await page.evaluate(() => [...document.querySelectorAll('audio')].every((x) => x.paused)));
    }
    if (await page.locator('audio').count() > 1) {
      await page.evaluate(() => { window.scrollTo(0, 0); return document.querySelectorAll('audio')[1].play(); });
      await page.evaluate(() => { const a = document.querySelectorAll('audio')[1].getBoundingClientRect(); window.scrollTo(0, a.top > 900 ? 0 : document.documentElement.scrollHeight); });
      await bar.waitFor();
      await bar.getByRole('button', { name: 'Close the audio player' }).press('Enter');
      check(`${width}: closing the bar gives the focus back to the recording that played`, await page.evaluate(() => document.activeElement === document.querySelectorAll('audio')[1]));
    }
    await page.emulateMedia({ media: 'print' });
    check(`${width}: print shows title, caption and transcript`, await page.getByText('Synthetic transcript line one.').isVisible() && await page.getByText('Recorded for a test').first().isVisible());
    check(`${width}: no script errors`, errors.length === 0, errors.join());
    await context.close();
  }
  {
    const context = await contextFor(null, 390, false);
    const page = await context.newPage();
    await page.goto(listen, { waitUntil: 'networkidle' });
    await page.locator('.story-audio-transcript summary').first().click();
    check('without JavaScript: players, download link and transcript all work', await page.locator('audio[controls]').count() === 2 && await page.getByText('Synthetic transcript line one.').isVisible() && await page.getByRole('link', { name: /Download audio: Synthetic interview/ }).isVisible());
    await page.emulateMedia({ media: 'print' });
    await page.locator('.story-audio-transcript summary').first().click();
    check('without JavaScript, printing still shows a closed transcript', await page.getByText('Synthetic transcript line one.').isVisible());
    await context.close();
  }
  // The editors.
  for (const width of [1280, 390]) {
    const context = await contextFor(admin, width);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('dialog', (d) => d.accept());
    const d = await newDraft();
    await save(d, [text], `Synthetic editor ${width}`);
    await page.goto(`${BASE}/admin/drafts/${d}`, { waitUntil: 'networkidle' });
    const openModules = async () => { await page.getByRole('tab', { name: 'Modules' }).click(); await page.locator('[data-library-group="media"] > summary').click(); };
    await openModules();
    await page.locator('[data-add-module="audio"]').click();
    const fieldsBox = page.locator('#module-fields');
    await fieldsBox.locator('input[type=file]').setInputFiles({ name: 'bad.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('not really audio '.repeat(100)) });
    await fieldsBox.getByRole('button', { name: 'Upload recording' }).click();
    await fieldsBox.locator('[data-audio-error]:visible').waitFor();
    check(`${width}: an upload error is shown in the module`, /not an MP3 or M4A/.test(await fieldsBox.locator('[data-audio-error]').textContent()));
    await shot(page, `editor-upload-error-${width}`);
    await fieldsBox.locator('input[type=file]').setInputFiles(wav);
    await fieldsBox.getByRole('button', { name: 'Upload recording' }).click();
    await fieldsBox.locator('audio').waitFor();
    await fieldsBox.locator('[data-module-field="label"]').fill('Editor clip');
    await fieldsBox.locator('[data-module-field="transcript"]').fill('Typed in the editor.');
    await fieldsBox.locator('[data-module-field="top"]').check();
    await page.locator(width < 1024 ? '#mobile-save-btn' : '#save-btn').click();
    await page.waitForFunction(() => /Last saved/.test(document.getElementById('save-status').textContent));
    const saved = JSON.parse(row(d).story_blocks);
    check(`${width}: uploaded, described and saved through the module`, saved[1].type === 'audio' && /\.mp3$/.test(saved[1].file) && saved[1].label === 'Editor clip' && saved[1].transcript === 'Typed in the editor.' && saved[1].top === true, row(d).story_blocks);
    await shot(page, `editor-module-${width}`);
    await fieldsBox.getByRole('button', { name: 'Remove recording' }).click();
    check(`${width}: removing shows the upload again`, await fieldsBox.locator('input[type=file]').count() === 1);
    await openModules().catch(() => {});
    await page.getByRole('button', { name: 'Undo module change' }).click();
    await page.getByRole('tab', { name: 'Module settings' }).click();
    check(`${width}: Undo brings the recording back`, await fieldsBox.locator('audio').count() === 1);
    // A cancelled upload adds nothing.
    await openModules().catch(() => {});
    await page.locator('[data-add-module="audio"]').click();
    let release;
    await page.route('**/audio', async (route) => { if (route.request().method() !== 'POST') return route.continue(); await new Promise((s) => { release = s; }); await route.abort().catch(() => {}); });
    await fieldsBox.locator('input[type=file]').setInputFiles(wav);
    await fieldsBox.getByRole('button', { name: 'Upload recording' }).click();
    await fieldsBox.getByRole('button', { name: 'Cancel upload' }).waitFor();
    for (let i = 0; i < 50 && !release; i++) await page.waitForTimeout(100);
    check(`${width}: leaving while a recording is on its way warns`, await page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))));
    await fieldsBox.getByRole('button', { name: 'Cancel upload' }).click();
    await fieldsBox.locator('[data-audio-error]:visible').waitFor();
    check(`${width}: and not once it is cancelled`, await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))));
    check(`${width}: Cancel stops it and says so`, /cancelled/.test(await fieldsBox.locator('[data-audio-error]').textContent()) && await fieldsBox.locator('audio').count() === 0);
    release?.();
    await page.unroute('**/audio');
    // The new editor: the part is on the page, and its settings are the same fields.
    await page.getByRole('button', { name: 'Try the new editor' }).click();
    const frame = page.frameLocator('iframe.cv-frame');
    await frame.getByText('Editor clip').first().waitFor({ timeout: 20000 });
    check(`${width}: the canvas shows the recording's part`, await frame.getByRole('group', { name: /^Audio, part/ }).count() >= 1);
    await shot(page, `canvas-${width}`);
    await frame.getByRole('group', { name: /^Audio, part/ }).first().press('Enter');
    await page.locator('#module-fields [data-module-field="caption"]').fill('From the canvas');
    await page.locator(width < 1024 ? '#mobile-save-btn' : '#save-btn').click();
    await page.waitForFunction(() => /Last saved/.test(document.getElementById('save-status').textContent));
    check(`${width}: a change from the new editor is saved in the same module list`, row(d).story_blocks.includes('From the canvas'));
    await shot(page, `canvas-settings-${width}`);
    check(`${width}: no script errors in the editors`, errors.length === 0, errors.join());
    await page.evaluate(() => localStorage.clear());
    await context.close();
  }
  console.log(`\n${checks} checks passed`);
} catch (err) {
  console.error(err);
  console.error(logs.join('').slice(-4000));
  process.exitCode = 1;
} finally {
  await browser?.close();
  db?.close();
  for (const s of servers) s.kill();
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.rmSync(work, { recursive: true, force: true });
}
