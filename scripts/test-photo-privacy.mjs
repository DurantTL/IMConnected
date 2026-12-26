#!/usr/bin/env node
// Photo privacy: hidden information (GPS position and the like) never reaches readers, and a photo of an unpublished story
// does not open for someone who has its address. Starts the BUILT server against a throwaway DATA_DIR with synthetic
// people and generated pictures that carry made-up coordinates (no photographs, no email, no network).
//   npm run build
//   node scripts/test-photo-privacy.mjs          (ports 5950-5959; PORT=<first> to change)
// Optional: PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1 (pixel comparison in a browser),
// OLD_ROOT=<a built checkout of the previous release> (rollback and forward again).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { HOSTILE } from './photo-hostile.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { cleanImage, planClean, hasMetadataTraces } from '../src/lib/photo-clean.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 5950);
const require = createRequire(path.join(ROOT, 'package.json'));
const sharp = require('sharp');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-privacy-'));
const AGENT_TOKEN = 'made-up-agent-token-' + 'm'.repeat(32);
const PUBLISH_TOKEN = 'made-up-publish-token-' + 'p'.repeat(32);
let fails = 0, passes = 0, browser;
const servers = new Set();
const check = (name, ok, extra = '') => { if (ok) passes++; else fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + String(extra).slice(0, 500)}`); };
const section = (t) => console.log(`\n== ${t}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => createHash('sha256').update(b).digest('hex');

// ---- generated pictures, each carrying made-up hidden information ----
const EXTS = ['jpg', 'png', 'webp', 'avif'];
const FORMAT = { jpg: 'jpeg', png: 'png', webp: 'webp', avif: 'avif' };
const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', avif: 'image/avif' };
const XMP = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" dc:source="SYNTHXMP 12.3456N 65.4321W"/></rdf:RDF></x:xmpmeta>';
const MARKERS = ['SYNTHCAM', 'SYNTHXMP', 'SYNTHCOM', 'SYNTHTAIL', 'SYNTHIPTC', 'SYNTHTEXT'];
const dirty = (buf) => MARKERS.some((m) => buf.includes(m));
const segment = (marker, body) => Buffer.concat([Buffer.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255]), Buffer.from(body)]);
const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return (~c) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };

let seed = 1;
function raw(n, w, h) {
  const out = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3, band = (((x + y + n * 7) >> 3) % 2);
    out[i] = band ? (n * 67 + x) % 256 : 20; out[i + 1] = (n * 131 + y * 2) % 256; out[i + 2] = (n * 29 + x + y) % 256;
  }
  return out;
}
/** A picture of the format with GPS position, camera name and XMP, plus what each format can also hide. */
async function picture(ext, { orientation = 1, w = 96, h = 64, n = seed++, hide = true } = {}) {
  let image = sharp(raw(n, w, h), { raw: { width: w, height: h, channels: 3 } })[FORMAT[ext]](ext === 'webp' ? { lossless: false } : {});
  if (hide) image = image.withExif({ IFD0: { Make: 'SYNTHCAM', Software: 'made-up' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '12/1 34/1 56/1', GPSLongitudeRef: 'W', GPSLongitude: '65/1 43/1 21/1' } }).withXmp(XMP);
  let out = await image.withIccProfile('srgb').withMetadata({ orientation }).toBuffer();
  if (!hide) return out;
  if (ext === 'jpg') {
    out = Buffer.concat([out.subarray(0, 2), segment(0xfe, 'SYNTHCOM comment'), segment(0xed, 'Photoshop 3.0\0SYNTHIPTC'), segment(0xe1, 'http://ns.adobe.com/xmp/extension/\0SYNTHXMP extended'),
      segment(0xe2, 'MPF\0SYNTHTAIL'), out.subarray(2), Buffer.from('SYNTHTAIL: a second picture or a motion video appended here')]);
  }
  if (ext === 'png') {
    const end = out.length - 12;
    out = Buffer.concat([out.subarray(0, end), chunk('tEXt', Buffer.from('Comment\0SYNTHTEXT')), chunk('zTXt', Buffer.from('k\0\0SYNTHTEXT')), chunk('iTXt', Buffer.from('k\0\0\0\0\0SYNTHTEXT')), chunk('tIME', Buffer.from([7, 234, 1, 2, 3, 4, 5])), out.subarray(end), Buffer.from('SYNTHTAIL')]);
  }
  if (ext === 'webp' || ext === 'avif') out = Buffer.concat([out, Buffer.from('SYNTHTAIL after the end')]);
  return out;
}
/** Passes the signature check but cannot be parsed, and carries something that looks like EXIF. */
const BROKEN = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]), Buffer.from('Exif\0\0SYNTHCAM unfinished')]);

const pixels = async (buf) => (await sharp(buf).rotate().raw().toBuffer({ resolveWithObject: true }));
const samePixels = async (a, b) => { const [x, y] = [await pixels(a), await pixels(b)]; return x.info.width === y.info.width && x.info.height === y.info.height && x.data.equals(y.data); };
/** No GPS, camera or XMP is left: not as text anywhere, and nothing but orientation in any EXIF block. */
async function clean(buf) {
  if (dirty(buf)) return false;
  const m = await sharp(buf).metadata();
  return !m.exif || m.exif.subarray(48).every((b) => b === 0);
}
async function cleanSame(stored, sent) { return (await clean(stored)) && (await samePixels(stored, sent)) && ((await sharp(stored).metadata()).orientation ?? 1) === ((await sharp(sent).metadata()).orientation ?? 1); }

// ---- database and server ----
function newData(name, { adopted = true } = {}) {
  const dir = path.join(scratch, name);
  const d = openDatabase(dir);
  runMigrations(d, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  if (adopted) d.prepare("INSERT INTO app_state(key,value,updated_at) VALUES('git_adopted_at','synthetic',?)").run(Date.now());
  d.close();
  return dir;
}
let DATA = newData('data');
const withDb = (fn) => { const d = openDatabase(DATA); try { d.exec('PRAGMA busy_timeout = 5000'); return fn(d); } finally { d.close(); } };
const q = (sql, ...a) => withDb((d) => d.prepare(sql).all(...a));
const one = (sql, ...a) => q(sql, ...a)[0];
const run = (sql, ...a) => withDb((d) => d.prepare(sql).run(...a));
const PEOPLE = {};
function person(key, role, access) {
  const now = Date.now();
  const id = Number(run("INSERT INTO users (email, name, role, access, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?)", `${key}@synthetic.invalid`, `Synthetic ${key}`, role, access, now, now).lastInsertRowid);
  const token = randomBytes(32).toString('base64url');
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed) VALUES (?, ?, ?, ?, ?, 1)', sha(token), id, now, now, now + 3 * 3600_000);
  PEOPLE[key] = { id, token };
}
person('admin', 'admin', 'full');
person('editor', 'editor', 'full');
person('writer', 'editor', 'contributor');

const logs = [];
async function start(cwd = ROOT, data = DATA, port = PORT, env = {}) {
  const base = `http://localhost:${port}`;
  const child = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd,
    env: { ...process.env, NODE_OPTIONS: '--require ' + path.join(ROOT, 'scripts/test-dns-preload.cjs'), HOST: '127.0.0.1', PORT: String(port), DATA_DIR: data, SITE_URL: base, AUTH_SECRET: 'synthetic-privacy-secret-' + 's'.repeat(40), TRUST_PROXY: 'true',
      AGENT_API_TOKEN: AGENT_TOKEN, PUBLISH_TOKEN, PHOTO_TWINS_DELAY_MS: '200', PHOTO_TWINS_EVERY_MS: '200', RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', TURNSTILE_SECRET_KEY: '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  servers.add(child);
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { await (await fetch(`${base}/admin/login`)).arrayBuffer(); return child; } catch { await sleep(100); } }
  throw new Error(`server did not start on ${port}`);
}
async function stop(child) { if (child.exitCode !== null) return; const gone = new Promise((r) => child.once('exit', r)); child.kill(); await gone; servers.delete(child); }

let BASE = `http://localhost:${PORT}`;
const cookie = (who) => (who ? { Cookie: `__Host-imc_session=${PEOPLE[who].token}` } : {});
async function get(url, { who = null, headers = {}, method = 'GET', base = BASE } = {}) {
  const r = await fetch(base + url, { method, redirect: 'manual', headers: { ...cookie(who), ...headers } });
  const buf = Buffer.from(await r.arrayBuffer());
  return { status: r.status, buf, text: buf.toString('utf8'), headers: r.headers, h: (n) => r.headers.get(n) };
}
async function post(url, fields, who = 'editor', headers = {}, base = BASE) {
  const body = fields instanceof FormData || typeof fields === 'string' ? fields : new URLSearchParams(fields);
  const r = await fetch(base + url, { method: 'POST', redirect: 'manual', headers: { Origin: base, Accept: 'text/html', ...cookie(who), ...headers }, body });
  return { status: r.status, text: await r.text(), loc: r.headers.get('location') ?? '' };
}
const form = (fields, files = []) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.append(k, String(v)); for (const [name, bytes] of files) f.append(name, new Blob([bytes]), 'picture.bin'); return f; };
const bearer = (token, url, value) => post(url, JSON.stringify(value), null, { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' });
const dataUrl = (buf, ext) => `data:${MIME[ext]};base64,${buf.toString('base64')}`;

const draftRow = (id) => one('SELECT * FROM drafts WHERE id = ?', id);
const ver = (id) => String(draftRow(id).updated_at);
const photos = (id) => q('SELECT * FROM draft_photos WHERE draft_id = ? ORDER BY position', id);
const upFile = (p) => fs.readFileSync(path.join(DATA, 'uploads', p.path));
const act = (id, action, fields, who = 'editor') => post(`/api/admin/drafts/${id}/${action}`, fields, who);
async function newDraft(who = 'editor', fields = {}) {
  const r = await post('/api/admin/drafts/new', { kind: 'story' }, who);
  const id = Number(/\/admin\/drafts\/(\d+)/.exec(r.loc)?.[1]);
  const d = draftRow(id);
  await act(id, 'save', { version: ver(id), title: `Synthetic draft ${id}`, dek: '', section: d.section, area: d.area, author: 'Synthetic Author', date: '2026-10-01', body: 'A made-up paragraph about a made-up gathering.', ...fields }, who);
  return id;
}
const addUpload = (id, pictures, who = 'editor') => act(id, 'photos', form({ version: ver(id), op: 'upload' }, pictures.map((p) => ['photos', p])), who);
async function publish(id) {
  const r = await act(id, 'publish', { version: ver(id) });
  if (!r.loc.includes('n=published')) throw new Error(`publish failed: ${r.status} ${r.loc}`);
  return draftRow(id).slug;
}
const unpublish = (slug) => post('/api/admin/stories/unpublish', { slug });
const storyRows = (slug) => q('SELECT sp.* FROM story_photos sp JOIN stories s ON s.id = sp.story_id WHERE s.slug = ? ORDER BY sp.position', slug);
const mediaFile = (rel) => fs.readFileSync(path.join(DATA, 'media', rel));
const allFiles = (root) => { const out = []; const walk = (d) => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(path.join(d, e.name)) : out.push(path.join(d, e.name)); }; walk(root); return out; };

/** A live story exactly as an older release left it: the photos' bytes as they were sent, under their own hash. */
function oldStory(slug, pictures, { captions = [], title = slug, status = 'live' } = {}) {
  const now = Date.now();
  const rows = pictures.map(([buf, ext]) => ({ rel: `stories/${slug}/${sha(buf)}.${ext}`, buf }));
  fs.mkdirSync(path.join(DATA, 'media', 'stories', slug), { recursive: true });
  for (const r of rows) fs.writeFileSync(path.join(DATA, 'media', r.rel), r.buf);
  const id = Number(run("INSERT INTO stories (slug,title,section,area,author,date,image,image_alt,photos,photo_alts,body,status,source,published_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    slug, title, 'news', 'churches', 'Synthetic Author', '2026-10-01', rows.length ? `/media/${rows[0].rel}` : null, 'A synthetic picture', JSON.stringify(rows.slice(1).map((r) => `/media/${r.rel}`)), JSON.stringify(rows.slice(1).map(() => 'More')), 'A made-up story.', status, 'editor', now, now).lastInsertRowid);
  rows.forEach((r, i) => run('INSERT INTO story_photos (story_id,position,kind,path,alt,sha256,bytes,caption) VALUES (?,?,?,?,?,?,?,?)', id, i, i ? 'gallery' : 'lead', r.rel, 'A synthetic picture', sha(r.buf), r.buf.length, captions[i] ?? ''));
  return { id, rels: rows.map((r) => r.rel) };
}

try {
  // ================================================================ the cleaner itself
  section('cleaning a file: pixels unchanged, hidden information gone, looks kept');
  const samples = {};
  for (const ext of EXTS) for (const orientation of [1, 6]) {
    const sent = await picture(ext, { orientation });
    const r = cleanImage(sent);
    const label = `${ext} orientation ${orientation}`;
    check(`${label}: the fixture really carries hidden information`, dirty(sent) && (await sharp(sent).metadata()).exif?.length > 60);
    check(`${label}: cleaned`, r.ok && r.changed && (await clean(r.bytes)), r.reason);
    check(`${label}: decoded pixels are bit for bit the same`, r.ok && (await samePixels(r.bytes, sent)));
    const [a, b] = [await sharp(sent).metadata(), await sharp(r.bytes).metadata()];
    check(`${label}: orientation and colour profile kept`, (a.orientation ?? 1) === (b.orientation ?? 1) && !!a.icc && !!b.icc && a.icc.equals(b.icc), `${a.orientation} ${b.orientation}`);
    const again = cleanImage(r.bytes);
    check(`${label}: cleaning twice changes nothing`, again.ok && !again.changed && again.bytes === r.bytes);
    samples[label] = { sent, out: Buffer.from(r.bytes), ext };
  }
  const alpha = await sharp({ create: { width: 20, height: 20, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 0.5 } } }).png().toBuffer();
  check('a transparent PNG keeps its alpha', (await sharp(cleanImage(alpha).bytes).metadata()).hasAlpha);
  const gif = await sharp({ create: { width: 8, height: 16, channels: 3, background: 'red', pageHeight: 8 } }).webp({ loop: 0, delay: [100, 100] }).toBuffer();
  check('an animated WebP keeps its frames', (await sharp(cleanImage(gif).bytes, { animated: true }).metadata()).pages === (await sharp(gif, { animated: true }).metadata()).pages);
  for (const f of ['synthetic-photo.webp', 'synthetic-photo.avif']) check(`${f} is accepted`, cleanImage(fs.readFileSync(path.join(ROOT, 'scripts/fixtures', f))).ok);
  check('a broken file that looks like it holds EXIF is refused', planClean(BROKEN).reason === 'unclean' && hasMetadataTraces(BROKEN));
  check('something that is no picture is refused', planClean(Buffer.from('hello, not a picture')).reason === 'type');

  section('hostile files: never crash, loop or take long');
  let thrown = 0, unstable = 0, slowest = 0;
  const seeds = EXTS.map((e) => samples[`${e} orientation 6`].sent);
  for (let i = 0; i < 20000; i++) {
    let b = Buffer.from(seeds[i % 4]);
    for (let k = 0; k < 1 + (i % 6); k++) { const at = Math.floor(Math.random() * (i % 3 ? Math.min(400, b.length) : b.length)); b[at] = i % 5 === k ? 255 : Math.floor(Math.random() * 256); }
    if (i % 7 === 0) b = b.subarray(0, Math.floor(Math.random() * b.length));
    const t = performance.now();
    try { const r = cleanImage(b); if (r.ok) { const two = cleanImage(r.bytes); if (!two.ok || two.changed) unstable++; } } catch { thrown++; }
    slowest = Math.max(slowest, performance.now() - t);
  }
  check('20,000 damaged files: nothing thrown', thrown === 0, thrown);
  check('...and whatever is accepted cleans the same way twice', unstable === 0, unstable);
  check('...none took long', slowest < 250, slowest);
  // The server has one thread: cleaning a file must not hold it for long, whatever is in the file.
  for (const [what, make] of Object.entries(HOSTILE)) {
    const b = make();
    let best = Infinity, result;
    for (let k = 0; k < 3 && best >= 100; k++) {
      const t = performance.now(); result = cleanImage(b); best = Math.min(best, performance.now() - t);
    }
    console.log(`      ${what}: ${(b.length / 1e6).toFixed(1)} MB, ${best.toFixed(0)} ms`);
    check(`hostile ${what}: under 100 ms`, b.length <= 10.5 * 1048576 && best < 100 && (!result.ok || planClean(result.bytes).ok), `${best.toFixed(0)} ms, ${b.length} bytes`);
  }

  section('small places something can hide');
  const jfif = (extra) => Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe0, Buffer.concat([Buffer.from('JFIF\0'), Buffer.from([1, 2, 0, 0, 1, 0, 1, 0, 0]), Buffer.from(extra)])), segment(0xf0, 'SYNTHCOM'), segment(0xfd, 'SYNTHCOM'), Buffer.from([0xff, 0xd9])]);
  check('JPEG: bytes after the JFIF fields and the reserved F0 to FD segments are removed', cleanImage(jfif('SYNTHCOM')).ok && !dirty(cleanImage(jfif('SYNTHCOM')).bytes));
  const plain = await picture('png', { hide: false });
  const private_ = Buffer.concat([plain.subarray(0, -12), chunk('SYNt', Buffer.from('SYNTHTEXT')), plain.subarray(-12)]);
  check('PNG: an unknown critical chunk is removed and the picture is unchanged', !dirty(cleanImage(private_).bytes) && (await samePixels(cleanImage(private_).bytes, plain)));
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const box = (type, ...data) => { const body = Buffer.concat(data); return Buffer.concat([u32(body.length + 8), Buffer.from(type), body]); };
  const described = Buffer.concat([box('ftyp', Buffer.from('avif'), u32(0), Buffer.from('avif')),
    box('meta', u32(0), box('iprp', box('ipco', box('udes', u32(0), Buffer.from('en\0SYNTHCOM\0SYNTHTEXT\0\0')), box('uuid', Buffer.alloc(16, 9), Buffer.from('SYNTHCAM'))))), box('mdat', Buffer.alloc(8))]);
  const undescribed = cleanImage(described);
  check('AVIF: description and private properties are blanked in place', undescribed.ok && !dirty(undescribed.bytes) && undescribed.bytes.length === described.length && undescribed.bytes.includes('udes'));

  section('a slightly damaged JPEG is not made worse');
  let state = 7;
  const random = (n) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor((state / 2147483648) * n); };
  const decode = async (buf) => { try { return await sharp(buf, { failOn: 'none' }).rotate().raw().toBuffer(); } catch { return null; } };
  const damagedSamples = [];
  for (const progressive of [false, true]) {
    const w = 240, h = 160;
    const noise = raw(3, w, h).map((v, i) => (v + ((i * 37) % 91)) % 256);
    const good = await sharp(Buffer.from(noise), { raw: { width: w, height: h, channels: 3 } }).jpeg({ progressive, quality: 85 }).withExif({ IFD0: { Make: 'SYNTHCAM' } }).withMetadata({ orientation: 6 }).toBuffer();
    const start = good.indexOf(Buffer.from([0xff, 0xda])) + 14;
    const spots = [];
    // One byte turned into 0xFF in front of a value that then reads as an application segment or an unknown marker.
    const likely = [];
    for (let i = start; i < good.length - 3; i++) if (good[i - 1] !== 0xff && good[i] !== 0xff && ((good[i + 1] >= 0xe0 && good[i + 1] <= 0xfe) || (good[i + 1] >= 0x02 && good[i + 1] <= 0xbf))) likely.push(i);
    for (let k = 0; k < 120; k++) spots.push([likely[random(likely.length)], 0xff]);
    for (let k = 0; k < 200; k++) spots.push([start + random(good.length - start - 2), random(256)]);
    let compared = 0, worse = 0, kept = 0;
    for (const [at, value] of spots) {
      const bad = Buffer.from(good); bad[at] = value;
      const before = await decode(bad);
      if (!before) continue;
      compared++;
      const r = cleanImage(bad);
      const after = r.ok ? await decode(r.bytes) : null;
      if (!after || !after.equals(before)) worse++;
      else if (kept++ < 6) damagedSamples.push({ sent: bad, out: Buffer.from(r.bytes), ext: 'jpg' });
    }
    check(`${progressive ? 'progressive' : 'baseline'} JPEG: ${compared} damaged copies decode the same after cleaning`, compared > 150 && worse === 0, `${worse} of ${compared}`);
  }

  // ================================================================ intake
  let server = await start();
  section('every way a photo comes in stores it without the hidden information');
  const set = async (orientation = 6) => Promise.all(EXTS.map((e) => picture(e, { orientation })));

  // public submit form
  let sent = await set();
  const submit = await fetch(BASE + '/api/submit', { method: 'POST', headers: { Origin: BASE, Accept: 'application/json' }, body: form({ name: 'Synthetic Sender', email: 'sender@e2e-mail.com', church: 'Example Church', section: 'news', area: 'churches', title: 'A made-up submission', body: 'A made-up submission about a made-up gathering. '.repeat(8), consent: 'yes', website: '', t: Date.now() - 10000 }, sent.map((p) => ['photos', p])) });
  const submitted = one("SELECT id FROM drafts WHERE source = 'form'");
  let held = submitted ? photos(submitted.id) : [];
  check('submit form: accepted', submit.status === 200 && held.length === 4, `${submit.status} ${await submit.text()}`);
  for (let i = 0; i < held.length; i++) check(`submit form ${EXTS[i]}: stored clean, same picture`, await cleanSame(upFile(held[i]), sent[i]));
  const before = q('SELECT COUNT(*) n FROM drafts')[0].n;
  const refusedSubmit = await fetch(BASE + '/api/submit', { method: 'POST', headers: { Origin: BASE, Accept: 'application/json' }, body: form({ name: 'Synthetic Sender', email: 'sender@e2e-mail.com', church: 'Example Church', section: 'news', area: 'churches', title: 'A second made-up one', body: 'A made-up submission about a made-up gathering. '.repeat(8), consent: 'yes', website: '', t: Date.now() - 10000 }, [['photos', BROKEN]]) });
  const refusedText = await refusedSubmit.text();
  check('submit form: a file that cannot be cleaned is refused with a clear message and nothing is kept', refusedSubmit.status === 400 && /hidden information/.test(refusedText) && q('SELECT COUNT(*) n FROM drafts')[0].n === before, `${refusedSubmit.status} ${refusedText}`);

  // editor upload and replace
  sent = await set();
  const d1 = await newDraft('editor', { title: 'Synthetic lantern walk' });
  await addUpload(d1, sent);
  held = photos(d1);
  for (let i = 0; i < 4; i++) check(`editor upload ${EXTS[i]}: stored clean, same picture`, held[i] && (await cleanSame(upFile(held[i]), sent[i])));
  const replacement = await picture('jpg', { orientation: 3 });
  await act(d1, 'photos', form({ version: ver(d1), op: `replace:${held[0].id}` }, [[`replacement_${held[0].id}`, replacement]]));
  check('editor replace: stored clean, same picture', await cleanSame(upFile(photos(d1)[0]), replacement));
  let count = photos(d1).length;
  let r = await addUpload(d1, [BROKEN]);
  check('editor upload: a file that cannot be cleaned is refused', r.loc.includes('e=photo_unclean') && photos(d1).length === count && !allFiles(path.join(DATA, 'uploads')).some((f) => dirty(fs.readFileSync(f))), r.loc);
  r = await act(d1, 'photos', form({ version: ver(d1), op: `replace:${photos(d1)[0].id}` }, [[`replacement_${photos(d1)[0].id}`, BROKEN]]));
  check('editor replace: the same', r.loc.includes('e=photo_unclean'), r.loc);

  // photo library
  sent = await set();
  for (let i = 0; i < 4; i++) {
    r = await post('/admin/media', form({ alt: `A synthetic picture ${i}`, credit: '', caption: '' }, [['photo', sent[i]]]));
    const hash = /\/admin\/media\/([0-9a-f]{64})/.exec(r.loc)?.[1];
    const file = hash && path.join(DATA, 'uploads', 'library', `${hash}.${EXTS[i]}`);
    check(`library upload ${EXTS[i]}: stored clean under the hash of what is stored`, !!file && fs.existsSync(file) && sha(fs.readFileSync(file)) === hash && (await cleanSame(fs.readFileSync(file), sent[i])), r.loc);
    const again = await post('/admin/media', form({ alt: 'again', credit: '', caption: '' }, [['photo', sent[i]]]));
    check(`library upload ${EXTS[i]}: the same file again is the same picture`, again.loc.includes(hash) && again.loc.includes('library_already'), again.loc);
  }
  // copying a picture that the library stored before cleaning
  const oldLib = await picture('jpg');
  fs.mkdirSync(path.join(DATA, 'uploads', 'library'), { recursive: true });
  fs.writeFileSync(path.join(DATA, 'uploads', 'library', `${sha(oldLib)}.jpg`), oldLib);
  run("INSERT INTO library_photos (sha256, uploaded, ext, bytes, alt, curated, created_at, updated_at) VALUES (?, 1, 'jpg', ?, 'Old library picture', 1, 1, 1)", sha(oldLib), oldLib.length);
  const d2 = await newDraft('editor', { title: 'Synthetic library copy' });
  r = await act(d2, 'photos', { version: ver(d2), op: `library:${sha(oldLib)}` });
  check('library copy of an older picture: the draft gets a clean copy and remembers which picture it was', photos(d2).length === 1 && (await cleanSame(upFile(photos(d2)[0]), oldLib)) && [sha(oldLib), sha(cleanImage(oldLib).bytes)].includes(photos(d2)[0].library_sha), r.loc); // the cleaned hash when the background pass was first
  r = await post('/admin/media', form({ alt: 'same old file', credit: '', caption: '' }, [['photo', oldLib]]));
  check('library: an older upload sent again is recognised, not added twice', r.loc.includes('library_already') && r.loc.includes(sha(cleanImage(oldLib).bytes)) && q('SELECT COUNT(*) n FROM library_photos WHERE sha256 = ?', sha(cleanImage(oldLib).bytes))[0].n === 0, r.loc);
  // a hidden older picture stays blocked, and stays hidden when its copy is published
  run('UPDATE library_photos SET hidden = 1 WHERE sha256 = ?', sha(oldLib));
  r = await post('/admin/media', form({ alt: 'x', credit: '', caption: '' }, [['photo', oldLib]]));
  check('library: a hidden older picture cannot be added again as the original', /removed this photo/.test(r.text), `${r.status} ${r.loc}`);
  r = await post('/admin/media', form({ alt: 'x', credit: '', caption: '' }, [['photo', cleanImage(oldLib).bytes]]));
  check('library: ...nor as the cleaned copy of it', /removed this photo/.test(r.text), `${r.status} ${r.loc}`);
  await publish(d2);
  check('library: publishing a draft that holds it does not offer it again', !(await get('/admin/media', { who: 'writer' })).text.includes(sha(cleanImage(oldLib).bytes)));

  // agent: single, batch, reopen
  sent = await set();
  const agentBody = { title: 'Synthetic agent story', body: 'A made-up story that the made-up agent sends for review today.', section: 'news', area: 'churches', sourceUrl: 'https://example.invalid/agent-1', requestId: 'synthetic-agent-request-1', photos: sent.map((p, i) => ({ data: dataUrl(p, EXTS[i]), alt: `Picture ${i}` })) };
  r = await bearer(AGENT_TOKEN, '/api/agent/stories', agentBody);
  const agentId = JSON.parse(r.text).id;
  held = photos(agentId);
  for (let i = 0; i < 4; i++) check(`agent ${EXTS[i]}: stored clean, same picture`, held[i] && (await cleanSame(upFile(held[i]), sent[i])), r.text);
  const paths = held.map((p) => p.path).join();
  r = await bearer(AGENT_TOKEN, '/api/agent/stories', agentBody);
  check('agent: an identical retry is acknowledged and changes nothing', r.status === 200 && photos(agentId).map((p) => p.path).join() === paths, `${r.status} ${r.text}`);
  r = await bearer(AGENT_TOKEN, '/api/agent/stories', { ...agentBody, requestId: 'synthetic-agent-request-2', photos: [{ data: dataUrl(BROKEN, 'jpg') }] });
  check('agent: a file that cannot be cleaned is refused by name', r.status === 400 && JSON.parse(r.text).error === 'photo_unclean' && photos(agentId).length === 4, r.text);
  sent = await set();
  r = await bearer(AGENT_TOKEN, '/api/agent/stories/batch', { requestId: 'synthetic-batch-request-1', stories: [{ ...agentBody, sourceUrl: 'https://example.invalid/agent-batch', requestId: undefined, title: 'Synthetic batch story', photos: sent.map((p, i) => ({ data: dataUrl(p, EXTS[i]) })) }] });
  const batchId = q("SELECT id FROM drafts WHERE source_url = 'https://example.invalid/agent-batch'")[0]?.id;
  held = batchId ? photos(batchId) : [];
  for (let i = 0; i < 4; i++) check(`agent batch ${EXTS[i]}: stored clean, same picture`, held[i] && (await cleanSame(upFile(held[i]), sent[i])), r.text);
  oldStory('2026-10-01-synthetic-reopen', []);
  sent = await set();
  r = await bearer(AGENT_TOKEN, '/api/agent/stories/reopen', { slug: '2026-10-01-synthetic-reopen', requestId: 'synthetic-reopen-1', photos: sent.map((p, i) => ({ data: dataUrl(p, EXTS[i]) })) });
  const reopened = q("SELECT id FROM drafts WHERE slug = '2026-10-01-synthetic-reopen'")[0]?.id;
  held = reopened ? photos(reopened) : [];
  for (let i = 0; i < 4; i++) check(`agent reopen ${EXTS[i]}: stored clean, same picture`, held[i] && (await cleanSame(upFile(held[i]), sent[i])), r.text);

  // Studio
  sent = await set();
  const studio = (title, list, extra = {}) => bearer(PUBLISH_TOKEN, '/api/publish', { newsletter: { name: 'Synthetic', issueDate: '2026-10-02' }, stories: [{ ref: 'a', title, section: 'news', area: 'churches', author: 'Synthetic Author', body: 'A made-up Studio story.', photos: list, ...extra }] });
  r = await studio('Synthetic Studio story', sent.map((p, i) => ({ url: dataUrl(p, EXTS[i]), alt: `Picture ${i}`, caption: `Caption ${i}` })));
  const studioSlug = '2026-10-02-synthetic-studio-story';
  held = storyRows(studioSlug);
  for (let i = 0; i < 4; i++) check(`Studio ${EXTS[i]}: published clean under the hash of what is stored`, held[i] && sha(mediaFile(held[i].path)) === held[i].sha256 && (await cleanSame(mediaFile(held[i].path), sent[i])), r.text);
  r = await studio('Synthetic Studio story', sent.map((p, i) => ({ url: dataUrl(p, EXTS[i]), alt: `Picture ${i}` })));
  check('Studio: the same photos again: same files, captions kept', r.status === 200 && storyRows(studioSlug).map((p) => p.path + p.caption).join() === held.map((p) => p.path + p.caption).join(), r.text);
  r = await studio('Synthetic Studio broken', [{ url: dataUrl(BROKEN, 'jpg') }]);
  check('Studio: a file that cannot be cleaned is refused with the reason', r.status === 400 && /hidden information/.test(r.text) && storyRows('2026-10-02-synthetic-studio-broken').length === 0, r.text);

  // Studio sending a photo the story stored before cleaning
  const oldPhoto = await picture('jpg'), oldSlug = '2026-10-02-synthetic-old-studio';
  const old = oldStory(oldSlug, [[oldPhoto, 'jpg']], { captions: ['Kept caption'], title: 'Synthetic old studio' });
  for (const [what, buf] of [['the original file', oldPhoto], ['the cleaned copy it downloaded', (await get(`/media/${old.rels[0]}`)).buf]]) {
    r = await studio('Synthetic old studio', [{ url: dataUrl(buf, 'jpg'), alt: 'A synthetic picture' }]);
    const rows = storyRows(oldSlug);
    check(`Studio resending ${what}: one photo, same address, caption kept`, r.status === 200 && rows.length === 1 && rows[0].path === old.rels[0] && rows[0].caption === 'Kept caption' && fs.readdirSync(path.join(DATA, 'media', 'stories', oldSlug)).length === 1, `${r.text} ${JSON.stringify(rows)}`);
  }
  check('...and the stored file was not rewritten', mediaFile(old.rels[0]).equals(oldPhoto));

  // publishing a draft photo stored before cleaning
  const d3 = await newDraft('editor', { title: 'Synthetic old draft' });
  await addUpload(d3, [await picture('jpg', { hide: false })]);
  const oldDraft = await picture('webp');
  const p3 = photos(d3)[0];
  run("UPDATE draft_photos SET path = ?, ext = 'webp' WHERE id = ?", p3.path.replace(/jpg$/, 'webp'), p3.id);
  fs.writeFileSync(path.join(DATA, 'uploads', photos(d3)[0].path), oldDraft);
  const s3 = await publish(d3);
  check('publishing an older draft upload puts a clean copy on the site', await cleanSame(mediaFile(storyRows(s3)[0].path), oldDraft));
  const d4 = await newDraft('editor', { title: 'Synthetic unclean draft' });
  await addUpload(d4, [await picture('jpg', { hide: false })]);
  fs.writeFileSync(path.join(DATA, 'uploads', photos(d4)[0].path), BROKEN);
  r = await act(d4, 'publish', { version: ver(d4) });
  check('an older draft upload that cannot be cleaned is not published', r.loc.includes('e=photo_unclean') && !draftRow(d4).slug, r.loc);

  // author photo and newsletter cover
  r = await post('/admin/authors', { name: 'Sample Writer' }, 'admin');
  const author = one("SELECT id, updated_at FROM authors WHERE name = 'Sample Writer'");
  const face = await picture('jpg');
  r = await post(`/admin/authors/${author.id}`, form({ version: author.updated_at, action: 'save', name: 'Sample Writer', title: '', bio: '', otherNames: '', photoAlt: 'A synthetic portrait', visible: '1' }, [['photo', face]]), 'admin');
  const authorRow = one('SELECT photo_file f FROM authors WHERE id = ?', author.id);
  check('author photo: stored clean', !!authorRow.f && (await cleanSame(fs.readFileSync(path.join(DATA, 'uploads', 'authors', authorRow.f)), face)), r.status);
  // My profile (issue #219): a photo waiting for approval is stored clean too, and approving it keeps it so
  const myPage = (await get('/admin/profile', { who: 'writer' })).text, hiddenField = (html, name) => (html.match(new RegExp(`name="${name}" value="([^"]*)"`)) ?? [])[1] ?? '';
  const waitingFace = await picture('jpg');
  r = await post('/admin/profile', form({ page_user: hiddenField(myPage, 'page_user'), mode: hiddenField(myPage, 'mode'), seen: hiddenField(myPage, 'seen'), action: 'save', name: 'Sample Contributor', title: '', bio: '', photoAlt: 'A synthetic portrait' }, [['photo', waitingFace]]), 'writer');
  const waiting = one("SELECT photo_file f, user_id u FROM profile_changes WHERE name = 'Sample Contributor'");
  check('my profile: the waiting photo is stored clean, under its own hash', !!waiting?.f && (await cleanSame(fs.readFileSync(path.join(DATA, 'uploads', 'authors', 'waiting', waiting.f)), waitingFace)) && waiting.f === `${sha(cleanImage(waitingFace).bytes)}.jpg`, `${r.status} ${JSON.stringify(waiting)}`);
  run('INSERT INTO newsletter_issues (number, date, title, created_at, updated_at) VALUES (9, ?, ?, 1, 1)', '2026-09-01', 'Synthetic issue');
  const coverShot = await picture('png');
  r = await post('/admin/issues?issue=9', form({ number: '9', version: '1', action: 'save', date: '2026-09-01', title: 'Synthetic issue', headline: '', note: '', coverAlt: 'Synthetic cover', coverCredit: '', coverStory: '' }, [['cover', coverShot]]), 'admin');
  const cover = one('SELECT cover_file f FROM newsletter_issues WHERE number = 9').f;
  check('newsletter cover: stored clean', !!cover && (await cleanSame(mediaFile(cover), coverShot)), r.status);
  // simple pages: upload, and copying an older library picture
  r = await post('/admin/pages', { title: 'Synthetic about page' });
  const pageId = Number(/\/admin\/pages\/(\d+)/.exec(r.loc)?.[1]);
  const pageRow = () => one('SELECT * FROM pages WHERE id = ?', pageId);
  const pagePhotos = () => JSON.parse(pageRow().content).photos;
  const pageFile = (p) => path.join(DATA, 'uploads', 'pages', String(pageId), `${p.sha}.${p.ext}`);
  const pageOp = (op, files = [], action = 'photos') => post(`/api/admin/pages/${pageId}/${action}`, form({ version: pageRow().updated_at, confirm: 'yes', ...(op ? { op } : {}) }, files.map((b) => ['photos', b])));
  sent = await set();
  r = await pageOp('upload', sent);
  check('page upload: accepted', !!pageId && pagePhotos().length === 4, r.loc);
  for (let i = 0; i < pagePhotos().length; i++) check(`page upload ${EXTS[i]}: stored clean under the hash of what is stored`, sha(fs.readFileSync(pageFile(pagePhotos()[i]))) === pagePhotos()[i].sha && (await cleanSame(fs.readFileSync(pageFile(pagePhotos()[i])), sent[i])), r.loc);
  r = await pageOp('upload', [sent[0]]);
  check('page upload: the same file again adds nothing', pagePhotos().length === 4, r.loc);
  r = await pageOp('upload', [BROKEN]);
  check('page upload: a file that cannot be cleaned is refused', r.loc.includes('e=photo_unclean') && pagePhotos().length === 4, r.loc);
  run("UPDATE library_photos SET hidden = 0 WHERE sha256 = ?", sha(oldLib));
  r = await pageOp(`library:${sha(oldLib)}`);
  check('page "choose from library" with an older picture: a clean copy', pagePhotos().length === 5 && (await cleanSame(fs.readFileSync(pageFile(pagePhotos()[4])), oldLib)), r.loc);
  run("UPDATE library_photos SET hidden = 1 WHERE sha256 = ?", sha(oldLib));

  check('no file written by any of these holds hidden information (apart from the older ones planted here)', allFiles(path.join(DATA, 'uploads')).concat(allFiles(path.join(DATA, 'media'))).filter((f) => dirty(fs.readFileSync(f))).every((f) => [sha(oldPhoto), sha(oldLib), sha(oldDraft)].includes(path.basename(f).split('.')[0]) || f.endsWith(photos(d4)[0].path)));

  // ================================================================ sending older files
  section('photos stored before this: unchanged on disk, cleaned as they are sent');
  const legacy = await Promise.all(EXTS.map((e) => picture(e, { orientation: 6 })));
  const L = oldStory('2026-10-03-synthetic-legacy', legacy.map((b, i) => [b, EXTS[i]]));
  for (let i = 0; i < 4; i++) {
    const url = `/media/${L.rels[i]}`;
    const got = await get(url), head = await get(url, { method: 'HEAD' });
    check(`/media ${EXTS[i]}: clean, same picture, right length`, got.status === 200 && (await cleanSame(got.buf, legacy[i])) && Number(got.h('content-length')) === got.buf.length && got.h('content-type') === MIME[EXTS[i]], `${got.status} ${got.h('content-length')} ${got.buf.length}`);
    check(`/media ${EXTS[i]}: HEAD says the same length and sends nothing`, head.status === 200 && head.h('content-length') === got.h('content-length') && head.buf.length === 0 && head.h('etag') === got.h('etag'));
    check(`/media ${EXTS[i]}: a second request is identical`, (await get(url)).buf.equals(got.buf));
    const cached = await get(url, { headers: { 'If-None-Match': got.h('etag') } });
    check(`/media ${EXTS[i]}: revalidation answers 304`, cached.status === 304 && cached.buf.length === 0 && cached.h('etag') === got.h('etag'));
    check(`/media ${EXTS[i]}: kept 5 minutes, then asked again`, got.h('cache-control') === 'public, max-age=300, must-revalidate');
    check(`stored file ${EXTS[i]} untouched`, mediaFile(L.rels[i]).equals(legacy[i]));
  }
  const many = await Promise.all(Array.from({ length: 12 }, () => get(`/media/${L.rels[0]}`)));
  check('twelve requests at once all get the whole clean file', many.every((m) => m.status === 200 && m.buf.equals(many[0].buf)));
  const brokenOld = oldStory('2026-10-03-synthetic-broken', [[BROKEN, 'jpg']]);
  check('a stored file that cannot be cleaned and looks like it holds metadata is not sent', (await get(`/media/${brokenOld.rels[0]}`)).status === 404);
  const noTrace = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(60, 9)]);
  const nt = oldStory('2026-10-03-synthetic-damaged', [[noTrace, 'png']]);
  check('...one with nothing to hide is sent as it is', (await get(`/media/${nt.rels[0]}`)).buf.equals(noTrace));
  // cover
  const oldCover = await picture('jpg');
  const coverRel = `issues/9/${sha(oldCover)}.jpg`;
  fs.writeFileSync(path.join(DATA, 'media', coverRel), oldCover);
  let got = await get(`/media/${coverRel}`);
  check('an older newsletter cover is cleaned as sent', got.status === 200 && (await cleanSame(got.buf, oldCover)) && got.h('content-length') === String(got.buf.length));
  // author photo
  const oldFace = await picture('jpg');
  fs.writeFileSync(path.join(DATA, 'uploads', 'authors', `${sha(oldFace)}.jpg`), oldFace);
  run('UPDATE authors SET photo_file = ?, visible = 1 WHERE id = ?', `${sha(oldFace)}.jpg`, author.id);
  run("UPDATE stories SET author_id = ?, author = 'Sample Writer', rev = rev + 1 WHERE slug = '2026-10-03-synthetic-legacy'", author.id);
  const slugA = one('SELECT slug FROM authors WHERE id = ?', author.id).slug;
  await unpublish(oldStory('2026-10-03-synthetic-refresh', []) && '2026-10-03-synthetic-refresh'); // a story write refreshes who is linked
  for (const [what, url, who] of [['public author photo', `/authors/${slugA}/photo`, null], ['dashboard author photo', `/admin/authors/${author.id}/photo`, 'admin']]) {
    got = await get(url, { who });
    check(`${what}: clean as sent`, got.status === 200 && (await cleanSame(got.buf, oldFace)) && got.h('content-length') === String(got.buf.length), got.status);
  }
  // a live page whose photo was stored before cleaning
  await pageOp('delete:' + pagePhotos()[4].id);
  const content = JSON.parse(pageRow().content);
  content.photos.forEach((p, i) => { p.alt = `Synthetic page photo ${i}`; });
  content.body = 'A made-up page.';
  const oldPagePhotos = await Promise.all(content.photos.map((p) => picture(p.ext, { orientation: 6 })));
  content.photos.forEach((p, i) => { p.sha = sha(oldPagePhotos[i]); fs.writeFileSync(pageFile(p), oldPagePhotos[i]); });
  run('UPDATE pages SET content = ? WHERE id = ?', JSON.stringify(content), pageId);
  r = await pageOp('', [], 'publish');
  check('the page is published', pageRow().live === 1, r.loc);
  const pageUrls = content.photos.map((p) => `/page-media/${pageId}/${p.sha}.${p.ext}`);
  for (let i = 0; i < pageUrls.length; i++) {
    got = await get(pageUrls[i]);
    const head = await get(pageUrls[i], { method: 'HEAD' });
    check(`/page-media ${EXTS[i]}: clean as sent, right length, HEAD too`, got.status === 200 && (await cleanSame(got.buf, oldPagePhotos[i])) && got.h('content-length') === String(got.buf.length) && head.h('content-length') === got.h('content-length') && !head.buf.length, `${got.status} ${got.h('content-length')} ${got.buf.length}`);
  }
  r = await pageOp('upload', [oldPagePhotos[0]]);
  check('page upload: a picture the page stored before cleaning is not added twice', pagePhotos().length === 4, r.loc);

  // Studio routes
  const studioGet = (url) => get(url, { headers: { Authorization: `Bearer ${PUBLISH_TOKEN}` } });
  got = await studioGet(`/api/studio-photo?src=${encodeURIComponent(`/media/${L.rels[0]}`)}`);
  check('/api/studio-photo: clean as sent', got.status === 200 && (await cleanSame(got.buf, legacy[0])) && got.h('content-length') === String(got.buf.length), got.status);
  const flyer = await newDraft('editor', { title: 'Synthetic flyer' });
  await addUpload(flyer, [await picture('jpg', { hide: false })]);
  run('UPDATE drafts SET announcement = ? WHERE id = ?', JSON.stringify({ kind: 'announcement' }), flyer);
  const oldFlyer = await picture('jpg');
  fs.writeFileSync(path.join(DATA, 'uploads', photos(flyer)[0].path), oldFlyer);
  const fp = photos(flyer)[0];
  got = await studioGet(`/api/studio-draft-flyer?draftId=${flyer}&photoId=${fp.id}&key=${fp.media_key}`);
  check('/api/studio-draft-flyer: clean as sent', got.status === 200 && (await cleanSame(got.buf, oldFlyer)) && got.h('content-length') === String(got.buf.length), `${got.status} ${got.text.slice(0, 100)}`);
  // ================================================================ other methods
  section('no other method gets a picture from any photo address');
  const [archiveFolder] = fs.readdirSync(path.join(ROOT, 'dist/client/images/stories'));
  const archiveName = fs.readdirSync(path.join(ROOT, 'dist/client/images/stories', archiveFolder))[0];
  const raw_ = (url, method, headers = {}, port = PORT) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, method, headers: { Origin: BASE, ...headers }, agent: false }, (res) => {
      const parts = [];
      res.on('data', (d) => parts.push(d));
      res.on('end', () => resolve({ status: res.statusCode, buf: Buffer.concat(parts), headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
  // Only a photo of a story on the site is sent at all, so the built one gets such a story.
  const built = oldStory(archiveFolder, []);
  const picturePattern = /JFIF|Exif|ICC_PROFILE|PNG\r\n|^RIFF|ftypavif/;
  const auth = { Authorization: `Bearer ${PUBLISH_TOKEN}` };
  const admin = cookie('admin');
  const routes = [
    ['/images/stories (the built file)', `/images/stories/${archiveFolder}/${archiveName}`, {}],
    ['/images//stories', `/images//stories/${archiveFolder}/${archiveName}`, {}],
    ['/images/%73tories', `/images/%73tories/${archiveFolder}/${archiveName}`, {}],
    ['/media story photo', `/media/${L.rels[0]}`, {}],
    ['/media cover', `/media/${coverRel}`, {}],
    ['/page-media', pageUrls[0], {}],
    ['author photo', `/authors/${slugA}/photo`, {}],
    ['dashboard author photo', `/admin/authors/${author.id}/photo`, admin],
    ['dashboard draft photo', `/api/admin/photos/${fp.id}`, admin],
    ['dashboard library photo', `/api/admin/media/${sha(oldFlyer)}`, admin],
    ['dashboard page photo', `/api/admin/pages/${pageId}/photos/${content.photos[0].sha}`, admin],
    ['Studio photo', `/api/studio-photo?src=${encodeURIComponent(`/media/${L.rels[0]}`)}`, auth],
    ['Studio flyer', `/api/studio-draft-flyer?draftId=${flyer}&photoId=${fp.id}&key=${fp.media_key}`, auth],
  ];
  for (const [what, url, headers] of routes) {
    const got_ = [];
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const res = await raw_(url, method, headers);
      if (res.status === 200 || res.status === 206 || picturePattern.test(res.buf.toString('latin1').slice(0, 4096)) || dirty(res.buf) || (res.status !== 204 && res.buf.length > 4000 && !/text\/html/.test(res.headers['content-type'] ?? ''))) got_.push(`${method} ${res.status} ${res.buf.length}`);
    }
    check(`${what}: POST, PUT, PATCH, DELETE and OPTIONS send no picture`, got_.length === 0, got_.join(', '));
  }
  const post405 = await raw_(`/images/stories/${archiveFolder}/${archiveName}`, 'POST');
  check('a built photo answers another method with 405', post405.status === 405 && post405.headers.allow === 'GET, HEAD', post405.status);

  // unpublished: every method, headers and all, as for a photo that never existed
  await unpublish(archiveFolder);
  const shape = async (url, method) => {
    const res = await raw_(url, method);
    const { date: _date, ...headers } = res.headers;
    return JSON.stringify([res.status, headers, res.buf.toString('latin1')]);
  };
  const hiddenUrl = `/images/stories/${archiveFolder}/${archiveName}`;
  for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    const [a, b] = [await shape(hiddenUrl, method), await shape(`/images/stories/${archiveFolder}-no/${archiveName}`, method)];
    const [status] = JSON.parse(a);
    check(`unpublished built photo, ${method}: the same answer as one that never existed`, a === b && status !== 200 && status !== 405 && !picturePattern.test(a), `${a.slice(0, 250)} | ${b.slice(0, 250)}`);
  }
  run("UPDATE stories SET status = 'live', rev = rev + 1 WHERE id = ?", built.id);

  // ================================================================ one picture, two hashes
  section('a picture stored before cleaning and its cleaned copy are one picture');
  const twinShot = await picture('jpg');
  const twin = oldStory('2026-10-07-synthetic-twin', [[twinShot, 'jpg']], { title: 'Synthetic twin story' });
  const oldSha = sha(twinShot), newSha = sha(cleanImage(twinShot).bytes);
  for (let i = 0; i < 100 && !q("SELECT 1 FROM app_state WHERE key = ?", `photo_twin:${oldSha}`).length; i++) await sleep(100);
  check('the background pass learnt which hashes go together', one('SELECT value v FROM app_state WHERE key = ?', `photo_twin:${oldSha}`)?.v === newSha);
  const cards = async (query = '', who = 'editor') => {
    const out = [];
    for (let page = 1; ; page++) {
      const res = await get(`/admin/media?${query}&page=${page}`, { who });
      out.push(...[...res.text.matchAll(/<li class="lib-card" data-sha="([0-9a-f]{64})"/g)].map((m) => m[1]));
      if (!res.text.includes('rel="next"')) return out;
    }
  };
  const mine = async (query, who) => (await cards(query, who)).filter((h) => h === oldSha || h === newSha);
  check('it is listed once, under its cleaned hash', (await mine()).join() === newSha, (await mine()).join());
  r = await post('/admin/media', form({ alt: 'A synthetic twin', credit: '', caption: '' }, [['photo', twinShot]]));
  check('uploading a picture a live story already shows says it is kept', r.loc.includes('library_kept') && r.loc.includes(newSha), r.loc);
  check('...and it is still listed once', (await mine()).join() === newSha, (await mine()).join());
  r = await post('/admin/media', form({ alt: 'x', credit: '', caption: '' }, [['photo', twinShot]]));
  check('...again: already there', r.loc.includes('library_already'), r.loc);
  const detail = async (h, who = 'editor') => get(`/admin/media/${h}`, { who });
  check('either hash opens the same picture', (await detail(oldSha)).status === 200 && (await detail(newSha)).status === 200);
  const version = async (h) => /name="version" value="(\d+)"/.exec((await detail(h)).text)?.[1];
  r = await post(`/admin/media/${oldSha}`, { action: 'hide', version: await version(oldSha) });
  check('Stop offering this photo, from the older hash', r.loc.includes('library_hidden'), `${r.status} ${r.loc}`);
  check('...hides every entry of the picture', (await mine()).length === 0 && (await mine('', 'writer')).length === 0 && (await detail(newSha, 'writer')).status === 404 && (await detail(oldSha, 'writer')).status === 404);
  check('...including their picture addresses', (await get(`/api/admin/media/${newSha}`, { who: 'writer' })).status === 404 && (await get(`/api/admin/media/${oldSha}`, { who: 'writer' })).status === 404);
  for (const h of [newSha, oldSha]) {
    const d = await newDraft('writer');
    const res = await act(d, 'photos', { version: ver(d), op: `library:${h}` }, 'writer');
    check(`a Contributor cannot copy it by the ${h === newSha ? 'cleaned' : 'older'} hash`, res.loc.includes('library_gone') && photos(d).length === 0, res.loc);
  }
  check('managers see it once among the hidden ones', (await mine('source=hidden', 'admin')).join() === newSha, (await mine('source=hidden', 'admin')).join());
  for (const [what, buf] of [['original', twinShot], ['cleaned copy', cleanImage(twinShot).bytes]]) {
    r = await post('/admin/media', form({ alt: 'x', credit: '', caption: '' }, [['photo', buf]]));
    check(`the ${what} cannot be added again`, /removed this photo/.test(r.text), `${r.status} ${r.loc}`);
  }
  r = await post(`/admin/media/${newSha}`, { action: 'offer', version: await version(newSha) });
  check('Offer again brings every entry back, once', r.loc.includes('library_offered') && (await mine('', 'writer')).join() === newSha && q('SELECT COUNT(*) n FROM library_photos WHERE hidden = 1 AND sha256 IN (?, ?)', oldSha, newSha)[0].n === 0, r.loc);
  // the same after its files are gone: hidden, the library file deleted, the story off the site
  r = await post(`/admin/media/${newSha}`, { action: 'hide', version: await version(newSha) });
  await unpublish('2026-10-07-synthetic-twin');
  run("DELETE FROM story_photos WHERE story_id = ?", twin.id);
  r = await post(`/admin/media/${newSha}`, { action: 'delete', version: await version(newSha) });
  check('the hidden library file can be deleted', r.loc.includes('library_deleted') && !fs.existsSync(path.join(DATA, 'uploads', 'library', `${newSha}.jpg`)), `${r.status} ${r.loc}`);
  for (const [what, buf] of [['original', twinShot], ['cleaned copy', cleanImage(twinShot).bytes]]) {
    r = await post('/admin/media', form({ alt: 'x', credit: '', caption: '' }, [['photo', buf]]));
    check(`after deleting, the ${what} still cannot be added`, /removed this photo/.test(r.text), `${r.status} ${r.loc}`);
  }

  check('no image information was printed in the server log', !logs.join('').match(/SYNTH|GPS|12\.3456/));

  // ================================================================ unpublished stories
  section('a photo of an unpublished story does not open');
  const d5 = await newDraft('editor', { title: 'Synthetic picnic' });
  await addUpload(d5, [await picture('jpg'), await picture('png')]);
  const s5 = await publish(d5);
  const urls = storyRows(s5).map((p) => `/media/${p.path}`);
  const live = await get(urls[0]);
  check('live: the photo opens', live.status === 200);
  const replacedUrl = urls[1];
  await post('/api/admin/stories/edit', { slug: s5 });
  await act(d5, 'photos', form({ version: ver(d5), op: `replace:${photos(d5)[1].id}` }, [[`replacement_${photos(d5)[1].id}`, await picture('png')]]));
  await publish(d5);
  const newUrls = storyRows(s5).map((p) => `/media/${p.path}`);
  check('a photo replaced on a story that is still live keeps working', newUrls[1] !== replacedUrl && (await get(replacedUrl)).status === 200);
  await unpublish(s5);
  const unknown = await get(`/media/stories/${s5}/${'0'.repeat(64)}.jpg`);
  const same = (a) => a.status === 404 && a.text === unknown.text && a.h('cache-control') === 'no-store' && a.h('etag') === null;
  for (const [what, url] of [['its photo', urls[0]], ['the replaced photo', replacedUrl], ['the new photo', newUrls[1]]]) check(`unpublished: ${what} answers like a file that never existed`, same(await get(url)) && (await get(url, { method: 'HEAD' })).status === 404);
  check('unpublished: an old ETag gets 404, not 304', (await get(urls[0], { headers: { 'If-None-Match': live.h('etag') } })).status === 404);
  for (const [what, url] of [['unknown story', `/media/stories/no-such-story/${'0'.repeat(64)}.jpg`], ['malformed', '/media/stories/%2e%2e/x.jpg'], ['too shallow', '/media/stories/x.jpg'], ['other folder', '/media/other/x/y.jpg'], ['cover path into a story', `/media/issues/../stories/${s5}/${path.basename(urls[0])}`], ['encoded', `/media/issues%2f..%2fstories%2f${s5}%2f${path.basename(urls[0])}`]]) {
    got = await get(url);
    check(`hidden, unknown and malformed look the same: ${what}`, got.status === 404 && got.buf.length < 200 && !dirty(got.buf), `${got.status} ${got.text.slice(0, 80)}`);
  }
  // the dashboard still shows it
  const own = photos(d5);
  const editorPage = await get(`/admin/drafts/${d5}`, { who: 'editor' });
  check('dashboard: the editor uses the signed-in addresses', editorPage.text.includes(`/api/admin/photos/${own[0].id}`) && !new RegExp(`<img[^>]+src="/media/stories/${s5}`).test(editorPage.text));
  got = await get(`/api/admin/photos/${own[0].id}`, { who: 'editor' });
  check('dashboard: an editor still sees the photo of an unpublished story', got.status === 200 && sha(got.buf) === path.basename(urls[0]).split('.')[0] && got.h('cache-control') === 'no-store', got.status);
  const hidden = await get(`/api/admin/photos/${own[0].id}`, { who: 'writer' });
  const missing = await get('/api/admin/photos/999999', { who: 'writer' });
  check('dashboard: a hidden draft’s photo answers like a missing one', hidden.status === 404 && hidden.status === missing.status && hidden.text === missing.text);
  check('dashboard: signed out is refused', (await get(`/api/admin/photos/${own[0].id}`)).status === 401);
  const preview = await post(`/api/admin/drafts/${d5}/preview`, { version: ver(d5), title: 'Synthetic picnic', dek: '', section: 'news', area: 'churches', author: 'Synthetic Author', date: '2026-10-01', body: 'A made-up paragraph.\n\n{{photo 1}}' }, 'editor', { Accept: 'application/json' });
  check('dashboard: the preview uses the signed-in address', preview.text.includes(`/api/admin/photos/${own[0].id}`) && !preview.text.includes(`/media/stories/${s5}`), preview.text.slice(0, 200));
  got = await studioGet(`/api/studio-photo?src=${encodeURIComponent(urls[0])}`);
  check('Studio (signed in) may still copy it', got.status === 200);
  await publish(d5);
  check('republished: the photo is back at the same address at once', (await get(urls[0])).status === 200);

  // another live story showing it
  const borrowed = oldStory('2026-10-04-synthetic-owner', [[await picture('jpg'), 'jpg']], { status: 'unpublished' });
  check('unpublished owner: closed', (await get(`/media/${borrowed.rels[0]}`)).status === 404);
  const borrower = oldStory('2026-10-04-synthetic-borrower', []);
  run("UPDATE stories SET body = ?, rev = rev + 1 WHERE id = ?", `![x](/media/${borrowed.rels[0]})`, borrower.id);
  await unpublish(s5); // any story write refreshes what live stories show
  check('a photo another live story shows stays open', (await get(`/media/${borrowed.rels[0]}`)).status === 200);
  const flaggedSlug = oldStory('2026-10-04-synthetic-flagged', [[await picture('jpg'), 'jpg']]);
  run('UPDATE stories SET draft = 1, rev = rev + 1 WHERE id = ?', flaggedSlug.id);
  check('a story flagged as a draft is closed too', (await get(`/media/${flaggedSlug.rels[0]}`)).status === 404);
  // page photos: only while the live page uses them, and gone within the same short delay
  const pageUrl = pageUrls[0];
  check('live page: its photo opens, kept for a minute at most', (await get(pageUrl)).h('cache-control') === 'public, max-age=60');
  await post(`/api/admin/pages/${pageId}/unpublish`, { version: pageRow().updated_at, confirm: 'yes' });
  got = await get(pageUrl);
  check('unpublished page: its photo answers 404, not cached', got.status === 404 && got.h('cache-control') === 'no-store', got.status);
  const inPage = oldStory('2026-10-04-synthetic-in-page', [[await picture('jpg'), 'jpg']], { status: 'unpublished' });
  await pageOp('', [], 'publish');
  run('UPDATE pages SET live_content = ? WHERE id = ?', JSON.stringify({ ...JSON.parse(pageRow().live_content), body: `![x](/media/${inPage.rels[0]})` }), pageId);
  await unpublish(s5);
  check('a story photo a live page shows stays open', (await get(`/media/${inPage.rels[0]}`)).status === 200);
  check('a newsletter cover keeps its own rule', (await get(`/media/${cover}`)).status === 200 && (await get(`/media/${cover}`)).h('cache-control') === 'public, max-age=31536000, immutable');
  await stop(server);

  section('the database cannot be read');
  const badData = path.join(scratch, 'bad');
  fs.mkdirSync(path.join(badData, 'media', 'stories', 'x'), { recursive: true });
  fs.writeFileSync(path.join(badData, 'imconnected.db'), 'this is not a database, on purpose'.repeat(100));
  fs.writeFileSync(path.join(badData, 'media', 'stories', 'x', 'y.jpg'), legacy[0]);
  server = await start(ROOT, badData, PORT + 1);
  BASE = `http://localhost:${PORT + 1}`;
  got = await get('/media/stories/x/y.jpg');
  check('503, never the photo, not cached', got.status === 503 && got.h('cache-control') === 'no-store' && !got.buf.includes('JFIF') && got.buf.length < 100, got.status);
  got = await get(`/page-media/1/${'0'.repeat(64)}.jpg`);
  check('page photos too', got.status === 503 && got.h('cache-control') === 'no-store', got.status);
  const badArchive = path.join(ROOT, 'dist/client/images/stories');
  const [badFolder] = fs.readdirSync(badArchive);
  got = await get(`/images/stories/${badFolder}/${fs.readdirSync(path.join(badArchive, badFolder))[0]}`);
  check('the older /images address too', got.status === 503 && got.buf.length < 100, got.status);
  await stop(server);

  // ================================================================ the build's archive: adoption and /images/stories
  section('the older photos built into the site, adoption and /images/stories');
  const archiveDir = path.join(ROOT, 'dist/client/images/stories');
  const [folder] = fs.readdirSync(archiveDir);
  const file = fs.readdirSync(path.join(archiveDir, folder))[0];
  const app = path.join(scratch, 'app');
  fs.cpSync(path.join(ROOT, 'dist'), path.join(app, 'dist'), { recursive: true });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(app, 'node_modules'));
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(app, 'package.json'));
  const planted = await picture('jpg', { orientation: 6 });
  fs.writeFileSync(path.join(app, 'dist/client/images/stories', folder, file), planted);
  DATA = newData('adopt', { adopted: false });
  person('editor', 'editor', 'full');
  BASE = `http://localhost:${PORT + 2}`;
  server = await start(app, DATA, PORT + 2);
  await get('/');
  for (let i = 0; i < 100 && !q("SELECT 1 FROM app_state WHERE key='git_adopted_at'").length; i++) await sleep(100);
  const adopted = q('SELECT sp.*, s.slug FROM story_photos sp JOIN stories s ON s.id=sp.story_id WHERE sp.path IS NOT NULL');
  check('adoption copied the built photos', adopted.length >= 5, adopted.length);
  check('adoption stored every one clean under the hash of what is stored', adopted.every((p) => sha(mediaFile(p.path)) === p.sha256) && !allFiles(path.join(DATA, 'media')).some((f) => dirty(fs.readFileSync(f))));
  const archiveUrl = `/images/stories/${folder}/${file}`;
  got = await get(archiveUrl);
  check('/images/stories: the built file is sent clean, same picture, right length', got.status === 200 && (await cleanSame(got.buf, planted)) && got.h('content-length') === String(got.buf.length), got.status);
  const etag = got.h('etag'), whole = got.buf;
  check('...cached for minutes with revalidation', got.h('cache-control') === 'public, max-age=300, must-revalidate' && (await get(archiveUrl, { headers: { 'If-None-Match': etag } })).status === 304);
  got = await get(archiveUrl, { method: 'HEAD' });
  check('...HEAD', got.status === 200 && got.h('content-length') === String(whole.length) && !got.buf.length);
  got = await get(archiveUrl, { headers: { Range: 'bytes=10-99' } });
  check('...a byte range is a range of the clean file', got.status === 206 && got.buf.equals(whole.subarray(10, 100)) && got.h('content-range') === `bytes 10-99/${whole.length}` && got.h('content-length') === '90', `${got.status} ${got.h('content-range')}`);
  got = await get(archiveUrl, { headers: { Range: 'bytes=-20' } });
  check('...a suffix range', got.status === 206 && got.buf.equals(whole.subarray(whole.length - 20)));
  check('...an impossible range is 416', (await get(archiveUrl, { headers: { Range: `bytes=${whole.length}-` } })).status === 416);
  const spellings = [`/images//stories/${folder}/${file}`, `/images/%73tories/${folder}/${file}`, `/images/stories%2F${folder}%2F${file}`, `/x/..%2Fimages/stories/${folder}/${file}`, `/images/stories/${folder}/${file}?v=1`];
  for (const s of spellings) { got = await get(s); check(`no other spelling reaches the uncleaned file: ${s.slice(0, 40)}`, !dirty(got.buf), got.status); }
  const archiveStory = adopted.find((p) => q('SELECT image, photos FROM stories WHERE slug=?', p.slug).some((s) => (s.image + s.photos).includes(`/images/stories/${folder}/`)))?.slug;
  got = await studioGet(`/api/studio-photo?src=${encodeURIComponent(archiveUrl)}`);
  check('/api/studio-photo for a built photo: clean', got.status === 200 && (await cleanSame(got.buf, planted)));
  await unpublish(archiveStory);
  got = await get(archiveUrl);
  check('unpublished: the built file answers 404 and is not cached', got.status === 404 && got.h('cache-control') === 'no-store', `${got.status} ${archiveStory}`);
  for (const s of spellings) { got = await get(s); check(`...whatever the spelling: ${s.slice(0, 40)}`, got.status !== 200 || !got.h('content-type')?.startsWith('image/'), got.status); }
  const dbOnly = adopted.find((p) => p.slug === archiveStory);
  run("INSERT INTO stories (slug,title,section,area,author,date,image,body,status,source,published_at,updated_at) VALUES ('2026-10-05-db-only','Database only','news','churches','Synthetic Author','2026-10-05','/images/stories/2026-10-05-db-only/a.jpg','x','live','editor',1,1)");
  run("INSERT INTO story_photos (story_id,position,kind,path,alt,sha256,bytes) SELECT id,0,'lead',?,'x',?,? FROM stories WHERE slug='2026-10-05-db-only'", dbOnly.path, dbOnly.sha256, dbOnly.bytes);
  got = await get('/images/stories/2026-10-05-db-only/a.jpg');
  check('the old address of a database photo still redirects while live', got.status === 301 && got.h('location') === `/media/${dbOnly.path}`);
  run("UPDATE stories SET status='unpublished', rev=rev+1 WHERE slug='2026-10-05-db-only'");
  got = await get('/images/stories/2026-10-05-db-only/a.jpg');
  check('...and answers 404 once unpublished', got.status === 404, got.status);
  await stop(server);

  section('the import script');
  const impData = newData('import');
  const impDir = path.join(scratch, 'imp', 'stories'), impPublic = path.join(scratch, 'imp', 'public');
  fs.mkdirSync(impDir, { recursive: true });
  fs.mkdirSync(path.join(impPublic, 'images/stories/2026-10-06-imported'), { recursive: true });
  const imported = await Promise.all(EXTS.map((e) => picture(e, { orientation: 6 })));
  imported.forEach((b, i) => fs.writeFileSync(path.join(impPublic, `images/stories/2026-10-06-imported/p${i}.${EXTS[i]}`), b));
  fs.writeFileSync(path.join(impDir, '2026-10-06-imported.md'), `---\ntitle: Imported\nsection: news\narea: churches\nauthor: Synthetic Author\ndate: 2026-10-06\nimage: /images/stories/2026-10-06-imported/p0.jpg\nimageAlt: x\nphotos:\n${[1, 2, 3].map((i) => `  - /images/stories/2026-10-06-imported/p${i}.${EXTS[i]}`).join('\n')}\n---\nA made-up story.\n`);
  const imp = spawnSync(process.execPath, ['scripts/import-git-stories.mjs', '--dir', impDir, '--public', impPublic, '--apply'], { env: { ...process.env, DATA_DIR: impData }, encoding: 'utf8' });
  DATA = impData;
  const impRows = storyRows('2026-10-06-imported');
  check('the import ran', impRows.length === 4, imp.stdout + imp.stderr);
  for (let i = 0; i < impRows.length; i++) check(`import ${EXTS[i]}: stored clean, same picture`, sha(mediaFile(impRows[i].path)) === impRows[i].sha256 && (await cleanSame(mediaFile(impRows[i].path), imported[i])));

  section('the list of photos that are not sent');
  const listData = path.join(scratch, 'list');
  fs.mkdirSync(path.join(listData, 'media', 'stories', 'x'), { recursive: true });
  fs.writeFileSync(path.join(listData, 'media', 'stories', 'x', 'broken.jpg'), BROKEN);
  fs.writeFileSync(path.join(listData, 'media', 'stories', 'x', 'fine.jpg'), await picture('jpg'));
  fs.writeFileSync(path.join(listData, 'media', 'stories', 'x', 'damaged-nothing-hidden.png'), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(60, 9)]));
  const snapshot = () => allFiles(listData).map((f) => `${f}:${sha(fs.readFileSync(f))}`).join();
  const before_ = snapshot();
  const listed = spawnSync(process.execPath, ['scripts/list-withheld-photos.mjs'], { env: { ...process.env, DATA_DIR: listData }, encoding: 'utf8' });
  check('it lists exactly the withheld file, with the reason only, and changes nothing', listed.status === 1 && listed.stdout.trim() === 'media/stories/x/broken.jpg\tdamaged, and may hold hidden information' && !/SYNTH/.test(listed.stdout + listed.stderr) && snapshot() === before_, `${listed.status} ${listed.stdout} ${listed.stderr}`);

  section('the security check comes before the costly cleaning');
  const siteverify = http.createServer((req, res) => { req.resume(); res.setHeader('Content-Type', 'application/json'); res.end('{"success":false}'); });
  await new Promise((resolve) => siteverify.listen(PORT + 5, '127.0.0.1', resolve));
  const gateData = newData('gate');
  const gate = await start(ROOT, gateData, PORT + 4, { TURNSTILE_SECRET_KEY: 'made-up-secret', TURNSTILE_VERIFY_URL: `http://127.0.0.1:${PORT + 5}/` });
  const gateBase = `http://localhost:${PORT + 4}`;
  const gated = await fetch(gateBase + '/api/submit', { method: 'POST', headers: { Origin: gateBase, Accept: 'application/json' }, body: form({ name: 'Synthetic Sender', email: 'sender@e2e-mail.com', church: 'Example Church', section: 'news', area: 'churches', title: 'A made-up submission', body: 'A made-up submission about a made-up gathering. '.repeat(8), consent: 'yes', website: '', t: Date.now() - 10000, 'cf-turnstile-response': 'made-up' }, [['photos', BROKEN]]) });
  const gatedText = await gated.text();
  check('a submission that fails the security check is answered before its photos are cleaned', gated.status === 400 && /security check/.test(gatedText) && !/hidden information/.test(gatedText), `${gated.status} ${gatedText}`);
  await stop(gate);
  siteverify.close();

  // ================================================================ older pictures: speed, late arrivals, the first run
  const twinOf = (h) => q('SELECT value v FROM app_state WHERE key = ?', `photo_twin:${h}`)[0]?.v;
  const listedShas = async (query = '') => [...(await get(`/admin/media?${query}`, { who: 'admin' })).text.matchAll(/<li class="lib-card" data-sha="([0-9a-f]{64})"/g)].map((m) => m[1]);
  const until = async (ready) => { for (let i = 0; i < 150 && !ready(); i++) await sleep(100); return ready(); };
  /** A picture an older release was told to stop offering, and whose library file it then deleted: only the row is left. */
  const goneHidden = (buf) => run('INSERT INTO library_photos (sha256, hidden, created_at, updated_at) VALUES (?, 1, 1, 1)', sha(buf));
  const cleanHash = (buf) => sha(cleanImage(buf).bytes);

  section('a library with thousands of older pictures stays quick');
  DATA = newData('big');
  person('admin', 'admin', 'full');
  BASE = `http://localhost:${PORT + 6}`;
  withDb((d) => {
    d.exec('BEGIN');
    const story = d.prepare("INSERT INTO stories (slug,title,section,area,author,date,body,status,source,published_at,updated_at) VALUES (?,?,'news','churches','Synthetic Author','2026-10-01','x','live','editor',?,1)");
    const photo = d.prepare("INSERT INTO story_photos (story_id,position,kind,path,alt,sha256,bytes) VALUES (?,0,'lead',?,?,?,1)");
    const pair = d.prepare("INSERT INTO app_state (key,value,updated_at) VALUES (?,?,1)");
    const lib = d.prepare("INSERT INTO library_photos (sha256,uploaded,ext,bytes,alt,curated,hidden,created_at,updated_at) VALUES (?,?,'jpg',1,?,1,?,1,1)");
    for (let i = 0; i < 5000; i++) {
      const old_ = sha(`old ${i}`), neat = sha(`clean ${i}`);
      const id = Number(story.run(`synthetic-${i}`, `Synthetic story ${i}`, i + 1).lastInsertRowid);
      photo.run(id, `stories/synthetic-${i}/${old_}.jpg`, i % 2 ? '' : `Synthetic lantern ${i}`, old_);
      pair.run(`photo_twin:${old_}`, neat);
      lib.run(old_, 1, i % 3 ? '' : `Saved words ${i}`, i % 50 === 0 ? 1 : 0);
    }
    d.exec('COMMIT');
  });
  let other = await start(ROOT, DATA, PORT + 6, { PHOTO_TWINS_DELAY_MS: '3600000' });
  for (const [what, query] of [['the list', ''], ['a search', 'q=lantern'], ['photos missing a description', 'details=missing'], ['the hidden ones', 'source=hidden'], ['only uploads', 'source=uploads&sort=used']]) {
    await get(`/admin/media?${query}`, { who: 'admin' });
    const t = performance.now();
    const res = await get(`/admin/media?${query}`, { who: 'admin' });
    const ms = performance.now() - t;
    console.log(`      5,000 pairs, ${what}: ${ms.toFixed(0)} ms`);
    check(`5,000 older pictures: ${what} answers in under a second`, res.status === 200 && /data-sha=/.test(res.text) && ms < 1000, `${res.status} ${ms.toFixed(0)} ms`);
  }
  await stop(other);

  section('a picture whose file was deleted while hidden is not offered again');
  DATA = newData('late');
  person('admin', 'admin', 'full');
  person('editor', 'editor', 'full');
  BASE = `http://localhost:${PORT + 7}`;
  other = await start(ROOT, DATA, PORT + 7, { PHOTO_TWINS_DELAY_MS: '3600000' });
  const notOffered = async (buf) => twinOf(sha(buf)) === cleanHash(buf) && !(await listedShas()).includes(cleanHash(buf));
  // a draft that already held the original, published after the update
  const heldShot = await picture('jpg');
  const hd = await newDraft('editor', { title: 'Synthetic held draft' });
  await addUpload(hd, [await picture('jpg', { hide: false })]);
  fs.writeFileSync(path.join(DATA, 'uploads', photos(hd)[0].path), heldShot);
  goneHidden(heldShot);
  await publish(hd);
  check('publishing a draft that still holds the original', await notOffered(heldShot), twinOf(sha(heldShot)));
  // the original arriving again, by every way that can put it on a story
  const arrivals = {
    'the public form': async (buf) => { await fetch(BASE + '/api/submit', { method: 'POST', headers: { Origin: BASE, Accept: 'application/json' }, body: form({ name: 'Synthetic Sender', email: 'sender@e2e-mail.com', church: 'Example Church', section: 'news', area: 'churches', title: 'A made-up late one', body: 'A made-up submission about a made-up gathering. '.repeat(8), consent: 'yes', website: '', t: Date.now() - 10000 }, [['photos', buf]]) }); },
    'an editor upload': async (buf) => { await addUpload(await newDraft(), [buf]); },
    'an editor replace': async (buf) => { const d = await newDraft(); await addUpload(d, [await picture('jpg', { hide: false })]); await act(d, 'photos', form({ version: ver(d), op: `replace:${photos(d)[0].id}` }, [[`replacement_${photos(d)[0].id}`, buf]])); },
    'the AI agent': async (buf) => { await bearer(AGENT_TOKEN, '/api/agent/stories', { title: 'Synthetic late agent story', body: 'A made-up story that the made-up agent sends for review today.', section: 'news', area: 'churches', sourceUrl: 'https://example.invalid/late', photos: [{ data: dataUrl(buf, 'jpg') }] }); },
    Studio: async (buf) => { await bearer(PUBLISH_TOKEN, '/api/publish', { newsletter: { name: 'Synthetic', issueDate: '2026-10-08' }, stories: [{ ref: 'late', title: 'Synthetic late Studio story', section: 'news', area: 'churches', author: 'Synthetic Author', body: 'A made-up Studio story.', photos: [{ url: dataUrl(buf, 'jpg') }] }] }); },
    'the library itself': async (buf) => { await post('/admin/media', form({ alt: 'x', credit: '', caption: '' }, [['photo', buf]])); },
  };
  for (const [what, arrive] of Object.entries(arrivals)) {
    const buf = await picture('jpg');
    goneHidden(buf);
    await arrive(buf);
    check(`the original sent again through ${what}`, await notOffered(buf), twinOf(sha(buf)));
  }
  // the import script
  const late = await picture('jpg');
  goneHidden(late);
  const lateDir = path.join(scratch, 'late', 'stories'), latePublic = path.join(scratch, 'late', 'public');
  fs.mkdirSync(lateDir, { recursive: true });
  fs.mkdirSync(path.join(latePublic, 'images/stories/2026-10-08-late'), { recursive: true });
  fs.writeFileSync(path.join(latePublic, 'images/stories/2026-10-08-late/p.jpg'), late);
  fs.writeFileSync(path.join(lateDir, '2026-10-08-late.md'), '---\ntitle: Late\nsection: news\narea: churches\nauthor: Synthetic Author\ndate: 2026-10-08\nimage: /images/stories/2026-10-08-late/p.jpg\nimageAlt: x\n---\nA made-up story.\n');
  spawnSync(process.execPath, ['scripts/import-git-stories.mjs', '--dir', lateDir, '--public', latePublic, '--apply'], { env: { ...process.env, DATA_DIR: DATA }, encoding: 'utf8' });
  check('the original brought in by the import script', await notOffered(late), twinOf(sha(late)));
  await stop(other);

  section('Stop offering before the older pictures have been matched');
  DATA = newData('first');
  person('admin', 'admin', 'full');
  person('writer', 'editor', 'contributor');
  BASE = `http://localhost:${PORT + 8}`;
  const early = await picture('jpg');
  oldStory('2026-10-09-synthetic-early', [[early, 'jpg']]);
  oldStory('2026-10-09-synthetic-early-clean', [[Buffer.from(cleanImage(early).bytes), 'jpg']]);
  other = await start(ROOT, DATA, PORT + 8, { PHOTO_TWINS_DELAY_MS: '3600000' });
  const ver_ = async (h) => /name="version" value="(\d+)"/.exec((await get(`/admin/media/${h}`, { who: 'admin' })).text)?.[1];
  let res = await post(`/admin/media/${cleanHash(early)}`, { action: 'hide', version: await ver_(cleanHash(early)) }, 'admin');
  check('the action waits for the matching, so both forms are hidden at once', res.loc.includes('library_hidden') && (await get(`/admin/media/${sha(early)}`, { who: 'writer' })).status === 404 && (await get(`/admin/media/${cleanHash(early)}`, { who: 'writer' })).status === 404, `${res.status} ${res.loc}`);
  await stop(other);
  const slow = await Promise.all(Array.from({ length: 150 }, () => picture('jpg')));
  slow.forEach((b, i) => oldStory(`2026-10-09-synthetic-slow-${i}`, [[b, 'jpg']]));
  other = await start(ROOT, DATA, PORT + 8, { PHOTO_TWINS_DELAY_MS: '3600000', PHOTO_TWINS_WAIT_MS: '0' });
  const target = cleanHash(early);
  res = await post(`/admin/media/${target}`, { action: 'offer', version: await ver_(target) }, 'admin');
  check('...and if it takes too long, it says so and changes nothing', /Older photos are still being matched/.test(res.text) && q('SELECT COUNT(*) n FROM library_photos WHERE hidden = 1')[0].n >= 1, `${res.status} ${res.loc}`);
  await until(() => slow.every((b) => twinOf(sha(b))));
  res = await post(`/admin/media/${target}`, { action: 'offer', version: await ver_(target) }, 'admin');
  check('...and works once the matching is done', res.loc.includes('library_offered') && q('SELECT COUNT(*) n FROM library_photos WHERE hidden = 1')[0].n === 0, `${res.status} ${res.loc}`);
  await stop(other);

  section('a file that is missing for a moment is matched later');
  DATA = newData('missing');
  BASE = `http://localhost:${PORT + 9}`;
  const away = await picture('jpg'), here = await picture('jpg');
  const awayStory = oldStory('2026-10-10-synthetic-away', [[away, 'jpg']]);
  oldStory('2026-10-10-synthetic-here', [[here, 'jpg']]);
  oldStory('2026-10-10-synthetic-unclean', [[BROKEN, 'jpg']]);
  fs.renameSync(path.join(DATA, 'media', awayStory.rels[0]), path.join(DATA, 'away'));
  other = await start(ROOT, DATA, PORT + 9, { PHOTO_TWINS_DELAY_MS: '100', PHOTO_TWINS_EVERY_MS: '200' });
  await until(() => twinOf(sha(here)) !== undefined && twinOf(sha(BROKEN)) !== undefined);
  await sleep(600);
  check('the others are matched, a file that cannot be cleaned is noted as such, the missing one is not written off', twinOf(sha(here)) === cleanHash(here) && twinOf(sha(BROKEN)) === '' && twinOf(sha(away)) === undefined, `${twinOf(sha(here))} ${twinOf(sha(BROKEN))} ${twinOf(sha(away))}`);
  fs.renameSync(path.join(DATA, 'away'), path.join(DATA, 'media', awayStory.rels[0]));
  check('...and it is matched when it is back', await until(() => twinOf(sha(away)) === cleanHash(away)), String(twinOf(sha(away))));
  await stop(other);

  // ================================================================ browser
  const pw = process.env.PLAYWRIGHT_ROOT ? createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'package.json'))('playwright') : null;
  if (pw) {
    section('a browser decodes the same pixels before and after');
    browser = await pw.chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
    const page = await browser.newPage();
    for (const [label, s] of [...Object.entries(samples), ...damagedSamples.map((d, i) => [`damaged JPEG ${i + 1}`, d])]) {
      const result = await page.evaluate(async ([a, b]) => {
        const decode = async (url) => {
          let bitmap;
          try { bitmap = await createImageBitmap(await (await fetch(url)).blob()); } catch { return { size: 'undecodable', data: new Uint8Array(0) }; }
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height), ctx = canvas.getContext('2d');
          ctx.drawImage(bitmap, 0, 0);
          return { size: `${bitmap.width}x${bitmap.height}`, data: ctx.getImageData(0, 0, bitmap.width, bitmap.height).data };
        };
        const [x, y] = [await decode(a), await decode(b)];
        return { a: x.size, b: y.size, same: x.size === y.size && x.data.every((v, i) => v === y.data[i]) };
      }, [dataUrl(s.sent, s.ext), dataUrl(s.out, s.ext)]);
      check(`browser, ${label}: same size and pixels`, result.same, JSON.stringify(result));
    }
  } else console.log('\n(no PLAYWRIGHT_ROOT: browser checks skipped)');

  // ================================================================ rollback
  if (process.env.OLD_ROOT) {
    section('back to the previous release and forward again');
    DATA = newData('rollback');
    person('editor', 'editor', 'full');
    BASE = `http://localhost:${PORT + 3}`;
    server = await start(ROOT, DATA, PORT + 3);
    const a = await newDraft('editor', { title: 'Synthetic before rollback' });
    const first = await picture('jpg', { orientation: 6 });
    await addUpload(a, [first]);
    const slug = await publish(a);
    const url = `/media/${storyRows(slug)[0].path}`;
    await stop(server);
    server = await start(path.resolve(process.env.OLD_ROOT), DATA, PORT + 3);
    got = await get(url);
    check('the previous release serves a photo stored by this one', got.status === 200 && (await cleanSame(got.buf, first)));
    check('...and its pages show the story', (await get(`/stories/${slug}/`)).text.includes(url));
    const b = await newDraft('editor', { title: 'Synthetic during rollback' });
    const second = await picture('jpg');
    await addUpload(b, [second]);
    const slug2 = await publish(b);
    const url2 = `/media/${storyRows(slug2)[0].path}`;
    check('(it stores the photo as sent)', mediaFile(storyRows(slug2)[0].path).equals(second));
    await stop(server);
    server = await start(ROOT, DATA, PORT + 3);
    got = await get(url2);
    check('forward again: what the old release stored is cleaned as sent', got.status === 200 && (await cleanSame(got.buf, second)));
    check('...and unpublishing closes it', await (async () => { await unpublish(slug2); return (await get(url2)).status === 404 && (await get(url)).status === 200; })());
    await stop(server);
  } else console.log('\n(no OLD_ROOT: rollback checks skipped)');

  section('one door');
  const sniffers = allFiles(path.join(ROOT, 'src')).concat(path.join(ROOT, 'scripts/import-git-stories.mjs')).filter((f) => /\.(ts|mjs|astro)$/.test(f) && /sniffImage\(/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(ROOT, f)).sort();
  check('only the known places look at a picture’s signature (a new way in must go through cleanImage)', sniffers.join() === ['scripts/import-git-stories.mjs', 'src/lib/image-formats.mjs', 'src/lib/media-library.ts', 'src/lib/photo-clean.mjs', 'src/lib/studio-image-response.ts', 'src/pages/api/submit.ts', 'src/lib/family-submit.ts', 'src/lib/family-upload.ts'].sort().join() && ['src/lib/family-submit.ts', 'src/lib/family-upload.ts'].every((f) => /intakeImage\(/.test(fs.readFileSync(path.join(ROOT, f), 'utf8'))) && /intakeImage\(/.test(fs.readFileSync(path.join(ROOT, 'src/pages/api/submit.ts'), 'utf8')), sniffers.join());
} catch (err) {
  fails++;
  console.error('FAIL  the test stopped:', err);
} finally {
  await browser?.close();
  for (const s of servers) s.kill();
  if (fails) console.log(logs.join('').split('\n').filter((l) => /error/i.test(l)).slice(-15).join('\n'));
  fs.rmSync(scratch, { recursive: true, force: true });
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
}
