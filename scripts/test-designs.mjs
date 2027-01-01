#!/usr/bin/env node
// Issue #273: Studio, the design editor. The BUILT server on a throwaway DATA_DIR with synthetic data only.
// (1) The data rules with hostile input, (2) the release before: its database upgraded, custom roles, and that release still
// starting and saving on it (OLD_ROOT=<its built checkout>), (3) who may do what, (4) saves, conflicts, templates,
// (5) a browser: without JavaScript, pointer, touch, keyboard, undo, sizes, words that fit, axe, narrow screens.
//   npm run build && node scripts/test-designs.mjs        # from the repo root; PORT (default 27400)
// SHOTS=<folder> saves screenshots. PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1, AXE_JS. ONLY=rules,old,server,browser
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import * as D from '../src/lib/design-data.ts';
import { makeIdea, toTemplate, fromTemplate } from '../src/lib/design-ideas.ts';
import { placed, setPlace, countLines, fitSize, tallness } from '../src/lib/design-layout.ts';
import * as E from '../src/lib/design-edit.ts';
import { renderDesign } from '../src/lib/design-render.ts';
import { findPlaywright } from './test-browser.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 27400);
const BASE = `http://localhost:${PORT}`;
const OLD_ROOT = process.env.OLD_ROOT ? path.resolve(process.env.OLD_ROOT) : '';
const SHOTS = process.env.SHOTS || '';
const ONLY = (process.env.ONLY || 'rules,old,server,browser').split(',');
let dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-designs-'));
const made = [dataDir];
let passes = 0, fails = 0, server, browser;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIGRATIONS = readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations'));

const withDb = (fn, dir = dataDir) => { const d = openDatabase(dir); try { return fn(d); } finally { d.close(); } };
const q = (sql, ...a) => withDb((d) => d.prepare(sql).all(...a));
const one = (sql, ...a) => q(sql, ...a)[0];
const run = (sql, ...a) => withDb((d) => d.prepare(sql).run(...a));

async function start(dir = ROOT) {
  server = spawn(process.execPath, [path.join(dir, 'dist/server/entry.mjs')], {
    cwd: dir,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: dataDir, SITE_URL: BASE, STORY_SYNC_TEST: '1', AUTH_SECRET: 'synthetic-designs-' + 's'.repeat(40), RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', NO_PROXY: 'localhost,127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => logs.push(String(d)));
  server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { const r = await fetch(BASE + '/admin/login'); await r.text(); if (r.status === 200) return; } catch { /* starting */ } await sleep(100); }
  throw new Error('the server did not start: ' + logs.join('').slice(-2000));
}
async function stop() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const gone = new Promise((r) => server.once('exit', r));
  server.kill();
  await gone;
}
process.on('uncaughtException', (e) => { console.log(logs.join('').slice(-3000)); console.log(e.stack); server?.kill(); process.exit(1); });

const PEOPLE = {};
function person(d, name, { admin = false, access = 'contributor' } = {}) {
  const now = Date.now();
  const id = Number(d.prepare("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)").run(`design-${name}@synthetic.invalid`, `Synthetic ${name}`, admin ? 'admin' : 'editor', access, now, now, now).lastInsertRowid);
  const t = randomBytes(32).toString('base64url');
  d.prepare('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)').run(createHash('sha256').update(t).digest('hex'), id, now, now, now + 6 * 86400000, now);
  PEOPLE[name] = { id, cookie: `__Host-imc_session=${t}` };
}
async function req(who, method, url, fields, headers = {}) {
  const h = { ...headers };
  if (who) h.Cookie = PEOPLE[who].cookie;
  if (method !== 'GET') h.Origin = BASE;
  let body;
  if (fields instanceof FormData) body = fields;
  else if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' });
  return { status: res.status, loc: res.headers.get('location') ?? '', headers: res.headers, text: await res.text() };
}
const get = (url, who = null) => req(who, 'GET', url);
const api = async (who, url, fields) => {
  const r = await req(who, 'POST', url, fields, { Accept: 'application/json' });
  let data = {};
  try { data = JSON.parse(r.text); } catch { /* not JSON */ }
  return { ...r, data };
};
const feature = (...on) => run('INSERT INTO feature_settings (id, version, config, updated_at) VALUES (1, 1, ?1, 1) ON CONFLICT (id) DO UPDATE SET config = ?1, version = version + 1', JSON.stringify({ on }));

const BODY = 'A made-up paragraph about a made-up day, long enough to stand for a real story in these checks and nowhere else.';
let serial = 0;
function addDraft(title, { section: place = 'news', by = null, status = 'new', review = 'draft' } = {}) {
  const now = Date.now() + ++serial;
  return Number(run("INSERT INTO drafts (status, source, title, dek, section, area, author, date, body, created_at, updated_at, review_state, created_by) VALUES (?, 'editor', ?, 'A made-up summary of the made-up day.', ?, ?, 'Synthetic Author', '2026-10-01', ?, ?, ?, ?, ?)",
    status, title, place, place === 'news' ? 'churches' : '', BODY, now, now, review, by ? PEOPLE[by].id : null).lastInsertRowid);
}

/** A small made-up picture: a gradient PNG. */
function png(w = 640, h = 480) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * (w * 3 + 1) + 1 + x * 3;
    const sky = y < h * 0.55;
    raw[i] = sky ? 40 + (x * 120) / w : 30; raw[i + 1] = sky ? 110 + (y * 90) / h : 90 + (x * 60) / w; raw[i + 2] = sky ? 190 : 40;
  }
  const chunk = (type, data) => {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length, 0); out.write(type, 4); data.copy(out, 8);
    out.writeUInt32BE(zlib.crc32(out.subarray(4, data.length + 8)) >>> 0, data.length + 8);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
async function addPhoto(who, draftId) {
  const form = new FormData();
  form.set('version', String(one('SELECT updated_at FROM drafts WHERE id = ?', draftId).updated_at));
  form.set('op', 'upload');
  form.set('photos', new Blob([png()], { type: 'image/png' }), 'made-up.png');
  const r = await req(who, 'POST', `/api/admin/drafts/${draftId}/photos`, form);
  check('a photo is added to the draft', r.status === 303 && !/e=/.test(r.loc), `${r.status} ${r.loc}`);
  return one('SELECT media_key FROM draft_photos WHERE draft_id = ? ORDER BY id DESC LIMIT 1', draftId).media_key;
}

const STORY = { title: 'Harvest supper feeds the neighbors', summary: 'A made-up church shared a made-up meal with everyone on its street.', site: 'IMConnected' };
const LONG = 'Members gather through a long rainy weekend to rebuild the community garden by the schools'; // 90 characters
const LONG_SUMMARY = 'Members of three made-up congregations met for a long weekend of digging, planting and shared meals, and by Sunday evening the garden beside the school was ready for its first season of vegetables too'; // 200

// ================= 1. the data rules =================
function rules() {
  section('the data rules');
  const good = () => makeIdea('collage', STORY, 'abc123');
  check('every starting idea passes the strict check, with a photo and without', Object.keys(D.IDEAS).every((k) => D.checkDesign(makeIdea(k, STORY, 'abc123')).ok && D.checkDesign(makeIdea(k, { title: '', summary: '', site: '' }, '')).ok));
  check('there are eight ideas', Object.keys(D.IDEAS).length === 8);
  const bad = (name, mutate) => { const d = good(); mutate(d); const r = D.checkDesign(d); check(`refused: ${name}`, !r.ok, JSON.stringify(r).slice(0, 120)); };
  const text = (d) => d.layers.find((l) => l.type === 'text');
  bad('an unknown layer type', (d) => { d.layers[0].type = 'iframe'; });
  bad('a type named like a prototype member', (d) => { d.layers[0].type = 'constructor'; });
  bad('an unknown key on a layer', (d) => { d.layers[0].html = '<b>'; });
  bad('an unknown key at the top', (d) => { d.extra = 1; });
  bad('an unknown key in the background', (d) => { d.bg.url = 'https://example.invalid/x.png'; });
  bad('a __proto__ key', (d) => { d.layers[0] = JSON.parse('{"__proto__": {"a":1}, "type": "shape"}'); });
  bad('a prototype name as a font', (d) => { text(d).font = 'toString'; });
  bad('a prototype name as a shape', (d) => { d.layers[0].shape = '__proto__'; });
  bad('url( as a color', (d) => { text(d).color = 'url(https://example.invalid/x)'; });
  bad('a short color', (d) => { d.bg.color = '#fff'; });
  bad('CSS after a color', (d) => { d.bg.color = '#ffffff;background:url(x)'; });
  bad('NaN', (d) => { d.layers[0].x = NaN; });
  bad('Infinity', (d) => { d.layers[0].w = Infinity; });
  bad('a number as words', (d) => { d.layers[0].x = '10'; });
  bad('41 layers', (d) => { d.layers = Array.from({ length: 41 }, (_, i) => ({ ...d.layers[0], id: i + 1 })); });
  bad('a huge array', (d) => { d.layers = new Array(100000).fill(d.layers[0]); });
  bad('words over 500 characters', (d) => { text(d).text = 'x'.repeat(501); });
  bad('more than 100 KB', (d) => { d.layers = Array.from({ length: 40 }, (_, i) => ({ ...text(d), id: i + 1, text: '\ud800'.repeat(500), at: Object.fromEntries(D.SIZE_KEYS.map((k) => [k, { x: 1.11, y: 1.11, w: 11.11, r: 1.11, s: 2.22, h: 1.11, room: 11.11 }])) })); });
  bad('two layers with one number', (d) => { d.layers[1].id = d.layers[0].id; });
  bad('a photo named by address', (d) => { d.bg.key = 'https://example.invalid/x.png'; });
  bad('a path as a photo', (d) => { d.bg.key = '../../etc/passwd'; });
  bad('a newer version number', (d) => { d.v = 2; });
  bad('an unknown size', (d) => { d.layers[0].at.banner = d.layers[0].at.phone; });
  bad('an unknown blend', (d) => { d.layers[0].blend = 'color-burn'; });
  for (const v of [null, 1, 'x', [], {}, { v: 1 }]) check(`refused: ${JSON.stringify(v)}`, !D.checkDesign(v).ok);
  check('broken JSON is refused', !D.parseDesign('{"v":1').ok && !D.parseDesign('x'.repeat(200000)).ok);
  const clamped = good();
  clamped.layers[0].x = 9999; clamped.layers[0].w = -5; clamped.layers[0].op = 7;
  const c = D.checkDesign(clamped);
  check('numbers out of range are clamped', c.ok && c.design.layers[0].x === 150 && c.design.layers[0].w === 4 && c.design.layers[0].op === 1);
  const evil = good();
  text(evil).text = '<script>alert(1)</script>"><img src=x onerror=alert(1)> url(javascript:1)';
  const checkedEvil = D.checkDesign(evil);
  const html = renderDesign(checkedEvil.design, 'wide', { id: 't', photo: () => null, story: { title: '<img src=x>', summary: '"><script>', key: '' }, editable: true });
  check('script in words is drawn as text', checkedEvil.ok && !/<script|<img src=x|onerror=alert\(1\)>/.test(html) && html.includes('&#60;script&#62;'));
  const phone = good();
  phone.layers.push({ id: 99, type: 'phone', device: 'phone', color: '#101a21', scroll: 0, x: 1, y: 1, w: 20, r: 0, op: 1, blend: 'normal' });
  check('a phone screen shows the story, escaped', renderDesign(D.checkDesign(phone).design, 'wide', { id: 't', photo: () => null, story: { title: '<b>x', summary: 's', key: '' } }).includes('&#60;b&#62;x'));
  // A newer release's design: drawn as far as it is understood, and marked.
  const newer = good();
  newer.v = 3; newer.layers.push({ id: 50, type: 'video', src: 'x' });
  const read = D.readDesign(JSON.stringify(newer));
  check('a newer design is read as far as understood and marked read only', read.newer && read.design.layers.length === good().layers.length);
  check('an unreadable one is an empty page, marked', D.readDesign('nonsense').newer && D.readDesign('nonsense').design.layers.length === 0);

  // Sizes keep their own places.
  const d = good();
  const layer = d.layers.find((l) => l.type === 'text');
  const wide = { x: layer.x, y: layer.y };
  setPlace(layer, 'phone', { x: 11 });
  check('a move in one size leaves the others', placed(layer, 'phone').x === 11 && placed(layer, 'wide').x === wide.x && placed(layer, 'wide').y === wide.y && placed(layer, 'tall').x !== 11);
  setPlace(layer, 'wide', { x: 33 });
  check('the Website size is the layer itself', layer.x === 33 && placed(layer, 'phone').x === 11);
  check('words are sized to fit their box', Object.keys(D.IDEAS).every((k) => makeIdea(k, { ...STORY, title: LONG }, '').layers.filter((l) => l.type === 'text' && l.role !== 'word').every((l) => D.SIZE_KEYS.filter((s) => l.at?.[s]?.room).every((s) => { const p = placed(l, s); return countLines(p.text, p, p.s, p.w) * p.s * p.lh <= p.room + 0.01; }))));
  check('a word is never wider than its box', fitSize('Extraordinarily', { font: 'archivo', upper: false, ls: 0, lh: 1 }, 30, 100, 20) * 15 * 0.5 < 30);

  // The smallest words of an idea, with the longest title and summary, in every size: 2.2% of the width at least, inside the page.
  for (const idea of Object.keys(D.IDEAS)) {
    const wrong = [];
    for (const [title, summary] of [[LONG, LONG_SUMMARY], ['Harvest supper', 'A made-up summary.']]) for (const l of makeIdea(idea, { title, summary, site: 'Synthetic Conference' }, 'k').layers.filter((x) => x.type === 'text' && x.role !== 'word')) for (const size of D.EDITOR_SIZES) {
      const p = placed(l, size), end = p.y + (countLines(p.text, p, p.s, p.w) * p.s * p.lh) / tallness(size);
      if (p.s < 2.2 || end > 100.5) wrong.push(`${size} ${l.role} ${p.s} to ${end.toFixed(1)}`);
    }
    check(`${idea}: no words under 2.2% of the width, none past the edge`, wrong.length === 0, wrong.join('; '));
  }

  // M1, M4, M5, M6, L8: the background's picture, a save that changes nothing, photos that wait, replaced photos, wider ranges.
  const photos = [['one1', 'Photo 1'], ['two2', 'Photo 2']];
  const plain = D.blankDesign();
  check('the background has a Picture choice', E.bgFields(plain, photos).some((f) => f.key === 'key' && f.choices.some(([k]) => k === 'two2')));
  plain.bg.photo = true; E.fillBackground(plain, []);
  check('with no photos nothing is chosen', plain.bg.key === '');
  E.fillBackground(plain, photos);
  check('a filled background takes the first photo', plain.bg.key === 'one1');
  plain.bg.key = 'two2'; E.fillBackground(plain, photos);
  check('and keeps one that is there', plain.bg.key === 'two2');
  let seed = 273;
  const rand = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const pinned = [];
  for (let i = 0; i < 400; i++) {
    const made = D.blankDesign();
    for (let j = 0; j < 6; j++) {
      const layer = E.addLayer(made, ['text', 'photo', 'phone', 'rect', 'wave', 'arch'][rand(6)], 'one1');
      for (const f of E.layerFields(layer, photos)) if (f.kind === 'number') layer[f.key] = D.clamp(f.range, rand(20000) / 97 - 50);
      if (rand(3) === 0) setPlace(layer, D.SIZE_KEYS[rand(D.SIZE_KEYS.length)], { x: rand(9999) / 101 });
    }
    const strict = D.checkDesign(made).design;
    for (const size of D.EDITOR_SIZES) {
      const again = structuredClone(strict);
      for (const [target, fields] of [['bg', E.bgFields(again, photos)], ...again.layers.map((l) => [l.id, E.layerFields(l, photos)])]) for (const f of fields) E.setField(again, size, target, f, E.fieldValue(again, size, target, f.key));
      if (JSON.stringify(again) !== JSON.stringify(strict)) pinned.push(size);
    }
  }
  check('posting every field as it was shown changes nothing, on 400 random designs in every size', pinned.length === 0, `${pinned.length} changed`);
  check('photos wait in lists and not on the canvas', /<img loading="lazy" decoding="async"/.test(renderDesign(good(), 'wide', { id: 't', photo: () => '/x', story: STORY, lazy: true })) && !/loading="lazy"/.test(renderDesign(good(), 'wide', { id: 't', photo: () => '/x', story: STORY })));
  const old = good(); old.bg.key = 'abc123';
  const fresh = E.currentKeys(old, { abc123: 'def456' });
  check('replaced photos get their new keys', fresh.bg.key === 'def456' && fresh.layers.filter((l) => l.type === 'photo').every((l) => l.key === 'def456'));
  const wider = good(); wider.layers[0].x = 900;
  check('a stored number past this release’s range is read only', D.readDesign(JSON.stringify(wider)).newer === true);
  const wideAt = good(); wideAt.layers[0].at.phone.w = 900;
  check('also in one size’s own places', D.readDesign(JSON.stringify(wideAt)).newer === true);
  check('what is saved here never is', Object.keys(D.IDEAS).every((k) => !D.readDesign(JSON.stringify(D.checkDesign(makeIdea(k, STORY, 'abc123')).design)).newer));

  // Templates hold no story words and no photo.
  const full = makeIdea('hand', { title: 'Secretword title', summary: 'Secretword summary', site: 'Secretword site' }, 'photokey123');
  full.layers.push({ id: 90, type: 'text', text: 'Secretword note', role: 'other', font: 'lora', s: 3, color: '#000000', align: 'left', lh: 1, ls: 0, upper: false, x: 1, y: 1, w: 20, r: 0, op: 1, blend: 'normal' });
  const template = toTemplate(full);
  check('a template holds no story words and no photo', D.checkDesign(template).ok && !/Secretword|photokey123/.test(JSON.stringify(template)));
  const filled = fromTemplate(template, { title: LONG, summary: 'New summary', site: 'S' }, 'otherkey');
  check('a template is filled with the next story', JSON.stringify(filled).includes('rebuild the community garden') && filled.layers.filter((l) => l.type === 'photo').every((l) => l.key === 'otherkey') && D.checkDesign(filled).ok);
}

// ================= 2. the release before =================
async function oldRelease() {
  section('the release before');
  // A custom role that runs people's accounts and held all a built-in role does must still be able to give that role.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-designs-roles-'));
  made.push(dir);
  const d = openDatabase(dir);
  runMigrations(d, MIGRATIONS.filter((m) => m.name < '083'));
  const at = Date.now();
  const custom = (id, copy) => {
    d.prepare('INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES (?, ?, 0, 1, ?, ?)').run(id, id, at, at);
    d.prepare('INSERT INTO role_permissions (role_id, permission, scope) SELECT ?, permission, scope FROM role_permissions WHERE role_id = ?').run(id, copy);
    d.prepare("INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES (?, 'people.manage', 'all')").run(id);
  };
  custom('lead-editor', 'editor');
  custom('lead-writer', 'contributor');
  d.prepare("INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES ('small', 'small', 0, 1, ?, ?)").run(at, at);
  d.prepare("INSERT INTO role_permissions (role_id, permission, scope) VALUES ('small', 'people.manage', 'all')").run();
  runMigrations(d, MIGRATIONS);
  const has = (role, p) => !!d.prepare('SELECT 1 FROM role_permissions WHERE role_id = ? AND permission = ?').get(role, p);
  check('the built-in roles are seeded', ['admin', 'editor'].every((r) => has(r, 'design.use') && has(r, 'design.manage')) && ['section', 'contributor', 'communicator'].every((r) => has(r, 'design.use') && !has(r, 'design.manage')));
  check('a custom role that could give Editor gets both', has('lead-editor', 'design.use') && has('lead-editor', 'design.manage'));
  check('one that could give Contributor gets use only', has('lead-writer', 'design.use') && !has('lead-writer', 'design.manage'));
  check('other custom roles get nothing', !has('small', 'design.use'));
  d.close();

  if (!OLD_ROOT) { console.log('SKIP  the release before (set OLD_ROOT to its built checkout)'); return; }
  const keep = dataDir;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-designs-old-'));
  made.push(dataDir);
  try {
    await start(OLD_ROOT);
    withDb((db) => { person(db, 'oldadmin', { admin: true, access: 'full' }); });
    const id = addDraft('Made in the release before');
    await stop();
    await start();
    feature('designs');
    await sleep(1200);
    check('the old database is upgraded', !!one("SELECT 1 FROM schema_migrations WHERE name = '083_designs.sql'"));
    const r = await req('oldadmin', 'POST', '/admin/designs', { draft: String(id), name: 'Old story', start: 'idea:type', page_user: String(PEOPLE.oldadmin.id) });
    check('a design can be made for an old draft', r.status === 303, `${r.status}`);
    await stop();
    await start(OLD_ROOT);
    const before = one('SELECT updated_at, title FROM drafts WHERE id = ?', id);
    const saved = await req('oldadmin', 'POST', `/api/admin/drafts/${id}/save`, { version: String(before.updated_at), title: 'Saved by the release before', section: 'news', area: 'churches', date: '2026-10-01', body: BODY }, { Accept: 'application/json' });
    check('the release before still starts and saves on the upgraded database', saved.status === 200 && one('SELECT title FROM drafts WHERE id = ?', id).title === 'Saved by the release before', `${saved.status} ${saved.text.slice(0, 200)}`);
    check('it has no Studio page', (await get('/admin/designs', 'oldadmin')).status === 404);
    check('the design is still there', one('SELECT COUNT(*) AS n FROM designs').n === 1);
    await stop();
  } finally {
    await stop();
    dataDir = keep;
  }
}

// ================= 3 and 4. the server =================
const ids = {};
const designRow = (id) => one('SELECT * FROM designs WHERE id = ?', id);
const uid = (who) => String(PEOPLE[who].id);
const create = (who, draft, start = 'idea:type', name = 'First') => req(who, 'POST', '/admin/designs', { draft: String(draft), name, start, page_user: uid(who) });
const save = (who, id, data, over = {}) => api(who, `/admin/designs/${id}`, { do: 'save', data: JSON.stringify(data), name: over.name ?? designRow(id).name, version: String(over.version ?? designRow(id).version), page_user: over.page_user ?? uid(who) });

async function serverChecks() {
  section('the server');
  await start();
  withDb((d) => {
    person(d, 'admin', { admin: true, access: 'full' });
    person(d, 'editor', { access: 'full' });
    person(d, 'news', { access: 'section' });
    d.prepare("INSERT INTO user_sections (user_id, section) VALUES (?, 'news')").run(PEOPLE.news.id);
    person(d, 'writer');
    person(d, 'other');
  });
  ids.story = addDraft('Harvest supper feeds the neighbors');
  ids.youth = addDraft('Made-up youth weekend', { section: 'youth' });
  ids.mine = addDraft('A writer’s own made-up story', { by: 'writer' });
  ids.sent = addDraft('A writer’s story in review', { by: 'writer', review: 'submitted' });
  ids.gone = addDraft('A rejected made-up story', { status: 'rejected' });
  ids.key = await addPhoto('admin', ids.story);

  // Off: nothing is there.
  for (const url of ['/admin/designs', `/admin/designs?draft=${ids.story}`, '/admin/designs/templates', '/admin/designs/1']) check(`off: ${url} is not there`, (await get(url, 'admin')).status === 404);
  check('off: no menu item and no editor link', !/href="\/admin\/designs/.test((await get(`/admin/drafts/${ids.story}`, 'admin')).text));
  // The server is still taking in the archive's stories when it starts: compare only once they are all there.
  for (let i = 0; i < 300 && !one("SELECT 1 FROM app_state WHERE key = 'git_adopted_at'"); i++) await sleep(100);
  check('the archive is in', !!one("SELECT 1 FROM app_state WHERE key = 'git_adopted_at'"));
  const publicBefore = await publicPages();
  feature('designs');
  await sleep(1200);
  const editorPage = (await get(`/admin/drafts/${ids.story}`, 'admin')).text;
  check('on: the editor links to the story’s designs', editorPage.includes(`href="/admin/designs?draft=${ids.story}"`) && editorPage.includes('Designs (0)'));
  check('on: the menu has Studio', /href="\/admin\/designs"/.test(editorPage));
  check('a signed-out person is sent to sign in', [302, 303].includes((await get('/admin/designs')).status));
  const kept = async (url) => decodeURIComponent(/__Host-imc_next=([^;]*)/.exec((await get(url)).headers.getSetCookie().join('\n'))?.[1] ?? '');
  check('signing in comes back to the story’s designs', (await kept(`/admin/designs?draft=${ids.story}`)) === `/admin/designs?draft=${ids.story}` && (await kept('/admin/designs?draft=1%22x')) === '/admin/designs', await kept(`/admin/designs?draft=${ids.story}`));

  // Making.
  const beforeDraft = one('SELECT * FROM drafts WHERE id = ?', ids.story);
  const revisions = one('SELECT COUNT(*) AS n FROM draft_revisions').n;
  const made1 = await create('admin', ids.story, 'idea:collage');
  ids.design = Number(made1.loc.split('/').pop());
  check('a design is made from an idea', made1.status === 303 && ids.design > 0, `${made1.status} ${made1.text.slice(0, 200)}`);
  check('it holds this story’s title and photo', designRow(ids.design).data.includes('Harvest supper') && designRow(ids.design).data.includes(ids.key));
  check('a wrong start is refused', (await create('admin', ids.story, 'idea:constructor')).status === 400);

  // Who may do what.
  const see = async (who, draft) => (await get(`/admin/designs?draft=${draft}`, who)).status;
  check('a hidden draft answers 404', await see('writer', ids.story) === 404 && await see('writer', ids.youth) === 404);
  check('its design answers 404 to them too', (await get(`/admin/designs/${ids.design}`, 'writer')).status === 404 && (await save('writer', ids.design, makeIdea('type', STORY, ''), { name: 'x' })).status === 404);
  check('making one for a hidden draft answers 404', (await create('writer', ids.story)).status === 404);
  check('a design that does not exist answers 404', (await get('/admin/designs/999999', 'admin')).status === 404 && (await get('/admin/designs/abc', 'admin')).status === 404);
  check('an editor may make and change', (await create('editor', ids.youth)).status === 303);
  check('a section editor in their section', (await create('news', ids.story)).status === 303);
  check('a section editor outside it sees nothing', await see('news', ids.youth) === 404);
  check('a writer on their own draft', (await create('writer', ids.mine)).status === 303);
  check('another writer sees nothing of it', await see('other', ids.mine) === 404);
  const locked = await get(`/admin/designs?draft=${ids.sent}`, 'writer');
  check('a writer’s draft in review is look only', locked.status === 200 && locked.text.includes('id="ds-read-only"') && (await create('writer', ids.sent)).status === 403);
  const closed = await get(`/admin/designs?draft=${ids.gone}`, 'admin');
  check('a rejected draft’s designs are look only', closed.status === 200 && closed.text.includes('id="ds-read-only"') && (await create('admin', ids.gone)).status === 403);
  run('UPDATE drafts SET status = ? WHERE id = ?', 'published', ids.story);
  const readOnly = await get(`/admin/designs/${ids.design}`, 'admin');
  check('a published draft’s design is shown and cannot be changed', readOnly.status === 200 && readOnly.text.includes('id="ds-read-only"') && !readOnly.text.includes('id="ds-form"') && (await save('admin', ids.design, makeIdea('type', STORY, ''))).status === 403);
  run('UPDATE drafts SET status = ? WHERE id = ?', 'new', ids.story);
  run("INSERT INTO user_permissions (user_id, permission, scope, effect, created_at) VALUES (?, 'design.use', 'all', 'remove', 1)", PEOPLE.editor.id);
  check('without design.use it is look only', (await create('editor', ids.story)).status === 403 && (await get(`/admin/designs/${ids.design}`, 'editor')).text.includes('id="ds-read-only"'));
  run('DELETE FROM user_permissions WHERE user_id = ?', PEOPLE.editor.id);
  const writerList = (await get('/admin/designs', 'writer')).text;
  check('the list shows only designs of drafts they may see', writerList.includes('writer’s own') && !writerList.includes('Harvest supper') && !writerList.includes('youth weekend'));
  const newsList = (await get('/admin/designs', 'news')).text;
  check('a section editor’s list has their sections', newsList.includes('Harvest supper') && !newsList.includes('youth weekend'));

  // Saves.
  const design = makeIdea('split', STORY, ids.key);
  const saved = await save('admin', ids.design, design, { name: 'Renamed' });
  check('a save answers with the new version', saved.status === 200 && saved.data.ok && saved.data.version === designRow(ids.design).version && designRow(ids.design).name === 'Renamed', saved.text.slice(0, 200));
  const stale = await save('editor', ids.design, makeIdea('quiet', STORY, ids.key), { version: saved.data.version - 1 });
  check('a stale save is a conflict that names who saved', stale.status === 409 && /Synthetic admin saved this design/.test(stale.data.message) && designRow(ids.design).data.includes('"idea":"split"'), stale.text.slice(0, 200));
  check('hostile data is refused and nothing changes', (await save('admin', ids.design, { ...design, evil: 1 })).status === 400 && (await save('admin', ids.design, { ...design, bg: { ...design.bg, color: 'url(x)' } })).status === 400 && designRow(ids.design).version === saved.data.version);
  const foreign = await save('admin', ids.design, makeIdea('split', STORY, 'someoneelses'));
  check('a photo that is not this story’s is never stored, and that is said', foreign.status === 200 && foreign.data.dropped?.join() === 'someoneelses' && /not in the story any more/.test(foreign.data.message) && !designRow(ids.design).data.includes('someoneelses'), foreign.text.slice(0, 200));
  check('...the same without JavaScript', (await req('admin', 'POST', `/admin/designs/${ids.design}`, { do: 'save', base: JSON.stringify(makeIdea('split', STORY, 'someoneelses')), name: 'Renamed', version: String(designRow(ids.design).version), page_user: uid('admin') })).loc.includes('n=left') && !designRow(ids.design).data.includes('someoneelses'));
  await save('admin', ids.design, design);
  check('another person’s page is refused', (await save('admin', ids.design, design, { page_user: uid('editor') })).status === 409);
  check('a post from another origin is refused', (await fetch(`${BASE}/admin/designs/${ids.design}`, { method: 'POST', headers: { Cookie: PEOPLE.admin.cookie, Origin: 'https://evil.invalid', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'do=delete&sure=1', redirect: 'manual' })).status === 403);
  const tooLong = await save('admin', ids.design, design, { name: 'x'.repeat(81) });
  check('a long name is refused', tooLong.status === 400);
  const afterDraft = one('SELECT * FROM drafts WHERE id = ?', ids.story);
  check('saving a design never touches the draft', JSON.stringify(afterDraft) === JSON.stringify(beforeDraft) && one('SELECT COUNT(*) AS n FROM draft_revisions').n === revisions);
  const entries = q("SELECT action, target, detail FROM audit_log WHERE action LIKE 'design.%'");
  check('audit entries hold ids only', entries.some((e) => e.action === 'design.create') && entries.some((e) => e.action === 'design.save') && entries.every((e) => !/Harvest|Renamed|split/.test(`${e.target}${e.detail}`)));

  // Ten at most.
  for (let i = 0; i < 12; i++) await create('admin', ids.story, 'blank', `More ${i}`);
  check('ten designs a story at most', one('SELECT COUNT(*) AS n FROM designs WHERE draft_id = ?', ids.story).n === 10);

  // A photo that is gone.
  run('UPDATE draft_photos SET media_key = ? WHERE draft_id = ?', 'replacedkey', ids.story);
  const gone = await get(`/admin/designs/${ids.design}`, 'admin');
  check('a photo that is gone shows a box and is said', gone.text.includes('id="ds-gone"') && gone.text.includes('This photo is not there any more'));
  check('a design that still names it can be saved', (await save('admin', ids.design, design)).status === 200);
  run('INSERT INTO draft_photo_key_aliases (old_key, new_key, draft_id) VALUES (?, ?, ?)', ids.key, 'replacedkey', ids.story);
  const followed = (await get(`/admin/designs/${ids.design}`, 'admin')).text;
  check('a replaced photo is followed', !followed.includes('id="ds-gone"'));
  check('and its menu names it', !followed.includes('A photo that is gone') && /<option value="replacedkey" selected/.test(followed));
  check('saving it stores the new key', (await save('admin', ids.design, design)).status === 200 && !designRow(ids.design).data.includes(ids.key) && designRow(ids.design).data.includes('replacedkey'));
  run('UPDATE draft_photos SET media_key = ? WHERE draft_id = ?', ids.key, ids.story);
  run('DELETE FROM draft_photo_key_aliases WHERE draft_id = ?', ids.story);

  await save('admin', ids.design, design);
  // A save whose answer was lost: the same data with the old version is that save again.
  const beforeLost = designRow(ids.design).version;
  const first = await save('admin', ids.design, makeIdea('hand', STORY, ids.key));
  const again = await save('admin', ids.design, makeIdea('hand', STORY, ids.key), { version: beforeLost });
  check('sending the same save again is a success, not a conflict', first.status === 200 && again.status === 200 && again.data.version === first.data.version && designRow(ids.design).version === first.data.version, again.text.slice(0, 200));
  check('another name or design is still a conflict', (await save('admin', ids.design, makeIdea('hand', STORY, ids.key), { version: beforeLost, name: 'Other' })).status === 409 && (await save('admin', ids.design, makeIdea('type', STORY, ids.key), { version: beforeLost })).status === 409);
  await save('admin', ids.design, design);

  // A newer design is look only and never written over.
  const good = designRow(ids.design).data;
  const newer = JSON.stringify({ ...JSON.parse(good), v: 2, sound: 'x' });
  run('UPDATE designs SET data = ? WHERE id = ?', newer, ids.design);
  const page = await get(`/admin/designs/${ids.design}`, 'admin');
  check('a newer design is shown, look only', page.status === 200 && page.text.includes('id="ds-newer"') && !page.text.includes('id="ds-form"'));
  check('and is never written over', (await save('admin', ids.design, JSON.parse(good))).status === 403 && designRow(ids.design).data === newer);
  const past = JSON.parse(good); past.layers[0].w = 5000;
  run('UPDATE designs SET data = ? WHERE id = ?', JSON.stringify(past), ids.design);
  check('a design with a wider number is look only and never clamped into the store', (await get(`/admin/designs/${ids.design}`, 'admin')).text.includes('id="ds-newer"') && (await save('admin', ids.design, JSON.parse(good))).status === 403 && JSON.parse(designRow(ids.design).data).layers[0].w === 5000);
  run('UPDATE designs SET data = ? WHERE id = ?', good, ids.design);

  // The list draws few at once, and their photos wait.
  const firstPage = (await get('/admin/designs', 'admin')).text;
  check('the list shows eight designs a page', (firstPage.match(/class="ds-item"/g) ?? []).length === 8 && /Page 1 of/.test(firstPage));
  check('every photo in a list waits', [firstPage, (await get(`/admin/designs?draft=${ids.story}`, 'admin')).text].every((h) => { const imgs = h.match(/<img[^>]*\/api\/admin\/photos[^>]*>/g) ?? []; return imgs.length > 0 && imgs.every((i) => /loading="lazy"/.test(i)); }));

  // Templates.
  const template = await api('news', `/admin/designs/${ids.design}`, { do: 'template', data: good, template_name: 'House layout', version: String(designRow(ids.design).version), page_user: uid('news') });
  const t = one('SELECT * FROM design_templates WHERE id = ?', template.data.id);
  check('a template is saved', template.status === 200 && !!t, template.text.slice(0, 200));
  check('it holds no story text and no photo', !!t && !/Harvest|made-up meal/.test(t.data) && !t.data.includes(ids.key));
  const used = await create('editor', ids.youth, `template:${t.id}`, 'From template');
  check('a template fills in the next story', used.status === 303 && designRow(Number(used.loc.split('/').pop())).data.includes('youth weekend'));
  check('a writer sees templates and cannot change them', (await get('/admin/designs/templates', 'writer')).status === 200 && !(await get('/admin/designs/templates', 'writer')).text.includes('class="ds-tpl"')
    && (await req('writer', 'POST', '/admin/designs/templates', { do: 'rename', id: String(t.id), version: String(t.version), name: 'Mine', page_user: uid('writer') })).status === 403
    && (await req('news', 'POST', '/admin/designs/templates', { do: 'delete', sure: '1', id: String(t.id), version: String(t.version), page_user: uid('news') })).status === 403);
  const rename = (name, version) => req('editor', 'POST', '/admin/designs/templates', { do: 'rename', id: String(t.id), version: String(version), name, page_user: uid('editor') });
  check('an editor renames', (await rename('Front layout', t.version)).status === 303 && one('SELECT name FROM design_templates WHERE id = ?', t.id).name === 'Front layout');
  check('a stale rename is a conflict', (await rename('Other', t.version)).status === 409);
  check('delete needs the tick', (await req('editor', 'POST', '/admin/designs/templates', { do: 'delete', id: String(t.id), version: String(t.version + 1), page_user: uid('editor') })).status === 400);
  check('an editor deletes', (await req('editor', 'POST', '/admin/designs/templates', { do: 'delete', sure: '1', id: String(t.id), version: String(t.version + 1), page_user: uid('editor') })).status === 303 && !one('SELECT 1 FROM design_templates WHERE id = ?', t.id));
  check('template changes are audited', q("SELECT action FROM audit_log WHERE action LIKE 'design.template%'").length >= 3);

  // Deleting.
  const extra = one("SELECT id, version FROM designs WHERE draft_id = ? AND name LIKE 'More%'", ids.story);
  const del = (over) => req('admin', 'POST', `/admin/designs/${extra.id}`, { do: 'delete', version: String(extra.version), page_user: uid('admin'), ...over });
  check('delete needs the tick', (await del({})).status === 400 && !!designRow(extra.id));
  check('a design is deleted', (await del({ sure: '1' })).status === 303 && !designRow(extra.id) && !!one("SELECT 1 FROM audit_log WHERE action = 'design.delete'"));
  const doomed = addDraft('A draft that will be removed');
  await create('admin', doomed);
  run('DELETE FROM drafts WHERE id = ?', doomed);
  check('a deleted draft row takes its designs with it', one('SELECT COUNT(*) AS n FROM designs WHERE draft_id = ?', doomed).n === 0);

  // Public pages are untouched.
  const publicAfter = await publicPages();
  check('public pages are byte for byte unchanged', JSON.stringify(publicBefore) === JSON.stringify(publicAfter), Object.keys(publicBefore).filter((u) => publicBefore[u] !== publicAfter[u]).map((u) => { const a = publicBefore[u], b = publicAfter[u]; let i = 0; while (a[i] === b[i]) i++; return `${u}: ${a.slice(i - 80, i + 80)} => ${b.slice(i - 80, i + 80)}`; }).join(' | '));
  check('no public page mentions Studio’s fonts or designs', !Object.values(publicAfter).some((v) => /ds-canvas|admin-design|\/admin\/designs/.test(v)));
  // The fonts are our own.
  const list = (await get(`/admin/designs/${ids.design}`, 'admin')).text;
  const sheets = [...list.matchAll(/href="(\/_astro\/[^"]+\.css)"/g)].map((m) => m[1]);
  let css = list;
  for (const s of sheets) css += (await get(s)).text;
  check('fonts and styles come from this site only', /@font-face/.test(css) && !/fonts\.googleapis|fonts\.gstatic|url\(\s*["']?https?:/.test(css));
  const total = fs.readdirSync(path.join(ROOT, 'src/assets/design-fonts')).filter((f) => f.endsWith('.woff2')).reduce((n, f) => n + fs.statSync(path.join(ROOT, 'src/assets/design-fonts', f)).size, 0);
  check('the fonts are under 600 KB, each family with its licence', total < 600 * 1024 && Object.values(D.FONTS).every((f) => fs.existsSync(path.join(ROOT, `src/assets/design-fonts/LICENSE-${f.file}.txt`))), `${total}`);
}

async function publicPages() {
  const out = {};
  for (const u of ['/', '/news/', '/submit/', '/stories.json', '/rss.xml', '/api/navigation', '/search/']) {
    const r = await get(u);
    out[u] = [r.status, r.text.replace(/"generated": "[^"]*"/, '').replace(/<lastBuildDate>[^<]*<\/lastBuildDate>/, '')].join('\n');
  }
  return out;
}

// ================= 5. a browser =================
async function browserChecks() {
  section('a browser');
  if (!process.env.PLAYWRIGHT_ROOT) { console.log('SKIP  browser checks (set PLAYWRIGHT_ROOT)'); return; }
  if (!findPlaywright()) return;
  const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'node_modules', 'x.js'));
  const { chromium } = await import(pathToFileURL(require.resolve('playwright')).href).then((m) => m.default ?? m);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  const axe = process.env.AXE_JS ? fs.readFileSync(process.env.AXE_JS, 'utf8') : '';
  if (!axe) console.log('SKIP  axe (set AXE_JS)');
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const errors = [];
  const open = async (who, { width = 1280, height = 900, ...options } = {}) => {
    const context = await browser.newContext({ viewport: { width, height }, ...options });
    const [name, value] = PEOPLE[who].cookie.split('=');
    await context.addCookies([{ name, value, domain: 'localhost', path: '/', secure: true }]);
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/status of (400|403|404|409)|net::ERR_FAILED/.test(m.text())) errors.push(m.text()); });
    return { context, page };
  };
  const shot = async (page, name, opts = {}) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), ...opts }); };
  const axeCheck = async (page, name) => {
    if (!axe) return;
    await page.addScriptTag({ content: axe });
    const found = await page.evaluate(async () => (await window.axe.run(document, { resultTypes: ['violations'], rules: { 'color-contrast': { enabled: true } } })).violations
      // The canvas shows a person's own colors; the editor's own warning covers its contrast.
      .map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(' ')).filter((t) => !(v.id === 'color-contrast' && /ds-/.test(t) && /layer|words|canvas|thumb|cv|data-layer/.test(t))) })).filter((v) => v.nodes.length));
    check(`axe: ${name}`, found.length === 0, JSON.stringify(found).slice(0, 600));
  };

  const draftId = addDraft('Harvest supper feeds the neighbors');
  const key = await addPhoto('admin', draftId);

  // ---- without JavaScript ----
  section('without JavaScript');
  {
    const { context, page } = await open('admin', { javaScriptEnabled: false });
    await page.goto(`${BASE}/admin/designs?draft=${draftId}`);
    await page.fill('.ds-new input[name=name]', 'Plain form');
    await page.check('input[value="idea:poster"]');
    await Promise.all([page.waitForNavigation(), page.click('text=Make the design')]);
    const id = Number(new URL(page.url()).pathname.split('/').pop());
    const data = () => JSON.parse(designRow(id).data);
    const places = () => data().layers.map((l) => JSON.stringify(l.at ?? {}));
    check('no JS: a design is made from an idea', id > 0 && data().idea === 'poster');
    const before = places();
    await Promise.all([page.waitForNavigation(), page.click('.ds-form > button.cms-btn[value=save] >> nth=0')]);
    check('no JS: saving without changes changes nothing', JSON.stringify(places()) === JSON.stringify(before) && designRow(id).version === 2);
    const title = data().layers.find((l) => l.role === 'title');
    await page.click(`details[data-block="l${title.id}"] summary`);
    await page.fill(`textarea[name="l${title.id}.text"]`, 'Plain words typed here');
    await page.fill(`input[name="l${title.id}.x"]`, '12');
    await page.fill(`input[name="l${title.id}.s"]`, '7');
    await page.$eval(`input[name="l${title.id}.color"]`, (el) => { el.value = '#ffcc00'; });
    await page.click('details[data-block=bg] summary');
    await page.$eval('input[name="bg.color"]', (el) => { el.value = '#123456'; });
    await Promise.all([page.waitForNavigation(), page.click('.ds-form > button.cms-btn[value=save] >> nth=0')]);
    const t = data().layers.find((l) => l.id === title.id);
    check('no JS: words, place, size and colors are saved', t.text === 'Plain words typed here' && t.x === 12 && t.s === 7 && t.color === '#ffcc00' && data().bg.color === '#123456', JSON.stringify(t));
    check('no JS: the page says so', await page.isVisible('text=Design saved.'));
    const count = data().layers.length;
    await page.click('text=Add words');
    await page.waitForLoadState();
    check('no JS: words are added', data().layers.length === count + 1);
    const last = data().layers.at(-1);
    await page.click(`details[data-block="l${last.id}"] summary`);
    await Promise.all([page.waitForNavigation(), page.click(`button[value="down:${last.id}"]`)]);
    check('no JS: the order changes', data().layers.at(-2).id === last.id);
    await page.click(`details[data-block="l${last.id}"] summary`);
    await Promise.all([page.waitForNavigation(), page.click(`button[value="remove:${last.id}"]`)]);
    check('no JS: a layer is deleted', data().layers.length === count && !data().layers.some((l) => l.id === last.id));
    await page.goto(`${BASE}/admin/designs/${id}?size=phone`);
    await page.click(`details[data-block="l${title.id}"] summary`);
    await page.fill(`input[name="l${title.id}.y"]`, '44');
    await Promise.all([page.waitForNavigation(), page.click('.ds-form > button.cms-btn[value=save] >> nth=0')]);
    check('no JS: the phone size keeps its own place', placed(data().layers.find((l) => l.id === title.id), 'phone').y === 44 && data().layers.find((l) => l.id === title.id).y === title.y);
    // A conflict keeps what was typed.
    await page.click(`details[data-block="l${title.id}"] summary`);
    await page.fill(`textarea[name="l${title.id}.text"]`, 'Typed before the clash');
    run('UPDATE designs SET version = version + 1 WHERE id = ?', id);
    await Promise.all([page.waitForNavigation(), page.click('.ds-form > button.cms-btn[value=save] >> nth=0')]);
    check('no JS: a conflict keeps what was typed and says who', (await page.textContent('.admin-error')).includes('saved this design') && await page.inputValue(`textarea[name="l${title.id}.text"]`) === 'Typed before the clash' && data().layers.find((l) => l.id === title.id).text === 'Plain words typed here');
    await page.goto(`${BASE}/admin/designs/${id}`);
    await page.selectOption('select[name=idea]', 'quiet');
    await Promise.all([page.waitForNavigation(), page.click('button[value=idea]')]);
    check('no JS: a starting idea replaces the page', data().idea === 'quiet');
    await page.fill('input[name=template_name]', 'No script template');
    await Promise.all([page.waitForNavigation(), page.click('button[value=template]')]);
    check('no JS: a template is saved', !!one("SELECT 1 FROM design_templates WHERE name = 'No script template'"));
    // Saving a template keeps what was changed on the page.
    const quiet = data().layers.find((l) => l.role === 'title');
    await page.click(`details[data-block="l${quiet.id}"] summary`);
    await page.fill(`textarea[name="l${quiet.id}.text"]`, 'Changed before the template');
    await page.fill('input[name=template_name]', 'Second template');
    await Promise.all([page.waitForNavigation(), page.click('button[value=template]')]);
    check('no JS: Save template saves the design too', data().layers.find((l) => l.id === quiet.id).text === 'Changed before the template' && !!one("SELECT 1 FROM design_templates WHERE name = 'Second template'"));
    await page.click(`details[data-block="l${quiet.id}"] summary`);
    await page.fill(`textarea[name="l${quiet.id}.text"]`, 'Kept on the page');
    await page.fill('input[name=template_name]', '');
    await Promise.all([page.waitForNavigation(), page.click('button[value=template]')]);
    check('no JS: a refused template keeps what was typed', (await page.inputValue(`textarea[name="l${quiet.id}.text"]`)) === 'Kept on the page' && data().layers.find((l) => l.id === quiet.id).text === 'Changed before the template');
    // The background's photo.
    run('UPDATE designs SET data = ? WHERE id = ?', JSON.stringify(D.blankDesign()), id);
    await page.goto(`${BASE}/admin/designs/${id}`);
    await page.click('details[data-block=bg] summary');
    await page.check('input[name="bg.photo"][type=checkbox]');
    await Promise.all([page.waitForNavigation(), page.click('.ds-form > button.cms-btn[value=save] >> nth=0')]);
    check('no JS: “Photo fills the page” takes the story’s photo', data().bg.key === key && !!(await page.$('#ds-cv .ds-bg img')));
    check('no JS: it can be chosen', !!(await page.$('select[name="bg.key"]')));
    // The most layers.
    const crowd = D.blankDesign();
    for (let i = 0; i < 40; i++) E.addLayer(crowd, 'rect', '');
    run('UPDATE designs SET data = ? WHERE id = ?', JSON.stringify(crowd), id);
    await page.goto(`${BASE}/admin/designs/${id}`);
    await Promise.all([page.waitForNavigation(), page.click('text=Add words')]);
    check('no JS: a 41st layer is refused in words', /40 layers at most/.test(await page.textContent('.admin-error')) && !(await page.isVisible('text=Design saved.')) && data().layers.length === 40);
    await page.click('details[data-block="l1"] summary');
    await Promise.all([page.waitForNavigation(), page.click('button[value="copy:1"]')]);
    check('no JS: so is a copy', /40 layers at most/.test(await page.textContent('.admin-error')));
    await page.goto(`${BASE}/admin/designs/${id}`);
    await page.check('input[name=sure]');
    await Promise.all([page.waitForNavigation(), page.click('button[value=delete]')]);
    check('no JS: the design is deleted', !designRow(id));
    await context.close();
  }

  // ---- the editor ----
  section('the editor');
  const make = async (idea, name = idea) => Number((await create('admin', draftId, `idea:${idea}`, name)).loc.split('/').pop());
  const id = await make('collage', 'Editor checks');
  const data = () => JSON.parse(designRow(id).data);
  {
    const { context, page } = await open('admin');
    await page.goto(`${BASE}/admin/designs/${id}`);
    await page.waitForSelector('.ds-live');
    check('the plain form is replaced', !(await page.$('#ds-form')));
    const title = data().layers.find((l) => l.role === 'title');
    const layer = `#ds-cv .ds-layer[data-layer="${title.id}"], .ds-holder .ds-layer[data-layer="${title.id}"]`;
    const saveNow = async () => { const v = designRow(id).version; await page.click('#ds-save'); await page.waitForFunction(() => /Design saved|Could not|saved this/.test(document.getElementById('ds-status').textContent)); return designRow(id).version === v + 1; };
    const now = () => page.evaluate((i) => { const el = document.querySelector(`.ds-holder [data-layer="${i}"]`); return { left: parseFloat(el.style.left), top: parseFloat(el.style.top), width: parseFloat(el.style.width), transform: el.style.transform, size: parseFloat(el.querySelector('.ds-words')?.style.fontSize) }; }, title.id);
    const start0 = await now();
    const box = await (await page.$(layer)).boundingBox();
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(box.x + 140, box.y + 90, { steps: 8 });
    await page.mouse.up();
    const dragged = await now();
    check('dragging moves a layer', dragged.left > start0.left + 5 && dragged.top > start0.top + 3, JSON.stringify([start0, dragged]));
    await page.keyboard.press('Control+z');
    check('undo puts it back', Math.abs((await now()).left - start0.left) < 0.01);
    await page.keyboard.press('Control+Shift+Z');
    check('redo moves it again', Math.abs((await now()).left - dragged.left) < 0.01);
    // Resize by the handle: the words grow with the box.
    await page.click(layer);
    const h = await (await page.$('.ds-handle-size')).boundingBox();
    await page.mouse.move(h.x + 22, h.y + 22);
    await page.mouse.down();
    await page.mouse.move(h.x + 122, h.y + 22, { steps: 6 });
    await page.mouse.up();
    const sized = await now();
    check('the size handle widens the box and grows the words', sized.width > dragged.width + 4 && sized.size > dragged.size, JSON.stringify([dragged, sized]));
    const turn = await (await page.$('.ds-handle-turn')).boundingBox();
    const at = await (await page.$(layer)).boundingBox();
    await page.mouse.move(turn.x + 22, turn.y + 22);
    await page.mouse.down();
    await page.mouse.move(at.x + at.width / 2 + 100, at.y + at.height / 2 - 100, { steps: 6 });
    await page.mouse.up();
    check('the turn handle turns it, snapping to 45', (await now()).transform === 'rotate(45deg)', (await now()).transform);
    await page.keyboard.press('Control+z');
    // Snapping to the middle.
    const canvas = await (await page.$('.ds-holder .ds-canvas')).boundingBox();
    const b2 = await (await page.$(layer)).boundingBox();
    await page.mouse.move(b2.x + b2.width / 2, b2.y + 10);
    await page.mouse.down();
    await page.mouse.move(canvas.x + canvas.width / 2 + 4, b2.y + 10, { steps: 6 });
    await page.mouse.up();
    const snapped = await now();
    check('it snaps to the middle', Math.abs(snapped.left + snapped.width / 2 - 50) < 0.05, JSON.stringify(snapped));
    // Keyboard.
    await page.focus(layer);
    const k0 = await now();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowDown');
    const k1 = await now();
    check('arrows move, Shift further', Math.abs(k1.left - k0.left - 1) < 0.02 && Math.abs(k1.top - k0.top - 5) < 0.02, JSON.stringify([k0, k1]));
    check('moves are announced', await page.waitForFunction(() => /Across .* down/.test(document.getElementById('ds-live').textContent), null, { timeout: 3000 }).then(() => true, () => false));
    await page.keyboard.press('Escape');
    check('Escape lets go', !(await page.$('.ds-chosen')));
    await page.focus(layer);
    const count = await page.$$eval('.ds-holder .ds-layer', (n) => n.length);
    await page.keyboard.press('Delete');
    check('Delete removes the layer', (await page.$$eval('.ds-holder .ds-layer', (n) => n.length)) === count - 1);
    await page.click('text=Undo');
    check('Undo brings it back', (await page.$$eval('.ds-holder .ds-layer', (n) => n.length)) === count);
    // Fields.
    await page.click('#ds-tab-layers');
    await page.click(`.ds-layer-name:has-text("Words")`);
    check('a layer chosen in the list brings its settings forward', await page.isVisible('#ds-panel-settings') && !(await page.isVisible('#ds-panel-layers')));
    await page.fill(`.ds-props [name="l${title.id}.r"]`, '10');
    await page.fill(`.ds-props [name="l${title.id}.w"]`, '50');
    const fielded = await now();
    check('the Turn and Width fields work', fielded.transform === 'rotate(10deg)' && fielded.width === 50);
    const order = () => page.$$eval('.ds-holder .ds-layer', (n) => n.map((x) => x.dataset.layer).join());
    const o0 = await order();
    await page.click('.ds-props button:has-text("Back")');
    check('Back reorders', (await order()) !== o0);
    await page.click('.ds-props button:has-text("Forward")');
    check('Forward reorders', (await order()) === o0);
    await page.click('.ds-props button:has-text("Copy")');
    check('Copy adds one', (await page.$$eval('.ds-holder .ds-layer', (n) => n.length)) === count + 1);
    await page.click('.ds-props button:has-text("Delete")');
    for (const what of ['text', 'photo', 'phone', 'arch']) { await page.click('#ds-tab-add'); await page.click(`[data-add="${what}"]`); }
    check('words, a photo, a phone screen and a shape are added', (await page.$$eval('.ds-holder .ds-layer', (n) => n.length)) === count + 4);
    check('the save works', await saveNow());
    check('what was saved is what was done', data().layers.length === count + 4 && data().layers.some((l) => l.type === 'phone'));
    // Sizes.
    const wideLeft = (await now()).left;
    await page.click('[data-size-choice=phone]');
    check('the phone size is drawn', await page.$eval('.ds-holder .ds-canvas', (e) => Math.abs(e.offsetWidth / e.offsetHeight - 0.8) < 0.01));
    await page.focus(layer);
    await page.keyboard.press('Shift+ArrowRight');
    const phoneLeft = (await now()).left;
    await page.click('[data-size-choice=wide]');
    check('a move on the phone leaves the Website size', Math.abs((await now()).left - wideLeft) < 0.01 && phoneLeft !== wideLeft);
    // Leave warning.
    let warned = false;
    page.once('dialog', (d) => { warned = d.type() === 'beforeunload'; d.dismiss(); });
    await page.click('text=This story’s designs').catch(() => {});
    await page.waitForTimeout(400);
    check('leaving with unsaved changes warns', warned);
    // Conflict keeps the screen.
    run('UPDATE designs SET version = version + 1 WHERE id = ?', id);
    await page.click('#ds-save');
    await page.waitForFunction(() => /saved this design/.test(document.getElementById('ds-status').textContent));
    check('a conflict keeps what is on screen', Math.abs((await now()).left - wideLeft) < 0.01 && !!(await page.$('#ds-status a')));
    // Contrast and Fix it.
    await page.goto(`${BASE}/admin/designs/${id}`).catch(() => {});
    page.on('dialog', (d) => d.accept());
    await page.goto(`${BASE}/admin/designs/${id}`);
    await page.waitForSelector('.ds-live');
    await page.click('#ds-tab-ideas');
    await page.click('.ds-idea[data-idea=quiet]');
    await page.waitForFunction(() => document.getElementById('ds-contrast').textContent.includes('All words are easy to read'));
    check('readable words are said to be so', true);
    await page.click('#ds-tab-layers');
    await page.click('.ds-layer-name:has-text("Harvest")');
    const t2 = await page.$eval('.ds-props textarea', (e) => e.name.split('.')[0]);
    await page.fill(`.ds-props [name="${t2}.color"]`, '#f6f2e9');
    await page.waitForFunction(() => document.getElementById('ds-contrast').textContent.startsWith('Hard to read'));
    const layersBefore = await page.$$eval('.ds-holder .ds-layer', (n) => n.length);
    await page.click('#ds-contrast button');
    await page.waitForFunction(() => document.getElementById('ds-contrast').textContent.includes('All words are easy to read'));
    check('Fix it puts a block behind the words', (await page.$$eval('.ds-holder .ds-layer', (n) => n.length)) === layersBefore + 1);
    // Colors from the photo.
    await page.click('#ds-tab-ideas');
    await page.click('.ds-idea[data-idea=circle]');
    const bg = await page.$eval('.ds-holder .ds-canvas', (e) => e.style.background);
    check('an idea takes its colors from the photo', !bg.includes('11, 57, 84'), bg);
    // A template from the editor, then used.
    await page.fill('#ds-template-name', 'Editor template');
    await page.click('#ds-save-template');
    await page.waitForSelector('.ds-idea[data-template]:has-text("Editor template")');
    const t = one("SELECT data FROM design_templates WHERE name = 'Editor template'");
    check('the saved template holds no story words or photo', !!t && !/Harvest|made-up summary/.test(t.data) && !t.data.includes(key));
    await page.click('.ds-idea[data-template]:has-text("Editor template")');
    check('using it fills in the title', (await page.textContent('.ds-holder')).includes('Harvest supper'));
    await axeCheck(page, 'the editor');
    await shot(page, 'editor-1280', { fullPage: true });
    check('nothing is loaded from another site', (await page.evaluate(() => performance.getEntriesByType('resource').every((r) => r.name.startsWith(location.origin) || r.name.startsWith('data:')))));
    check('the fonts load', await page.evaluate(async () => (await document.fonts.load("700 20px 'ds-fraunces'")).length > 0));
    // Delete from the editor.
    await page.click('.ds-delete summary');
    await page.check('#ds-sure');
    await Promise.all([page.waitForNavigation(), page.click('#ds-delete')]);
    check('the editor deletes a design', !designRow(id));
    await context.close();
  }

  // ---- the size of the design, and the review of issue #273 ----
  section('the design is the biggest thing');
  {
    const fid = await make('split', 'Room');
    const measure = (page) => page.evaluate(() => { const c = document.querySelector('.ds-holder .ds-canvas').getBoundingClientRect(), p = document.querySelector('.ds-panel').getBoundingClientRect(); return { w: c.width, h: c.height, top: c.top, bottom: c.bottom, panel: p.width, right: p.left > c.right, tall: innerHeight, page: document.documentElement.scrollHeight }; });
    let before = 0;
    for (const [width, height] of [[1280, 800], [1440, 900], [1920, 1080]]) {
      const { context, page } = await open('admin', { width, height });
      await page.goto(`${BASE}/admin/designs/${fid}`);
      await page.waitForSelector('.ds-live');
      const m = await measure(page);
      check(`${width}: the design is at least 620px wide beside one panel, and grows`, m.w >= 620 && m.w > before && m.right && m.panel >= 270 && m.panel <= 310, JSON.stringify(m));
      before = m.w;
      for (const size of D.EDITOR_SIZES) {
        await page.click(`[data-size-choice=${size}]`);
        const t = await measure(page);
        check(`${width}: ${size} is seen whole without scrolling`, t.top >= 0 && t.bottom <= t.tall && t.h > t.tall * 0.4, JSON.stringify(t));
        // Also while a layer's long list of settings is open beside it.
        await page.click('#ds-tab-layers');
        await page.click('.ds-layer-name >> nth=2');
        await page.evaluate(() => window.scrollTo(0, 0));
        const open2 = await measure(page);
        check(`${width}: ${size} stays where it is beside a layer's settings`, Math.abs(open2.top - t.top) < 2 && Math.abs(open2.w - t.w) < 2, JSON.stringify([t, open2]));
      }
      await context.close();
    }
    for (const [width, height] of [[360, 740], [390, 844], [768, 1024]]) {
      const { context, page } = await open('admin', { width, height });
      await page.goto(`${BASE}/admin/designs/${fid}`);
      await page.waitForSelector('.ds-live');
      for (const size of ['wide', 'tall']) {
        await page.click(`[data-size-choice=${size}]`);
        await page.click('#ds-tab-layers');
        await page.click('.ds-layer-name >> nth=2');
        await page.evaluate(() => window.scrollTo(0, 400));
        await page.waitForTimeout(100);
        const m = await page.evaluate(() => { const s = document.querySelector('.ds-stage').getBoundingClientRect(), c = document.querySelector('.ds-holder').getBoundingClientRect(); return { top: s.top, h: s.height, left: c.left, w: c.width, tall: innerHeight, y: scrollY }; });
        check(`${width}: ${size} stays in view over its settings, in half the window`, m.y > 50 && m.top >= -1 && m.top < 2 && m.h <= m.tall / 2 + 2 && (size === 'tall' || m.w > Math.min(width * 0.9, 560) - 4), JSON.stringify(m));
      }
      // Whatever holds the focus is never under it.
      const under = await page.evaluate(() => {
        const out = [];
        for (const f of document.querySelectorAll('.ds-props :is(input, select, textarea, button)')) {
          f.focus();
          const r = f.getBoundingClientRect(), s = document.querySelector('.ds-stage').getBoundingClientRect();
          if (r.top < s.bottom - 1) out.push(`${f.name || f.textContent} ${Math.round(r.top)} < ${Math.round(s.bottom)}`);
        }
        return out;
      });
      check(`${width}: no field takes the focus behind the design`, under.length === 0, under.join('; '));
      await context.close();
    }
    run('DELETE FROM designs WHERE id = ?', fid);
  }

  section('the review');
  {
    const rid = await make('quiet', 'Review');
    const { context, page } = await open('admin');
    page.on('dialog', (d) => d.accept());
    const put = async (d) => { run('UPDATE designs SET data = ? WHERE id = ?', JSON.stringify(D.checkDesign(d).design), rid); await page.goto(`${BASE}/admin/designs/${rid}`); await page.waitForSelector('.ds-live'); };
    const holds = () => page.evaluate(() => { const a = document.activeElement; return a === document.body ? 'BODY' : a.id || a.dataset.idea || a.dataset.template || a.dataset.keep || a.dataset.add || a.dataset.layer || a.textContent; });
    const line = () => page.waitForTimeout(250).then(() => page.textContent('#ds-contrast'));
    const base = { r: 0, op: 1, blend: 'normal' };
    const words = (id, over = {}) => ({ ...base, id, type: 'text', text: 'Made-up words', role: 'other', font: 'archivo', s: 5, color: '#ffffff', align: 'left', lh: 1.1, ls: 0, upper: false, x: 10, y: 20, w: 60, ...over });
    const rect = (id, over = {}) => ({ ...base, id, type: 'shape', shape: 'rect', color: '#888888', h: 0.6, x: 0, y: 0, w: 100, ...over });
    const page1 = (layers, bg = {}) => ({ ...D.blankDesign(), bg: { ...D.blankDesign().bg, color: '#ffffff', ...bg }, layers });

    // M1: the background's photo.
    await put(page1([]));
    await page.click('#ds-tab-settings');
    await page.check('[name="bg.photo"]');
    check('M1: ticking “Photo fills the page” shows the story’s photo', !!(await page.$('.ds-holder .ds-bg img')) && await page.inputValue('[name="bg.key"]') === key);
    check('M1: and the focus stays on the tick', await holds() === 'bg.photo', await holds());
    run('UPDATE designs SET data = ? WHERE id = ?', JSON.stringify(D.checkDesign(page1([], { photo: true, key: 'gone1' })).design), rid);
    await page.goto(`${BASE}/admin/designs/${rid}`);
    await page.click('#ds-tab-settings');
    await page.selectOption('[name="bg.key"]', key);
    check('M1: a background photo that is gone can be replaced', !!(await page.$('.ds-holder .ds-bg img')));
    const bare = addDraft('A made-up story with no photo');
    const bid = Number((await create('admin', bare, 'blank')).loc.split('/').pop());
    await page.goto(`${BASE}/admin/designs/${bid}`);
    await page.click('#ds-tab-settings');
    await page.check('[name="bg.photo"]');
    check('M1: with no photo at all it says so', await page.isVisible('#ds-no-photos'));

    // M2: the line about contrast.
    await put(page1([words(1)], { photo: true, key: '', dim: 0.9, dimColor: '#101a21' }));
    check('M2: a shade that is not drawn does not count', /^Hard to read/.test(await line()), await line());
    await put(page1([rect(1, { blend: 'multiply' }), rect(2, { blend: 'multiply' }), words(3, { color: '#101a21', s: 2.4 })]));
    check('M2: shapes count with their blend', /^Hard to read/.test(await line()), await line());
    await put(page1([rect(1, { blend: 'multiply' }), rect(2, { blend: 'multiply' }), words(3, { color: '#ffffff' })]));
    check('M2: and the other way round', /^All words are easy/.test(await line()), await line());
    await put(page1([{ ...base, id: 1, type: 'phone', device: 'phone', color: '#101a21', scroll: 0, x: 10, y: 0, w: 60 }, words(2, { x: 20, y: 45, w: 40 })], { color: '#101a21' }));
    check('M2: words over a phone screen are not called easy', !/^All words/.test(await line()) && /look yourself|Hard/.test(await line()), await line());
    await put(page1([words(1, { blend: 'overlay', color: '#ffffff' })]));
    check('M2: words with a blend are judged as they look', /^Hard to read/.test(await line()), await line());
    await put(page1([words(1, { color: '#101a21' })]));
    check('M2: readable words are still said to be so', /^All words are easy/.test(await line()), await line());

    // M3: the focus is never dropped.
    await put(makeIdea('quiet', STORY, key));
    await page.click('#ds-tab-add');
    await page.click('[data-add=rect]');
    await page.focus('#ds-save');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /Design saved/.test(document.getElementById('ds-status').textContent));
    check('M3: Save keeps the focus', await holds() === 'ds-save', await holds());
    await page.click('#ds-tab-ideas');
    await page.focus('.ds-idea[data-idea=circle]');
    await page.keyboard.press('Enter');
    check('M3: choosing an idea keeps it', await holds() === 'circle', await holds());
    await page.focus('text=Undo');
    for (let i = 0; i < 4; i++) await page.keyboard.press('Enter');
    check('M3: the last Undo keeps it', await holds() === 'Undo' && await page.getAttribute('text=Undo', 'aria-disabled') === 'true', await holds());
    await page.fill('#ds-template-name', 'Focus template');
    await page.click('#ds-save-template');
    await page.waitForSelector('.ds-idea[data-template]:has-text("Focus template")');
    await page.focus('.ds-idea[data-template]:has-text("Focus template")');
    await page.keyboard.press('Enter');
    check('M3: choosing a template keeps it', /^\d+$/.test(await holds()) && await page.evaluate(() => !!document.activeElement.dataset.template), await holds());
    await put(page1([rect(1), words(2, { color: '#8a8a8a' })]));
    await page.waitForSelector('#ds-contrast button');
    await page.focus('#ds-contrast button');
    await page.keyboard.press('Enter');
    check('M3: Fix it goes to the words', await holds() === '2', await holds());
    check('L2: mid-tone words are fixed once and for all', /^All words are easy/.test(await line()), await line());
    await page.click('.ds-props [data-keep=bg]');
    check('M3: Background goes to its first field', await holds() === 'bg.photo', await holds());
    await put(page1([rect(1)]));
    await page.focus('.ds-holder [data-layer="1"]');
    await page.keyboard.press('Delete');
    check('M3: with the last layer gone, “Add words” has it', await holds() === 'text', await holds());

    // L2 at the limit.
    await put(page1([...Array.from({ length: 39 }, (_, i) => rect(i + 1)), words(50, { color: '#909090' })]));
    await page.click('#ds-contrast button');
    const said = await page.textContent('#ds-status');
    check('L2: at 40 layers no block is claimed', !/Added a block/.test(said) && /no room for a block/.test(said) && (await page.$$('.ds-holder .ds-layer')).length === 40 && /^All words/.test(await line()), `${said} ${await line()}`);
    await page.click('#ds-tab-add');
    await page.click('[data-add=text]');
    check('at 40 layers adding says why not', /40 layers at most/.test(await page.textContent('#ds-status')));

    // L1: a turned layer grows from the corner across from the handle.
    for (const turned of [30, 90, -140]) {
      await put(page1([rect(1, { x: 35, y: 30, w: 20, h: 0.8, r: turned })]));
      await page.focus('.ds-holder [data-layer="1"]');
      const corners = () => page.evaluate(() => { const n = document.querySelector('.ds-holder [data-layer="1"]'), m = new DOMMatrix(getComputedStyle(n).transform), b = n.getBoundingClientRect(), cx = b.x + b.width / 2, cy = b.y + b.height / 2; const at = (x, y) => { const p = m.transformPoint({ x: x * n.offsetWidth / 2, y: y * n.offsetHeight / 2 }); return { x: cx + p.x, y: cy + p.y }; }; return [at(-1, -1), at(1, 1)]; });
      const [a0, b0] = await corners();
      const long = Math.hypot(b0.x - a0.x, b0.y - a0.y), ux = (b0.x - a0.x) / long, uy = (b0.y - a0.y) / long;
      await page.mouse.move(b0.x, b0.y);
      await page.mouse.down();
      await page.mouse.move(b0.x + ux * 60, b0.y + uy * 60, { steps: 5 });
      await page.mouse.up();
      const [a1, b1] = await corners();
      check(`L1: turned ${turned}°, the far corner stays and the handle follows`, Math.hypot(a1.x - a0.x, a1.y - a0.y) < 2 && Math.hypot(b1.x - b0.x - ux * 60, b1.y - b0.y - uy * 60) < 4, JSON.stringify([a0, a1, b0, b1]));
    }

    // L3: Escape cancels a drag; other keys wait.
    await put(page1([rect(1, { x: 20, y: 20, w: 20 }), words(2, { color: '#101a21' })]));
    await page.focus('.ds-holder [data-layer="1"]');
    await page.keyboard.press('ArrowRight');
    const spot = () => page.$eval('.ds-holder [data-layer="1"]', (e) => `${e.style.left} ${e.style.top}`);
    const s0 = await spot();
    const rb = await (await page.$('.ds-holder [data-layer="1"]')).boundingBox();
    await page.mouse.move(rb.x + 60, rb.y + rb.height - 20);
    await page.mouse.down();
    await page.mouse.move(rb.x + 130, rb.y + rb.height + 10, { steps: 4 });
    const moving = await spot();
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Delete');
    check('L3: other keys are ignored during a drag', await spot() === moving && moving !== s0);
    await page.keyboard.press('Escape');
    check('L3: Escape puts it back', await spot() === s0, `${s0} ${await spot()}`);
    await page.mouse.move(rb.x + 200, rb.y + 90);
    await page.mouse.up();
    check('L3: and the rest of the drag does nothing', await spot() === s0);

    // L4: Ctrl+Z after a slider, a menu, a tick and a color.
    await page.focus('.ds-holder [data-layer="1"]');
    const drawn = () => page.$eval('.ds-holder', (n) => n.innerHTML.replace(/ ?ds-chosen/g, ''));
    for (const [what, act] of [['a slider', async () => { await page.focus('.ds-props [name="l1.op"]'); await page.keyboard.press('Home'); }], ['a menu', async () => { await page.focus('.ds-props [name="l1.blend"]'); await page.selectOption('.ds-props [name="l1.blend"]', 'multiply'); }], ['a color', async () => { await page.focus('.ds-props [name="l1.color"]'); await page.fill('.ds-props [name="l1.color"]', '#00ff00'); }]]) {
      const was = await drawn();
      await act();
      const changed = await drawn() !== was;
      await page.keyboard.press('Control+z');
      check(`L4: Ctrl+Z undoes ${what}`, changed && await drawn() === was);
      check(`L4: and ${what} keeps the focus`, /^l1\./.test(await holds()), await holds());
    }
    await page.click('.ds-props [data-keep=bg]');
    await page.keyboard.press('Space');
    const ticked = !!(await page.$('.ds-holder .ds-bg'));
    await page.keyboard.press('Control+z');
    check('L4: Ctrl+Z undoes a tick', ticked && !(await page.$('.ds-holder .ds-bg')));

    // L5: the handles are no stop for Tab.
    await page.focus('.ds-holder [data-layer="2"]');
    const stops = [];
    for (let i = 0; i < 6; i++) { await page.keyboard.press('Tab'); stops.push(await page.evaluate(() => document.activeElement.className)); }
    check('L5: Tab never stops on a handle', !stops.some((c) => /ds-handle/.test(c)), stops.join(', '));

    // L6: names follow the words.
    await page.focus('.ds-holder [data-layer="2"]');
    await page.fill('.ds-props textarea', 'Renamed while typing');
    check('L6: the heading and the list follow the words', /Renamed while/.test(await page.textContent('.ds-props h2')) && /Renamed while/.test(await page.textContent('#ds-panel-layers')));

    // L7: a lost answer, and one that never comes.
    await page.route('**/admin/designs/*', async (route) => { if (route.request().method() !== 'POST') return route.continue(); await route.fetch(); await route.abort(); }, { times: 1 });
    await page.click('#ds-save');
    await page.waitForFunction(() => /Could not save/.test(document.getElementById('ds-status').textContent));
    await page.click('#ds-save');
    await page.waitForFunction(() => /Design saved|saved this design/.test(document.getElementById('ds-status').textContent));
    check('L7: after a lost answer the next save works', /Design saved/.test(await page.textContent('#ds-status')), await page.textContent('#ds-status'));
    await page.clock.install();
    await page.fill('.ds-props textarea', 'Waiting for an answer');
    await page.route('**/admin/designs/*', () => {}, { times: 1 });
    await page.click('#ds-save');
    await page.clock.runFor(31_000);
    check('L7: a save without an answer ends', await page.waitForFunction(() => /Could not save/.test(document.getElementById('ds-status').textContent), null, { timeout: 5000 }).then(() => true, () => false));

    // L10: headings have room above.
    await page.goto(`${BASE}/admin/designs/${rid}`);
    await page.waitForSelector('.ds-live');
    const close = [];
    for (const tab of ['add', 'ideas', 'layers', 'settings']) {
      await page.click(`#ds-tab-${tab}`);
      close.push(...await page.$$eval(`#ds-panel-${tab} h2`, (hs, name) => hs.map((h) => { const up = h.previousElementSibling ?? document.querySelector('.ds-tabs'); return [name, h.textContent, h.getBoundingClientRect().top - up.getBoundingClientRect().bottom]; }), tab));
    }
    check('L10: every heading has room above it', close.length >= 5 && close.every(([, , gap]) => gap >= 12), JSON.stringify(close));

    // M5: a photo used by many pictures is fetched once.
    const asked = [];
    page.on('request', (r) => { if (/\/api\/admin\/photos\//.test(r.url())) asked.push(r.url()); });
    await page.goto(`${BASE}/admin/designs?draft=${draftId}`);
    await page.evaluate(async () => { for (let y = 0; y < document.documentElement.scrollHeight; y += 300) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); } });
    await page.waitForLoadState('networkidle');
    check('M5: each photo is fetched once for the whole page', asked.length > 0 && new Set(asked).size === asked.length, asked.join(' '));
    // M6 in the editor.
    await put(page1([{ ...base, id: 1, type: 'photo', key, h: 0.75, z: 1, px: 50, py: 50, mask: 'rect', border: 0, x: 10, y: 10, w: 40 }]));
    run('UPDATE draft_photos SET media_key = ? WHERE draft_id = ? AND media_key = ?', 'swapped', draftId, key);
    run('INSERT INTO draft_photo_key_aliases (old_key, new_key, draft_id) VALUES (?, ?, ?)', key, 'swapped', draftId);
    await page.goto(`${BASE}/admin/designs/${rid}`);
    await page.focus('.ds-holder [data-layer="1"]');
    check('M6: the Picture menu names a replaced photo', await page.inputValue('[name="l1.key"]') === 'swapped' && !(await page.textContent('[name="l1.key"]')).includes('gone'));
    run('UPDATE draft_photos SET media_key = ? WHERE draft_id = ? AND media_key = ?', key, draftId, 'swapped');
    run('DELETE FROM draft_photo_key_aliases WHERE draft_id = ?', draftId);

    // R1: the photo is replaced, the design opened, and then the photo deleted from the story.
    const row = one('SELECT * FROM draft_photos WHERE draft_id = ? AND media_key = ?', draftId, key);
    await put(page1([{ ...base, id: 1, type: 'photo', key, h: 0.75, z: 1, px: 50, py: 50, mask: 'rect', border: 0, x: 10, y: 10, w: 40 }, words(2, { color: '#101a21', y: 80 })]));
    run('UPDATE draft_photos SET media_key = ? WHERE id = ?', 'swapped2', row.id);
    run('INSERT INTO draft_photo_key_aliases (old_key, new_key, draft_id) VALUES (?, ?, ?)', key, 'swapped2', draftId);
    await page.goto(`${BASE}/admin/designs/${rid}`);
    await page.waitForSelector('.ds-live');
    run('DELETE FROM draft_photo_key_aliases WHERE draft_id = ?', draftId);
    run('UPDATE draft_photos SET draft_id = ? WHERE id = ?', bare, row.id); // away from this story
    await page.focus('.ds-holder [data-layer="2"]');
    await page.fill('[name="l2.text"]', 'Changed after the photo went');
    await page.click('#ds-save');
    await page.waitForFunction(() => /saved/i.test(document.getElementById('ds-status').textContent) && !/Saving/.test(document.getElementById('ds-status').textContent));
    const stored = designRow(rid).data;
    check('R1: a design whose photo was replaced and then deleted can still be saved', stored.includes('Changed after the photo went') && !stored.includes('swapped2'), await page.textContent('#ds-status'));
    check('R1: and what happened is said', /not in the story any more/.test(await page.textContent('#ds-status')));
    check('R1: the page agrees with what was stored', await page.$eval('.ds-holder [data-layer="1"]', (e) => !e.querySelector('img')));
    await page.click('#ds-save');
    check('R1: the next save is an ordinary one', await page.waitForFunction(() => document.getElementById('ds-status').textContent === 'Design saved.', null, { timeout: 5000 }).then(() => true, () => false));
    run('UPDATE draft_photos SET draft_id = ?, media_key = ? WHERE id = ?', draftId, key, row.id);

    // R2: a window resized while the page is scrolled leaves the design its size.
    await page.setViewportSize({ width: 1280, height: 720 });
    await put(page1([words(1)]));
    await page.focus('.ds-holder [data-layer="1"]');
    const wide = () => page.$eval('.ds-board', (e) => Math.round(e.getBoundingClientRect().width));
    const w0 = await wide();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const moved = await page.evaluate(() => scrollY);
    await page.setViewportSize({ width: 1281, height: 720 });
    await page.waitForTimeout(200);
    check('R2: resizing while scrolled keeps the design’s size', moved > 50 && Math.abs((await wide()) - w0) <= 2, `${w0} ${await wide()} scrolled ${moved}`);
    run('DELETE FROM designs WHERE id = ?', rid);
    await context.close();
  }

  // ---- touch ----
  section('touch');
  {
    const tid = await make('collage', 'Touch');
    const { context, page } = await open('admin', { width: 390, height: 780, hasTouch: true, isMobile: true });
    await page.goto(`${BASE}/admin/designs/${tid}`);
    await page.waitForSelector('.ds-live');
    const title = JSON.parse(designRow(tid).data).layers.find((l) => l.role === 'title');
    const layer = await page.$(`.ds-holder [data-layer="${title.id}"]`);
    await layer.scrollIntoViewIfNeeded();
    const cdp = await context.newCDPSession(page);
    const swipe = async (x, y, dx, dy) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let i = 1; i <= 10; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (dx * i) / 10, y: y + (dy * i) / 10 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(600);
    };
    const box = await layer.boundingBox();
    const left = () => page.$eval(`.ds-holder [data-layer="${title.id}"]`, (e) => parseFloat(e.style.top));
    const top0 = await left(), y0 = await page.evaluate(() => scrollY);
    await swipe(box.x + 15, box.y + 10, 0, 40);
    check('a finger drags a layer and the page does not scroll', (await left()) > top0 + 3 && (await page.evaluate(() => scrollY)) === y0, `${top0} ${await left()}`);
    const after = await left();
    // A place to swipe that is no layer: a layer keeps the finger for itself.
    const from = { x: 195, y: await page.evaluate(() => { for (let y = innerHeight - 30; y > 200; y -= 20) if ([-60, -30, 0, 30].every((d) => !document.elementFromPoint(195, y + d)?.closest('.ds-layer, .ds-handle'))) return y; return 0; }) };
    const s0 = await page.evaluate(() => scrollY);
    await swipe(from.x, from.y, 0, -200);
    check('swiping elsewhere scrolls and moves nothing', (await page.evaluate(() => scrollY)) > s0 && (await left()) === after, `${s0} ${await page.evaluate(() => scrollY)} ${JSON.stringify(from)} ${await page.evaluate(([x, y]) => `${document.elementFromPoint(x, y)?.outerHTML.slice(0, 100)} ${document.documentElement.scrollHeight}`, [from.x, from.y])}`);
    // R3: a layer past the right edge, chosen, does not widen the page.
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 780 });
      for (const l of JSON.parse(designRow(tid).data).layers) {
        await page.evaluate((id) => document.querySelector(`.ds-holder [data-layer="${id}"]`).focus(), l.id);
        const over = await page.evaluate(() => { window.scrollTo(200, scrollY); const x = scrollX; window.scrollTo(0, scrollY); return [x, document.documentElement.scrollWidth - document.documentElement.clientWidth]; });
        if (over[0] || over[1]) check(`R3: layer ${l.id} at ${width}px does not widen the page`, false, over.join());
      }
    }
    check('R3: no chosen layer widens the page', await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    // R4: Save and its status stay with the design.
    await page.click('#ds-tab-ideas');
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const seen = await page.evaluate(() => ['ds-save', 'ds-status'].map((id) => { const r = document.getElementById(id).getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight; }).concat(document.querySelector('.ds-stage').getBoundingClientRect().height <= innerHeight * 0.56));
    check('R4: at the end of a long tab Save and its status are in view, and the design takes about half', seen.every(Boolean), seen.join());
    // R5: the page keeps still until the finger lifts.
    const target = await page.$(`.ds-holder [data-layer="${title.id}"]`);
    await page.evaluate((id) => { const e = document.querySelector(`.ds-holder [data-layer="${id}"]`); e.focus(); e.blur(); }, title.id); // another layer is the chosen one
    await page.click('#ds-tab-ideas');
    const pick = JSON.parse(designRow(tid).data).layers.find((l) => l.role === 'summary');
    const spot = await page.$eval(`.ds-holder [data-layer="${pick.id}"]`, (e) => { const r = e.getBoundingClientRect(); return { x: r.left + 8, y: r.top + 6 }; });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const at = await page.evaluate(() => scrollY), touch = await page.$eval(`.ds-holder [data-layer="${pick.id}"]`, (e) => { const r = e.getBoundingClientRect(); return { x: r.left + 8, y: r.top + 6 }; });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touch] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: touch.x + 12, y: touch.y + 12 }] });
    await page.waitForTimeout(100);
    const during = await page.evaluate(() => scrollY);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(150);
    check('R5: starting a drag does not move the page; the settings come when the finger lifts', at > 0 && during === at && await page.getAttribute('#ds-tab-settings', 'aria-selected') === 'true', `${at} ${during} ${JSON.stringify(spot)} ${!!target}`);
    await context.close();
  }

  // ---- every idea, in every size, with a short and a long title ----
  section('words that fit');
  const long = addDraft(LONG);
  run('UPDATE drafts SET dek = ? WHERE id = ?', LONG_SUMMARY, long);
  await addPhoto('admin', long);
  const short = addDraft('Harvest supper');
  await addPhoto('admin', short);
  {
    const { context, page } = await open('admin');
    for (const [label, draft] of [['short', short], ['long', long]]) {
      for (const idea of Object.keys(D.IDEAS)) {
        const did = Number((await create('admin', draft, `idea:${idea}`, `${label} ${idea}`)).loc.split('/').pop());
        await page.goto(`${BASE}/admin/designs/${did}`);
        await page.waitForSelector('.ds-live');
        await page.evaluate(() => document.fonts.ready);
        for (const size of D.EDITOR_SIZES) {
          await page.click(`[data-size-choice=${size}]`);
          await page.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map((i) => i.decode().catch(() => {}))); });
          const wrong = await page.evaluate(() => {
            const canvas = document.querySelector('.ds-holder .ds-canvas').getBoundingClientRect();
            const out = [], boxes = [];
            const data = [...document.querySelectorAll('.ds-holder .ds-layer .ds-words')];
            for (const el of data) {
              const node = el.firstChild;
              const big = getComputedStyle(el).mixBlendMode === 'normal' && el.parentElement.style.mixBlendMode === 'normal';
              if (!node) continue;
              const word = /\S+/g;
              let m, rects = [];
              while ((m = word.exec(node.textContent))) {
                const range = document.createRange();
                range.setStart(node, m.index); range.setEnd(node, m.index + m[0].length);
                const found = [...range.getClientRects()].filter((r) => r.width > 1);
                if (big && new Set(found.map((r) => Math.round(r.top))).size > 1 && !m[0].includes('-')) out.push(`broken word ${m[0]}`);
                rects.push(...found);
              }
              if (!big) continue;
              // The ink, not the line box: a line box reaches a little above and below its letters.
              rects = rects.map((r) => ({ left: r.left, right: r.right, top: r.top + r.height * 0.22, bottom: r.bottom - r.height * 0.22, text: node.textContent.slice(0, 20) }));
              for (const r of rects) if (r.left < canvas.left - 1 || r.right > canvas.right + 1 || r.top < canvas.top - 1 || r.bottom > canvas.bottom + 1) { out.push(`cut: ${r.text}`); break; }
              boxes.push(rects);
            }
            for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
              if (boxes[i].some((a) => boxes[j].some((b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1))) out.push(`overlap: ${boxes[i][0].text} / ${boxes[j][0].text}`);
            }
            return out;
          });
          check(`${idea} ${size} ${label} title: no word cut, broken or laid over another`, wrong.length === 0, wrong.join('; '));
          if (size === 'wide' || size === 'phone') await shot(await page.$('.ds-holder'), `idea-${idea}-${size}-${label}`);
          else if (label === 'long') await shot(await page.$('.ds-holder'), `idea-${idea}-${size}-${label}`);
        }
      }
      // Designs are capped a story, so make room for the next round.
      run('DELETE FROM designs WHERE draft_id IN (?, ?)', short, long);
    }
    await context.close();
  }

  // ---- widths, dark, targets, axe ----
  section('widths');
  {
    const wid = await make('split', 'Widths');
    for (const width of [360, 390, 768, 1280]) {
      const { context, page } = await open('admin', { width, height: 800, reducedMotion: 'reduce' });
      for (const [name, url] of [['list', '/admin/designs'], ['story', `/admin/designs?draft=${draftId}`], ['templates', '/admin/designs/templates'], ['editor', `/admin/designs/${wid}`], ['tall', `/admin/designs/${wid}?size=tall`]]) {
        await page.goto(BASE + url);
        if (name === 'editor' || name === 'tall') await page.waitForSelector('.ds-live');
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        check(`${width}: ${name} does not scroll sideways`, over <= 0, `${over}`);
        const small = await page.$$eval('main :is(button, .ds-chip, .ds-links a, input:not([type=hidden], [type=checkbox], [type=radio]), select, .ds-check, .ds-pick > span:last-child)', (nodes) => nodes.filter((n) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !n.closest('.visually-hidden') && !n.classList.contains('visually-hidden') && r.height < 43.5; }).map((n) => `${n.tagName}.${n.className} ${n.textContent.trim().slice(0, 20)}`));
        check(`${width}: ${name} has 44px targets`, small.length === 0, small.slice(0, 5).join(' | '));
        await shot(page, `${name}-${width}`, { fullPage: width !== 1280 });
        if (width === 390 || width === 1280) await axeCheck(page, `${name} at ${width}`);
      }
      await context.close();
    }
    // Dark is the new dashboard's: the person's own choice, on every page of Studio.
    run("UPDATE users SET new_dashboard = 1, color_scheme = 'dark' WHERE id = ?", PEOPLE.admin.id);
    for (const [width, height] of [[360, 740], [390, 844], [768, 1024], [1024, 768], [1280, 800], [1440, 900], [1920, 1080]]) {
      for (const scheme of ['dark', 'light']) {
        run('UPDATE users SET color_scheme = ? WHERE id = ?', scheme, PEOPLE.admin.id);
        const { context, page } = await open('admin', { width, height });
        for (const [name, url] of [['editor', `/admin/designs/${wid}`], ...(scheme === 'dark' ? [['list', '/admin/designs'], ['story', `/admin/designs?draft=${draftId}`]] : [])]) {
          await page.goto(BASE + url);
          if (name === 'editor') { await page.waitForSelector('.ds-live'); await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(150); }
          const light = await page.evaluate(() => { const [r, g, b] = getComputedStyle(document.body).backgroundColor.match(/\d+/g).map(Number); return (r + g + b) / 3; });
          check(`new dashboard, ${width} ${scheme}: ${name} is ${scheme}`, scheme === 'dark' ? light < 70 : light > 200, `${light}`);
          await shot(page, `new-${name}-${width}-${scheme}`);
          if (scheme === 'dark' && (width === 390 || width === 1280)) await axeCheck(page, `${name}, dark at ${width}`);
        }
        await page.goto(`${BASE}/admin/designs/${wid}`);
        await page.waitForSelector('.ds-live');
        await page.locator('.ds-holder .ds-layer').nth(1).focus();
        await page.waitForTimeout(100);
        await shot(page, `new-chosen-${width}-${scheme}`);
        if (scheme === 'dark' && (width === 390 || width === 1280)) await axeCheck(page, `a layer’s settings, dark at ${width}`);
        await context.close();
      }
    }
    run("UPDATE users SET new_dashboard = 0, color_scheme = 'device' WHERE id = ?", PEOPLE.admin.id);
    const { context, page } = await open('editor', { width: 1280, height: 900 });
    await page.goto(`${BASE}/admin/drafts/${draftId}`);
    check('the classic editor has the Designs link', await page.isVisible('#designs-link'));
    await page.click('[data-canvas-toggle]');
    await page.waitForSelector('#canvas-editor:not([hidden])');
    await page.waitForTimeout(800);
    check('the new editor has it too', await page.isVisible('#designs-link'));
    await shot(page, 'new-editor');
    await context.close();
  }
  check('no script errors', errors.length === 0, errors.slice(0, 5).join(' | '));
}

// ================= run =================
try {
  if (ONLY.includes('rules')) rules();
  if (ONLY.includes('old')) await oldRelease();
  if (ONLY.includes('server') || ONLY.includes('browser')) await serverChecks();
  if (ONLY.includes('browser')) await browserChecks();
} finally {
  await browser?.close();
  await stop();
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
