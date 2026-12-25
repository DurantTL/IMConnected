#!/usr/bin/env node
// Issue #183: the photo library. Starts its own copy of the BUILT server against a throwaway DATA_DIR with synthetic people,
// stories and generated pictures (no photographs, made-up secrets, no email, no network).
//   npm run build
//   PORT=5710 node scripts/test-media-library.mjs
// Optional: PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1, AXE_JS (browser checks, skipped without Playwright),
// SHOTS=<folder> (screenshots), OLD_DIST=<folder holding a build of origin/main> (rollback and forward again).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { createMediaArchive, snapshotDatabase } from '../src/lib/db/backup-core.mjs';
import { libraryQuery, parseLibraryFilter, ORDER, itemsSql } from '../src/lib/media-library-query.ts';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 5710);
const BASE = `http://localhost:${PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-media-'));
const DATA = path.join(scratch, 'data');
const SHOTS = process.env.SHOTS ? path.resolve(process.env.SHOTS) : '';
const AGENT_TOKEN = 'made-up-agent-token-' + 'm'.repeat(32);
let fails = 0, passes = 0, server, browser;
const check = (name, ok, extra = '') => { if (ok) passes++; else fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + String(extra).slice(0, 600)}`); };
const section = (t) => console.log(`\n== ${t}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => createHash('sha256').update(b).digest('hex');

// ---- generated pictures ----
const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return (~c) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
/** A small banded picture; every seed gives different bytes. */
function png(seed, w = 160, h = 110) {
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.writeUInt8(8, 8); head.writeUInt8(2, 9);
  const hue = [(seed * 67) % 200 + 30, (seed * 131) % 180 + 40, (seed * 29) % 160 + 60];
  const rows = [];
  for (let y = 0; y < h; y++) rows.push(Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, (_, x) => (((x + y + seed * 7) >> 4) % 2 ? hue : hue.map((v) => 255 - v))).flat())]));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

// ---- database ----
{
  const d = openDatabase(DATA);
  runMigrations(d, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  d.prepare("INSERT INTO app_state(key,value,updated_at) VALUES('git_adopted_at','synthetic',?)").run(Date.now());
  d.close();
}
const withDb = (fn) => { const d = openDatabase(DATA); try { d.exec('PRAGMA busy_timeout = 5000'); return fn(d); } finally { d.close(); } };
const q = (sql, ...a) => withDb((d) => d.prepare(sql).all(...a));
const one = (sql, ...a) => q(sql, ...a)[0];
const run = (sql, ...a) => withDb((d) => d.prepare(sql).run(...a));

const PEOPLE = {};
function person(key, role, access, sections = []) {
  const now = Date.now();
  const id = Number(run("INSERT INTO users (email, name, role, access, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?)", `${key}@synthetic.invalid`, `Synthetic ${key}`, role, access, now, now).lastInsertRowid);
  for (const s of sections) run('INSERT INTO user_sections (user_id, section) VALUES (?, ?)', id, s);
  const token = randomBytes(32).toString('base64url');
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed) VALUES (?, ?, ?, ?, ?, 1)', sha(token), id, now, now, now + 3 * 3600_000);
  PEOPLE[key] = { id, token };
}
person('admin', 'admin', 'full');
person('editor', 'editor', 'full');
person('sectioned', 'editor', 'section', ['youth']);
person('writer', 'editor', 'contributor');
person('other', 'editor', 'contributor');

// ---- server ----
const logs = [];
/** Tests only: while one of these files exists the server waits at that step (STORY_SYNC_TEST=1 turns the hook on). */
const HOLD_DELETE = path.join(scratch, 'hold-delete'), HOLD_COPY = path.join(scratch, 'hold-copy');
function start(cwd = ROOT, port = PORT) {
  const child = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd,
    env: { ...process.env, NODE_OPTIONS: '--require ' + path.join(ROOT, 'scripts/test-dns-preload.cjs'), HOST: '127.0.0.1', PORT: String(port), DATA_DIR: DATA, SITE_URL: BASE, AUTH_SECRET: 'synthetic-media-secret-' + 's'.repeat(40), TRUST_PROXY: 'true', AGENT_API_TOKEN: AGENT_TOKEN,
      STORY_SYNC_TEST: '1', MEDIA_TEST_DELETE_HOLD: HOLD_DELETE, MEDIA_TEST_COPY_HOLD: HOLD_COPY,
      PUBLISH_TOKEN: '', RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', TURNSTILE_SECRET_KEY: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  return child;
}
function boot(cwd = ROOT) { server = start(cwd); }
async function up(port = PORT) { for (let i = 0; i < 150; i++) { try { if ((await fetch(`http://localhost:${port}/admin/login`)).status === 200) return true; } catch { /* starting */ } await sleep(100); } return false; }
async function down() { const gone = new Promise((r) => server.once('exit', r)); server.kill(); await gone; }

const cookie = (who) => (who ? { Cookie: `__Host-imc_session=${PEOPLE[who].token}` } : {});
async function get(url, who = 'editor') {
  const r = await fetch(BASE + url, { redirect: 'manual', headers: cookie(who) });
  const buf = Buffer.from(await r.arrayBuffer());
  return { status: r.status, text: buf.toString('utf8'), buf, headers: r.headers, loc: r.headers.get('location') ?? '' };
}
/** A plain form post, as a browser without JavaScript sends it. */
async function post(url, fields, who = 'editor', headers = {}) {
  const body = fields instanceof FormData ? fields : new URLSearchParams(fields);
  const r = await fetch(BASE + url, { method: 'POST', redirect: 'manual', headers: { Origin: BASE, Accept: 'text/html', ...cookie(who), ...headers }, body });
  return { status: r.status, text: await r.text(), loc: r.headers.get('location') ?? '' };
}
const form = (fields, files = []) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.append(k, String(v)); for (const [name, bytes, filename] of files) f.append(name, new Blob([bytes]), filename ?? 'picture.png'); return f; };
const upload = (who, bytes, fields = {}, filename) => post('/admin/media', form({ alt: 'A synthetic picture', credit: '', caption: '', ...fields }, bytes === null ? [] : [['photo', bytes, filename]]), who);

const draftRow = (id) => one('SELECT * FROM drafts WHERE id = ?', id);
const ver = (id) => String(draftRow(id).updated_at);
const photos = (id) => q('SELECT * FROM draft_photos WHERE draft_id = ? ORDER BY position', id);
const act = (id, action, fields, who = 'editor') => post(`/api/admin/drafts/${id}/${action}`, fields, who);
const addFromLibrary = (id, hash, who = 'editor', version = ver(id)) => act(id, 'photos', { version, op: `library:${hash}` }, who);

async function newDraft(who = 'editor', fields = {}) {
  const r = await post('/api/admin/drafts/new', { kind: 'story' }, who);
  const id = Number(/\/admin\/drafts\/(\d+)/.exec(r.loc)?.[1]);
  const d = draftRow(id);
  await act(id, 'save', { version: ver(id), title: `Synthetic draft ${id}`, dek: '', section: d.section, area: d.area, author: 'Synthetic Author', date: '2026-10-01', body: 'A made-up paragraph about a made-up gathering.', ...fields }, who);
  return id;
}
async function addUpload(id, pictures, who = 'editor') {
  return act(id, 'photos', form({ version: ver(id), op: 'upload' }, pictures.map((p) => ['photos', p])), who);
}
/** A story published through the dashboard, with these pictures and words. */
async function publishStory(title, pictures, { alts = [], captions = [], credit = '', fields = {} } = {}) {
  const id = await newDraft('editor', { title, ...fields });
  await addUpload(id, pictures);
  const list = photos(id);
  const d = draftRow(id);
  const save = { version: ver(id), title, dek: '', section: d.section, area: d.area, author: d.author, date: d.date, body: d.body, photoCredit: credit };
  list.forEach((p, i) => { save[`photo_${p.id}_alt`] = alts[i] ?? ''; save[`photo_${p.id}_caption`] = captions[i] ?? ''; });
  await act(id, 'save', save);
  const r = await act(id, 'publish', { version: ver(id) });
  if (!r.loc.includes('n=published')) throw new Error(`publish failed: ${r.status} ${r.loc}`);
  return { id, slug: draftRow(id).slug };
}
const unpublish = (slug) => post('/api/admin/stories/unpublish', { slug }, 'editor');

/** The page without its quoted attribute values, where "<" is harmless: what is left is markup and text. */
const outsideAttributes = (html) => html.replace(/="[^"]*"/g, '=""');
const cards = (html) => [...html.matchAll(/<li class="lib-card" data-sha="([0-9a-f]{64})"/g)].map((m) => m[1]);
/** Every picture on every page of the library. */
async function allCards(query = '', who = 'editor') {
  const out = [];
  for (let page = 1; ; page++) {
    const r = await get(`/admin/media?${query}&page=${page}`, who);
    out.push(...cards(r.text));
    if (!r.text.includes('rel="next"')) return out;
  }
}
const total = async (query = '', who = 'editor') => Number(/<p class="adm-summary"><span><strong>(\d+)<\/strong>/.exec((await get(`/admin/media?${query}`, who)).text)?.[1] ?? 0);
const uploadsDir = path.join(DATA, 'uploads');
const libFile = (hash, ext = 'png') => path.join(uploadsDir, 'library', `${hash}.${ext}`);
const filesUnder = (root) => { const out = []; const walk = (d) => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(path.join(d, e.name)) : out.push(path.relative(root, path.join(d, e.name))); }; walk(root); return out.sort(); };
/** Everything a refused request must leave alone. */
const snapshot = () => JSON.stringify([q('SELECT * FROM library_photos ORDER BY sha256'), q('SELECT * FROM drafts ORDER BY id'), q('SELECT * FROM draft_photos ORDER BY id'), q('SELECT * FROM stories ORDER BY id'), filesUnder(uploadsDir), filesUnder(path.join(DATA, 'media'))]);
const libRow = (hash) => one('SELECT * FROM library_photos WHERE sha256 = ?', hash);
const audits = (action) => q('SELECT * FROM audit_log WHERE action = ? ORDER BY id', action);

const P = { live: png(1), live2: png(2), gallery: png(3), shared: png(4), draft: png(5), submitted: png(6), gone: png(7), cover: png(8), flagged: png(9), up: png(10), up2: png(11), kept: png(12) };
const H = Object.fromEntries(Object.entries(P).map(([k, v]) => [k, sha(v)]));

try {
  boot();
  check('the built server starts', await up());

  // ================================================================ criterion 1 and 2
  section('what is listed (and what never is)');
  check('an empty library says so and opens the upload form', await (async () => { const r = await get('/admin/media'); return r.status === 200 && r.text.includes('No photos here yet') && /<details class="lib-panel" id="upload" open/.test(r.text) && cards(r.text).length === 0; })());
  const one1 = await publishStory('Lantern Walk at Example Church', [P.live, P.shared], { alts: ['Lanterns along a path', 'A shared quilt'], captions: ['Lanterns at dusk', ''], credit: 'Alex Sample' });
  const two = await publishStory('Harvest Table Morning', [P.live2, P.shared, P.gallery], { alts: ['Apples on a table', 'A shared quilt', 'Volunteers packing boxes'], credit: 'Jordan Example' });
  const gone = await publishStory('Withdrawn Picnic Report', [P.gone], { alts: ['HIDDENWORD-gone picnic blanket'] });
  await unpublish(gone.slug);
  const flagged = await publishStory('Flagged Draft Story', [P.flagged], { alts: ['HIDDENWORD-flag banner'] });
  run('UPDATE stories SET draft = 1, rev = rev + 1 WHERE slug = ?', flagged.slug);
  const privateDraft = await newDraft('writer');
  await addUpload(privateDraft, [P.draft], 'writer');
  await act(privateDraft, 'save', { version: ver(privateDraft), title: 'HIDDENWORD-draft title', dek: '', section: 'news', area: 'conference', author: 'Synthetic Author', date: '2026-10-01', body: 'x', photoCredit: 'HIDDENWORD-credit', [`photo_${photos(privateDraft)[0].id}_alt`]: 'HIDDENWORD-draft swings', [`photo_${photos(privateDraft)[0].id}_caption`]: '' }, 'writer');
  const submit = await fetch(BASE + '/api/submit', { method: 'POST', headers: { Origin: BASE, Accept: 'application/json' }, body: form({ name: 'Synthetic Sender', email: 'sender@e2e-mail.com', church: 'Example Church', section: 'news', area: 'churches', title: 'HIDDENWORD-submitted title', caption: 'HIDDENWORD-caption', body: 'A made-up submission about a made-up gathering. '.repeat(8), consent: 'yes', website: '', t: Date.now() - 10000 }, [['photos', P.submitted]]) });
  check('fixture: a real public submission with a photo was accepted', submit.status === 200 && q("SELECT COUNT(*) n FROM drafts WHERE source = 'form'")[0].n === 1, `${submit.status} ${await submit.text()}`);
  run('INSERT INTO newsletter_issues (number, date, title, created_at, updated_at) VALUES (9, ?, ?, 1, 1)', '2026-09-01', 'Synthetic issue');
  const coverSave = await post('/admin/issues?issue=9', form({ number: '9', version: '1', action: 'save', date: '2026-09-01', title: 'Synthetic issue', headline: '', note: '', coverAlt: 'HIDDENWORD-cover art', coverCredit: '', coverStory: '' }, [['cover', P.cover]]), 'admin');
  check('fixture: a newsletter cover was saved', coverSave.status === 200 && one('SELECT cover_file f FROM newsletter_issues WHERE number = 9').f.includes(H.cover), `${coverSave.status}`);

  const visible = [H.live, H.live2, H.shared, H.gallery].sort();
  const HIDDEN = { 'a private draft upload': H.draft, 'a public submission': H.submitted, 'an unpublished story': H.gone, 'a draft-flagged story': H.flagged, 'a newsletter cover': H.cover };
  for (const who of ['admin', 'editor', 'sectioned', 'writer']) check(`${who}: the grid holds exactly the live stories' photos`, (await allCards('', who)).sort().join() === visible.join(), (await allCards('', who)).join());
  check('the count is exactly those', (await total()) === 4);
  const unknown = await get(`/api/admin/media/${'0'.repeat(64)}`);
  for (const [what, hash] of Object.entries(HIDDEN)) {
    const file = await get(`/api/admin/media/${hash}`);
    const page = await get(`/admin/media/${hash}`);
    const unknownPage = await get(`/admin/media/${'0'.repeat(64)}`); // fetched again: the menu's counts move
    check(`${what}: its direct addresses answer like an unknown id`, file.status === 404 && file.text === unknown.text && page.status === 404 && unknownPage.status === 404 && page.text.replaceAll(hash, '') === unknownPage.text.replaceAll('0'.repeat(64), ''), `${file.status} ${page.status}`);
    for (const source of ['uploads', 'stories']) check(`${what}: not under the ${source} filter`, !(await allCards(`source=${source}`)).includes(hash));
    const d = await newDraft('writer');
    const before = snapshot();
    const r = await addFromLibrary(d, hash, 'writer');
    check(`${what}: cannot be copied into a draft by its id`, r.loc.includes('e=library_gone') && snapshot() === before, `${r.status} ${r.loc}`);
    check(`${what}: the picker does not offer it`, !cards((await get(`/admin/media/pick?draft=${d}`, 'writer')).text).includes(hash));
  }
  const hiddenSearch = await get('/admin/media?q=HIDDENWORD');
  check('searching for words that exist only on hidden items finds nothing and counts nothing', cards(hiddenSearch.text).length === 0 && hiddenSearch.text.includes('No photos match') && !hiddenSearch.text.includes('adm-summary'));
  check('...and no hidden word is anywhere in the library pages', !/HIDDENWORD-(?!.*<\/title>)/.test((await get('/admin/media')).text) && !(await get('/admin/media?details=missing')).text.includes('HIDDENWORD'));
  check('signed out: the pages go to sign-in and the picture route refuses', (await get('/admin/media', null)).status === 302 && (await get(`/api/admin/media/${H.live}`, null)).status === 401);
  const served = await get(`/api/admin/media/${H.live}`, 'writer');
  check('a listed picture is served to a signed-in person with no-store, nosniff and a sandbox', served.status === 200 && served.buf.equals(P.live) && served.headers.get('cache-control') === 'no-store' && served.headers.get('x-content-type-options') === 'nosniff' && /sandbox/.test(served.headers.get('content-security-policy')) && served.headers.get('content-type') === 'image/png');
  for (const bad of ['..%2f..%2fimconnected.db', H.live.toUpperCase(), H.live.slice(1), `${H.live}a`, `${H.live}%00`, `${H.live}.png`, "1' OR '1'='1"]) {
    const a = await get(`/api/admin/media/${bad}`);
    const b = await get(`/admin/media/${bad}`);
    check(`hostile id ${JSON.stringify(bad.slice(0, 30))} is refused`, a.status === 404 && b.status >= 400 && b.status < 500, `${a.status} ${b.status}`);
  }

  section('one picture, one card');
  const sharedPage = await get(`/admin/media/${H.shared}`);
  check('a picture in two stories appears once and lists both', (await allCards()).filter((h) => h === H.shared).length === 1 && sharedPage.text.includes(`/stories/${one1.slug}/`) && sharedPage.text.includes(`/stories/${two.slug}/`) && (await get('/admin/media')).text.includes('Used in 2 published stories'));
  check('“used the most” puts it first', (await allCards('sort=used'))[0] === H.shared);
  check('oldest and newest are opposite ends', (await allCards('sort=oldest'))[0] !== (await allCards('sort=newest'))[0]);

  section('publishing and unpublishing change the next request');
  const temp = await publishStory('Short Lived Story', [P.kept, P.shared], { alts: ['Kept kite', 'A shared quilt'] });
  check('a newly published story’s photo is listed at once', (await allCards()).includes(H.kept));
  await unpublish(temp.slug);
  check('after unpublish it drops out on the next request, by grid, search and address', !(await allCards()).includes(H.kept) && (await total('q=Kept+kite')) === 0 && (await get(`/api/admin/media/${H.kept}`)).status === 404);
  check('...while a picture another live story also uses stays', (await allCards()).includes(H.shared));

  // ================================================================ criterion 3
  section('search and filters');
  const found = async (term) => (await allCards(`q=${encodeURIComponent(term)}`)).sort().join();
  check('search by alt text', (await found('packing boxes')) === H.gallery);
  check('search by caption', (await found('at dusk')) === H.live);
  check('search by credit', (await found('Jordan Exam')) === [H.live2, H.shared, H.gallery].sort().join());
  check('search by story title', (await found('lantern walk')) === [H.live, H.shared].sort().join());
  check('% and _ and quotes are ordinary characters', (await found('%')) === '' && (await found('_')) === '' && (await found("' OR 1=1 --")) === '');
  check('hostile parameters fall back to the defaults', await (async () => { const r = await get('/admin/media?source=;DROP+TABLE+stories&sort=sha;--&details=%3Cb%3E&page=99999999999999999999&q=%00%0a%0a'); return r.status === 200 && cards(r.text).length === 4 && q('SELECT COUNT(*) n FROM stories')[0].n > 0; })());
  check('a page past the end shows the last page', cards((await get('/admin/media?page=999999')).text).length === 4);
  check('a very long search is cut, not an error', (await get(`/admin/media?q=${'x'.repeat(5000)}`)).status === 200);
  check('the search box echoes markup escaped', !(await get('/admin/media?q=%22%3E%3Cscript%3Ealert(1)%3C/script%3E')).text.includes('"><script>alert(1)'));

  // ================================================================ criterion 4
  section('upload');
  let r = await upload('writer', P.up, { alt: 'A red kite over a field', credit: 'Casey Sample', caption: 'Kite day' });
  check('a Contributor uploads without JavaScript and lands on the details', r.status === 303 && r.loc === `/admin/media/${H.up}?n=library_uploaded`, `${r.status} ${r.loc} ${r.text.slice(0, 200)}`);
  let row = libRow(H.up);
  check('the row holds the words, the size and who added it; the file is under uploads/library with its hash name', row.uploaded === 1 && row.alt === 'A red kite over a field' && row.credit === 'Casey Sample' && row.bytes === P.up.length && row.uploaded_by === PEOPLE.writer.id && fs.existsSync(libFile(H.up)) && fs.readFileSync(libFile(H.up)).equals(P.up));
  check('...and nowhere under media/, which is public', !filesUnder(path.join(DATA, 'media')).some((f) => f.includes(H.up)));
  for (const url of [`/media/library/${H.up}.png`, `/media/uploads/library/${H.up}.png`, `/media/..%2fuploads/library/${H.up}.png`, `/media/%2e%2e/uploads/library/${H.up}.png`, `/uploads/library/${H.up}.png`, `/library/${H.up}.png`]) {
    check(`the public cannot read an upload at ${url.slice(0, 40)}...`, (await get(url, null)).status >= 300);
  }
  check('the upload is audited by id only', audits('media.upload').some((a) => a.target === `media:${H.up}` && !a.detail));
  check('it is listed, filtered and searchable', (await allCards('source=uploads')).join() === H.up && (await found('red kite')) === H.up && (await allCards()).length === 5);
  check('it is shown through the signed-in route', (await get('/admin/media')).text.includes(`src="/api/admin/media/${H.up}"`) && (await get(`/api/admin/media/${H.up}`, 'writer')).buf.equals(P.up));

  const before = snapshot();
  const refused = async (name, res, code, text) => check(name, res.status >= 400 && res.text.includes(text) && snapshot() === before, `${res.status} ${res.text.match(/admin-error[^>]*>([^<]*)/)?.[1] ?? ''}`);
  await refused('no description is refused', await upload('editor', P.up2, { alt: '   ' }), 'library_alt', 'Describe the photo');
  await refused('a too long description is refused, not cut', await upload('editor', P.up2, { alt: 'x'.repeat(301) }), 'library_long', 'up to 300 characters');
  await refused('a too long credit is refused', await upload('editor', P.up2, { credit: 'x'.repeat(121) }), 'library_long', 'credit up to 120');
  await refused('no file is refused', await upload('editor', null), 'upload_none', 'Choose at least one photo');
  await refused('an empty file is refused', await upload('editor', Buffer.alloc(0)), 'upload_none', 'Choose at least one photo');
  await refused('a text file named .png is refused', await upload('editor', Buffer.from('<html>not a picture</html>')), 'photo_type', 'must be JPG, PNG, WebP or AVIF');
  await refused('an SVG is refused', await upload('editor', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'), {}, 'x.svg'), 'photo_type', 'must be JPG, PNG, WebP or AVIF');
  await refused('a file over 10 MB is refused', await upload('editor', Buffer.concat([P.up2, Buffer.alloc(10 * 1024 * 1024)])), 'photo_big', 'larger than 10 MB');
  await refused('a body over the limit is refused', await upload('editor', Buffer.alloc(13 * 1024 * 1024)), 'photo_big', 'larger than 10 MB');
  const typed = await upload('editor', Buffer.from('nope'), { alt: 'Kept <words>', credit: 'Kept credit' });
  check('after a refusal the typed words are still in the form, escaped', typed.text.includes('value="Kept <words>"') && !outsideAttributes(typed.text).includes('<words>') && typed.text.includes('value="Kept credit"'));
  check('a cross-origin upload is refused', (await post('/admin/media', form({ alt: 'x' }, [['photo', P.up2]]), 'editor', { Origin: 'https://evil.invalid' })).status === 403 && snapshot() === before);
  check('signed out cannot upload', (await upload(null, P.up2)).status === 302 && snapshot() === before);
  r = await upload('editor', P.up, { alt: 'Different words', credit: 'Someone Else' });
  check('the same bytes again: one row, nothing changed, and it says so', r.loc === `/admin/media/${H.up}?n=library_already` && libRow(H.up).alt === 'A red kite over a field' && snapshot() === before, r.loc);
  r = await upload('writer', P.live, { alt: 'WRITER WORDS', credit: 'WRITER CREDIT' });
  row = libRow(H.live);
  const keptPage = (await get(`/admin/media/${H.live}`)).text;
  check('uploading a live story’s photo keeps it in the library and the story’s words are still the ones shown', r.loc === `/admin/media/${H.live}?n=library_kept` && row.uploaded === 1 && row.curated === 0 && keptPage.includes('Lanterns along a path') && keptPage.includes('Lanterns at dusk') && !keptPage.includes('WRITER WORDS') && (await allCards()).filter((h) => h === H.live).length === 1, `${r.loc} ${JSON.stringify(row)}`);
  check('...and what is stored is only what that person typed, nothing copied from the story', row.alt === 'WRITER WORDS' && row.credit === 'WRITER CREDIT' && row.caption === '');
  r = await upload('writer', P.gone, { alt: 'My own picnic words' });
  check('uploading bytes that only a hidden story holds is a new upload with the uploader’s own words', r.loc.includes('library_uploaded') && libRow(H.gone).alt === 'My own picnic words' && !(await get(`/admin/media/${H.gone}`, 'writer')).text.includes('HIDDENWORD'), r.loc);
  run('DELETE FROM library_photos WHERE sha256 = ?', H.gone); fs.rmSync(libFile(H.gone));
  r = await upload('editor', P.up2, { alt: '<img src=x onerror=alert(1)> "quoted" & more', credit: '<b>bold</b>', caption: '<script>alert(2)</script>\nsecond line' }, '../../../evil name.png');
  row = libRow(H.up2);
  check('a hostile file name is ignored (the hash names the file) and words are one line of plain text', r.status === 303 && fs.existsSync(libFile(H.up2)) && !row.caption.includes('\n') && row.alt.startsWith('<img') && filesUnder(uploadsDir).every((f) => !f.includes('evil')));
  for (const url of ['/admin/media', `/admin/media/${H.up2}`, `/admin/media/${H.up2}?confirm=delete`]) {
    const t = outsideAttributes((await get(url)).text);
    check(`${url.slice(0, 30)}: typed words are escaped`, !t.includes('<img src=x onerror') && !t.includes('<script>alert(2)') && !t.includes('<b>bold</b>'));
  }
  run('UPDATE library_photos SET created_at = ? WHERE uploaded_by = ?', Date.now(), PEOPLE.other.id);
  withDb((d) => { const ins = d.prepare("INSERT INTO library_photos (sha256, uploaded, ext, bytes, alt, uploaded_by, created_at, updated_at) VALUES (?, 1, 'png', 10, 'q', ?, ?, 1)"); for (let i = 0; i < 50; i++) ins.run(sha(Buffer.from(`quota-${i}`)), PEOPLE.other.id, Date.now()); });
  let full = snapshot();
  r = await upload('other', png(100));
  check('the 51st new photo in a day is refused and writes nothing', r.status === 429 && r.text.includes('50 photos in the last day') && snapshot() === full, `${r.status}`);
  check('...but re-adding one that exists is not counted', (await upload('other', P.up)).loc.includes('library_already'));
  run('UPDATE library_photos SET created_at = ?, bytes = ? WHERE uploaded_by = ?', Date.now() - 25 * 3600_000, Math.floor(2 * 1024 ** 3 / 50), PEOPLE.other.id);
  full = snapshot();
  r = await upload('other', png(100));
  check('a person’s uploads are capped in total size', r.status === 429 && r.text.includes('size limit') && snapshot() === full, `${r.status}`);
  check('...without limiting anyone else', (await upload('writer', png(101))).status === 303);
  run('DELETE FROM library_photos WHERE uploaded_by = ? AND alt = ?', PEOPLE.other.id, 'q');
  run('DELETE FROM library_photos WHERE sha256 = ?', sha(png(101))); fs.rmSync(libFile(sha(png(101))));

  // ================================================================ criteria 6 and 8
  section('details and roles');
  const storyBefore = JSON.stringify(q('SELECT * FROM story_photos ORDER BY id'));
  const liveHtmlBefore = (await get(`/stories/${two.slug}/`, null)).text;
  const edit = (hash, fields, who = 'editor', version = String(libRow(hash)?.updated_at ?? 0)) => post(`/admin/media/${hash}`, { action: 'save', version, alt: 'Edited words', credit: '', caption: '', ...fields }, who);
  for (const who of ['writer', 'sectioned']) {
    const b = snapshot();
    const a = await edit(H.gallery, {}, who);
    const c = await post(`/admin/media/${H.up}`, { action: 'delete', version: String(libRow(H.up).updated_at) }, who);
    const page = (await get(`/admin/media/${H.up}`, who)).text;
    check(`${who}: cannot edit details or delete, and is offered neither`, a.status === 403 && c.status === 403 && snapshot() === b && !page.includes('name="action"') && !page.includes('confirm=delete'), `${a.status} ${c.status}`);
    check(`${who}: ?confirm=delete shows no delete form`, !(await get(`/admin/media/${H.up}?confirm=delete`, who)).text.includes('Yes, delete it'));
  }
  r = await edit(H.gallery, { alt: 'Edited gallery words', credit: 'Robin Sample', caption: 'Edited caption' });
  row = libRow(H.gallery);
  check('an Editor edits the details of a story photo (no upload is made)', r.status === 303 && row.uploaded === 0 && row.alt === 'Edited gallery words' && !fs.existsSync(libFile(H.gallery)), `${r.status}`);
  check('...audited with the id and field names only', audits('media.edit').at(-1).target === `media:${H.gallery}` && audits('media.edit').at(-1).detail === '{"fields":["alt","credit","caption"]}');
  check('...and no published story changes', JSON.stringify(q('SELECT * FROM story_photos ORDER BY id')) === storyBefore && (await get(`/stories/${two.slug}/`, null)).text === liveHtmlBefore);
  check('the new words are shown and searchable; the old ones still find it', (await found('Robin Sample')) === H.gallery && (await found('packing boxes')) === H.gallery);
  r = await edit(H.gallery, { alt: 'Stale words' }, 'admin', '0');
  check('a stale version is refused with 409, keeps what was typed and changes nothing', r.status === 409 && r.text.includes('Someone else changed') && r.text.includes('Stale words') && r.text.includes('name="version" value="0"') && libRow(H.gallery).alt === 'Edited gallery words', `${r.status}`);
  r = await edit(H.gallery, { alt: '' });
  check('details cannot be saved without a description', r.status === 400 && libRow(H.gallery).alt === 'Edited gallery words');
  check('hidden pictures cannot be edited', (await edit(H.draft, {})).status === 404 && !libRow(H.draft));
  check('the description filter finds only photos without one', await (async () => { const d = await publishStory('No Words Story', [png(20)]); const got = (await allCards('details=missing')).join(); await unpublish(d.slug); return got === sha(png(20)); })());

  // ================================================================ criterion 5
  section('choose from library');
  const d1 = await newDraft('writer');
  const pick = await get(`/admin/media/pick?draft=${d1}`, 'writer');
  check('the picker lists the library with an Add button for each, and the draft version', cards(pick.text).length === (await total()) && pick.text.includes(`value="library:${H.up}"`) && pick.text.includes(`name="version" value="${ver(d1)}"`) && pick.text.includes(`action="/api/admin/drafts/${d1}/photos"`));
  check('the picker’s search keeps the draft', (await get(`/admin/media/pick?draft=${d1}&q=red+kite`, 'writer')).text.includes('name="draft" value="' + d1 + '"') && cards((await get(`/admin/media/pick?draft=${d1}&q=red+kite`, 'writer')).text).join() === H.up);
  const editorHtml = (await get(`/admin/drafts/${d1}`, 'writer')).text;
  check('the editor has a “Choose from library” button that posts the editor form', /<button[^>]*form="draft-form"[^>]*formaction="\/api\/admin\/drafts\/\d+\/library"[^>]*>Choose from library/.test(editorHtml));
  r = await act(d1, 'library', { version: ver(d1), title: 'Typed but not yet saved', dek: '', section: 'news', area: 'conference', author: 'Synthetic Author', date: '2026-10-01', body: 'Words typed just before choosing.' }, 'writer');
  check('that button saves the typed text first (no JavaScript), then opens the picker', r.loc === `/admin/media/pick?draft=${d1}` && draftRow(d1).title === 'Typed but not yet saved' && draftRow(d1).body === 'Words typed just before choosing.', `${r.status} ${r.loc}`);
  r = await act(d1, 'library', { version: '1', title: 'Stale typed', dek: '', section: 'news', area: 'conference', author: 'A', date: '2026-10-01', body: 'x' }, 'writer');
  check('...and a stale editor page is told so instead', r.loc.includes('e=conflict') && draftRow(d1).title === 'Typed but not yet saved', r.loc);

  const revisions = () => q('SELECT COUNT(*) n FROM draft_revisions WHERE draft_id = ?', d1)[0].n;
  const revBefore = revisions(), auditBefore = audits('draft.photo_library').length;
  r = await addFromLibrary(d1, H.up, 'writer');
  let p = photos(d1)[0];
  check('choosing a photo adds it and returns to the Photos card', r.status === 303 && r.loc === `/admin/drafts/${d1}?n=library_added&photo=${p.id}#library-added`, `${r.status} ${r.loc}`);
  check('alt text, caption and (empty draft) credit are copied; crop, focus and fit are the defaults', p.alt === 'A red kite over a field' && p.caption === 'Kite day' && draftRow(d1).photo_credit === 'Casey Sample' && p.focal_x === 50 && p.focal_y === 50 && p.zoom === 1 && p.fit === 'cover', JSON.stringify(p));
  check('the draft gets its own file with the same bytes, outside uploads/library', p.path.startsWith(`${d1}/`) && fs.readFileSync(path.join(uploadsDir, p.path)).equals(P.up) && p.library_sha === H.up);
  check('exactly one revision and one audit entry (ids only)', revisions() === revBefore + 1 && audits('draft.photo_library').length === auditBefore + 1 && audits('draft.photo_library').at(-1).detail === JSON.stringify({ photoId: p.id, sha256: H.up }));
  r = await addFromLibrary(d1, H.live2, 'writer');
  const second = photos(d1)[1];
  const notePage = (await get(r.loc.split('#')[0], 'writer')).text;
  check('the messages are inside the Photos card, where the address points, not at the top', /id="ed-photos-body"[^>]*>\s*<div id="library-added" tabindex="-1" role="status">/.test(notePage) && notePage.indexOf('Photo added from the library') > notePage.indexOf('id="ed-photos-heading"') && notePage.match(/Photo added from the library/g).length === 1);
  check('a photo with a description gets no “no description” line', !notePage.includes('id="library-no-alt"'));
  check('a different credit is not overwritten, and the editor says what the library’s was', draftRow(d1).photo_credit === 'Casey Sample' && second.alt === 'Apples on a table' && notePage.includes('id="library-credit"') && notePage.includes('Jordan Example'));
  const libBefore = JSON.stringify(libRow(H.up));
  await act(d1, 'save', { version: ver(d1), title: 'Typed but not yet saved', dek: '', section: 'news', area: 'conference', author: 'Synthetic Author', date: '2026-10-01', body: 'x', photoCredit: 'Changed here', [`photo_${p.id}_alt`]: 'Changed in this story', [`photo_${p.id}_caption`]: '' }, 'writer');
  check('changing the copy’s words changes neither the library nor other stories', JSON.stringify(libRow(H.up)) === libBefore && photos(d1)[0].alt === 'Changed in this story' && JSON.stringify(q('SELECT * FROM story_photos ORDER BY id').slice(0, 5)) === JSON.stringify(JSON.parse(storyBefore).slice(0, 5)));
  await edit(H.up, { alt: 'Library words changed later' });
  check('...and editing the library later does not change the draft', photos(d1)[0].alt === 'Changed in this story');

  let b = snapshot();
  r = await addFromLibrary(d1, H.live, 'writer', '1');
  check('a stale version adds nothing and leaves no file', r.loc.includes('e=conflict') && !r.loc.includes('#') && snapshot() === b, r.loc);
  for (let i = 0; i < 4; i++) await addFromLibrary(d1, H.live, 'writer');
  check('the same photo can be added up to the 6 photo limit', photos(d1).length === 6);
  b = snapshot();
  r = await addFromLibrary(d1, H.live, 'writer');
  check('a seventh is refused and leaves no file', r.loc.includes('e=photo_limit') && snapshot() === b, r.loc);
  check('...the picker says why and disables Add; the editor drops the button', await (async () => { const t = (await get(`/admin/media/pick?draft=${d1}`, 'writer')).text; return t.includes('up to 6 photos') && /<button[^>]*value="library:[0-9a-f]{64}"[^>]*disabled/.test(t); })());
  const big = Buffer.concat([png(30), Buffer.alloc(10 * 1024 * 1024)]);
  fs.writeFileSync(libFile(sha(big)), big);
  run("INSERT INTO library_photos (sha256, uploaded, ext, bytes, alt, created_at, updated_at) VALUES (?, 1, 'png', ?, 'Too big for a draft', 1, 1)", sha(big), big.length);
  const d2 = await newDraft('editor');
  b = snapshot();
  r = await addFromLibrary(d2, sha(big));
  check('the draft size limit applies to a copy', r.loc.includes('e=photo_big') && snapshot() === b, r.loc);
  run('DELETE FROM library_photos WHERE sha256 = ?', sha(big)); fs.rmSync(libFile(sha(big)));

  b = snapshot();
  const foreign = await addFromLibrary(d2, H.up, 'writer');
  const missing = await addFromLibrary(99999999, H.up, 'writer', '1');
  check('a Contributor cannot copy into someone else’s draft, and it reads like a missing one', foreign.status === 404 && missing.status === 404 && foreign.text === missing.text && snapshot() === b);
  const pForeign = await get(`/admin/media/pick?draft=${d2}`, 'writer'), pMissing = await get('/admin/media/pick?draft=99999999', 'writer');
  check('...and the picker does the same, naming nothing', pForeign.status === 404 && pMissing.status === 404 && pForeign.text === pMissing.text && !pForeign.text.includes(`Synthetic draft ${d2}`) && cards(pForeign.text).length === 0);
  check('a hostile op is not a photo operation', (await act(d2, 'photos', { version: ver(d2), op: 'library:../../etc/passwd' })).loc.includes('e=library_gone'));
  check('a closed draft refuses', (await addFromLibrary(one1.id, H.up)).loc.includes('e=photos_closed'));

  // Review and approval, exactly as for an upload.
  const d3 = await newDraft('writer');
  await addFromLibrary(d3, H.up, 'writer');
  await act(d3, 'submit', { version: ver(d3) }, 'writer');
  check('fixture: the writer’s draft is waiting for review', draftRow(d3).review_state === 'submitted');
  b = snapshot();
  r = await addFromLibrary(d3, H.live, 'writer');
  check('a writer cannot add to a draft that is with a reviewer', r.loc.includes('e=review_locked') && snapshot() === b, r.loc);
  await act(d3, 'approve', { version: ver(d3) });
  await addFromLibrary(d3, H.live);
  check('an approval made by someone who may publish carries over their own copy, as for an upload', draftRow(d3).review_state === 'approved' && draftRow(d3).review_version === draftRow(d3).updated_at, `${draftRow(d3).review_state}`);
  await act(d3, 'save', { version: ver(d3), title: 'Featured one', dek: '', section: 'news', area: 'conference', author: 'A', date: '2026-10-01', body: 'x', featured: '1' });
  await addFromLibrary(d3, H.live2);
  check('Featured is not touched', draftRow(d3).featured === 1);
  // Unreadable modules.
  run('UPDATE drafts SET story_blocks = ? WHERE id = ?', JSON.stringify([{ id: 'x', type: 'from-the-future' }]), d2);
  b = snapshot();
  r = await addFromLibrary(d2, H.up);
  check('a draft with modules from a newer version is left alone', r.loc.includes('e=modules_newer') && snapshot() === b, r.loc);
  // The agent's "untouched" rule: a copy counts as an edit, like an upload.
  const agent = (body) => fetch(BASE + '/api/agent/stories', { method: 'POST', headers: { Authorization: `Bearer ${AGENT_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const story = (n) => ({ title: `Synthetic agent story ${n}`, body: 'Pathfinders from several clubs gathered for a made-up weekend of worship and service.', section: 'news', area: 'churches', author: 'Staff Writer', date: '2026-10-01', sourceUrl: `https://example.invalid/post/${n}` });
  for (const n of [1, 2]) await agent(story(n));
  const [a1, a2] = q("SELECT id FROM drafts WHERE source = 'agent' ORDER BY id").map((x) => x.id);
  const again = await agent(story(1));
  check('fixture: two untouched agent drafts, one of which the agent may update', !!a2 && again.ok, `${a2} ${again.status} ${await again.text()}`);
  await addUpload(a1, [png(40)]);
  await addFromLibrary(a2, H.up);
  const s1 = (await agent(story(1))).status, s2 = (await agent(story(2))).status;
  check('after an upload or a library copy the agent may no longer overwrite the draft', s1 === 409 && s2 === 409, `${s1} ${s2}`);
  check('both leave it "new"', draftRow(a1).status === 'new' && draftRow(a2).status === 'new');
  // Replace drops the library link; a section editor may copy into their section's draft.
  const d4 = await newDraft('sectioned', { section: 'youth', area: 'youth' });
  await addFromLibrary(d4, H.up, 'sectioned');
  const rp = photos(d4)[0];
  check('a section editor copies into a draft of theirs', rp?.library_sha === H.up);
  await act(d4, 'photos', form({ version: ver(d4), op: `replace:${rp.id}` }, [[`replacement_${rp.id}`, png(41)]]), 'sectioned');
  check('“Replace photo” forgets that it came from the library', photos(d4)[0].library_sha === null);

  // ================================================================ criterion 7
  section('delete');
  const del = (hash, who = 'editor', version = String(libRow(hash)?.updated_at ?? 0)) => post(`/admin/media/${hash}`, { action: 'delete', version }, who);
  b = snapshot();
  r = await del(H.gallery);
  check('a story photo that was never uploaded cannot be deleted', r.status === 404 && snapshot() === b, `${r.status}`);
  r = await del(H.live);
  check('an upload that a live story uses is not deleted', r.status === 409 && r.text.includes('in use') && fs.existsSync(libFile(H.live)) && !!libRow(H.live), `${r.status}`);
  const solo = png(50), S = sha(solo);
  await upload('writer', solo, { alt: 'A lone synthetic picture' });
  const solostory = await publishStory('Solo Picture Story', [solo], { alts: ['solo'] });
  await unpublish(solostory.slug);
  run('DELETE FROM draft_photos WHERE library_sha = ?', S);
  r = await del(S);
  check('a story that is not on the site still counts as using it', r.status === 409 && fs.existsSync(libFile(S)), `${r.status}`);
  const soloPage = (await get(`/admin/media/${S}`)).text;
  check('...named and linked to its draft for an Editor, with no delete offered', soloPage.includes(`<a href="/admin/drafts/${solostory.id}">Solo Picture Story (story not on the site)</a>`) && !soloPage.includes('confirm=delete'), soloPage.match(/Where it is used[\s\S]{0,600}/)?.[0]);
  check('...and a refused delete shows the same list', r.text.includes('Solo Picture Story'));
  const soloWriter = (await get(`/admin/media/${S}`, 'writer')).text;
  check('...while a Contributor is told nothing about it', !soloWriter.includes('not on the site') && !soloWriter.includes('Solo Picture Story') && !soloWriter.includes('/admin/drafts/'));
  run('DELETE FROM stories WHERE slug = ?', solostory.slug);
  const holder = await newDraft('writer');
  await addFromLibrary(holder, S, 'writer');
  r = await del(S);
  check('a draft holding a copy uses it', r.status === 409 && fs.existsSync(libFile(S)), `${r.status}`);
  const held = `<a href="/admin/drafts/${holder}">Synthetic draft ${holder} (draft, `;
  check('...linked for an Editor; a Contributor or section editor learns nothing', (await get(`/admin/media/${S}`)).text.includes(held) && !(await get(`/admin/media/${S}`, 'other')).text.includes('/admin/drafts/') && !(await get(`/admin/media/${S}`, 'sectioned')).text.includes('/admin/drafts/'));
  await act(holder, 'reject', { version: ver(holder), note: 'Synthetic' });
  check('a rejected draft still counts (its photos can be restored)', (await del(S)).status === 409);
  await act(holder, 'restore', { version: ver(holder) });
  await act(holder, 'photos', { version: ver(holder), op: `delete:${photos(holder)[0].id}` });
  const confirm = (await get(`/admin/media/${S}?confirm=delete`)).text;
  check('with no use left there is a confirmation page', confirm.includes('Yes, delete it') && confirm.includes('name="action" value="delete"') && fs.existsSync(libFile(S)));
  b = snapshot();
  r = await del(S, 'editor', '5');
  check('a stale version does not delete', r.status === 409 && snapshot() === b, `${r.status}`);
  const draftCopy = await newDraft('editor');
  r = await del(S);
  check('an Editor deletes it: row and file gone, audited', r.status === 303 && r.loc.includes('library_deleted') && !libRow(S) && !fs.existsSync(libFile(S)) && audits('media.delete').at(-1).target === `media:${S}`, `${r.status} ${r.loc}`);
  check('...and it is gone from the library on the next request', (await get(`/api/admin/media/${S}`)).status === 404 && !(await allCards()).includes(S) && (await addFromLibrary(draftCopy, S)).loc.includes('e=library_gone'));

  // Symlinks are never followed.
  const linked = png(51), L = sha(linked);
  await upload('editor', linked);
  const outside = path.join(scratch, 'outside.png');
  fs.writeFileSync(outside, linked);
  fs.rmSync(libFile(L)); fs.symlinkSync(outside, libFile(L));
  check('a linked library file is not served', (await get(`/api/admin/media/${L}`)).status === 404);
  r = await del(L);
  check('deleting it removes the row and leaves the link and its target alone', r.status === 303 && !libRow(L) && fs.existsSync(outside) && fs.lstatSync(libFile(L)).isSymbolicLink(), `${r.status}`);
  await upload('editor', linked);
  check('uploading again replaces the link with a real file, not writing through it', fs.lstatSync(libFile(L)).isFile() && fs.readFileSync(outside).equals(linked));
  await del(L);
  const libDir = path.join(uploadsDir, 'library'), aside = path.join(scratch, 'libdir');
  fs.renameSync(libDir, aside); fs.mkdirSync(path.join(scratch, 'elsewhere')); fs.symlinkSync(path.join(scratch, 'elsewhere'), libDir);
  r = await upload('editor', png(52));
  check('a linked library folder refuses uploads and writes nothing there', r.status >= 400 && fs.readdirSync(path.join(scratch, 'elsewhere')).length === 0 && !libRow(sha(png(52))), `${r.status}`);
  fs.rmSync(libDir); fs.renameSync(aside, libDir);

  section('races');
  let both = 0, neither = 0, orphaned = 0;
  for (let i = 0; i < 25; i++) {
    const bytes = png(200 + i), h = sha(bytes);
    await upload('editor', bytes);
    const d = await newDraft('editor');
    const version = String(libRow(h).updated_at), dv = ver(d);
    const [copy, gone2] = await Promise.all(i % 2 ? [addFromLibrary(d, h, 'editor', dv), del(h, 'admin', version)] : [del(h, 'admin', version), addFromLibrary(d, h, 'editor', dv)].reverse());
    const copied = copy.loc.includes('library_added'), deleted = gone2.loc.includes('library_deleted');
    if (copied && deleted) both++;
    if (!copied && !deleted) neither++;
    const rows = photos(d);
    if (rows.length !== (copied ? 1 : 0) || (copied && !fs.existsSync(path.join(uploadsDir, rows[0].path))) || (!deleted && !fs.existsSync(libFile(h)))) orphaned++;
  }
  check('copy against delete, 25 times: never both succeed, and every row has its file', both === 0 && orphaned === 0 && neither === 0, `both ${both} neither ${neither} broken ${orphaned}`);
  let bad = 0;
  for (let i = 0; i < 10; i++) {
    const bytes = png(300 + i), h = sha(bytes);
    await upload('editor', bytes);
    const d = await newDraft('editor');
    await addFromLibrary(d, h);
    const version = String(libRow(h).updated_at);
    const [pub, gone2] = await Promise.all([act(d, 'publish', { version: ver(d) }), sleep(i % 5).then(() => del(h, 'admin', version))]);
    const lead = one('SELECT sp.path FROM story_photos sp JOIN stories s ON s.id = sp.story_id WHERE s.slug = ?', draftRow(d).slug ?? '');
    if (!pub.loc.includes('n=published') || gone2.status !== 409 || !libRow(h) || !fs.existsSync(libFile(h)) || !lead || !fs.existsSync(path.join(DATA, 'media', lead.path))) bad++;
  }
  check('publish against delete, 10 times: the publish works and the delete is refused', bad === 0, `${bad}`);
  bad = 0;
  for (let i = 0; i < 15; i++) {
    const bytes = png(400 + i), h = sha(bytes);
    await upload('editor', bytes);
    const version = String(libRow(h).updated_at);
    await Promise.all([del(h, 'admin', version), upload('writer', bytes)]);
    if (libRow(h) && !fs.existsSync(libFile(h))) bad++;
  }
  check('delete against a re-upload of the same bytes, 15 times: a row always has its file', bad === 0, `${bad}`);

  section('missing and damaged files');
  const sharedRows = q('SELECT sp.path, s.slug FROM story_photos sp JOIN stories s ON s.id = sp.story_id WHERE sp.sha256 = ? AND s.status = ?', H.shared, 'live');
  const md = await newDraft('editor');
  const keep = fs.readFileSync(path.join(DATA, 'media', sharedRows[0].path));
  fs.rmSync(path.join(DATA, 'media', sharedRows[0].path));
  check('one of two copies missing: the other is used', (await get(`/api/admin/media/${H.shared}`)).buf.equals(P.shared) && (await addFromLibrary(md, H.shared)).loc.includes('library_added'));
  fs.writeFileSync(path.join(DATA, 'media', sharedRows[1].path), png(999)); // a real picture, but not the recorded one
  b = snapshot();
  r = await addFromLibrary(md, H.shared);
  check('none matching its recorded hash: the copy is refused, nothing is added', r.loc.includes('e=library_file') && snapshot() === b, r.loc);
  fs.rmSync(path.join(DATA, 'media', sharedRows[1].path));
  const holes = await get('/admin/media?q=shared+quilt');
  check('the grid still loads and says the file is missing, with Add disabled in the picker', holes.status === 200 && holes.text.includes('The picture file is missing') && new RegExp(`value="library:${H.shared}"[^>]*disabled`).test((await get(`/admin/media/pick?draft=${md}&q=shared+quilt`)).text));
  check('...the details page loads and the picture address is 404', (await get(`/admin/media/${H.shared}`)).status === 200 && (await get(`/api/admin/media/${H.shared}`)).status === 404);
  for (const row2 of sharedRows) fs.writeFileSync(path.join(DATA, 'media', row2.path), keep);
  fs.rmSync(libFile(H.up));
  check('a missing library file shows as missing too', (await get('/admin/media?q=Library+words')).text.includes('The picture file is missing') && (await addFromLibrary(md, H.up)).loc.includes('e=library_file'));
  await upload('editor', P.up);
  check('...and uploading it again repairs it', fs.readFileSync(libFile(H.up)).equals(P.up));

  // ================================================================ M1: stop offering
  section('stop offering a photo');
  const NAME = 'Madeupchild';
  const pond = png(700), W = sha(pond);
  const pondStory = await publishStory('Pond Morning', [pond], { alts: [`${NAME} at the pond`], captions: [`${NAME} laughing`], credit: 'Sample Parent' });
  await upload('writer', pond, { alt: 'Children beside a pond', credit: 'Upload Credit' });
  await unpublish(pondStory.slug);
  const after = (await get(`/admin/media/${W}`, 'writer')).text;
  check('once no story shows a re-uploaded photo, only words typed in the library are shown', after.includes('Children beside a pond') && after.includes('Upload Credit') && !after.includes(NAME) && !after.includes('Sample Parent'));
  check('...and the story’s words no longer find it', (await total(`q=${NAME}`, 'writer')) === 0 && (await allCards('q=beside+a+pond', 'writer')).join() === W);

  const act2 = (hash, action, who = 'admin', version = String(libRow(hash)?.updated_at ?? 0)) => post(`/admin/media/${hash}`, { action, version }, who);
  const swing = png(701), V = sha(swing);
  const swingStory = await publishStory('Swing Afternoon', [swing], { alts: [`${NAME} on a swing`], credit: 'Sample Parent' });
  const holding = await newDraft('writer');
  await addFromLibrary(holding, V, 'writer');
  check('fixture: the photo is listed, has no library row, and a draft holds a copy', !libRow(V) && (await allCards(`q=${NAME}`, 'writer')).join() === V && photos(holding).length === 1);
  const offered = (await get(`/admin/media/${V}`, 'admin')).text;
  check('an administrator is offered “Stop offering this photo”, with a confirmation that says what it does not do', offered.includes('?confirm=hide') && (await get(`/admin/media/${V}?confirm=hide`, 'admin')).text.includes('This does not unpublish anything'));
  for (const who of ['writer', 'sectioned', null]) {
    const b2 = snapshot();
    const a = await act2(V, 'hide', who);
    check(`${who ?? 'signed out'}: cannot stop offering a photo`, a.status === (who ? 403 : 302) && snapshot() === b2 && (!who || !(await get(`/admin/media/${V}?confirm=hide`, who)).text.includes('Stop offering')), `${a.status}`);
  }
  let b2 = snapshot();
  r = await act2(V, 'hide', 'admin', '12345');
  check('a stale version does not hide', r.status === 409 && snapshot() === b2, `${r.status}`);
  const countBefore = await total('', 'writer');
  r = await act2(V, 'hide');
  check('it works while the photo is on a live story and has no row; the row copies no words', r.status === 303 && libRow(V).hidden === 1 && libRow(V).uploaded === 0 && libRow(V).alt === '' && libRow(V).credit === '', `${r.status}`);
  check('...audited by id', audits('media.hide').at(-1).target === `media:${V}` && !audits('media.hide').at(-1).detail);
  const gonePage = async (who) => { const a = await get(`/admin/media/${V}`, who), u = await get(`/admin/media/${'0'.repeat(64)}`, who); return a.status === 404 && u.status === 404 && a.text.replaceAll(V, '') === u.text.replaceAll('0'.repeat(64), ''); };
  for (const who of ['writer', 'sectioned']) {
    check(`${who}: gone from the grid, search, count and every filter`, !(await allCards('', who)).includes(V) && (await total(`q=${NAME}`, who)) === 0 && (await total('', who)) === countBefore - 1 && !(await allCards('source=hidden', who)).includes(V) && !(await allCards('source=stories', who)).includes(V) && !(await allCards('details=missing', who)).includes(V) && !(await get('/admin/media', who)).text.includes('value="hidden"'));
    check(`${who}: its picture and details answer like an unknown id`, (await get(`/api/admin/media/${V}`, who)).status === 404 && await gonePage(who));
  }
  const hd = await newDraft('writer');
  check('gone from the picker, for a manager too', !cards((await get(`/admin/media/pick?draft=${hd}&q=${NAME}`, 'writer')).text).includes(V) && !cards((await get(`/admin/media/pick?draft=${await newDraft()}&source=hidden`, 'editor')).text).includes(V));
  b2 = snapshot();
  const c1 = await addFromLibrary(hd, V, 'writer'), c2 = await addFromLibrary(await newDraft(), V, 'editor');
  check('it cannot be copied by its id, by anyone', c1.loc.includes('e=library_gone') && c2.loc.includes('e=library_gone') && photos(hd).length === 0, `${c1.loc} ${c2.loc}`);
  b2 = snapshot();
  r = await upload('writer', swing, { alt: 'Trying again' });
  check('uploading the same bytes again is refused with a plain sentence and writes nothing', r.status === 400 && r.text.includes('An editor removed this photo from the library.') && !r.text.includes(NAME) && snapshot() === b2 && !fs.existsSync(libFile(V)), `${r.status}`);
  check('...for an Editor too', (await upload('editor', swing)).text.includes('An editor removed this photo'));
  check('the published story and the draft that holds a copy are unchanged', (await get(`/stories/${swingStory.slug}/`, null)).text.includes(V) && photos(holding).length === 1 && (await get(`/api/admin/photos/${photos(holding)[0].id}`, 'writer')).status === 200);
  check('a manager can list what is hidden, see it and why it is there', (await allCards('source=hidden', 'editor')).join() === V && (await get('/admin/media?source=hidden')).text.includes('Hidden from the library') && (await get(`/api/admin/media/${V}`, 'editor')).status === 200 && (await get(`/admin/media/${V}`)).text.includes('Offer again'));
  r = await act2(V, 'offer', 'writer');
  check('a Contributor cannot offer it again', r.status === 403 && libRow(V).hidden === 1);
  r = await act2(V, 'offer', 'editor');
  check('“Offer again” brings it back for everyone, audited', r.status === 303 && (await allCards(`q=${NAME}`, 'writer')).join() === V && audits('media.unhide').at(-1).target === `media:${V}`, `${r.status}`);

  // A hidden upload that is deleted stays removed.
  await act2(W, 'hide');
  check('a hidden upload nothing uses can still be deleted', fs.existsSync(libFile(W)) && (await act2(W, 'delete')).status === 409);
  run('DELETE FROM stories WHERE slug = ?', pondStory.slug);
  r = await act2(W, 'delete');
  row = libRow(W);
  check('...the file and words go, the block stays', r.status === 303 && !fs.existsSync(libFile(W)) && row?.hidden === 1 && row.uploaded === 0 && row.alt === '' && row.credit === '', `${r.status} ${JSON.stringify(row)}`);
  r = await upload('writer', pond);
  check('...so it cannot be uploaded again, and nobody is told to retry', r.text.includes('An editor removed this photo') && !r.text.includes('before you retry') && !fs.existsSync(libFile(W)));
  r = await act2(W, 'offer');
  check('...“Offer again” goes back to the library and says it can be added', r.status === 303 && r.loc === '/admin/media?n=library_unblocked' && (await get(r.loc)).text.includes('can be added to the library again'), `${r.status} ${r.loc}`);
  check('...until a manager offers it again', (await upload('writer', pond, { alt: 'Children beside a pond' })).status === 303);

  // A HEAD answer has no body, so nothing would end the stream and close the file.
  if (process.platform === 'linux') {
    // The padding is a second data chunk, which cleaning keeps (it is picture data).
    const base = png(705), large = Buffer.concat([base.subarray(0, -12), chunk('IDAT', Buffer.alloc(3_000_000, 7)), base.subarray(-12)]), La = sha(large);
    await upload('editor', large);
    const heads = await Promise.all(Array.from({ length: 40 }, () => fetch(`${BASE}/api/admin/media/${La}`, { method: 'HEAD', headers: cookie('editor') })));
    const opened = () => fs.readdirSync(`/proc/${server.pid}/fd`).filter((fd) => { try { return fs.readlinkSync(`/proc/${server.pid}/fd/${fd}`).includes(La); } catch { return false; } }).length;
    check('HEAD requests answer with the size and leave no file open', heads.every((h) => h.status === 200 && h.headers.get('content-length') === String(large.length)) && opened() === 0, `${heads[0].status} open: ${opened()}`);
    await act2(La, 'delete');
  }

  // Two server processes: something happens between the steps of one of them.
  section('two processes');
  const twin = start(ROOT, PORT + 1);
  try {
    check('a second server starts on the same data', await up(PORT + 1));
    const onSecond = (url, body, who) => fetch(`http://localhost:${PORT + 1}${url}`, { method: 'POST', redirect: 'manual', headers: { Origin: `http://localhost:${PORT + 1}`, Accept: 'text/html', ...cookie(who) }, body });
    const waitFor = async (fn) => { for (let i = 0; i < 100; i++) { if (fn()) return true; await sleep(50); } return false; };
    const boat = png(702), Bo = sha(boat);
    await upload('editor', boat);
    fs.writeFileSync(HOLD_DELETE, '');
    const deleting = act2(Bo, 'delete');
    const rowGone = await waitFor(() => !libRow(Bo));
    const re = await onSecond('/admin/media', form({ alt: 'Uploaded in between' }, [['photo', boat]]), 'writer');
    fs.rmSync(HOLD_DELETE);
    await deleting;
    check('an upload between a delete’s two steps keeps its file (the row is checked again)', rowGone && re.status === 303 && libRow(Bo)?.uploaded === 1 && fs.existsSync(libFile(Bo)), `${rowGone} ${re.status} ${fs.existsSync(libFile(Bo))}`);
    const tree = png(703), Tr = sha(tree);
    await upload('editor', tree);
    const target = await newDraft('writer');
    fs.writeFileSync(HOLD_COPY, '');
    const copying = addFromLibrary(target, Tr, 'writer');
    await sleep(600);
    const hid = await onSecond(`/admin/media/${Tr}`, new URLSearchParams({ action: 'hide', version: String(libRow(Tr).updated_at) }), 'admin');
    fs.rmSync(HOLD_COPY);
    const copied = await copying;
    check('a photo hidden while it is being copied is not added (checked inside the copy’s transaction)', hid.status === 303 && copied.loc.includes('e=library_gone') && photos(target).length === 0 && filesUnder(path.join(uploadsDir, String(target))).length === 0, `${hid.status} ${copied.loc}`);
  } finally {
    fs.rmSync(HOLD_DELETE, { force: true }); fs.rmSync(HOLD_COPY, { force: true });
    twin.kill();
  }

  section('copy without a description, streaming, sizes and the site limit');
  const bare = await publishStory('Bare Photo Story', [png(704)]);
  const nd = await newDraft('writer');
  r = await addFromLibrary(nd, sha(png(704)), 'writer');
  const nalt = (await get(r.loc.split('#')[0], 'writer')).text;
  check('a copied photo without a description says so', nalt.includes('This photo has no description yet. Add one under Details.'), r.loc);
  await unpublish(bare.slug);
  const stream = png(705), Sm = sha(stream);
  await upload('editor', stream);
  fs.writeFileSync(libFile(Sm), png(706));
  const sent = await get(`/api/admin/media/${Sm}`);
  const dmg = await newDraft('editor');
  check('the picture route streams the file without hashing it; a copy still checks the hash', sent.status === 200 && sent.buf.equals(png(706)) && Number(sent.headers.get('content-length')) === sent.buf.length && sent.headers.get('cache-control') === 'no-store' && (await addFromLibrary(dmg, Sm)).loc.includes('e=library_file'), `${sent.status}`);
  fs.writeFileSync(libFile(Sm), stream);
  /** A small file whose header claims a size. */
  const claims = (w, h) => { const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.writeUInt8(8, 8); head.writeUInt8(2, 9); return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.alloc(8))), chunk('IEND', Buffer.alloc(0))]); };
  for (const [w, h] of [[60000, 60000], [30001, 10], [10, 30001], [20001, 20000]]) {
    b2 = snapshot();
    r = await upload('editor', claims(w, h));
    check(`${w} x ${h} is refused and nothing is written`, r.status === 400 && r.text.includes('too large to use') && snapshot() === b2, `${r.status}`);
  }
  check('30,000 x 13,000 (under both limits) is accepted', (await upload('editor', claims(30000, 13000))).status === 303);
  check('a picture whose size cannot be read is not refused for that', (await upload('editor', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xd9]), Buffer.from('no frame header')]))).status === 303);
  run("INSERT INTO library_photos (sha256, uploaded, ext, bytes, alt, uploaded_by, created_at, updated_at) VALUES (?, 1, 'png', ?, 'q', 999999, 1, 1)", sha(Buffer.from('site-cap')), 10 * 1024 ** 3);
  b2 = snapshot();
  r = await upload('writer', png(707));
  check('the whole library has a size limit, with a clear message, and nothing is written', r.status === 429 && r.text.includes('has reached its size limit (10 GB)') && snapshot() === b2, `${r.status}`);
  run('DELETE FROM library_photos WHERE uploaded_by = 999999');
  check('...and below it uploads work again', (await upload('writer', png(707))).status === 303);

  section('files a crash left behind');
  const old = new Date(Date.now() - 2 * 3600_000);
  const orphan = libFile(sha(Buffer.from('orphan'))), tmp = `${libFile(sha(Buffer.from('tmp')))}.0123456789ab.tmp`, young = libFile(sha(Buffer.from('young')));
  const notes = path.join(uploadsDir, 'library', 'notes.txt'), linkName = libFile(sha(Buffer.from('link'))), target2 = path.join(scratch, 'link-target.png');
  const used = libFile(Sm);
  for (const f of [orphan, tmp, young, notes, target2]) fs.writeFileSync(f, 'synthetic');
  fs.symlinkSync(target2, linkName);
  for (const f of [orphan, tmp, notes, used, target2]) fs.utimesSync(f, old, old);
  fs.lutimesSync(linkName, old, old);
  const restart = async () => { await down(); boot(); await up(); await get('/admin/media'); };
  run('ALTER TABLE library_photos RENAME TO library_photos_away');
  await down(); boot(); await up();
  check('when the list of used files cannot be read, nothing is deleted', [orphan, tmp, young, used].every((f) => fs.existsSync(f)));
  run('ALTER TABLE library_photos_away RENAME TO library_photos');
  await restart();
  check('the daily cleanup removes an old unused library file and an old half-written one', !fs.existsSync(orphan) && !fs.existsSync(tmp));
  check('...and leaves a used file, a young one, other names, links and their targets', [used, young, notes, target2].every((f) => fs.existsSync(f)) && fs.lstatSync(linkName).isSymbolicLink());
  for (const f of [young, notes, linkName]) fs.rmSync(f, { force: true });

  // ================================================================ criterion 9
  section('backup and restore');
  const backups = path.join(scratch, 'bk');
  fs.mkdirSync(backups);
  await snapshotDatabase(DATA, path.join(backups, 'imconnected-2026-10-21.db'));
  await createMediaArchive(DATA, path.join(backups, 'imconnected-2026-10-21.media.tar.gz'));
  const restored = path.join(scratch, 'restored');
  const out = spawnSync(process.execPath, ['scripts/restore-backup.mjs', path.join(backups, 'imconnected-2026-10-21.db'), path.join(backups, 'imconnected-2026-10-21.media.tar.gz')], { cwd: ROOT, env: { ...process.env, DATA_DIR: restored }, encoding: 'utf8' });
  check('the nightly backup’s files restore into an empty folder', out.status === 0, out.stdout + out.stderr);
  const libNow = filesUnder(libDir);
  check('every library upload is in the archive, byte for byte', libNow.length > 3 && libNow.every((f) => fs.existsSync(path.join(restored, 'uploads', 'library', f)) && fs.readFileSync(path.join(restored, 'uploads', 'library', f)).equals(fs.readFileSync(path.join(libDir, f)))), libNow.join());
  check('...with their rows and the draft links', await (async () => { const d = openDatabase(restored); try { return d.prepare('SELECT COUNT(*) n FROM library_photos WHERE uploaded = 1').get().n === q('SELECT COUNT(*) n FROM library_photos WHERE uploaded = 1')[0].n && d.prepare('SELECT COUNT(*) n FROM draft_photos WHERE library_sha IS NOT NULL').get().n > 0; } finally { d.close(); } })());

  // ================================================================ browser
  section('browser');
  let chromium;
  try {
    const req = process.env.PLAYWRIGHT_ROOT ? createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'package.json')) : createRequire(import.meta.url);
    ({ chromium } = req('playwright'));
  } catch { /* skipped */ }
  if (!chromium) console.log('SKIP  browser checks (Playwright not found; set PLAYWRIGHT_ROOT)');
  else {
    const axePath = process.env.AXE_JS && fs.existsSync(process.env.AXE_JS) ? process.env.AXE_JS : '';
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
    const context = async (who, javaScriptEnabled = true) => {
      const ctx = await browser.newContext({ javaScriptEnabled, bypassCSP: true });
      await ctx.addCookies([{ name: '__Host-imc_session', value: PEOPLE[who].token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
      await ctx.route('**/*', (route) => { const u = new URL(route.request().url()); return u.origin === BASE || ['data:', 'about:', 'blob:'].includes(u.protocol) ? route.continue() : route.abort(); });
      return ctx;
    };
    const bd = await newDraft('editor', { title: 'Browser Draft' });
    await addFromLibrary(bd, H.live);
    for (const javaScriptEnabled of [false, true]) {
      const ctx = await context('writer', javaScriptEnabled);
      const page = await ctx.newPage();
      const mode = javaScriptEnabled ? 'with JavaScript' : 'without JavaScript';
      const id = await newDraft('writer');
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`${BASE}/admin/drafts/${id}`);
      await page.fill('#draft-form input[name="title"]', `Unsaved title ${mode}`);
      await page.click('#choose-library');
      await page.waitForURL(/\/admin\/media\/pick/);
      check(`${mode}: choosing from the editor keeps the unsaved title`, draftRow(id).title === `Unsaved title ${mode}`, draftRow(id).title);
      await page.fill('.lib-search input[name=q]', 'Library words');
      await page.click('.lib-search button[type=submit]');
      await page.waitForURL(/q=Library/);
      await page.locator(`li[data-sha="${H.up}"] button`).click();
      await page.waitForURL(/n=library_added/);
      check(`${mode}: the chosen photo is on the story`, photos(id).length === 1 && photos(id)[0].library_sha === H.up);
      // Upload by keyboard from the library page.
      const bytes = png(javaScriptEnabled ? 500 : 501);
      await page.goto(`${BASE}/admin/media`);
      await page.locator('#upload > summary').focus();
      await page.keyboard.press('Enter');
      await page.setInputFiles('#upload input[type=file]', { name: 'pick.png', mimeType: 'image/png', buffer: bytes });
      await page.fill('#upload input[name=alt]', `Browser upload ${mode}`);
      await page.locator('#upload button[type=submit]').focus();
      await page.keyboard.press('Enter');
      await page.waitForURL(/library_uploaded/);
      check(`${mode}: a photo can be added by keyboard`, libRow(sha(bytes))?.alt === `Browser upload ${mode}`);
      await ctx.close();
    }
    // M2: after "Add this photo" the message is in the window.
    section('after adding, the message is on screen');
    await edit(H.up, { alt: 'Library words changed later', credit: 'Casey Sample' });
    for (const javaScriptEnabled of [false, true]) {
      const ctx2 = await context('writer', javaScriptEnabled);
      const page2 = await ctx2.newPage();
      for (const width of [390, 1280]) {
        const mode = `${javaScriptEnabled ? 'with' : 'without'} JavaScript at ${width}px`;
        await page2.setViewportSize({ width, height: 800 });
        const id = await newDraft('writer', { photoCredit: 'Own Credit', body: 'A made-up paragraph.\n\n'.repeat(20) });
        for (let i = 0; i < 2; i++) await addFromLibrary(id, H.live, 'writer');
        if (javaScriptEnabled) {
          // Someone who closed the Photos card earlier still sees the message.
          await page2.goto(`${BASE}/admin/drafts/${id}`);
          await page2.evaluate(() => document.querySelector('[data-card-group][data-group="photos"] [data-card-toggle]').click());
        }
        await page2.goto(`${BASE}/admin/media/pick?draft=${id}&q=Library+words`);
        await page2.locator(`li[data-sha="${H.up}"] button`).click();
        await page2.waitForURL(/n=library_added/, { waitUntil: 'load' });
        const where = () => page2.evaluate(() => { const box = document.getElementById('library-added'); if (!box) return null; const seen = [...box.querySelectorAll('p')].map((p) => { const r = p.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + 8, r.top + r.height / 2); return r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight && p.contains(hit); }); return { seen, focused: document.activeElement === box, role: box.getAttribute('role'), text: box.textContent }; });
        let at = await where();
        for (let i = 0; i < 20 && !(at?.seen.every(Boolean) && at.focused); i++) { await sleep(100); at = await where(); }
        check(`${mode}: the notice and the credit note are within the window`, !!at && at.seen.length === 2 && at.seen.every(Boolean) && at.text.includes('already has the photo credit'), JSON.stringify(at));
        check(`${mode}: the message has focus and is a status`, !!at && at.focused && at.role === 'status', JSON.stringify(at));
        if (SHOTS && javaScriptEnabled) await page2.screenshot({ path: path.join(SHOTS, `added-${width}.png`) });
        // An error lands at the top, where errors are shown.
        await page2.goto(`${BASE}/admin/media/pick?draft=${id}&q=Library+words`);
        await act(id, 'save', { version: ver(id), title: 'Changed meanwhile', dek: '', section: 'news', area: 'conference', author: 'A', date: '2026-10-01', body: 'x' }, 'writer');
        await page2.locator(`li[data-sha="${H.up}"] button`).click();
        await page2.waitForURL(/e=conflict/, { waitUntil: 'load' });
        const err = await page2.evaluate(() => { const r = document.querySelector('.admin-error[role=alert]').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, h: window.innerHeight }; });
        check(`${mode}: a failed add shows its error within the window`, err.top >= 0 && err.bottom <= err.h && !page2.url().includes('#'), JSON.stringify(err));
      }
      await ctx2.close();
    }
    const ctx = await context('editor');
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await upload('editor', png(503), { alt: 'A very long unbroken word ' + 'w'.repeat(120), credit: 'c'.repeat(100) });
    const long = sha(png(503));
    await upload('editor', png(502), { alt: 'Children planting tomatoes in the church garden', credit: 'Pat Sample', caption: 'Garden day' });
    const deletable = sha(png(502));
    const gardened = await publishStory('Garden Day at Example Church', [png(708), png(709)], { alts: ['Two rows of new tomato plants', 'A watering can on a bench'], credit: 'Pat Sample' });
    const nest = sha(png(708));
    const holdNest = await newDraft('editor', { title: 'Spring Newsletter Notes' });
    await addFromLibrary(holdNest, deletable);
    await upload('editor', png(710), { alt: 'A picnic table under an oak', credit: 'Pat Sample' });
    const hiddenOne = sha(png(710));
    await post(`/admin/media/${hiddenOne}`, { action: 'hide', version: String(libRow(hiddenOne).updated_at) }, 'admin');
    const views = [['library', '/admin/media'], ['details', `/admin/media/${H.shared}`], ['details-upload', `/admin/media/${long}`], ['details-blocked', `/admin/media/${deletable}`], ['details-story', `/admin/media/${nest}`], ['confirm-hide', `/admin/media/${nest}?confirm=hide`], ['hidden-list', '/admin/media?source=hidden'], ['hidden-details', `/admin/media/${hiddenOne}`], ['confirm-delete', `/admin/media/${long}?confirm=delete`], ['library-words', '/admin/media?q=Example+Church'], ['picker', `/admin/media/pick?draft=${bd}`], ['no-results', '/admin/media?q=nothingmatchesthis'], ['gone', `/admin/media/${'0'.repeat(64)}`], ['editor-photos', `/admin/drafts/${bd}#photos`]];
    for (const [name, url] of views) {
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(BASE + url, { waitUntil: 'load' });
        // Lazy pictures are loaded for the screenshot.
        await page.evaluate(async () => { for (const img of document.querySelectorAll('img')) { img.loading = 'eager'; await img.decode().catch(() => {}); } });
        const dim = await page.evaluate(() => ({ w: document.documentElement.clientWidth, s: document.documentElement.scrollWidth }));
        check(`${name} at ${width}px: no sideways scroll`, dim.s <= dim.w + 1, JSON.stringify(dim));
        const small = await page.evaluate((editor) => [...document.querySelectorAll(editor ? '#choose-library' : 'main a, main button, main summary, main input:not([type=hidden]), main select, main textarea')]
          .filter((e) => e.getClientRects().length).map((e) => ({ t: (e.textContent || e.getAttribute('name') || '').trim().slice(0, 30), r: e.getBoundingClientRect() }))
          .filter((x) => x.r.height < 43.5 || x.r.width < 43.5).map((x) => `${x.t} ${Math.round(x.r.width)}x${Math.round(x.r.height)}`), name === 'editor-photos');
        check(`${name} at ${width}px: controls are at least 44px`, small.length === 0, small.join(' | '));
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), fullPage: name !== 'editor-photos' });
        if (axePath) {
          await page.addScriptTag({ path: axePath });
          const found2 = await page.evaluate(async (editor) => (await window.axe.run(editor ? '#photos' : document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`), name === 'editor-photos');
          check(`axe on ${name} at ${width}px`, found2.length === 0, found2.join(' | '));
        }
      }
    }
    const lazy = await (async () => { await page.goto(`${BASE}/admin/media`); return page.evaluate(() => [...document.querySelectorAll('.lib-frame img')].every((i) => i.loading === 'lazy' && i.getAttribute('width') && i.getAttribute('height'))); })();
    check('grid pictures load lazily with their space reserved', lazy);
    check('no script errors', errors.length === 0, errors.join());
    // An error state for the screenshots.
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(`${BASE}/admin/media`);
    await page.locator('#upload > summary').click();
    await page.setInputFiles('#upload input[type=file]', { name: 'x.png', mimeType: 'image/png', buffer: Buffer.from('not a picture') });
    await page.fill('#upload input[name=alt]', 'A description that is kept');
    await page.click('#upload button[type=submit]');
    // Wait for the page that answers, not the one the button was on.
    await page.locator('.admin-error[role=alert]').waitFor({ timeout: 10000 }).catch(() => {});
    check('an upload error is announced and the typed words stay', (await page.locator('.admin-error[role=alert]').count()) === 1 && (await page.inputValue('#upload input[name=alt]')) === 'A description that is kept');
    for (const width of [390, 1280]) { await page.setViewportSize({ width, height: 900 }); if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `upload-error-${width}.png`) }); }
    await ctx.close();
  }

  // ================================================================ rollback
  if (process.env.OLD_DIST) {
    section('rollback to origin/main and forward again');
    const oldRoot = path.resolve(process.env.OLD_DIST);
    const rd = await newDraft('editor', { title: 'Rollback Draft' });
    await addFromLibrary(rd, H.up);
    const libState = JSON.stringify(q('SELECT * FROM library_photos ORDER BY sha256'));
    const libFiles = filesUnder(libDir).join();
    await down();
    boot(oldRoot);
    check('the previous version starts on the migrated database', await up());
    check('...public pages work', (await get('/', null)).status === 200 && (await get(`/stories/${two.slug}/`, null)).status === 200);
    check('...the draft with a library photo opens and shows it', (await get(`/admin/drafts/${rd}`)).status === 200 && (await get(`/api/admin/photos/${photos(rd)[0].id}`)).buf.equals(P.up));
    await addUpload(rd, [png(600)]);
    check('...it can add photos and publish', photos(rd).length === 2 && (await act(rd, 'publish', { version: ver(rd) })).loc.includes('n=published'), JSON.stringify(photos(rd).length));
    check('...it has no library page and serves no library file', (await get('/admin/media')).status === 404 && (await get(`/api/admin/media/${H.up}`)).status === 404);
    check('...and it leaves the library’s rows and files alone', JSON.stringify(q('SELECT * FROM library_photos ORDER BY sha256')) === libState && filesUnder(libDir).join() === libFiles);
    await down();
    boot();
    check('forward again: the new version starts', await up());
    check('...the library has the uploads and the story the older version published', (await allCards('source=uploads')).includes(H.up) && (await allCards()).includes(sha(png(600))));
    check('...and what it published still counts as using the upload', (await del(H.up)).status === 409 && fs.existsSync(libFile(H.up)));
  } else console.log('SKIP  rollback (set OLD_DIST to a folder with a build of origin/main)');

  // ================================================================ 5,000 photos
  section('5,000 photos');
  withDb((d) => {
    d.exec('BEGIN');
    const st = d.prepare("INSERT INTO stories (slug, title, section, area, author, date, body, status, source, published_at, updated_at) VALUES (?, ?, 'news', 'churches', 'Synthetic', '2026-01-01', 'x', 'live', 'editor', ?, ?)");
    const ph = d.prepare("INSERT INTO story_photos (story_id, position, kind, path, alt, sha256, bytes) VALUES (?, ?, ?, ?, ?, ?, 100)");
    const lb = d.prepare("INSERT INTO library_photos (sha256, uploaded, ext, bytes, alt, created_at, updated_at) VALUES (?, 1, 'png', 100, ?, ?, ?)");
    for (let s = 0; s < 900; s++) {
      const id = Number(st.run(`bulk-${s}`, `Bulk story ${s}`, 1000 + s, 1000 + s).lastInsertRowid);
      for (let i = 0; i < 5; i++) { const h = sha(Buffer.from(`bulk-${s}-${i}`)); ph.run(id, i, i ? 'gallery' : 'lead', `stories/bulk-${s}/${h}.png`, `Bulk picture ${s}-${i}`, h); }
    }
    for (let i = 0; i < 500; i++) lb.run(sha(Buffer.from(`bulk-up-${i}`)), `Bulk upload ${i}`, i, i + 1);
    d.exec('COMMIT');
  });
  const all = await total();
  check('over 5,000 photos are counted', all >= 5000, String(all));
  for (const url of ['/admin/media', '/admin/media?page=100', '/admin/media?sort=used', '/admin/media?q=Bulk+picture+450', '/admin/media?details=missing', '/admin/media?source=uploads']) {
    const times = [];
    for (let i = 0; i < 5; i++) { const t = performance.now(); const res = await get(url); times.push(performance.now() - t); if (res.status !== 200) times.push(1e9); }
    times.sort((x, y) => x - y);
    console.log(`      ${url}: median ${times[2].toFixed(0)} ms`);
    check(`${url} answers quickly (median under 500 ms)`, times[2] < 500, `${times}`);
  }
  check('a page holds 24 pictures', cards((await get('/admin/media?page=100')).text).length === 24);
  withDb((d) => {
    const f = parseLibraryFilter(new URLSearchParams('q=quilt'));
    const query = libraryQuery(f);
    const plan = d.prepare(`EXPLAIN QUERY PLAN ${query.with} SELECT i.sha FROM items i ${query.where} ORDER BY ${ORDER.newest} LIMIT 24 OFFSET 0`).all(...query.args).map((x) => x.detail);
    console.log('      plan of a search page:\n        ' + plan.join('\n        '));
    const usage = d.prepare("EXPLAIN QUERY PLAN SELECT sp.path FROM story_photos sp JOIN stories s ON s.id = sp.story_id WHERE sp.sha256 = ? AND sp.path IS NOT NULL AND s.status = 'live' AND s.draft = 0").all('x').map((x) => x.detail);
    check('looking up one picture’s stories uses the hash index', usage.some((l) => l.includes('story_photos_sha')), usage.join(' | '));
    const uses = d.prepare('EXPLAIN QUERY PLAN SELECT COUNT(*) FROM draft_photos WHERE library_sha = ?').all('x').map((x) => x.detail);
    check('looking up a picture’s draft copies uses its index', uses.some((l) => l.includes('draft_photos_library')), uses.join(' | '));
    const t = performance.now();
    d.prepare(`WITH ${itemsSql()} SELECT i.sha FROM items i ORDER BY ${ORDER.newest} LIMIT 24`).all();
    console.log(`      the page query alone: ${(performance.now() - t).toFixed(0)} ms`);
  });
} catch (err) {
  console.error(err);
  fails++;
} finally {
  await browser?.close();
  server?.kill();
  if (fails) console.log(logs.join('').split('\n').filter((l) => /error/i.test(l)).slice(-15).join('\n'));
  if (!process.env.KEEP) fs.rmSync(scratch, { recursive: true, force: true });
  else console.log(`kept ${scratch}`);
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
}
