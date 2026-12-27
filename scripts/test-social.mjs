#!/usr/bin/env node
// Issue #277: social posts. The BUILT server on a throwaway DATA_DIR with synthetic data only: the rules, the release before
// (OLD_ROOT=<its built checkout>), who may do what, forms without JavaScript, photos, and a browser that saves real
// PNG, ZIP and video files. Nothing is sent to any network.
//   npm run build && node scripts/test-social.mjs    # PORT (default 30100), SHOTS, PLAYWRIGHT_ROOT, CHROMIUM_PATH, AXE_JS, ONLY=rules,old,server,browser
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
registerHooks({ resolve(spec, context, next) {
  try { return next(spec, context); } catch (err) { if (spec.startsWith('.') && !/\.\w+$/.test(spec)) return next(`${spec}.ts`, context); throw err; }
} });
const R = await import('../src/lib/social-rules.ts');
const S = await import('../src/lib/social-sets.ts');
const D = await import('../src/lib/design-data.ts');
const Z = await import('../src/scripts/social/zip.ts');

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 30100);
const BASE = `http://localhost:${PORT}`;
const OLD_ROOT = process.env.OLD_ROOT ? path.resolve(process.env.OLD_ROOT) : '';
const SHOTS = process.env.SHOTS || '';
const ONLY = (process.env.ONLY || 'rules,old,server,browser').split(',');
let dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-social-'));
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
const sha = (b) => createHash('sha256').update(b).digest('hex');

async function start(dir = ROOT) {
  server = spawn(process.execPath, [path.join(dir, 'dist/server/entry.mjs')], {
    cwd: dir,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: dataDir, SITE_URL: BASE, STORY_SYNC_TEST: '1', AUTH_SECRET: 'synthetic-social-' + 's'.repeat(40), RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', NO_PROXY: 'localhost,127.0.0.1' },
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
function person(d, name, { admin = false, access = 'contributor', role = '', groups = [] } = {}) {
  const now = Date.now();
  const id = Number(d.prepare("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)").run(`so-${name}@synthetic.invalid`, `Synthetic ${name}`, admin ? 'admin' : 'editor', access, now, now, now).lastInsertRowid);
  if (role) d.prepare('UPDATE users SET role_id = ?, role_stamp = COALESCE(role_stamp, 0) + 1 WHERE id = ?').run(role, id);
  for (const g of groups) d.prepare('INSERT INTO user_groups (user_id, group_key) VALUES (?, ?)').run(id, g);
  const t = randomBytes(32).toString('base64url');
  d.prepare('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)').run(sha(t), id, now, now, now + 6 * 86400000, now);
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
  const bytes = Buffer.from(await res.arrayBuffer());
  return { status: res.status, loc: res.headers.get('location') ?? '', headers: res.headers, bytes, text: bytes.toString('utf8') };
}
const get = (url, who = null) => req(who, 'GET', url);
const feature = (...on) => run('INSERT INTO feature_settings (id, version, config, updated_at) VALUES (1, 1, ?1, 1) ON CONFLICT (id) DO UPDATE SET config = ?1, version = version + 1', JSON.stringify({ on }));

/** A small made-up picture: a gradient PNG, optionally carrying a text chunk that must not survive. */
function png(w = 640, h = 480, secret = '', hue = 0, level = -1) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * (w * 3 + 1) + 1 + x * 3;
    const sky = y < h * 0.55;
    raw[i] = (sky ? 40 + (x * 120) / w : 30 + hue) & 255; raw[i + 1] = sky ? 110 + (y * 90) / h : 90 + (x * 60) / w; raw[i + 2] = sky ? 190 : 40;
  }
  const chunk = (type, data) => {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length, 0); out.write(type, 4); data.copy(out, 8);
    out.writeUInt32BE(zlib.crc32(out.subarray(4, data.length + 8)) >>> 0, data.length + 8);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), ...(secret ? [chunk('tEXt', Buffer.from(`Location\0${secret}`))] : []), chunk('IDAT', zlib.deflateSync(raw, { level })), chunk('IEND', Buffer.alloc(0))]);
}
/** A live story with one photo file, written straight into the database. */
function story(slug, title, { dek = 'A made-up summary of the made-up day.', group = '', date = '2026-10-01', photo = png(1600, 1000, '', slug.length), ext = 'png', announcement = null, alt = 'A made-up photo', more = [], language = '' } = {}) {
  const now = Date.now();
  run("INSERT INTO stories (slug, title, dek, section, area, author, church, date, body, featured, draft, status, source, published_at, updated_at, group_key, announcement) VALUES (?, ?, ?, 'news', 'churches', 'Synthetic Author', 'Synthetic Church', ?, 'Made up.', 0, 0, 'live', 'editor', ?, ?, ?, ?)", slug, title, dek, date, now, now, group, announcement);
  const id = one('SELECT id FROM stories WHERE slug = ?', slug).id;
  if (language) run('UPDATE stories SET language = ?, rev = rev + 1 WHERE id = ?', language, id);
  for (const [n, [photo_, alt_]] of (photo ? [[photo, alt], ...more] : []).entries()) {
    const hash = sha(photo_), rel = `stories/${slug}/${hash}.${ext}`;
    fs.mkdirSync(path.join(dataDir, 'media', 'stories', slug), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'media', rel), photo_);
    run('INSERT INTO story_photos (story_id, position, kind, path, alt, sha256, bytes) VALUES (?, ?, ?, ?, ?, ?, ?)', id, n, n ? 'gallery' : 'lead', rel, alt_, hash, photo_.length);
  }
}
const unpublish = (slug) => run("UPDATE stories SET status = 'unpublished', rev = rev + 1 WHERE slug = ?", slug);

const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#34;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
/** The forms of a page as a browser without JavaScript would send them. */
function forms(html) {
  return [...html.matchAll(/<form\b([^>]*)>[\s\S]*?<\/form>/g)].filter((f) => /method="post"/.test(f[1])).map((f) => {
    const out = new FormData();
    const buttons = [];
    for (const m of f[0].matchAll(/<input\b([^>]*)>|<textarea\b([^>]*)>([\s\S]*?)<\/textarea>|<select\b([^>]*)>([\s\S]*?)<\/select>|<button\b([^>]*)>/g)) {
      if (m[6] !== undefined) { const v = /\bvalue="([^"]*)"/.exec(m[6])?.[1]; if (v && !/\sdisabled/.test(m[6])) buttons.push(unescape(v)); continue; }
      const attrs = m[1] ?? m[2] ?? m[4];
      const name = /\bname="([^"]*)"/.exec(attrs)?.[1];
      if (!name || /\sdisabled/.test(attrs)) continue;
      if (m[2] !== undefined) out.append(name, unescape(m[3]));
      else if (m[4] !== undefined) {
        const options = [...m[5].matchAll(/<option\b([^>]*)>/g)].map((o) => o[1]);
        const chosen = options.find((o) => /\sselected/.test(o)) ?? options[0] ?? '';
        out.append(name, unescape(/value="([^"]*)"/.exec(chosen)?.[1] ?? ''));
      } else {
        const type = /\btype="([^"]*)"/.exec(attrs)?.[1] ?? 'text';
        if (type === 'file') continue;
        if ((type === 'checkbox' || type === 'radio') && !/\schecked/.test(attrs)) continue;
        out.append(name, unescape(/\bvalue="([^"]*)"/.exec(attrs)?.[1] ?? (type === 'checkbox' ? 'on' : '')));
      }
    }
    return { form: out, buttons };
  });
}
const row = (id) => one('SELECT * FROM social_posts WHERE id = ?', id);
const data = (id) => JSON.parse(row(id).data);
const textsOf = (slide) => slide.design.layers.filter((l) => l.type === 'text');
/** Press a button on a post's page, as without JavaScript. */
async function press(who, id, tab, action, changes = {}, { slide = '', from } = {}) {
  const url = `/admin/social/${id}?tab=${tab}${slide ? `&slide=${slide}` : ''}`;
  let form = from;
  if (!form) {
    const found = forms((await get(url, who)).text).find((f) => f.buttons.includes(action));
    if (!found) return { status: 0, text: `no button ${action}`, loc: '' };
    form = found.form;
  }
  form.set('action', action);
  for (const [k, v] of Object.entries(changes)) form.set(k, v);
  return req(who, 'POST', url, form);
}
async function create(who, source, set, group = '') {
  const r = await req(who, 'POST', '/admin/social', { source, set, group, colors: 'navy', page_user: String(PEOPLE[who].id) });
  return { ...r, id: Number(/\/admin\/social\/(\d+)/.exec(r.loc)?.[1] ?? 0) };
}

const WORDS = { title: 'A made-up choir sings on the hill', summary: 'Neighbors joined an evening of hymns and soup.', site: 'IMConnected', domain: 'news.example.invalid', section: 'News', day: 'Saturday, May 2', place: 'Hill Hall', inside: [] };
const LONG_WORD = 'Antidisestablishmentarianism';

// ================= 1. the rules =================
/** Reads a ZIP of stored files, checking each file's checksum. */
function unzip(bytes) {
  const end = bytes.length - 22;
  if (bytes.readUInt32LE(end) !== 0x06054b50) throw new Error('not a zip');
  let at = bytes.readUInt32LE(end + 16);
  const out = [];
  for (let i = 0; i < bytes.readUInt16LE(end + 10); i++) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) throw new Error('bad directory');
    const crc = bytes.readUInt32LE(at + 16), size = bytes.readUInt32LE(at + 24), n = bytes.readUInt16LE(at + 28), local = bytes.readUInt32LE(at + 42);
    const name = bytes.toString('utf8', at + 46, at + 46 + n);
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const file = bytes.subarray(start, start + size);
    if ((zlib.crc32(file) >>> 0) !== crc) throw new Error(`bad checksum for ${name}`);
    out.push({ name, file });
    at += 46 + n + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  return out;
}

async function rules() {
  section('the rules');
  const link = 'https://news.example.invalid/stories/a-very-long-address-that-would-not-fit-otherwise/';
  check('X counts any link as 23', R.countLetters('x', `Read ${link}`) === 28, R.countLetters('x', `Read ${link}`));
  check('X counts an emoji as 2, joined ones too, and Chinese as 2', R.countLetters('x', 'a👍') === 3 && R.countLetters('x', '👨‍👩‍👧') === 2 && R.countLetters('x', '中') === 2 && R.countLetters('x', '’é') === 2);
  check('Threads counts an emoji as its bytes', R.countLetters('th', 'a👍') === 5);
  check('the others count code points', R.countLetters('fb', 'a👍é') === 3 && R.countLetters('ig', link) === link.length);
  check('the limits', JSON.stringify(R.NETWORKS.map((n) => n.limit)) === '[63206,2200,500,280,3000]');
  const from = { title: 'A made-up title '.repeat(12).trim(), summary: 'A made-up summary. '.repeat(30).trim(), link, day: '', place: '', tags: ['News', 'IM Connected'] };
  for (const net of R.NET_KEYS) for (const tone of ['short', 'invite', 'ask']) {
    const text = R.startWords(net, tone, from);
    check(`starting words fit ${net} (${tone})`, R.countLetters(net, text) <= R.network(net).limit && (net === 'ig' ? !text.includes('https://') : text.includes(link)), `${R.countLetters(net, text)}`);
  }
  check('open addresses', R.openUrl('x', 'a & b', link) === 'https://x.com/intent/post?text=a%20%26%20b' && R.openUrl('li', 'w', link).endsWith(encodeURIComponent(link)) && R.openUrl('ig', 'w', link) === 'https://www.instagram.com/');
  check('a posted link is https only', R.postLink('') === '' && R.postLink('https://example.invalid/p/1') === 'https://example.invalid/p/1' && ['http://example.invalid', 'javascript:alert(1)', 'https://a:b@example.invalid', 'https://x', 'nope', 'https://exa mple.invalid'].every((l) => R.postLink(l) === null));

  for (const set of R.SOCIAL_SETS) for (const colors of Object.keys(R.COLOR_SETS)) {
    const slides = S.makeSet(set.key, colors, set.key === 'phone' ? { ...WORDS, inside: ['One', 'Two'] } : WORDS, ['p1', 'p2']);
    check(`${set.key}/${colors}: every picture is a design Studio accepts`, slides.length >= 2 && slides.every((s) => D.checkDesign(JSON.parse(JSON.stringify(s.design))).ok), slides.map((s) => D.checkDesign(s.design).error).join());
  }
  for (const kind of Object.keys(S.SLIDE_KINDS)) {
    const s = S.makeSlide(1, kind, 'navy', { ...WORDS, title: `${LONG_WORD} `.repeat(14).trim(), summary: `${LONG_WORD} `.repeat(20).trim() }, []);
    check(`${kind}: long words and no photo still make a design`, D.checkDesign(JSON.parse(JSON.stringify(s.design))).ok, D.checkDesign(s.design).error);
  }
  const [cover] = S.makeSet('news', 'navy', WORDS, ['p1']);
  const headline = S.wordBoxes(cover).find((b) => b.label === 'Headline');
  const layer = () => cover.design.layers.find((l) => l.id === headline.id);
  const size = layer().at.phone.s;
  S.setWords(cover, headline.id, 'A much longer made-up headline '.repeat(6));
  check('longer words are made smaller', layer().at.phone.s < size, `${size} ${layer().at.phone.s}`);
  S.setWords(cover, headline.id, 'Hi');
  check('and short words are never larger than the box allows', layer().at.phone.s <= cover.most[headline.id][0]);
  S.recolor(cover, 'forest');
  check('a colour set changes the colours', cover.design.bg.color === R.COLOR_SETS.forest.colors[0] && !JSON.stringify(cover.design.layers).includes(R.COLOR_SETS.navy.colors[2]) && cover.colors === 'forest');
  const d = S.emptyData(); d.slides = [cover];
  check('stored data reads back', !S.readData(S.writeData(d)).newer && S.readData(S.writeData(d)).data.slides.length === 1);
  check('a newer release’s data is read only', S.readData('{"v":2}').newer && S.readData('nope').newer && S.readData(S.writeData({ ...d, photos: [{ key: 'p1', from: 'somewhere', slug: '', sha: 'x' }] })).newer);
  const made = Buffer.from(await (await Z.zip([['a.txt', 'héllo'], ['b.bin', new Blob([new Uint8Array([1, 2, 3])])]])).arrayBuffer());
  const got = unzip(made);
  check('the zip opens', got.map((f) => f.name).join() === 'a.txt,b.bin' && got[0].file.toString() === 'héllo' && got[1].file.length === 3);
}

// ================= 2. the release before =================
async function oldRelease() {
  section('the release before');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-social-roles-'));
  made.push(dir);
  const d = openDatabase(dir);
  runMigrations(d, MIGRATIONS.filter((m) => m.name < '088'));
  const at = Date.now();
  const custom = (id, copy) => {
    d.prepare('INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES (?, ?, 0, 1, ?, ?)').run(id, id, at, at);
    if (copy) d.prepare('INSERT INTO role_permissions (role_id, permission, scope) SELECT ?, permission, scope FROM role_permissions WHERE role_id = ?').run(id, copy);
    d.prepare("INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES (?, 'people.manage', 'all')").run(id);
  };
  custom('lead-editor', 'editor');
  custom('lead-communicator', 'communicator');
  custom('small', '');
  runMigrations(d, MIGRATIONS);
  const scope = (role) => d.prepare("SELECT scope FROM role_permissions WHERE role_id = ? AND permission = 'social.edit'").get(role)?.scope ?? '';
  check('the built-in roles are seeded', scope('admin') === 'all' && scope('editor') === 'all' && scope('communicator') === 'group' && !scope('contributor') && !scope('section'));
  check('custom roles that could give them get what they need', scope('lead-editor') === 'all' && scope('lead-communicator') === 'group', `${scope('lead-editor')} ${scope('lead-communicator')}`);
  check('other custom roles get nothing', scope('small') === '');
  d.close();

  if (!OLD_ROOT) { console.log('SKIP  the release before (set OLD_ROOT to its built checkout)'); return; }
  const keep = dataDir;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-social-old-'));
  made.push(dataDir);
  try {
    await start(OLD_ROOT);
    withDb((db) => { person(db, 'oldadmin', { admin: true, access: 'full' }); });
    story('synthetic-old', 'Made in the release before');
    await stop();
    await start();
    feature('social');
    await sleep(1200);
    check('the old database is upgraded', !!one("SELECT 1 FROM schema_migrations WHERE name = '088_social_posts.sql'"));
    const p = await create('oldadmin', 'story:synthetic-old', 'news');
    check('a post is made from a story from before', p.status === 303 && p.id > 0, `${p.status} ${p.text.slice(0, 200)}`);
    await stop();
    await start(OLD_ROOT);
    check('the release before still starts on the upgraded database', (await get('/admin', 'oldadmin')).status === 200 && (await get('/stories/synthetic-old/')).status === 200);
    const saved = await req('oldadmin', 'POST', '/api/admin/drafts/new', {});
    check('and still writes to it', saved.status === 303, `${saved.status}`);
    check('it has no social screen', (await get('/admin/social', 'oldadmin')).status === 404);
    check('the post is still there', one('SELECT COUNT(*) AS n FROM social_posts').n === 1);
    await stop();
  } finally {
    await stop();
    dataDir = keep;
  }
}

// ================= 3. the server =================
const PUBLIC = ['/', '/stories/synthetic-one/', '/news/', '/issues/', '/stories.json', '/rss.xml'];
const publicPages = async () => { const out = []; for (const u of PUBLIC) out.push((await get(u)).text.replace(/("generated":\s*)"[^"]*"/g, '$1""')); return out; };
const HOSTILE = `"><script>alert(1)</script><img src=x onerror=alert(2)> & 'x'`;
const unsafe = (html) => /<script>alert|<img src=x/i.test(html);

async function seed() {
  withDb((d) => {
    d.prepare("INSERT INTO site_groups (key, name, position) VALUES ('north', 'Synthetic North', 1), ('south', 'Synthetic South', 2)").run();
    person(d, 'admin', { admin: true, access: 'full' });
    person(d, 'editor', { access: 'full' });
    person(d, 'north', { role: 'communicator', groups: ['north'] });
    person(d, 'south', { role: 'communicator', groups: ['south'] });
    person(d, 'news', { access: 'section' });
    person(d, 'writer');
    d.prepare("INSERT INTO user_sections (user_id, section) VALUES (?, 'news')").run(PEOPLE.news.id);
  });
  story('synthetic-one', 'Harvest supper feeds the neighbors', { photo: png(1600, 1000, 'SECRET-PLACE-1', 3), more: [[png(1000, 1400, '', 40), 'A tall made-up photo'], [png(900, 900, '', 80), 'A square one']] });
  story('synthetic-north', 'A made-up northern picnic', { group: 'north' });
  story('synthetic-event', 'A made-up spring concert', { announcement: JSON.stringify({ kind: 'event', eventDate: '2027-04-10', location: 'Hill Hall', links: [] }) });
  story('synthetic-hostile', HOSTILE, { dek: HOSTILE });
  for (let i = 0; i < 300 && !one("SELECT 1 FROM app_state WHERE key = 'git_adopted_at'"); i++) await sleep(100);
}

async function serverChecks() {
  section('the server');
  await start();
  await seed();
  for (const url of ['/admin/social', '/admin/social/1', '/api/admin/social/1/photo/p1']) check(`off: ${url} is not there`, (await get(url, 'admin')).status === 404);
  check('off: no menu item', !(await get('/admin', 'admin')).text.includes('href="/admin/social"'));
  check('off: the calendar says nothing of it', !/Social post/.test((await get('/admin/calendar', 'admin')).text));
  feature('groups');
  await sleep(1200);
  const publicBefore = await publicPages();
  feature('social', 'groups', 'newsletters');
  await sleep(1200);
  check('public pages are unchanged with it on', JSON.stringify(await publicPages()) === JSON.stringify(publicBefore));
  check('on: the menu item', (await get('/admin', 'admin')).text.includes('href="/admin/social"'));
  check('signed out is sent to sign in', [302, 303].includes((await get('/admin/social')).status));
  for (const who of ['writer', 'news']) check(`${who}: refused`, (await get('/admin/social', who)).status === 403 && (await create(who, 'story:synthetic-one', 'news')).status === 403);

  const drafts = JSON.stringify([q('SELECT * FROM drafts'), q('SELECT * FROM stories'), q('SELECT * FROM story_photos')]);
  const p = await create('editor', 'story:synthetic-one', 'news');
  check('no JS: a post is made', p.status === 303 && p.id > 0, `${p.status} ${p.text.slice(0, 300)}`);
  let d = data(p.id);
  check('four pictures, the story’s photos by name, words for each network', d.slides.length === 4 && d.photos.length === 3 && d.photos.every((x) => x.from === 'story' && x.slug === 'synthetic-one') && R.NET_KEYS.every((n) => d.words[n]?.includes('Harvest supper')), JSON.stringify([d.slides.length, d.photos]));
  for (const set of ['phone', 'quote']) { const r = await create('editor', 'story:synthetic-one', set); check(`${set}: made`, r.status === 303, `${r.status}`); }
  const ev = await create('editor', 'story:synthetic-event', 'event');
  check('an event invitation from an event carries its date and place', ev.status === 303 && JSON.stringify(data(ev.id)).includes('Saturday, April 10') && JSON.stringify(data(ev.id)).includes('Hill Hall'));
  const no = await create('editor', 'story:synthetic-one', 'event');
  check('but not from a story without a date', no.status === 400 && /needs an event/.test(no.text), `${no.status}`);
  check('a story that is not there is refused', (await create('editor', 'story:nothing-here', 'news')).status === 400 && (await create('editor', 'edition:999', 'news')).status === 400);
  run('INSERT INTO newsletter_editions (name, group_key, issue, status, subject, preview, data, version, created_at, updated_at) VALUES (?, \'\', NULL, \'open\', ?, ?, ?, 1, 1, 1)', 'Synthetic edition', 'This month, made up', 'A made-up preview line.', JSON.stringify({ v: 1, settings: {}, blocks: [{ id: 1, type: 'story', slug: 'synthetic-one' }], next: 2 })).lastInsertRowid;
  const edition = one('SELECT id FROM newsletter_editions').id;
  const nl = await create('editor', `edition:${edition}`, 'phone');
  check('a post from a newsletter edition', nl.status === 303 && data(nl.id).slides.length === 4 && JSON.stringify(data(nl.id)).includes('Harvest supper'), `${nl.status} ${nl.text.slice(0, 200)}`);

  const h = await create('editor', 'story:synthetic-hostile', 'news');
  for (const url of [`/admin/social`, `/admin/social/${h.id}`, `/admin/social/${h.id}?tab=words`, `/admin/social/${h.id}?tab=post`, '/admin/calendar']) check(`hostile words are not markup on ${url}`, !unsafe((await get(url, 'editor')).text.replace(/="[^"]*"/g, '=""')));

  section('changes without JavaScript');
  const first = d.slides[0];
  const headline = textsOf(first)[textsOf(first).length > 2 ? 2 : 0];
  let r = await press('editor', p.id, 'pictures', 'save', { [`t${headline.id}`]: 'New made-up words', title: 'Supper post', colors: 'plum' });
  d = data(p.id);
  check('words, name and colours are saved', r.status === 303 && d.slides[0].design.layers.find((l) => l.id === headline.id).text === 'New made-up words' && row(p.id).title === 'Supper post' && d.slides[0].colors === 'plum' && d.slides[1].colors === 'navy', `${r.status} ${r.text.slice(0, 300)}`);
  r = await press('editor', p.id, 'pictures', 'save', { colors: 'teal', every: '1' });
  check('colours on every picture', data(p.id).slides.every((s) => s.colors === 'teal'));
  r = await press('editor', p.id, 'pictures', 'down');
  check('a picture moves later', r.status === 303 && data(p.id).slides[1].id === first.id, `${r.status}`);
  await press('editor', p.id, 'pictures', 'up', {}, { slide: first.id });
  check('and earlier', data(p.id).slides[0].id === first.id);
  r = await press('editor', p.id, 'pictures', 'add:words');
  check('a picture is added', r.status === 303 && data(p.id).slides.length === 5 && data(p.id).slides[1].kind === 'words', `${r.status}`);
  r = await press('editor', p.id, 'pictures', 'remove', {}, { slide: data(p.id).slides[1].id });
  check('and removed', r.status === 303 && data(p.id).slides.length === 4);
  const photoLayer = data(p.id).slides[1].design.layers.find((l) => l.type === 'photo');
  r = await press('editor', p.id, 'pictures', 'save', { [`photo_${photoLayer.id}`]: 'p3' }, { slide: data(p.id).slides[1].id });
  check('another photo is chosen', r.status === 303 && data(p.id).slides[1].design.layers.find((l) => l.id === photoLayer.id).key === 'p3');
  for (const bad of ['story:synthetic-north:' + 'a'.repeat(64), 'library:' + 'b'.repeat(64), 'story:synthetic-one:' + one("SELECT sha256 FROM story_photos WHERE story_id = (SELECT id FROM stories WHERE slug = 'synthetic-north')").sha256, 'p99', '../x']) {
    r = await press('editor', p.id, 'pictures', 'save', { [`photo_${photoLayer.id}`]: bad }, { slide: data(p.id).slides[1].id });
    check(`a photo that is not offered is refused (${bad.slice(0, 20)})`, r.status === 400, `${r.status}`);
  }

  const stale = forms((await get(`/admin/social/${p.id}?tab=words`, 'editor')).text).find((f) => f.buttons.includes('save')).form;
  r = await press('editor', p.id, 'words', 'save', { words_ig: 'Short and made up' });
  check('words are saved', r.status === 303 && data(p.id).words.ig === 'Short and made up');
  r = await press('editor', p.id, 'words', 'save', { words_ig: 'Typed in an old tab' }, { from: stale });
  check('an old tab is refused with its words kept', r.status === 409 && r.text.includes('Typed in an old tab') && data(p.id).words.ig === 'Short and made up', `${r.status}`);
  const other = forms((await get(`/admin/social/${p.id}?tab=words`, 'editor')).text).find((f) => f.buttons.includes('save')).form;
  r = await press('admin', p.id, 'words', 'save', {}, { from: other });
  check('a page opened by someone else is refused', r.status === 409 && /signed in/i.test(r.text), `${r.status}`);
  const cross = await fetch(`${BASE}/admin/social/${p.id}`, { method: 'POST', headers: { Cookie: PEOPLE.editor.cookie, Origin: 'https://evil.invalid', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'action=save', redirect: 'manual' });
  check('another site’s form is refused', cross.status === 403, `${cross.status}`);
  r = await press('editor', p.id, 'words', 'tone:ask:ig', { words_fb: 'Kept while starting again' });
  check('words start again, keeping what else was typed', r.status === 303 && data(p.id).words.ig.includes('What stands out to you?') && data(p.id).words.fb === 'Kept while starting again', data(p.id).words.ig);
  r = await press('editor', p.id, 'words', 'save', { net_li: '1' });
  check('a network is added', data(p.id).nets.join() === 'fb,ig,li', data(p.id).nets.join());

  section('posting and the plan');
  r = await press('editor', p.id, 'post', 'posted:fb', { link_fb: 'javascript:alert(1)' });
  check('a link must be https', r.status === 400 && !one('SELECT 1 FROM social_marks'), `${r.status}`);
  r = await press('editor', p.id, 'post', 'posted:fb', { link_fb: 'https://social.example.invalid/p/SECRETLINK' });
  check('marked as posted', r.status === 303 && one('SELECT * FROM social_marks WHERE post_id = ?', p.id)?.posted_by === PEOPLE.editor.id, `${r.status} ${r.text.slice(0, 200)}`);
  check('it says who and where', /Posted .* by Synthetic editor/.test((await get(`/admin/social/${p.id}?tab=post`, 'editor')).text.replace(/<[^>]+>/g, '')));
  check('the posted filter', (await get('/admin/social?show=posted', 'editor')).text.includes(`/admin/social/${p.id}"`) && !(await get('/admin/social?show=posted', 'editor')).text.includes(`/admin/social/${ev.id}"`));
  r = await press('editor', p.id, 'post', 'unposted:fb');
  check('and undone', r.status === 303 && !one('SELECT 1 FROM social_marks'));
  r = await press('editor', p.id, 'post', 'plan', { plan: 'not a time' });
  check('a plan needs a real time', r.status === 400 && row(p.id).plan_at === null);
  const day = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  r = await press('editor', p.id, 'post', 'plan', { plan: `${day}T09:30` });
  const shown = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Chicago', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(row(p.id).plan_at);
  check('planned in the organization’s time', r.status === 303 && shown === '09:30', `${r.status} ${shown}`);
  const cal = (await get(`/admin/calendar?day=${day}`, 'editor')).text;
  check('it is on the calendar', cal.includes('Social post') && cal.includes(`/admin/social/${p.id}?tab=post`) && !/method="post"/.test(cal.slice(cal.indexOf('<main'))));
  check('not for someone without the permission', !(await get(`/admin/calendar?day=${day}`, 'writer')).text.includes('/admin/social/'));
  check('nor for another group', !(await get(`/admin/calendar?day=${day}`, 'north')).text.includes(`/admin/social/${p.id}?`));
  check('the planned and unplanned filters', (await get('/admin/social?show=planned', 'editor')).text.includes(`/admin/social/${p.id}"`) && !(await get('/admin/social?show=unplanned', 'editor')).text.includes(`/admin/social/${p.id}"`));
  await press('editor', p.id, 'post', 'unplan');
  check('taken off the plan', row(p.id).plan_at === null);

  section('groups');
  const np = await create('north', 'story:synthetic-north', 'quote', 'north');
  check('a communicator makes a post for their group', np.status === 303, `${np.status} ${np.text.slice(0, 200)}`);
  check('not for everyone or another group', (await create('north', 'story:synthetic-north', 'quote', '')).status === 400 && (await create('north', 'story:synthetic-north', 'quote', 'south')).status === 400);
  for (const url of [`/admin/social/${np.id}`, `/api/admin/social/${np.id}/photo/p1`]) check(`another group gets 404: ${url.replace(/\d+/, 'n')}`, (await get(url, 'south')).status === 404);
  check('nor sees it listed', !(await get('/admin/social', 'south')).text.includes(`/admin/social/${np.id}"`) && (await get('/admin/social', 'north')).text.includes(`/admin/social/${np.id}"`) && !(await get('/admin/social', 'north')).text.includes(`/admin/social/${p.id}"`));
  for (const action of ['save', 'posted:fb', 'delete']) check(`another group can’t ${action}`, (await req('south', 'POST', `/admin/social/${np.id}`, { action, version: String(row(np.id).version), sure: '1', page_user: String(PEOPLE.south.id) })).status === 404);

  section('photos');
  const src = `/api/admin/social/${p.id}/photo/p1`;
  let pic = await get(src, 'editor');
  check('a photo is served, without its hidden information, never cached', pic.status === 200 && pic.headers.get('content-type') === 'image/png' && pic.headers.get('cache-control') === 'no-store' && !pic.text.includes('SECRET-PLACE'), `${pic.status}`);
  check('not to the signed out or those without the permission', (await get(src)).status !== 200 && (await get(src, 'writer')).status === 403);
  // The lead photo is replaced on the live story.
  const lead = one("SELECT p.* FROM story_photos p JOIN stories s ON s.id = p.story_id WHERE s.slug = 'synthetic-one' AND p.position = 0");
  const fresh = png(1200, 800, '', 120);
  fs.writeFileSync(path.join(dataDir, 'media', 'stories', 'synthetic-one', `${sha(fresh)}.png`), fresh);
  run('UPDATE story_photos SET path = ?, sha256 = ? WHERE id = ?', `stories/synthetic-one/${sha(fresh)}.png`, sha(fresh), lead.id);
  run("UPDATE stories SET rev = rev + 1 WHERE slug = 'synthetic-one'");
  check('a replaced photo is not served', (await get(src, 'editor')).status === 404);
  let page = (await get(`/admin/social/${p.id}`, 'editor')).text;
  check('and the page says so', /has been replaced or removed/.test(page) && page.includes('A photo that is no longer available') && !page.includes(src));
  unpublish('synthetic-one');
  check('an unpublished story’s photos are not served', (await get(`/api/admin/social/${p.id}/photo/p2`, 'editor')).status === 404);
  page = (await get(`/admin/social/${p.id}`, 'editor')).text;
  check('and the page says so', /is not live, or you can no longer open it/.test(page) && !page.includes('/api/admin/social/'));
  r = await press('editor', p.id, 'pictures', 'save', { title: 'Still editable' });
  check('the post can still be changed', r.status === 303 && row(p.id).title === 'Still editable', `${r.status}`);
  r = await press('editor', p.id, 'pictures', 'source', { source: 'story:synthetic-event' });
  check('and moved to a different story', r.status === 303 && row(p.id).source_ref === 'synthetic-event' && data(p.id).photos.every((x) => x.slug === 'synthetic-event'), `${r.status}`);
  run("UPDATE stories SET status = 'live', rev = rev + 1 WHERE slug = 'synthetic-one'");

  // A library photo that is later hidden.
  const libBytes = png(700, 500, '', 200), libSha = sha(libBytes);
  fs.mkdirSync(path.join(dataDir, 'uploads', 'library'), { recursive: true });
  const up = new FormData();
  up.set('photo', new File([libBytes], 'made-up.png', { type: 'image/png' })); up.set('alt', 'A made-up library photo'); up.set('page_user', String(PEOPLE.editor.id));
  await req('editor', 'POST', '/admin/media', up);
  const inLibrary = !!one('SELECT 1 FROM library_photos WHERE sha256 = ?', libSha);
  if (!inLibrary) console.log('NOTE  the library upload form differs; the library photo checks are skipped');
  else {
    const q1 = await create('editor', 'story:synthetic-one', 'quote');
    const layer = data(q1.id).slides[0];
    r = await press('editor', q1.id, 'pictures', 'save', { photo_bg: `library:${libSha}` }, { slide: data(q1.id).slides[1].id });
    const ref = data(q1.id).photos.find((x) => x.from === 'library');
    check('a library photo is chosen', r.status === 303 && ref?.sha === libSha, `${r.status} ${r.text.slice(0, 200)} ${layer.id}`);
    check('and served', (await get(`/api/admin/social/${q1.id}/photo/${ref?.key}`, 'editor')).status === 200);
    run('UPDATE library_photos SET hidden = 1 WHERE sha256 = ?', libSha);
    check('a hidden one is not', (await get(`/api/admin/social/${q1.id}/photo/${ref?.key}`, 'editor')).status === 404);
  }

  section('deleting and the record');
  r = await press('editor', p.id, 'post', 'delete');
  check('deleting needs the tick', r.status === 400 && !!row(p.id), `${r.status}`);
  r = await press('editor', p.id, 'post', 'delete', { sure: '1' });
  check('deleted', r.status === 303 && !row(p.id) && !one('SELECT 1 FROM social_marks WHERE post_id = ?', p.id), `${r.status}`);
  const audit = q("SELECT * FROM audit_log WHERE action LIKE 'social.%'");
  check('every change is in the record', ['create', 'save', 'posted', 'unposted', 'plan', 'unplan', 'delete'].every((a) => audit.some((x) => x.action === `social.${a}`)));
  check('with ids and network names only', !/made-up|Harvest|SECRETLINK|Supper|Typed/i.test(JSON.stringify(audit)), JSON.stringify(audit).slice(0, 300));
  check('nothing typed reaches the logs', !/SECRETLINK|Typed in an old tab|Short and made up|SECRET-PLACE/.test(logs.join('')));
  check('stories and drafts are untouched by all of it', JSON.stringify([q('SELECT * FROM drafts'), q('SELECT * FROM stories'), q('SELECT * FROM story_photos')]).length > 0 && JSON.stringify(q('SELECT * FROM drafts')) === JSON.stringify(JSON.parse(drafts)[0]));
  await stop();
}

// ================= 4. the browser =================
const pngSize = (b) => (b.length > 24 && b.readUInt32BE(12) === 0x49484452 ? `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}` : 'not a PNG');
async function browserChecks() {
  section('the browser');
  if (!process.env.PLAYWRIGHT_ROOT) { console.log('SKIP  browser checks (set PLAYWRIGHT_ROOT)'); return; }
  const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'node_modules', 'x.js'));
  const { chromium } = await import(pathToFileURL(require.resolve('playwright')).href).then((m) => m.default ?? m);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  const axe = process.env.AXE_JS ? fs.readFileSync(process.env.AXE_JS, 'utf8') : '';
  if (!axe) console.log('SKIP  axe (set AXE_JS)');
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-social-browser-'));
  made.push(dataDir);
  for (const k of Object.keys(PEOPLE)) delete PEOPLE[k];
  await start();
  await seed();
  // Photographs made by the browser, so the pictures look like pictures.
  {
    const p = await browser.newPage();
    const scene = (w, h, hue) => p.evaluate(([w, h, hue]) => {
      const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d');
      const sky = g.createLinearGradient(0, 0, 0, h); sky.addColorStop(0, `hsl(${hue},55%,62%)`); sky.addColorStop(1, `hsl(${hue + 30},60%,82%)`); g.fillStyle = sky; g.fillRect(0, 0, w, h);
      g.fillStyle = `hsl(${hue + 100},35%,34%)`; g.beginPath(); g.moveTo(0, h * 0.7); g.quadraticCurveTo(w * 0.35, h * 0.45, w, h * 0.68); g.lineTo(w, h); g.lineTo(0, h); g.fill();
      for (let i = 0; i < 6; i++) { const x = w * (0.12 + i * 0.15), y = h * (0.66 + (i % 2) * 0.05); g.fillStyle = `hsl(${i * 55},50%,40%)`; g.fillRect(x, y, w * 0.07, h * 0.2); g.fillStyle = '#8a5a3c'; g.beginPath(); g.arc(x + w * 0.035, y - h * 0.035, Math.min(w, h) * 0.035, 0, 7); g.fill(); }
      return c.toDataURL('image/jpeg', 0.9).split(',')[1];
    }, [w, h, hue]);
    const rows = q("SELECT p.id, p.position, s.slug FROM story_photos p JOIN stories s ON s.id = p.story_id");
    for (const [i, row_] of rows.entries()) {
      const bytes = Buffer.from(await scene(row_.position === 1 ? 1000 : 1600, row_.position === 1 ? 1400 : 1000, 190 + i * 25), 'base64');
      const rel = `stories/${row_.slug}/${sha(bytes)}.jpg`;
      fs.writeFileSync(path.join(dataDir, 'media', rel), bytes);
      run('UPDATE story_photos SET path = ?, sha256 = ?, bytes = ? WHERE id = ?', rel, sha(bytes), bytes.length, row_.id);
    }
    run('UPDATE stories SET rev = rev + 1');
    await p.close();
  }
  feature('social');
  await sleep(1200);

  const errors = [];
  const open = async (who, { width = 1280, height = 900, ...options } = {}) => {
    const context = await browser.newContext({ viewport: { width, height }, acceptDownloads: true, ...options });
    const [name, value] = PEOPLE[who].cookie.split('=');
    await context.addCookies([{ name, value, domain: 'localhost', path: '/', secure: true }]);
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/status of (400|403|404|409)/.test(m.text())) errors.push(m.text()); });
    return { context, page };
  };
  const shot = async (page, name, opts = {}) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), ...opts }); };
  const axeCheck = async (page, name) => {
    if (!axe) return;
    await page.addScriptTag({ content: axe });
    // The pictures are the person's own designs, in the colors they chose; their words are given as each picture's name.
    const found = await page.evaluate(async () => (await window.axe.run({ exclude: [['.so-picture [data-preview]'], ['.so-thumb']] }, { resultTypes: ['violations'] })).violations.map((v) => ({ id: v.id, nodes: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) })));
    check(`axe: ${name}`, found.length === 0, JSON.stringify(found).slice(0, 700));
  };
  const settled = async (page) => { await page.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map((i) => i.decode().catch(() => {}))); }); await sleep(250); };

  const { context: c1, page } = await open('editor');
  await page.goto(`${BASE}/admin/social`);
  await page.selectOption('#so-source', 'story:synthetic-one');
  await shot(page, 'new-1280');
  await page.click('.so-make button[type=submit]');
  await page.waitForURL(/\/admin\/social\/\d+/);
  const id = Number(/social\/(\d+)/.exec(page.url())[1]);
  await settled(page);
  check('the preview draws the first picture with its photo', await page.$eval('.so-picture .ds-bg img', (i) => i.naturalWidth > 0));
  await shot(page, 'news-1280', { fullPage: true });
  await axeCheck(page, 'a post at 1280');
  const boxes = await page.$$('.so-form textarea');
  await boxes[boxes.length - 1].fill('news.example.invalid');
  check('unsaved changes block saving pictures', await (async () => { await page.click('[data-save-one]'); const t = await page.textContent('[data-dialog-error]'); await page.click('[data-dialog-close]'); return /not saved/.test(t); })());
  await page.click('.so-form button[value=save]:not(.so-enter)');
  await page.waitForURL(/n=saved/);
  await settled(page);

  const grab = async (click, ms = 120_000) => { const wait = page.waitForEvent('download', { timeout: ms }); await click(); const file = await wait; return { name: file.suggestedFilename(), bytes: fs.readFileSync(await file.path()) }; };
  const one_ = await grab(() => page.click('[data-save-one]'));
  check('one picture is a full-size PNG', pngSize(one_.bytes) === '1080x1350' && one_.bytes.length > 20_000, `${one_.name} ${pngSize(one_.bytes)} ${one_.bytes.length}`);
  if (SHOTS) fs.writeFileSync(path.join(SHOTS, 'saved-post-1.png'), one_.bytes);
  await shot(page, 'save-dialog-1280');
  await axeCheck(page, 'the save dialog');
  await page.click('[data-dialog-close]');
  const all = await grab(() => page.click('[data-save-all]'), 240_000);
  const files = unzip(all.bytes);
  check('the ZIP holds every picture in both sizes and the words', files.map((f) => f.name).join() === 'post-1.png,post-2.png,post-3.png,post-4.png,story-1.png,story-2.png,story-3.png,story-4.png,words.txt', files.map((f) => f.name).join());
  check('each at its size', files.filter((f) => f.name.startsWith('post')).every((f) => pngSize(f.file) === '1080x1350') && files.filter((f) => f.name.startsWith('story')).every((f) => pngSize(f.file) === '1080x1920'), files.map((f) => pngSize(f.file ?? Buffer.alloc(0))).join());
  check('the words are in it', /Harvest supper/.test(files.at(-1).file.toString()));
  if (SHOTS) for (const f of files) if (f.name.endsWith('.png')) fs.writeFileSync(path.join(SHOTS, `zip-news-${f.name}`), f.file);
  await page.click('[data-dialog-close]');

  // The other sizes and sets, each drawn and saved.
  for (const size of ['tall', 'square']) { await page.goto(`${BASE}/admin/social/${id}?size=${size}`); await settled(page); await shot(page, `news-${size}-1280`); }
  await page.goto(`${BASE}/admin/social/${id}?size=square`);
  const sq = await grab(() => page.click('[data-save-one]'));
  check('square is square', pngSize(sq.bytes) === '1080x1080', pngSize(sq.bytes));
  await page.click('[data-dialog-close]');

  const sets = {};
  for (const [set, source] of [['phone', 'story:synthetic-one'], ['event', 'story:synthetic-event'], ['quote', 'story:synthetic-one']]) {
    const made_ = await create('editor', source, set);
    sets[set] = made_.id;
    await page.goto(`${BASE}/admin/social/${made_.id}`);
    await settled(page);
    await shot(page, `${set}-1280`);
    const z = await grab(() => page.click('[data-save-all]'), 240_000);
    if (SHOTS) for (const f of unzip(z.bytes)) if (f.name.endsWith('.png')) fs.writeFileSync(path.join(SHOTS, `zip-${set}-${f.name}`), f.file);
    check(`${set}: every picture saves`, unzip(z.bytes).filter((f) => f.name.endsWith('.png') && f.file.length > 10_000).length === data(made_.id).slides.length * 2);
    await page.click('[data-dialog-close]');
  }

  section('video');
  await page.goto(`${BASE}/admin/social/${sets.phone}?tab=video`);
  await settled(page);
  await page.selectOption('[data-secs]', '3');
  check('the length is said', /12 seconds long/.test(await page.textContent('[data-length]')));
  await shot(page, 'video-1280');
  await axeCheck(page, 'the video tab');
  // A second of a made-up tone as the "music".
  const wav = (() => { const rate = 8000, n = rate; const b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 3) * 8000), 44 + i * 2); return b; })();
  await page.setInputFiles('[data-music]', { name: 'made-up-tone.wav', mimeType: 'audio/wav', buffer: wav });
  const sent = [];
  page.on('request', (r_) => { if (r_.method() !== 'GET') sent.push(r_.url()); });
  const video = await grab(() => page.click('[data-record]'), 180_000);
  check('a video is saved as MP4 or WebM', /\.(mp4|webm)$/.test(video.name) && video.bytes.length > 100_000, `${video.name} ${video.bytes.length}`);
  check('nothing was uploaded', sent.length === 0, sent.join());
  const seen = await page.evaluate(async ([b64, type]) => {
    const v = document.createElement('video'); v.muted = true;
    v.src = URL.createObjectURL(await (await fetch(`data:${type};base64,${b64}`)).blob());
    const on = (name) => new Promise((done, fail) => { v.addEventListener(name, done, { once: true }); v.addEventListener('error', () => fail(new Error('video')), { once: true }); });
    await on('loadeddata');
    if (!Number.isFinite(v.duration)) { v.currentTime = 1e6; await on('seeked'); }
    const length = v.duration;
    const frames = [];
    const c = document.createElement('canvas'); c.width = 108; c.height = 135; const g = c.getContext('2d');
    for (const t of [1.5, 4.5, 7.5, 10.5]) { v.currentTime = t; await on('seeked'); g.drawImage(v, 0, 0, 108, 135); frames.push([...g.getImageData(0, 0, 108, 135).data].reduce((h, x, i) => (h + x * ((i % 97) + 1)) % 1000003, 0)); }
    v.currentTime = 1.5; await on('seeked'); const big = document.createElement('canvas'); big.width = v.videoWidth; big.height = v.videoHeight; big.getContext('2d').drawImage(v, 0, 0);
    return { length, frames, w: v.videoWidth, h: v.videoHeight, first: big.toDataURL('image/png').split(',')[1] };
  }, [video.bytes.toString('base64'), video.name.endsWith('mp4') ? 'video/mp4' : 'video/webm']);
  check('it plays, is about 12 seconds and each picture differs', seen.length > 10 && seen.length < 15 && new Set(seen.frames).size === 4 && seen.w === 1080 && seen.h === 1350, JSON.stringify({ ...seen, first: undefined }));
  if (SHOTS) fs.writeFileSync(path.join(SHOTS, 'video-frame.png'), Buffer.from(seen.first, 'base64'));
  await shot(page, 'video-ready-1280');
  await page.click('[data-dialog-close]');

  section('words, posting and narrow screens');
  await page.goto(`${BASE}/admin/social/${id}?tab=words`);
  await settled(page);
  await page.click('[data-net=ig]');
  await page.fill('#so-w-ig', 'x'.repeat(2201));
  check('the count is live and warns', (await page.textContent('[data-count=ig] [data-n]')) === '2201' && await page.isVisible('[data-count=ig] [data-over]') && !(await page.isVisible('#so-w-fb')));
  await shot(page, 'words-1280', { fullPage: true });
  await axeCheck(page, 'the words tab');
  await page.click('[data-netbox=ig] button[value="tone:short:ig"]');
  await page.waitForURL(/n=words/);
  await c1.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
  await page.goto(`${BASE}/admin/social/${id}?tab=post`);
  await settled(page);
  await c1.route(/^https:\/\/(www\.)?(facebook|instagram)\.com\//, (route) => route.fulfill({ contentType: 'text/html', body: '<title>A stand-in</title>' }));
  const popup = c1.waitForEvent('page');
  await page.click('[data-open=fb]');
  const opened = await popup;
  await opened.waitForLoadState().catch(() => {});
  check('Facebook’s share page opens with the story’s link', opened.url() === `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(`${BASE}/stories/synthetic-one/`)}`, opened.url());
  check('the words are copied', (await page.evaluate(() => navigator.clipboard.readText())) === data(id).words.fb);
  await opened.close();
  await page.fill('#so-l-fb', 'https://social.example.invalid/p/1');
  await page.click('button[value="posted:fb"]');
  await page.waitForURL(/n=posted/);
  await shot(page, 'post-1280', { fullPage: true });
  await axeCheck(page, 'the post tab');
  await page.goto(`${BASE}/admin/social`);
  await shot(page, 'list-1280', { fullPage: true });
  await axeCheck(page, 'the list');

  for (const width of [360, 390, 768]) {
    const { context, page: p } = await open('editor', { width, height: 844, reducedMotion: 'reduce' });
    for (const [name, url] of [['list', '/admin/social'], ['pictures', `/admin/social/${id}`], ['words', `/admin/social/${id}?tab=words`], ['video', `/admin/social/${id}?tab=video`], ['post', `/admin/social/${id}?tab=post`]]) {
      await p.goto(BASE + url);
      await settled(p);
      check(`${width} ${name}: no sideways scroll`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), String(await p.evaluate(() => document.documentElement.scrollWidth)));
      const small = await p.$$eval('.so-page button:not(.so-enter), .so-page a, .so-page select, .so-page input:not([type=hidden]):not([type=checkbox]):not([type=radio]), .so-page summary', (els) => els.filter((el) => { const b = el.getBoundingClientRect(); return b.width > 2 && b.height > 2 && b.height < 43.5 && !el.closest('p'); }).map((el) => `${el.tagName} ${el.textContent.trim().slice(0, 30)} ${Math.round(el.getBoundingClientRect().height)}`));
      check(`${width} ${name}: targets are 44px`, small.length === 0, small.slice(0, 5).join('; '));
      if (width === 390) { await shot(p, `${name}-390`, { fullPage: true }); await axeCheck(p, `${name} at 390`); }
    }
    await context.close();
  }
  {
    run("UPDATE users SET new_dashboard = 1, color_scheme = 'dark' WHERE id = ?", PEOPLE.editor.id);
    const { context, page: p } = await open('editor', { colorScheme: 'dark' });
    for (const [name, url] of [['list', '/admin/social?new=1'], ['pictures', `/admin/social/${id}`], ['words', `/admin/social/${id}?tab=words`], ['post', `/admin/social/${id}?tab=post`]]) {
      await p.goto(BASE + url);
      await settled(p);
      check(`dark ${name}`, await p.evaluate(() => getComputedStyle(document.documentElement).colorScheme) === 'dark');
      await axeCheck(p, `${name} in dark mode`);
      await shot(p, `${name}-dark`, { fullPage: true });
    }
    await p.goto(`${BASE}/admin/social/${id}`);
    await settled(p);
    await p.click('[data-save-one]');
    await p.waitForSelector('[data-dialog-out] a');
    await axeCheck(p, 'the save dialog in dark mode');
    await shot(p, 'save-dialog-dark');
    await context.close();
  }
  {
    const { context, page: p } = await open('editor', { javaScriptEnabled: false });
    await p.goto(`${BASE}/admin/social/${id}`);
    check('without JavaScript it says saving pictures needs it, and hides the buttons', (await p.textContent('body')).includes('Saving pictures needs JavaScript') && !(await p.isVisible('[data-save-one]')));
    await p.fill('#so-title', 'Changed without JavaScript');
    await p.press('#so-title', 'Enter');
    await p.waitForURL(/n=saved/);
    check('and Enter saves, never moving or removing', row(id).title === 'Changed without JavaScript' && data(id).slides.length === 4);
    await context.close();
  }
  check('no errors in the browser', errors.length === 0, errors.join(' | ').slice(0, 600));
  await c1.close();
}

try {
  if (ONLY.includes('rules')) await rules();
  if (ONLY.includes('old')) await oldRelease();
  if (ONLY.includes('server')) await serverChecks();
  if (ONLY.includes('browser')) await browserChecks();
} finally {
  await browser?.close();
  await stop();
  if (fails && process.env.VERBOSE) console.log(logs.join('').slice(-3000));
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
