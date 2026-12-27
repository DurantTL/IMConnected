#!/usr/bin/env node
// Issue #284: posting straight to Facebook and Instagram. The BUILT server on a throwaway DATA_DIR with synthetic data
// only, and a local mock of Meta (mock-meta.mjs). The real Meta is never asked and no real key or account is used.
// (1) the rules alone, (2) the server: connecting, posting, set times, rights, (3) never twice: double presses, two
// processes (a second server on PORT + 5), a killed server, unclear answers, (4) the release before (OLD_ROOT=<its built
// checkout>): upgrade, custom roles, and that release still running, (5) a browser.
//   npm run build && node scripts/test-social-posting.mjs     # from the repo root; PORT (default 27200), MOCK_PORT
// SHOTS=<folder> saves screenshots. PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1, AXE_JS. ONLY=rules,server,twice,old,browser
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { createMock, APP_ID, APP_SECRET } from './mock-meta.mjs';
import { postProblem, sendWords } from '../src/lib/social-send-rules.ts';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 27200);
const MOCK_PORT = Number(process.env.MOCK_PORT || PORT + 1);
const BASE = `http://localhost:${PORT}`;
const OLD_ROOT = process.env.OLD_ROOT ? path.resolve(process.env.OLD_ROOT) : '';
const SHOTS = process.env.SHOTS || '';
const ONLY = (process.env.ONLY || 'rules,server,twice,old,browser').split(',');
let dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-socialpost-'));
const made = [dataDir];
let passes = 0, fails = 0, server, second, browser;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIGRATIONS = readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations'));
const mock = createMock();

const withDb = (fn, dir = dataDir) => { const d = openDatabase(dir); try { return fn(d); } finally { d.close(); } };
const q = (sql, ...a) => withDb((d) => d.prepare(sql).all(...a));
const one = (sql, ...a) => q(sql, ...a)[0];
const run = (sql, ...a) => withDb((d) => d.prepare(sql).run(...a));
const sha = (b) => createHash('sha256').update(b).digest('hex');

async function start(dir = ROOT, extra = {}, port = PORT) {
  const it = spawn(process.execPath, [path.join(dir, 'dist/server/entry.mjs')], {
    cwd: dir,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dataDir, SITE_URL: BASE, STORY_SYNC_TEST: '1', AUTH_SECRET: 'synthetic-socialpost-' + 's'.repeat(40), RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', NO_PROXY: 'localhost,127.0.0.1', META_APP_ID: '', META_APP_SECRET: '', META_CONFIG_ID: '',
      ...mock.env(MOCK_PORT), META_TEST_PUBLIC_ADDRESS: BASE, SOCIAL_CHECK_MS: '250', SOCIAL_START_DELAY_MS: '200', SOCIAL_CLAIM_MS: '2500', SOCIAL_POLL_MS: '10', ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (port === PORT) server = it; else second = it;
  it.stdout.on('data', (d) => logs.push(String(d)));
  it.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 200; i++) { try { const r = await fetch(`http://localhost:${port}/admin/login`); await r.text(); if (r.status === 200) return; } catch { /* starting */ } await sleep(100); }
  throw new Error('the server did not start: ' + logs.join('').slice(-2000));
}
async function stop(it = server, signal = 'SIGTERM') {
  if (!it || it.exitCode !== null || it.signalCode !== null) return;
  const gone = new Promise((r) => it.once('exit', r));
  it.kill(signal);
  await gone;
}
process.on('uncaughtException', (e) => { console.log(logs.join('').slice(-3000)); console.log(e.stack); server?.kill(); second?.kill(); process.exit(1); });

const PEOPLE = {};
function person(d, name, { admin = false, access = 'contributor', role = '', groups = [], fresh = true } = {}) {
  const now = Date.now();
  const id = Number(d.prepare("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)").run(`ns-${name}@synthetic.invalid`, `Synthetic ${name}`, admin ? 'admin' : 'editor', access, now, now, now).lastInsertRowid);
  if (role) d.prepare('UPDATE users SET role_id = ?, role_stamp = COALESCE(role_stamp, 0) + 1 WHERE id = ?').run(role, id);
  for (const g of groups) d.prepare('INSERT INTO user_groups (user_id, group_key) VALUES (?, ?)').run(id, g);
  const t = randomBytes(32).toString('base64url');
  d.prepare('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)').run(sha(t), id, now, now, now + 6 * 86400000, fresh ? now : 0);
  PEOPLE[name] = { id, cookie: `__Host-imc_session=${t}` };
}
async function req(who, method, url, fields, headers = {}) {
  const h = { ...headers };
  if (who) h.Cookie = [PEOPLE[who].cookie, h.Cookie].filter(Boolean).join('; ');
  if (method !== 'GET') h.Origin = BASE;
  let body;
  if (fields instanceof FormData) body = fields;
  else if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' });
  const text = await res.text();
  return { status: res.status, loc: res.headers.get('location') ?? '', headers: res.headers, text };
}
const get = (url, who = null, headers) => req(who, 'GET', url, undefined, headers);
const feature = (...on) => run('INSERT INTO feature_settings (id, version, config, updated_at) VALUES (1, 1, ?1, 1) ON CONFLICT (id) DO UPDATE SET config = ?1, version = version + 1', JSON.stringify({ on }));

const PNG = (() => {
  const chunk = (type, data) => { const out = Buffer.alloc(data.length + 12); out.writeUInt32BE(data.length, 0); out.write(type, 4); data.copy(out, 8); out.writeUInt32BE(zlib.crc32(out.subarray(4, data.length + 8)) >>> 0, data.length + 8); return out; };
  const w = 320, h = 200, raw = Buffer.alloc((w * 3 + 1) * h, 90), head = Buffer.alloc(13);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
})();
function story(slug, title) {
  const now = Date.now();
  run("INSERT INTO stories (slug, title, dek, section, area, author, church, date, body, featured, draft, status, source, published_at, updated_at) VALUES (?, ?, 'A made-up summary.', 'news', 'churches', 'Synthetic Author', 'Synthetic Church', '2026-10-01', 'Made up.', 0, 0, 'live', 'editor', ?, ?)", slug, title, now, now);
  const id = one('SELECT id FROM stories WHERE slug = ?', slug).id;
  const hash = sha(PNG), rel = `stories/${slug}/${hash}.png`;
  fs.mkdirSync(path.join(dataDir, 'media', 'stories', slug), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'media', rel), PNG);
  run('INSERT INTO story_photos (story_id, position, kind, path, alt, sha256, bytes) VALUES (?, 0, ?, ?, ?, ?, ?)', id, 'lead', rel, 'A made-up photo', hash, PNG.length);
}

const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
/** A form as a browser without JavaScript would send it. `pick` finds it by a string its HTML holds. */
function formsOf(html) { return [...html.matchAll(/<form\b[\s\S]*?<\/form>/g)].map((m) => m[0]); }
function fieldsOf(form) {
  const out = new FormData();
  for (const m of form.matchAll(/<input\b((?:[^>"]|"[^"]*")*)>|<textarea\b((?:[^>"]|"[^"]*")*)>([\s\S]*?)<\/textarea>|<select\b((?:[^>"]|"[^"]*")*)>([\s\S]*?)<\/select>/g)) {
    const attrs = m[1] ?? m[2] ?? m[4];
    const name = /\bname="([^"]*)"/.exec(attrs)?.[1];
    if (!name) continue;
    if (m[2] !== undefined) out.append(name, unescape(m[3]));
    else if (m[4] !== undefined) {
      const options = [...m[5].matchAll(/<option\b((?:[^>"]|"[^"]*")*)>/g)].map((o) => o[1]);
      const chosen = options.find((o) => /\sselected/.test(o)) ?? options[0] ?? '';
      out.append(name, unescape(/value="([^"]*)"/.exec(chosen)?.[1] ?? ''));
    } else {
      const type = /\btype="([^"]*)"/.exec(attrs)?.[1] ?? 'text';
      if (type === 'file') continue;
      if ((type === 'checkbox' || type === 'radio') && !/\schecked/.test(attrs)) continue;
      out.append(name, unescape(/\bvalue="([^"]*)"/.exec(attrs)?.[1] ?? (type === 'checkbox' ? 'on' : '')));
    }
  }
  return out;
}

const JPEG = {};
const jpeg = async (w = 1080, h = 1350, color = '#24466b') => (JPEG[`${w}x${h}${color}`] ??= await sharp({ create: { width: w, height: h, channels: 3, background: color } }).jpeg().toBuffer());

const create = async (who, slug = 'synthetic-one', group = '', set = 'news') => {
  const r = await req(who, 'POST', '/admin/social', { source: `story:${slug}`, set, group, colors: 'navy', page_user: String(PEOPLE[who].id) });
  return Number(/\/admin\/social\/(\d+)/.exec(r.loc)?.[1] ?? 0);
};
const postRow = (id) => one('SELECT * FROM social_posts WHERE id = ?', id);
const slidesOf = (id) => JSON.parse(postRow(id).data).slides.length;
const sends = (id) => q('SELECT * FROM social_sends WHERE post_id = ? ORDER BY id', id);
const kept = (batch) => fs.existsSync(path.join(dataDir, 'social-out', batch));
const marks = (id) => q('SELECT * FROM social_marks WHERE post_id = ? ORDER BY network', id);
const outFiles = () => { const root = path.join(dataDir, 'social-out'); return fs.existsSync(root) ? fs.readdirSync(root).flatMap((d) => fs.readdirSync(path.join(root, d))) : []; };

/** Send the pictures a browser would have made. */
async function upload(who, id, { files, size = 'phone', version, user } = {}, port = PORT) {
  const list = files ?? await Promise.all(Array.from({ length: slidesOf(id) }, () => jpeg()));
  const body = new FormData();
  body.set('version', String(version ?? postRow(id).version));
  body.set('size', size);
  for (const [i, f] of list.entries()) body.append('picture', new Blob([f], { type: 'image/jpeg' }), `${i}.jpg`);
  const res = await fetch(`http://localhost:${port}/api/admin/social/${id}/pictures`, { method: 'POST', headers: { Cookie: PEOPLE[who].cookie, Origin: BASE, 'X-Page-User': String(user ?? PEOPLE[who].id) }, body });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}
const confirmFields = (who, batch, to, extra = {}) => ({ page_user: String(PEOPLE[who].id), to, batch, when: 'now', at: '', ...extra });
const confirm = (who, id, batch, to = 'fb', extra = {}) => req(who, 'POST', `/admin/social/${id}/post?to=${to}&batch=${batch}`, confirmFields(who, batch, to, extra));
const publish = async (who, id, to = 'fb', extra = {}) => { const u = await upload(who, id); return { ...u, ...(u.batch ? await confirm(who, id, u.batch, to, extra) : {}) }; };
const tabPage = async (who, id) => (await get(`/admin/social/${id}?tab=post`, who)).text;
async function wait(id, done = (s) => s.every((x) => !['waiting', 'sending'].includes(x.state)), ms = 15000) {
  for (let i = 0; i < ms / 100; i++) { const s = sends(id); if (s.length && done(s)) return s; await sleep(100); }
  return sends(id);
}
const local = (ms) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(ms).map((x) => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`; };

// ---------- the sign-in ----------
const connectPage = async (who = 'admin', query = '') => (await get(`/admin/social/connect${query}`, who)).text;
const formWith = (html, needle) => { const f = formsOf(html).find((x) => x.includes(needle)); return f ? fieldsOf(f) : null; };
async function saveKeys(who = 'admin', values = { app_id: APP_ID, app_secret: APP_SECRET }) {
  const form = formWith(await connectPage(who), 'value="save"');
  for (const [k, v] of Object.entries(values)) form.set(`field_${k}`, v);
  return req(who, 'POST', '/admin/social/connect', form);
}
async function signIn(who = 'admin') {
  const r = await req(who, 'POST', '/admin/social/connect', formWith(await connectPage(who), 'value="start"'));
  const dialog = await fetch(r.loc, { redirect: 'manual' });
  const to = new URL(dialog.headers.get('location'));
  return { start: r, dialog: new URL(r.loc), path: to.pathname + to.search, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] };
}
const finish = (b, who = 'admin') => get(b.path, who, { Cookie: b.cookie });
async function choose(page = '1001', who = 'admin') {
  const form = formWith(await connectPage(who, '?pages=1'), 'value="choose"');
  form.set('page', page);
  return req(who, 'POST', '/admin/social/connect', form);
}
async function connectAll() {
  await saveKeys();
  await finish(await signIn());
  return choose();
}

function world() {
  withDb((d) => {
    d.prepare('DELETE FROM sessions').run();
    person(d, 'admin', { admin: true });
    person(d, 'editor', { access: 'editor', role: 'editor' });
    person(d, 'other', { access: 'editor', role: 'editor' });
    person(d, 'writer');
    d.prepare("INSERT OR IGNORE INTO roles (id, name, builtin, version, created_at, updated_at) VALUES ('maker', 'Makes posts', 0, 1, 1, 1)").run();
    d.prepare("INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES ('maker', 'social.edit', 'all')").run();
    person(d, 'maker', { role: 'maker' });
    person(d, 'stale', { admin: true, fresh: false });
  });
  feature('social');
  story('synthetic-one', 'A made-up work day');
  story('synthetic-two', 'A made-up picnic');
}

// ---------- (1) the rules ----------
async function rulesTests() {
  check('words that fit', postProblem('fb', 'Hello', 1) === '' && postProblem('ig', 'x'.repeat(2200), 10) === '');
  check('Instagram words too long', /3 letters too long/.test(postProblem('ig', 'x'.repeat(2203), 1)));
  check('too many hashtags', /30 hashtags/.test(postProblem('ig', Array.from({ length: 31 }, (_, i) => `#tag${i}`).join(' '), 1)));
  check('too many pictures', postProblem('ig', '', 11) !== '' && postProblem('fb', '', 0) !== '');
  check('every reason has words', sendWords('late', '').startsWith('Not posted') && sendWords('nonsense', '') === 'Not posted.' && sendWords('unknown', 'x').startsWith('It may have been posted'));
  const started = Date.now();
  postProblem('ig', '#'.repeat(60000) + ' @'.repeat(3000), 1);
  check('limits are read in linear time', Date.now() - started < 500, `${Date.now() - started} ms`);
}

// ---------- (2) the server ----------
async function serverTests() {
  await mock.listen(MOCK_PORT);
  await start();
  world();
  await sleep(1200);

  let html = await connectPage();
  check('connect screen, nothing connected', /Not connected/.test(html) && html.includes(`${BASE}/admin/social/connect/callback`) && html.includes('development mode') && !/value="start"/.test(html));
  for (const who of ['editor', 'writer', 'maker']) check(`${who}: may not connect`, (await get('/admin/social/connect', who)).status === 403 && (await req(who, 'POST', '/admin/social/connect', { action: 'save', version: '0' })).status === 403);
  const form = formWith(await connectPage('stale'), 'value="save"');
  form.set('field_app_id', APP_ID); form.set('field_app_secret', APP_SECRET);
  let r = await req('stale', 'POST', '/admin/social/connect', form);
  check('saving keys needs a fresh second factor', r.status === 401 && !r.text.includes(APP_SECRET) && !one("SELECT 1 AS x FROM service_secrets WHERE service = 'meta'"));
  r = await saveKeys();
  check('keys saved', r.status === 303, `${r.status}`);
  html = await connectPage();
  check('the secret is never shown', !html.includes(APP_SECRET) && /value="start"/.test(html));
  check('the secret is encrypted', !JSON.stringify(one("SELECT * FROM service_secrets WHERE service = 'meta'")).includes(APP_SECRET));
  check('Meta was not asked yet', mock.calls.length === 0);

  let back = await signIn();
  check('the sign-in asks for the smallest set', back.dialog.searchParams.get('scope') === 'pages_show_list,pages_read_engagement,pages_manage_posts,instagram_basic,instagram_content_publish' && back.dialog.searchParams.get('redirect_uri') === `${BASE}/admin/social/connect/callback` && back.dialog.searchParams.get('state').length >= 40);
  r = await get(back.path, 'other', { Cookie: back.cookie });
  check('another person cannot finish it', r.status === 403 && mock.count('token') === 0);
  r = await get(back.path, 'stale', { Cookie: back.cookie });
  check('nor another session', r.status === 400 && mock.count('token') === 0);
  r = await get(back.path.replace(/state=[^&]+/, 'state=forged'), 'admin', { Cookie: back.cookie });
  check('a forged state is refused', r.status === 400 && mock.count('token') === 0);
  back = await signIn();
  r = await finish(back);
  check('signed in', r.status === 303 && r.loc.includes('n=signedin'), `${r.status} ${r.text.slice(0, 300)}`);
  r = await finish({ ...back, cookie: '' });
  check('the state is used once', r.status === 400 && mock.count('token') === 1);
  html = await connectPage();
  check('the Pages are offered, with their Instagram', html.includes('Grace Valley Test Page') && html.includes('gracevalleytest') && html.includes('No Instagram business or creator account is linked'));
  r = await choose('1002');
  check('a Page without Instagram', r.status === 303);
  html = await connectPage();
  check('is said plainly', /data-status="ig"[^>]*>\s*<strong[^>]*>By hand\./.test(html) && /personal account/.test(html), html.slice(html.indexOf('data-status="ig"') - 20, html.indexOf('data-status="ig"') + 300));
  r = await choose('1001');
  html = await connectPage();
  check('the Page and Instagram are connected', /Connected:<\/strong> Grace Valley Test Page/.test(html) && /Connected:<\/strong> gracevalleytest/.test(html), html.slice(html.indexOf('smc-list'), html.indexOf('smc-list') + 600));
  check('no token is on the page or in the database in the clear', !/(LONG|PAGE\d{4})[0-9a-f]{8}/.test(html) && !/(LONG|PAGE\d{4})[0-9a-f]{8}/.test(JSON.stringify(q('SELECT * FROM service_secrets'))));
  check('every call with a token had its proof', mock.calls.every((c) => !c.params.access_token || c.params.appsecret_proof === createHmac('sha256', APP_SECRET).update(c.params.access_token).digest('hex')));
  check('the pinned version', mock.version === 'v27.0');
  const before = mock.calls.length;
  r = await req('admin', 'POST', '/admin/social/connect', formWith(html, 'value="check"'));
  check('the check reads names and posts nothing', /Page: Grace Valley Test Page\. Instagram: gracevalleytest/.test(r.text) && mock.calls.slice(before).every((c) => c.method === 'GET'));

  // ----- posting now -----
  const id = await create('editor');
  check('a post to work with', id > 0 && slidesOf(id) >= 1);
  html = await tabPage('editor', id);
  check('the Post tab offers both', html.includes(`/admin/social/${id}/post?to=fb`) && html.includes('Post to Facebook') && html.includes('Post to all connected accounts'), '');
  html = await tabPage('maker', id);
  check('making posts alone gives no posting', !html.includes(`/admin/social/${id}/post`) && html.includes('Copy words and open'));
  check('nor the confirmation, the pictures or an action', (await get(`/admin/social/${id}/post?to=fb`, 'maker')).status === 403 && (await upload('maker', id)).status === 403 && (await upload('writer', id)).status === 403);
  const out = await get(`/admin/social/${id}/post?to=fb`);
  check('signed out', [302, 303].includes(out.status) && out.loc.includes('/admin/login'), `${out.status} ${out.loc}`);

  html = (await get(`/admin/social/${id}/post?to=both`, 'editor')).text;
  check('the confirmation says where, what and what cannot be undone', html.includes('Grace Valley Test Page') && html.includes('gracevalleytest') && html.includes('A made-up work day') && html.includes('needs JavaScript') && !/name="when"/.test(html));
  check('opening it posts nothing', mock.posts.length === 0 && sends(id).length === 0);
  check('a wrong size is refused', (await upload('editor', id, { files: await Promise.all(Array.from({ length: slidesOf(id) }, () => jpeg(800, 800))) })).status === 400);
  const png = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: '#000' } }).png().toBuffer();
  check('not a JPEG is refused', (await upload('editor', id, { files: Array(slidesOf(id)).fill(png) })).status === 400);
  check('too few pictures are refused', slidesOf(id) === 1 || (await upload('editor', id, { files: [await jpeg()] })).status === 400);
  check('someone else’s page is refused', (await upload('editor', id, { user: PEOPLE.other.id })).status === 409);
  check('an old version is refused', (await upload('editor', id, { version: 999 })).status === 409);
  const gps = await sharp(await jpeg()).withExif({ IFD0: { Copyright: 'SYNTHETIC-HIDDEN' } }).jpeg().toBuffer();
  let u = await upload('editor', id, { files: Array(slidesOf(id)).fill(gps) });
  check('pictures are taken', u.status === 200 && !!u.batch, JSON.stringify(u));
  const staged = await fetch(`${BASE}/api/admin/social/${id}/pictures/${u.batch}/0`, { headers: { Cookie: PEOPLE.editor.cookie } });
  const bytes = Buffer.from(await staged.arrayBuffer());
  check('and shown back without hidden information', staged.status === 200 && staged.headers.get('cache-control') === 'no-store' && !bytes.includes('SYNTHETIC-HIDDEN') && gps.includes('SYNTHETIC-HIDDEN'));
  check('only to the person who made them', (await get(`/api/admin/social/${id}/pictures/${u.batch}/0`, 'other')).status === 404);
  r = await confirm('other', id, u.batch, 'both');
  check('nor can another person confirm them', r.status === 409 && sends(id).length === 0);
  r = await confirm('editor', id, u.batch, 'both');
  check('confirmed', r.status === 303 && r.loc.includes('n=sent'), `${r.status} ${r.text.slice(0, 300)}`);
  let s = await wait(id);
  check('posted to both', s.length === 2 && s.every((x) => x.state === 'posted' && x.link.startsWith('https://')), JSON.stringify(s.map((x) => [x.network, x.state, x.code, x.detail])));
  const n = slidesOf(id);
  check('Facebook got one post with every picture', mock.posts.length === 1 && mock.posts[0].attached.length === n && [...mock.photos.values()].every((p) => !p.published));
  check('Instagram got one post', mock.media.length === 1 && mock.media[0].pictures === n && mock.media[0].caption === s.find((x) => x.network === 'ig').words);
  check('Instagram fetched cleaned JPEGs, not to be indexed', mock.fetched.length === n && mock.fetched.every((f) => f.status === 200 && f.type === 'image/jpeg' && /noindex/.test(f.robots) && !f.bytes.includes('SYNTHETIC-HIDDEN')));
  const spent = mock.fetched[0].url;
  check('the address is long, random and dead afterwards', /\/social-pictures\/[A-Za-z0-9_-]{43}\.jpg$/.test(spent) && (await fetch(spent)).status === 404 && one('SELECT COUNT(*) AS n FROM social_addresses').n === 0);
  check('the pictures are deleted', outFiles().length === 0, outFiles().join());
  check('marked as posted with the address', marks(id).length === 2 && marks(id).every((m) => m.link.startsWith('https://') && m.posted_by === PEOPLE.editor.id));
  html = await tabPage('editor', id);
  check('the tab says so and offers no second post', html.includes('See the post') && !html.includes(`/admin/social/${id}/post`) && html.includes('Posted everywhere'));
  r = await confirm('editor', id, u.batch, 'both');
  check('confirming again posts nothing', r.status === 409 && mock.posts.length === 1 && mock.media.length === 1);
  u = await upload('editor', id);
  r = await confirm('editor', id, u.batch, 'fb');
  check('a marked network is not posted again', r.status === 409 && /already marked/.test(r.text) && mock.posts.length === 1);
  const audit = JSON.stringify(q("SELECT * FROM audit_log WHERE action LIKE 'social.%'"));
  check('audit holds ids only', audit.includes('social.posted') && !audit.includes('made-up') && !audit.includes('social-pictures') && !/(LONG|PAGE\d{4})/.test(audit));
  check('logs hold no token, secret, words or address', !/(LONG|PAGE\d{4})[0-9a-f]{8}|social-pictures\/|mockappsecret|made-up work day/i.test(logs.join('')));

  // ----- outcomes -----
  const fresh = async (to = 'fb') => { mock.reset(); const post = await create('editor'); const up = await upload('editor', post); return { post, batch: up.batch, go: () => confirm('editor', post, up.batch, to) }; };
  const outcome = async (op, what, to = 'fb') => { const t = await fresh(to); mock.next(op, what); await t.go(); return { ...t, s: (await wait(t.post))[0] }; };

  let o = await outcome('feed', 'lost');
  check('an answer lost after the post was made: unknown', o.s.state === 'unknown' && mock.posts.length === 1 && marks(o.post).length === 0, `${o.s.state} ${o.s.code}`);
  await sleep(3500);
  check('and never sent again by itself', mock.count('feed') === 1 && sends(o.post)[0].state === 'unknown');
  html = await tabPage('editor', o.post);
  check('it says to look', html.includes('It may have been posted') && html.includes('Try again') && !html.includes(`/admin/social/${o.post}/post?to=fb`));
  const up2 = await upload('editor', o.post);
  check('confirming again is refused while unsettled', (await confirm('editor', o.post, up2.batch, 'fb')).status === 409 && mock.count('feed') === 1);
  r = await req('maker', 'POST', `/admin/social/${o.post}`, { action: `sendretry:${o.s.id}`, tab: 'post', page_user: String(PEOPLE.maker.id) });
  check('only someone who may post decides', sends(o.post)[0].state === 'unknown');
  r = await req('editor', 'POST', `/admin/social/${o.post}`, { action: `sendposted:${o.s.id}`, tab: 'post', page_user: String(PEOPLE.editor.id), [`link_send_${o.s.id}`]: 'https://www.facebook.com/synthetic' });
  check('“Posted” marks it', r.status === 303 && sends(o.post)[0].state === 'posted' && marks(o.post)[0]?.link === 'https://www.facebook.com/synthetic');
  o = await outcome('feed', { error: { code: 2, status: 500, transient: true } });
  check('a passing problem at the post itself: unknown', o.s.state === 'unknown');
  r = await req('editor', 'POST', `/admin/social/${o.post}`, { action: `sendretry:${o.s.id}`, tab: 'post', page_user: String(PEOPLE.editor.id) });
  check('“Try again” offers it again, through the confirmation', sends(o.post)[0].state === 'failed' && (await tabPage('editor', o.post)).includes(`/admin/social/${o.post}/post?to=fb`) && mock.count('feed') === 1);
  for (const [name, what] of [['a proxy page', 'html'], ['unreadable', 'garbage']]) {
    o = await outcome('feed', what);
    check(`${name} at the post: unknown`, o.s.state === 'unknown', `${o.s.state}`);
  }
  o = await outcome('publish', 'lost', 'ig');
  check('Instagram publish answer lost: unknown', o.s.state === 'unknown' && mock.media.length === 1);
  o = await outcome('photo', 'lost');
  check('lost before the post: a plain failure, nothing public', o.s.state === 'failed' && mock.posts.length === 0, `${o.s.state} ${o.s.code}`);
  for (const [code, sub, word] of [[4, 0, 'limit'], [32, 0, 'limit'], [17, 0, 'limit'], [200, 0, 'permission'], [10, 0, 'permission'], [368, 0, 'policies'], [100, 0, 'did not accept']]) {
    o = await outcome('feed', { error: { code, subcode: sub, status: 400 } });
    check(`error ${code} in plain words`, o.s.state === 'failed' && new RegExp(word, 'i').test(o.s.detail), `${o.s.state} ${o.s.detail}`);
  }
  o = await outcome('media', { error: { code: 100, status: 400, message: 'bad https://leak.example/social-pictures/abc token' } }, 'ig');
  check('Meta’s words are cleaned and capped', o.s.state === 'failed' && !o.s.detail.includes('leak.example') && o.s.detail.length <= 300);
  o = await outcome('status', { status: 'ERROR' }, 'ig');
  check('a container error', o.s.state === 'failed' && o.s.code === 'container' && mock.count('publish') === 0);
  o = await outcome('status', { status: 'EXPIRED' }, 'ig');
  check('an expired container', o.s.state === 'failed' && o.s.code === 'container');
  o = await outcome('status', { status: 'IN_PROGRESS' }, 'ig');
  check('in progress is asked again', o.s.state === 'posted' && mock.count('status') >= 2);

  // partial
  mock.reset();
  const part = await create('editor');
  u = await upload('editor', part);
  mock.next('media', { error: { code: 4, status: 400 } });
  await confirm('editor', part, u.batch, 'both');
  s = await wait(part);
  check('Facebook yes, Instagram no', s.find((x) => x.network === 'fb').state === 'posted' && s.find((x) => x.network === 'ig').state === 'failed' && marks(part).map((m) => m.network).join() === 'fb');
  html = await tabPage('editor', part);
  check('each is said on its own', html.includes('data-send="ig" data-state="failed"') && html.includes('See the post') && html.includes(`/admin/social/${part}/post?to=ig`) && !html.includes(`/admin/social/${part}/post?to=fb`));

  // ----- a set time -----
  mock.reset();
  const timed = await create('editor', 'synthetic-two');
  u = await upload('editor', timed);
  r = await confirm('editor', timed, u.batch, 'fb', { when: 'later', at: local(Date.now() - 3600_000) });
  check('a time that has passed is refused', r.status === 400 && sends(timed).length === 0);
  r = await confirm('editor', timed, u.batch, 'fb', { when: 'later', at: local(Date.now() + 100 * 86400_000) });
  check('too far ahead is refused', r.status === 400);
  const when = Date.now() + 2 * 86400_000;
  r = await confirm('editor', timed, u.batch, 'fb', { when: 'later', at: local(when) });
  check('set', r.status === 303 && r.loc.includes('n=scheduled') && sends(timed)[0].state === 'waiting', `${r.status}`);
  await sleep(800);
  check('never early', mock.posts.length === 0 && sends(timed)[0].state === 'waiting' && kept(sends(timed)[0].batch_id));
  html = await tabPage('editor', timed);
  check('the tab says when, with Cancel', /The site will post this /.test(html) && html.includes(`value="sendcancel:${sends(timed)[0].id}"`));
  check('it is on the calendar', (await get(`/admin/calendar?month=${local(when).slice(0, 7)}`, 'editor')).text.includes('A made-up picnic'));
  r = await req('editor', 'POST', `/admin/social/${timed}`, { action: `sendcancel:${sends(timed)[0].id}`, tab: 'post', page_user: String(PEOPLE.editor.id) });
  check('cancelled before it goes', r.status === 303 && sends(timed)[0].state === 'cancelled' && !kept(sends(timed)[0].batch_id), `${r.status} ${r.loc} ${sends(timed)[0].state} ${kept(sends(timed)[0].batch_id)}`);
  const set = async (over = {}) => {
    mock.reset();
    const post = await create('editor', 'synthetic-two');
    const up = await upload('editor', post);
    await confirm('editor', post, up.batch, 'fb', { when: 'later', at: local(Date.now() + 3600_000), ...over });
    return post;
  };
  const due = (post, ago = 1000) => run('UPDATE social_sends SET at = ? WHERE post_id = ?', Date.now() - ago, post);
  let p = await set(); due(p);
  s = await wait(p);
  check('posted when the time comes', s[0].state === 'posted' && mock.posts.length === 1, `${s[0].state} ${s[0].code}`);
  p = await set(); due(p, 7 * 3600_000);
  s = await wait(p);
  check('hours late: given up with a notice', s[0].state === 'failed' && s[0].code === 'late' && mock.posts.length === 0 && (await tabPage('editor', p)).includes('the time passed long before'));
  p = await set();
  const words = formWith((await get(`/admin/social/${p}?tab=words`, 'editor')).text, 'value="wordfields"') ?? formsOf((await get(`/admin/social/${p}?tab=words`, 'editor')).text).map(fieldsOf).find((f) => f.has('wordfields'));
  words.set('action', 'save'); words.set('words_fb', 'Changed words for a made-up post.');
  r = await req('editor', 'POST', `/admin/social/${p}?tab=words`, words);
  check('changing the post cancels the set time, and says so', r.loc.includes('n=cancelledsend') && sends(p)[0].state === 'cancelled' && sends(p)[0].code === 'changed', `${r.status} ${r.loc} ${sends(p)[0].state}`);
  p = await set(); run('UPDATE social_posts SET data = json_set(data, \'$.words.fb\', ?) WHERE id = ?', 'Changed behind its back', p); due(p);
  s = await wait(p);
  check('a change from anywhere is seen at the time', s[0].state === 'failed' && s[0].code === 'changed' && mock.posts.length === 0);
  p = await set(); run("UPDATE stories SET status = 'unpublished', rev = rev + 1 WHERE slug = 'synthetic-two'"); due(p);
  s = await wait(p);
  check('a story that is no longer live is not posted', s[0].state === 'failed' && s[0].code === 'source' && mock.posts.length === 0, `${s[0].code}`);
  run("UPDATE stories SET status = 'live', rev = rev + 1 WHERE slug = 'synthetic-two'");
  p = await set(); run("UPDATE users SET role_id = 'maker', role_stamp = role_stamp + 1 WHERE id = ?", PEOPLE.editor.id); due(p);
  s = await wait(p);
  check('a person who may no longer post', s[0].state === 'failed' && s[0].code === 'person' && mock.posts.length === 0, `${s[0].code}`);
  run("UPDATE users SET role_id = 'editor', role_stamp = role_stamp + 1 WHERE id = ?", PEOPLE.editor.id);
  p = await set(); feature(); await sleep(1200); due(p);
  s = await wait(p);
  check('feature off: nothing is posted', s[0].state === 'failed' && s[0].code === 'off' && mock.posts.length === 0);
  for (const url of ['/admin/social/connect', `/admin/social/${p}/post`, '/admin/social/connect/callback']) check(`off: ${url} is not there`, (await get(url, 'admin')).status === 404);
  check('off: no public picture address', (await get(`/social-pictures/${'a'.repeat(43)}.jpg`)).status === 404);
  feature('social'); await sleep(1200);
  check('a wrong address is a plain 404', (await get('/social-pictures/x.jpg')).status === 404 && (await get(`/social-pictures/${'a'.repeat(43)}.jpg`)).status === 404);

  // ----- ended, disconnect -----
  o = await outcome('feed', { error: { code: 190, subcode: 460, status: 400 } });
  check('an ended token: connect again', o.s.state === 'failed' && /password was changed/.test(o.s.detail));
  html = await connectPage();
  check('the screen says so, without an error page', /data-again/.test(html) && /Connect again/.test(html));
  check('the Post tab offers nothing meanwhile', !(await tabPage('editor', o.post)).includes(`/admin/social/${o.post}/post`));
  await finish(await signIn());
  check('signing in again keeps the Page', /Connected:<\/strong> Grace Valley Test Page/.test(await connectPage()));
  run('DELETE FROM service_secrets WHERE 0');
  mock.accessEnds = Math.floor(Date.now() / 1000) + 5 * 86400;
  await choose('1001');
  check('a warning before a known end date', /data-soon/.test(await connectPage()));
  mock.accessEnds = Math.floor(Date.now() / 1000) + 60 * 86400;
  await choose('1001');
  p = await set();
  r = await req('admin', 'POST', '/admin/social/connect', (() => { const f = new URLSearchParams({ action: 'disconnect', confirm: 'yes', page_user: String(PEOPLE.admin.id), version: String(one("SELECT version FROM service_secrets WHERE service = 'meta'").version) }); return f; })());
  check('disconnected, Meta asked to revoke, set times cancelled', r.status === 303 && r.loc.includes('n=disconnected') && mock.count('revoke') === 1 && sends(p)[0].state === 'cancelled' && !/Connected:<\/strong>/.test(await connectPage()), `${r.status} ${r.loc}`);
  check('the app’s details stay', /value="start"/.test(await connectPage()));
  await finish(await signIn()); await choose('1001');

  // ----- an address that cannot be reached -----
  await stop();
  await start(ROOT, { META_TEST_PUBLIC_ADDRESS: '' });
  html = await connectPage();
  check('the screen says Instagram cannot reach the site', /data-unreachable/.test(html));
  mock.reset();
  const far = await create('editor');
  u = await upload('editor', far);
  r = await confirm('editor', far, u.batch, 'ig');
  check('and Instagram is refused', r.status === 409 && mock.count('media') === 0);
  r = await confirm('editor', far, u.batch, 'fb');
  check('Facebook still posts, without any public address', r.status === 303 && (await wait(far))[0].state === 'posted' && mock.fetched.length === 0);
  await stop();
}

// ---------- (3) never twice ----------
async function twiceTests() {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-socialpost-twice-')); made.push(dataDir);
  if (!mock.listening) await mock.listen(MOCK_PORT).catch(() => {});
  await start();
  world();
  await sleep(1200);
  await connectAll();
  mock.reset();

  let id = await create('editor');
  let u = await upload('editor', id);
  mock.next('feed', { delay: 600 });
  const both = await Promise.all([confirm('editor', id, u.batch), confirm('editor', id, u.batch), confirm('editor', id, u.batch)]);
  await wait(id);
  check('a double press posts once', mock.posts.length === 1 && sends(id).length === 1 && both.filter((r) => r.status === 303).length === 1, both.map((r) => r.status).join());

  mock.reset();
  id = await create('editor');
  const one_ = await upload('editor', id), two = await upload('other', id);
  const tabs = await Promise.all([confirm('editor', id, one_.batch), confirm('other', id, two.batch)]);
  await wait(id);
  check('two people, two tabs: once', mock.posts.length === 1 && tabs.filter((r) => r.status === 303).length === 1, tabs.map((r) => r.status).join());

  // two processes on the same data
  await start(ROOT, {}, PORT + 5);
  mock.reset();
  const many = [];
  for (let i = 0; i < 6; i++) { const post = await create('editor'); const up = await upload('editor', post); await confirm('editor', post, up.batch, 'fb', { when: 'later', at: local(Date.now() + 3600_000) }); many.push(post); }
  run("UPDATE social_sends SET at = ? WHERE state = 'waiting'", Date.now() - 1000);
  for (const post of many) await wait(post);
  await sleep(1000);
  check('two processes: each posted once', mock.posts.length === 6 && many.every((post) => sends(post)[0].state === 'posted' && sends(post)[0].attempts === 1), `${mock.posts.length}`);
  await stop(second);

  // killed while Meta is making the post
  mock.reset();
  id = await create('editor');
  u = await upload('editor', id);
  await confirm('editor', id, u.batch, 'fb', { when: 'later', at: local(Date.now() + 3600_000) });
  mock.next('feed', { hang: true, done: true });
  mock.next('feed', { delay: 1 });
  run('UPDATE social_sends SET at = ? WHERE post_id = ?', Date.now() - 1000, id);
  for (let i = 0; i < 100 && mock.count('feed') === 0; i++) await sleep(100);
  await sleep(200);
  await stop(server, 'SIGKILL');
  check('killed in the middle of the post', sends(id)[0].state === 'sending' && sends(id)[0].publishing === 1, JSON.stringify(sends(id)[0]));
  await start();
  const s = await wait(id, (x) => x[0].state !== 'sending', 15000);
  await sleep(1000);
  check('after a restart: it may have been posted, and not sent again', s[0].state === 'unknown' && mock.count('feed') === 1, `${s[0].state} ${mock.count('feed')}`);

  // killed before anything public
  mock.reset();
  id = await create('editor');
  u = await upload('editor', id);
  await confirm('editor', id, u.batch, 'fb', { when: 'later', at: local(Date.now() + 3600_000) });
  mock.next('photo', 'hang');
  run('UPDATE social_sends SET at = ? WHERE post_id = ?', Date.now() - 1000, id);
  for (let i = 0; i < 100 && mock.count('photo') === 0; i++) await sleep(100);
  await stop(server, 'SIGKILL');
  check('killed while getting it ready', sends(id)[0].state === 'sending' && sends(id)[0].publishing === 0);
  await start();
  const again = await wait(id, (x) => x[0].state === 'posted', 20000);
  check('it is carried out once after the restart', again[0].state === 'posted' && mock.posts.length === 1 && again[0].attempts === 2, `${again[0].state} ${mock.posts.length}`);
  check('nothing is left behind', !kept(sends(id)[0].batch_id) && one('SELECT COUNT(*) AS n FROM social_addresses').n === 0);

  // an old staged batch goes within a day
  id = await create('editor');
  u = await upload('editor', id);
  run('UPDATE social_batches SET created_at = ? WHERE id = ?', Date.now() - 25 * 3600_000, u.batch);
  await sleep(1200);
  check('pictures never confirmed are deleted', !kept(u.batch) && !one('SELECT 1 AS x FROM social_batches WHERE id = ?', u.batch));
  await stop();
}

// ---------- (4) the release before ----------
async function oldTests() {
  if (!OLD_ROOT) { console.log('(OLD_ROOT not set: the release before was not run)'); return; }
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-socialpost-old-')); made.push(dataDir);
  const oldMigrations = readMigrationsFromDir(path.join(OLD_ROOT, 'src/lib/db/migrations'));
  await start(OLD_ROOT);
  withDb((d) => {
    person(d, 'oldadmin', { admin: true });
    d.prepare("INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES ('manager', 'Runs accounts', 0, 1, 1, 1), ('small', 'Small', 0, 1, 1, 1)").run();
    d.prepare("INSERT INTO role_permissions (role_id, permission, scope) SELECT 'manager', permission, scope FROM role_permissions WHERE role_id = 'editor'").run();
    d.prepare("INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES ('manager', 'people.manage', 'all'), ('small', 'people.manage', 'all')").run();
  });
  check('the release before runs', (await get('/admin', 'oldadmin')).status === 200);
  await stop();
  await start();
  check('this release upgrades it', (await get('/admin', 'oldadmin')).status === 200);
  const holds = (role) => q("SELECT scope FROM role_permissions WHERE role_id = ? AND permission = 'social.post'", role).map((r) => r.scope).join();
  check('administrators and editors post; a communicator does not', holds('admin') === 'all' && holds('editor') === 'all' && holds('communicator') === '');
  check('a role that could give the Editor role still can; one that could not gets nothing', holds('manager') === 'all' && holds('small') === '', `${holds('manager')}/${holds('small')}`);
  check('migration 092 is new since then', oldMigrations.every((m) => !m.name.startsWith('092')) && MIGRATIONS.some((m) => m.name.startsWith('092')));
  await stop();
  await start(OLD_ROOT);
  for (const url of ['/', '/admin', '/admin/editors', '/admin/roles']) check(`the release before still serves ${url}`, (await get(url, url === '/' ? null : 'oldadmin')).status === 200);
  await stop();
}

// ---------- (5) a browser ----------
async function browserTests() {
  const require = createRequire(import.meta.url);
  let chromium;
  try { ({ chromium } = require(require.resolve('playwright', { paths: [process.env.PLAYWRIGHT_ROOT ?? ROOT, ROOT] }))); } catch { console.log('(Playwright not found: the browser part was not run)'); return; }
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-socialpost-ui-')); made.push(dataDir);
  await mock.listen(MOCK_PORT).catch(() => {});
  mock.reset();
  await start();
  world();
  // The new dashboard is the one with a dark mode.
  run('UPDATE users SET new_dashboard = 1 WHERE id = ?', PEOPLE.admin.id);
  await sleep(1200);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
  const AXE = process.env.AXE_JS ? fs.readFileSync(process.env.AXE_JS, 'utf8') : '';
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const errors = [];
  async function open(width, scheme = 'light', js = true) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, javaScriptEnabled: js, colorScheme: scheme, reducedMotion: 'reduce' });
    await context.addCookies([{ name: '__Host-imc_session', value: PEOPLE.admin.cookie.split('=')[1], domain: 'localhost', path: '/', secure: true }]);
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    return { context, page };
  }
  async function look(page, name) {
    for (const [width, scheme] of [[1280, 'light'], [1280, 'dark'], [390, 'light'], [360, 'light']]) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(150);
      const m = await page.evaluate(() => {
        const small = [...document.querySelectorAll('main button, main a.cms-btn, main input:not([type=hidden]):not([type=radio]):not([type=checkbox]), main summary, main label.so-check, main label.smc-check, main label.smc-page')]
          .filter((e) => e.offsetParent !== null && e.getBoundingClientRect().height > 0 && e.getBoundingClientRect().height < 43.5).map((e) => `${e.tagName} ${e.textContent.trim().slice(0, 30)} ${Math.round(e.getBoundingClientRect().height)}`);
        return { wide: document.documentElement.scrollWidth - document.documentElement.clientWidth, small };
      });
      check(`${name} at ${width} ${scheme}: no sideways scroll`, m.wide <= 1, `${m.wide}`);
      check(`${name} at ${width} ${scheme}: 44px targets`, m.small.length === 0, m.small.join(' | '));
      if (AXE && width !== 360) {
        if (!(await page.evaluate(() => !!window.axe))) await page.addScriptTag({ content: AXE });
        const bad = await page.evaluate(async () => (await window.axe.run(document, { resultTypes: ['violations'] })).violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`));
        check(`${name} at ${width} ${scheme}: axe`, bad.length === 0, bad.join(' ; '));
      }
      if (SHOTS && width !== 360) await page.screenshot({ path: path.join(SHOTS, `${name}-${width}${scheme === 'dark' ? '-dark' : ''}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ colorScheme: 'light' });
  }
  const { page, context } = await open(1280);
  await page.goto(`${BASE}/admin/social/connect`);
  await look(page, 'connect-empty');
  await page.fill('#smc-app_id', APP_ID);
  await page.fill('#smc-app_secret', APP_SECRET);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Connect with Facebook' }).click();
  await page.waitForSelector('#smc-pages');
  await look(page, 'connect-choose');
  await page.getByText('Grace Valley Test Page').click();
  await page.getByRole('button', { name: 'Use this Page' }).click();
  await page.waitForSelector('text=The Page is connected.');
  await look(page, 'connect-connected');

  const id = await create('admin');
  await page.goto(`${BASE}/admin/social/${id}?tab=post`);
  await look(page, 'post-tab');
  await page.getByRole('link', { name: 'Post to all connected accounts' }).click();
  await look(page, 'confirm-before');
  await page.getByRole('button', { name: 'Make the pictures and continue' }).click();
  await page.waitForSelector('[data-made] img', { timeout: 60000 });
  await page.waitForFunction(() => [...document.querySelectorAll('[data-made] img')].every((i) => i.complete && i.naturalWidth === 1080));
  check('the browser made the pictures at 1080 wide', true);
  await look(page, 'confirm');
  // keyboard: the choices are reached and the button pressed without a pointer
  await page.focus('input[name="when"][value="now"]');
  await page.keyboard.press('ArrowDown');
  check('the keyboard chooses a set time', await page.isChecked('input[name="when"][value="later"]'));
  await page.keyboard.press('ArrowUp');
  mock.next('media', { error: { code: 4, status: 400 } });
  await page.getByRole('button', { name: 'Yes, post to 2 accounts' }).focus();
  await page.keyboard.press('Enter');
  await page.waitForURL(/tab=post/, { timeout: 40000 });
  await wait(id);
  await page.reload();
  check('one network failed, shown beside the one that went', (await page.locator('[data-send="ig"][data-state="failed"]').count()) === 1 && mock.posts.length === 1);
  await look(page, 'result-one-failed');

  const later = await create('admin', 'synthetic-two');
  await page.goto(`${BASE}/admin/social/${later}/post?to=fb&size=square`);
  await page.getByRole('button', { name: 'Make the pictures and continue' }).click();
  await page.waitForSelector('[data-made] img', { timeout: 60000 });
  await page.getByLabel('At a set time').check();
  await page.fill('#so-at', local(Date.now() + 2 * 86400_000));
  await page.getByRole('button', { name: 'Yes, post to Facebook' }).click();
  await page.waitForSelector('text=The site will post this');
  await look(page, 'set-time');

  const lost = await create('admin');
  await page.goto(`${BASE}/admin/social/${lost}/post?to=fb`);
  await page.getByRole('button', { name: 'Make the pictures and continue' }).click();
  await page.waitForSelector('[data-made] img', { timeout: 60000 });
  mock.next('feed', 'lost');
  await page.getByRole('button', { name: 'Yes, post to Facebook' }).click();
  await page.waitForSelector('text=It may have been posted', { timeout: 40000 });
  await look(page, 'may-have-been-posted');
  run("UPDATE service_secrets SET config = json_set(config, '$.ended', '1') WHERE service = 'meta'");
  await page.goto(`${BASE}/admin/social/connect`);
  await look(page, 'connect-ended');
  check('no errors in the browser', errors.length === 0, errors.join(' | ').slice(0, 800));
  await context.close();

  const plain = await open(390, 'light', false);
  await plain.page.goto(`${BASE}/admin/social/${later}/post?to=fb`);
  check('without JavaScript it says pictures need it', (await plain.page.content()).includes('Making the pictures needs JavaScript'));
  await plain.context.close();
  await stop();
}

try {
  if (ONLY.includes('rules')) { await rulesTests(); section('rules'); }
  if (ONLY.includes('server')) { await serverTests(); section('server'); }
  if (ONLY.includes('twice')) { await twiceTests(); section('never twice'); }
  if (ONLY.includes('old')) { await oldTests(); section('the release before'); }
  if (ONLY.includes('browser')) { await browserTests(); section('browser'); }
} catch (err) {
  fails++; console.log(err.stack); console.log(logs.join('').slice(-3000));
} finally {
  await browser?.close();
  await stop();
  await stop(second);
  await mock.close().catch(() => {});
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
}
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
