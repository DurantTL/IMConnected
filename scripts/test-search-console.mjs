#!/usr/bin/env node
// Issue #281: Google Search Console. The BUILT server on a throwaway DATA_DIR with synthetic data only, and a local mock
// of Google's sign-in and Search Console API (mock-search-console.mjs). Google is never asked and no real key is used.
// (1) the rules alone, (2) the release before: upgrade, custom roles, and that release still running (OLD_ROOT=<its built
// checkout>), (3) the server: connecting, the property, the figures, stories, rights, (4) Google failing, (5) Google slow, long lists,
// and what happens meanwhile, (6) a browser.
//   npm run build && node scripts/test-search-console.mjs     # from the repo root; PORT (default 31610), MOCK_PORT
// SHOTS=<folder> saves screenshots. PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1, AXE_JS. ONLY=rules,old,server,safety,slow,browser
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { APP, createMock, SCOPE } from './mock-search-console.mjs';
import { findPlaywright } from './test-browser.mjs';

registerHooks({ resolve(spec, context, next) {
  try { return next(spec, context); } catch (err) {
    if (spec.startsWith('.') && !/\.\w+$/.test(spec)) return next(`${spec}.ts`, context);
    throw err;
  }
} });
const rules = await import('../src/lib/search-console-rules.ts');
const { privateWords } = await import('../src/lib/audience-rules.ts');

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 31610);
const MOCK_PORT = Number(process.env.MOCK_PORT || PORT + 1);
const BASE = `http://localhost:${PORT}`;
const OLD_ROOT = process.env.OLD_ROOT ? path.resolve(process.env.OLD_ROOT) : '';
const SHOTS = process.env.SHOTS || '';
const ONLY = (process.env.ONLY || 'rules,old,server,safety,slow,browser').split(',');
let dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-searchconsole-'));
const made = [dataDir];
let passes = 0, fails = 0, server, second, browser;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIGRATIONS = readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations'));
const mock = createMock(BASE);

const withDb = (fn, dir = dataDir) => { const d = openDatabase(dir); try { return fn(d); } finally { d.close(); } };
const q = (sql, ...a) => withDb((d) => d.prepare(sql).all(...a));
const one = (sql, ...a) => q(sql, ...a)[0];
const run = (sql, ...a) => withDb((d) => d.prepare(sql).run(...a));
const sha = (b) => createHash('sha256').update(b).digest('hex');

async function start(dir = ROOT, extra = {}, port = PORT) {
  const it = spawn(process.execPath, [path.join(dir, 'dist/server/entry.mjs')], {
    cwd: dir,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dataDir, SITE_URL: BASE, STORY_SYNC_TEST: '1', AUTH_SECRET: 'synthetic-searchconsole-' + 's'.repeat(40), RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', NO_PROXY: 'localhost,127.0.0.1', SEARCH_CONSOLE_PRESS_MS: '1', ...mock.env(MOCK_PORT), ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (port === PORT) server = it; else second = it;
  it.stdout.on('data', (d) => logs.push(String(d)));
  it.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { const r = await fetch(`http://localhost:${port}/admin/login`); await r.text(); if (r.status === 200) return; } catch { /* starting */ } await sleep(100); }
  throw new Error('the server did not start: ' + logs.join('').slice(-2000));
}
async function stop() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const gone = new Promise((r) => server.once('exit', r));
  server.kill();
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

const PAGE = '/admin/audience/search';
const CONNECT = `${PAGE}/connect`;
const state = () => one('SELECT * FROM searchconsole_settings WHERE id = 1') ?? {};
const kept = (period = '28d') => { const r = one('SELECT data FROM searchconsole_reports WHERE period = ?', period); return r ? JSON.parse(r.data) : null; };
/** As if the kept answer and the last question were long ago. */
const age = () => { run('UPDATE searchconsole_reports SET fetched_at = fetched_at - 86400000'); run('UPDATE searchconsole_settings SET asked_at = 0, wait_until = 0'); };
const apiCalls = () => mock.state.requests.filter((r) => r.path.startsWith('/webmasters')).length;
const unescapeHtml = (s) => unescape(s.replace(/&#34;/g, '"'));

async function form(who, url, has, changes = {}) {
  const html = (await get(url, who)).text;
  const found = formsOf(html).find((f) => has.every((h) => f.includes(h)));
  if (!found) return { status: 0, text: html, loc: '' };
  const data = fieldsOf(found);
  for (const [k, v] of Object.entries(changes)) data.set(k, v);
  const action = /<form\b[^>]*\baction="([^"]*)"/.exec(found)?.[1];
  return req(who, 'POST', action ? unescape(action) : url, data);
}
const saveApp = (who = 'admin', values = APP) => form(who, CONNECT, ['value="save"'], { field_client_id: values.client_id, field_client_secret: values.client_secret });
const signIn = async (who = 'admin') => {
  const r = await form(who, CONNECT, ['value="start"']);
  if (!r.loc.includes('/auth')) return { start: r, path: '', cookie: '' };
  const to = new URL((await fetch(r.loc, { redirect: 'manual' })).headers.get('location'));
  return { start: r, sent: new URL(r.loc), path: to.pathname + to.search, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] };
};
const finish = (b, who = 'admin') => get(b.path, who, { Cookie: b.cookie });
const chooseProperty = (property, who = 'admin') => form(who, `${CONNECT}?change=1`, ['value="property"'], { property });

function people() {
  withDb((d) => {
    person(d, 'admin', { admin: true, access: 'full' });
    person(d, 'stale', { admin: true, access: 'full', fresh: false });
    person(d, 'editor', { access: 'full', role: 'editor' });
    person(d, 'writer', { access: 'contributor', role: 'contributor' });
    const now = Date.now();
    d.prepare("INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES ('looker', 'Looker', 0, 1, ?, ?)").run(now, now);
    d.exec("INSERT INTO role_permissions (role_id, permission, scope) VALUES ('looker', 'audience.view', 'all'), ('looker', 'searchconsole.view', 'all')");
    person(d, 'looker', { role: 'looker' });
  });
}

function rulesChecks() {
  section('the rules');
  const { spans, propertyCovers, pathOn, tidyWords, figuresOf } = rules;
  const spanDays = (x) => Math.round((Date.parse(x.to) - Date.parse(x.from)) / 86400000) + 1;
  const s = spans('28d', '2026-12-24');
  check('28 days and the 28 before', s.now.from === '2026-11-27' && s.before.from === '2026-10-30' && s.before.to === '2026-11-26', JSON.stringify(s));
  const m = spans('3m', '2026-12-24');
  check('3 months and as many days before', m.now.from === '2026-09-25' && m.before.to === '2026-09-24' && m.before.from === '2026-06-26' && spanDays(m.now) === 91 && spanDays(m.before) === 91, JSON.stringify(m));
  check('12 months have nothing before (Google keeps 16)', spans('12m', '2026-12-24').before === null);
  const site = 'https://www.example.org';
  const cases = [['https://www.example.org/', 'ok'], ['sc-domain:example.org', 'ok'], ['sc-domain:www.example.org', 'ok'], ['http://www.example.org/', 'not-https'], ['https://example.org/', 'other-site'], ['https://www.example.org/blog/', 'part'], ['sc-domain:ample.org', 'other-site'], ['sc-domain:news.example.org', 'other-site'], ['sc-creator-profile:x', 'kind'], ['https://www.example.org.evil.example/', 'other-site']];
  for (const [property, want] of cases) check(`property ${property}`, propertyCovers(property, site) === want, propertyCovers(property, site));
  check('an unverified property is refused', propertyCovers('sc-domain:example.org', site, 'siteUnverifiedUser') === 'unverified');
  check('only this site’s pages are read', pathOn(site, 'https://www.example.org/stories/a?x=1#y') === '/stories/a' && pathOn(site, 'https://blog.example.org/stories/a') === '' && pathOn(site, 'javascript:alert(1)') === '' && pathOn(site, 'https://www.example.org/admin') === '');
  for (const words of ['jane@example.org', 'jane at example dot org', 'jane [at] example [dot] org', 'jane.doe at gmail.com', 'jane at example.org', 'jane(at)example.org', 'jane (at) example.org', 'jane[at]example[dot]org', 'jane[at]example.org', 'jane at  example.church', 'mail jane at example.co.uk', 'jane at example dot org bulletin', 'call 515-555-0142', 'phone 5155550142', '(515) 555 0142']) check(`private words are left out: ${words}`, privateWords(words) && tidyWords(words).words === '');
  for (const words of ['potluck at 5.pm', 'live stream at 11.am', 'camp meeting 2026', 'sabbath school at 9', 'church at des moines', 'john 3:16', 'events december 14 2026', 'the man at the gate dot the i', 'look at the dot on the map', 'church picnic 2025 2026 schedule', 'camp at 9.30', 'meet at st. louis church', 'potluck at noon', 'worship at 10 a.m. sunday', 'john 3.16 at church']) check(`ordinary words stay: ${words}`, !privateWords(words));
  {
    const long = ['a at '.repeat(20000), 'at x.'.repeat(20000), `x at ${'y'.repeat(100000)}`, `x at ${'y.'.repeat(50000)}`, ' dot '.repeat(20000), 'x at a@'.repeat(15000)];
    const t = performance.now();
    long.forEach((w) => privateWords(w));
    check('long text is checked in no time', performance.now() - t < 500, `${Math.round(performance.now() - t)} ms`);
  }
  check('control and direction characters are taken out', tidyWords('a\u202e b\u0000c\nd').words === 'a b c d');
  const f = figuresOf('28d', '2026-12-24', { total: [{ clicks: 5, impressions: 50, position: 3.14 }], totalBefore: [], words: [{ keys: ['a  b'], clicks: 1, impressions: 30, position: 10 }, { keys: ['a b'], clicks: 1, impressions: 10, position: 20 }, { keys: [7], clicks: 'x', impressions: -4, position: NaN }], wordsBefore: null, pages: [], pagesBefore: null, pairs: [] }, site);
  check('rows that come to the same words are one, places weighed', f.words.length === 1 && f.words[0].shown === 40 && f.words[0].place === 12.5 && f.close[0]?.words === 'a b', JSON.stringify(f.words));
  check('odd values from outside become nothing', f.total.place === 3.1 && f.totalBefore.clicks === 0);
}

/** Open the screen and wait, as a person would, until what is being read has arrived. The page as it is then. */
async function open(who = 'editor', url = PAGE) {
  for (let i = 0; i < 240; i++) {
    const page = (await get(url, who)).text;
    if (!/<div data-gs-figures[^>]*data-waiting/.test(page)) return page;
    await sleep(50);
  }
  throw new Error('the figures never came');
}

async function oldRelease() {
  section('the release before');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-searchconsole-roles-'));
  made.push(dir);
  const d = openDatabase(dir);
  runMigrations(d, MIGRATIONS.filter((m) => m.name < '090'));
  const at = Date.now();
  for (const [id, without] of [['lead-editor', ''], ['nearly-editor', 'media.manage'], ['small', '*']]) {
    d.prepare('INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES (?, ?, 0, 1, ?, ?)').run(id, id, at, at);
    if (without !== '*') d.prepare("INSERT INTO role_permissions (role_id, permission, scope) SELECT ?, permission, scope FROM role_permissions WHERE role_id = 'editor' AND permission <> ?").run(id, without);
    d.prepare("INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES (?, 'people.manage', 'all')").run(id);
  }
  runMigrations(d, MIGRATIONS);
  const has = (role, p = 'searchconsole.view') => !!d.prepare('SELECT 1 FROM role_permissions WHERE role_id = ? AND permission = ?').get(role, p);
  check('administrators and editors can see the words', has('admin') && has('editor') && !has('contributor') && !has('section') && !has('communicator'));
  check('only administrators connect', has('admin', 'searchconsole.connect') && !has('editor', 'searchconsole.connect') && !has('lead-editor', 'searchconsole.connect'));
  check('a custom role that could give an Editor’s rights can still give them', has('lead-editor') && !has('nearly-editor') && !has('small'));
  d.close();

  if (!OLD_ROOT) { console.log('SKIP  the release before (set OLD_ROOT to its built checkout)'); return; }
  const keep = dataDir;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-searchconsole-old-'));
  made.push(dataDir);
  try {
    await start(OLD_ROOT);
    withDb((db) => { person(db, 'oldadmin', { admin: true, access: 'full' }); });
    story('synthetic-old', 'Made in the release before');
    await stop();
    await start();
    feature('visitors');
    await sleep(1200);
    check('the old database is upgraded', !!one("SELECT 1 FROM schema_migrations WHERE name = '090_search_console.sql'"));
    check('nothing is connected by the upgrade', !one('SELECT 1 FROM searchconsole_settings') && !one("SELECT 1 FROM service_secrets WHERE service = 'searchconsole'"));
    check('the screen says it is not connected', (await get(PAGE, 'oldadmin')).text.includes('Not connected yet'));
    await saveApp('oldadmin');
    await finish(await signIn('oldadmin'), 'oldadmin');
    await chooseProperty(`${BASE}/`, 'oldadmin');
    check('it connects on the upgraded database', (await open('oldadmin')).includes('synthetic church picnic'));
    await stop();
    await start(OLD_ROOT);
    const home = await get('/');
    check('the release before still runs on it', home.status === 200 && (await get('/admin', 'oldadmin')).status === 200 && (await get('/admin/services', 'oldadmin')).status === 200 && (await get('/admin/editors', 'oldadmin')).status === 200 && (await get('/admin/roles', 'oldadmin')).status === 200);
    await stop();
    await start();
    check('and the connection is still there after it', (await open('oldadmin')).includes('synthetic church picnic'));
    await stop();
  } finally { dataDir = keep; delete PEOPLE.oldadmin; }
}

/** Public pages as they are, without the parts that differ from one request to the next. */
async function publicPages() {
  const out = [];
  for (const url of ['/', '/stories/synthetic-one/', '/news/', '/stories.json', '/rss.xml', '/submit/']) out.push((await get(url)).text);
  return out.join('\n');
}

async function serverChecks() {
  section('connecting');
  mock.state.requests.length = 0;
  await start();
  people();
  story('synthetic-one', 'A made-up retreat story');
  story('synthetic-two', 'A made-up pantry story');

  check('feature off: the screens answer 404', (await get(PAGE, 'admin')).status === 404 && (await get(CONNECT, 'admin')).status === 404 && (await get(`${PAGE}/callback`, 'admin')).status === 404);
  feature('visitors');
  await sleep(1200);
  const before = await publicPages();

  check('signed out goes to sign in', (await get(PAGE)).status === 302 || (await get(PAGE)).status === 303);
  check('a writer gets nothing', (await get(PAGE, 'writer')).status === 403 && (await get(CONNECT, 'writer')).status === 403);
  check('an editor sees the screen but cannot connect', (await get(PAGE, 'editor')).text.includes('An administrator connects it.') && (await get(CONNECT, 'editor')).status === 403 && (await get(`${PAGE}/callback`, 'editor')).status === 403);
  check('an editor cannot post to the connection', (await req('editor', 'POST', CONNECT, { action: 'disconnect' })).status === 403);
  check('nothing is asked of Google before connecting', mock.state.requests.length === 0);
  const empty = (await get(CONNECT, 'admin')).text;
  check('the steps show the redirect address and the scope', empty.includes(`${BASE}${PAGE}/callback`) && empty.includes(SCOPE) && empty.includes('7 days'));
  check('the steps recommend a Personal app, made with the account that sees the website', empty.includes('console.cloud.google.com/auth/overview/personal') && empty.includes('only accounts of that organization') && empty.includes('support.google.com/cloud/answer/15549945'));
  check('no sign-in button before the details', !empty.includes('value="start"'));

  const noFactor = await saveApp('stale');
  check('saving needs a second factor again', noFactor.status === 403 || noFactor.status === 401 || noFactor.status === 400, String(noFactor.status));
  check('and saved nothing', !one("SELECT 1 FROM service_secrets WHERE service = 'searchconsole'"));
  const saved = await saveApp();
  check('the details are saved', saved.loc === `${CONNECT}?n=saved`, `${saved.status} ${saved.loc}`);
  const after = (await get(CONNECT, 'admin')).text;
  check('the secret is never sent back, the client ID is shown', !after.includes(APP.client_secret) && after.includes(APP.client_id));
  check('the secret is encrypted in the database', !JSON.stringify(q("SELECT * FROM service_secrets WHERE service = 'searchconsole'")).includes(APP.client_secret));
  check('Connections does not list it', !(await get('/admin/services', 'admin')).text.includes('Google Search Console’s') && (await req('admin', 'POST', '/admin/services', { action: 'save', service: 'searchconsole', version: '0', page_user: String(PEOPLE.admin.id) })).status === 400);

  mock.state.deny = true;
  let b = await signIn();
  check('the sign-in asks for read only, offline, with PKCE and a state', b.sent.searchParams.get('scope') === SCOPE && b.sent.searchParams.get('access_type') === 'offline' && b.sent.searchParams.get('code_challenge_method') === 'S256' && b.sent.searchParams.get('state').length >= 40 && !b.sent.searchParams.get('include_granted_scopes'));
  check('the flow cookie is HttpOnly, Secure and Lax', /HttpOnly/i.test(b.start.headers.get('set-cookie')) && /Secure/i.test(b.start.headers.get('set-cookie')) && /SameSite=Lax/i.test(b.start.headers.get('set-cookie')));
  let r = await finish(b);
  check('saying no at Google connects nothing', r.status === 400 && r.text.includes('did not give permission'));
  mock.state.deny = false;

  b = await signIn();
  check('another person cannot finish it', (await finish(b, 'stale')).status === 400);
  check('without the cookie it cannot be finished', (await get(b.path, 'admin')).status === 400);
  b = await signIn();
  check('a changed state is refused', (await get(b.path.replace(/state=[^&]+/, 'state=other'), 'admin', { Cookie: b.cookie })).status === 400);
  mock.state.grantScope = 'openid';
  b = await signIn();
  r = await finish(b);
  check('without the permission nothing is kept and the sign-in is ended', r.status === 400 && mock.state.revoked.length === 1 && !(await get(CONNECT, 'admin')).text.includes('value="disconnect"'));
  mock.state.grantScope = SCOPE;
  mock.state.noRefresh = true;
  r = await finish(await signIn());
  check('without a lasting sign-in nothing is kept', r.status === 400 && r.text.includes('no lasting sign-in'));
  mock.state.noRefresh = false;

  b = await signIn();
  r = await finish(b);
  check('signing in connects', r.loc === `${CONNECT}?n=signed`, `${r.status} ${r.loc} ${r.text.slice(0, 200)}`);
  check('the same answer cannot be used again', (await finish(b)).status === 400);
  const stored = JSON.stringify(q("SELECT * FROM service_secrets WHERE service = 'searchconsole'"));
  check('the tokens are encrypted', !stored.includes('synthetic-gsc-refresh') && !stored.includes('synthetic-gsc-access'));

  section('the property');
  const picking = (await get(CONNECT, 'admin')).text;
  const radios = [...picking.matchAll(/<input type="radio"[^>]*>/g)].map((m) => m[0]);
  check('the list from Google: what covers this site can be chosen', radios.length === 5 && radios.filter((x) => !x.includes('disabled')).length === 2, String(radios.length));
  check('others say why', picking.includes('It is for another website address.') && picking.includes('It covers only part of this website.'));
  r = await chooseProperty('https://other-synthetic.example/');
  check('a property for another site is refused with a reason', r.status === 400 && r.text.includes('does not cover'));
  r = await form('admin', CONNECT, ['value="property"'], { property: 'sc-domain:not-listed.example' });
  check('one Google does not list is refused', r.status === 400);
  r = await form('admin', CONNECT, ['value="property"'], { property: `${BASE}/`, version: '999' });
  check('a stale form is refused', r.status === 409);
  r = await form('admin', CONNECT, ['value="property"'], { property: `${BASE}/`, page_user: '999' });
  check('another person’s page is refused', r.status === 409 && !state().property);
  r = await chooseProperty('sc-domain:localhost');
  check('the domain property can be chosen', r.loc === `${CONNECT}?n=chosen` && state().property === 'sc-domain:localhost', `${r.status} ${r.loc}`);

  section('the figures');
  mock.state.requests.length = 0;
  mock.state.most = 0;
  const page = await open();
  check('opening the screen asks Google, one request at a time', apiCalls() === 8 && mock.state.most === 1, `${apiCalls()} ${mock.state.most}`);
  check('a domain property is filtered to this site', !page.includes('synthetic other subdomain') && mock.state.requests.some((x) => x.raw.includes('"dimensionFilterGroups"')));
  check('the figures show and say to which day they go', page.includes('synthetic church picnic') && page.includes(new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(`${mock.lastDay}T00:00:00Z`))) && page.includes('2 to 3 days late'));
  check('script in search words is only text', !page.includes('<script>window.pwned') && page.includes('&lt;script&gt;window.pwned'));
  for (const secret of ['jane.synthetic@', 'jane synthetic at example', '555 0142', 'far too long']) check(`left out and never kept: ${secret}`, !page.includes(secret) && !JSON.stringify(q('SELECT data FROM searchconsole_reports')).includes(secret));
  check('it says how many were left out', page.includes('3 searches are left out'));
  const close = kept().close;
  check('close to the top: places 8 to 20 with enough showings, most to gain first', close[0].words === 'youth retreat iowa synthetic' && close.every((c) => c.place >= 8 && c.place <= 20 && c.shown >= 20) && !close.some((c) => c.words === 'too few to matter' || c.words === 'synthetic church picnic'), JSON.stringify(close.map((c) => c.words)));
  check('each with its page', close[0].path === '/stories/synthetic-one' && page.includes('A made-up retreat story'));
  check('an editor can improve the story', page.includes('action="/api/admin/stories/edit"') && page.includes('Improve this story'));
  check('it says where those places are', page.includes('Close to the top of Google') && page.includes('near the end of page one or on page two') && !page.includes('lose to page one'));
  const looker = (await get(PAGE, 'looker')).text;
  // Every role may write its own drafts, so “Write a story” is there; editing the live story is not.
  check('someone who may not edit stories gets no “Improve” button', looker.includes('youth retreat iowa synthetic') && !looker.includes('/api/admin/stories/edit') && looker.includes('value="write"'));
  mock.state.requests.length = 0;
  await get(PAGE, 'editor');
  check('the kept answer is used for some hours', apiCalls() === 0);
  r = await form('editor', PAGE, ['value="latest"']);
  await open();
  check('“Get the latest” asks again', r.status === 303 && apiCalls() === 8, `${r.status} ${apiCalls()}`);
  mock.state.requests.length = 0;
  const year = await open('editor', `${PAGE}?period=12m`);
  check('12 months have no comparison, and say why', year.includes('16 months') && apiCalls() === 5, String(apiCalls()));
  const csv = await get(`${PAGE}?period=28d&download=words`, 'editor');
  check('the spreadsheet is safe', csv.headers.get('content-type').startsWith('text/csv') && csv.text.includes('"\'=HYPERLINK') && !csv.text.includes('@example') && !csv.text.includes('0142'), csv.text.slice(0, 200));
  check('the pages spreadsheet', (await get(`${PAGE}?download=pages`, 'editor')).text.includes('/stories/synthetic-one'));
  check('an unknown download is 404', (await get(`${PAGE}?download=all`, 'editor')).status === 404);

  section('from a search to a story');
  const drafts = () => one('SELECT COUNT(*) AS n FROM drafts').n;
  const live = () => JSON.stringify(q('SELECT * FROM stories ORDER BY id'));
  const stories = live(), n = drafts();
  r = await form('editor', PAGE, ['value="write"']);
  const id = Number(/\/admin\/drafts\/(\d+)/.exec(r.loc)?.[1]);
  check('“Write a story” starts an ordinary draft', r.status === 303 && id > 0 && drafts() === n + 1, `${r.status} ${r.loc}`);
  const draft = one('SELECT * FROM drafts WHERE id = ?', id);
  check('the words are not in any text readers could see', !JSON.stringify(draft).includes('youth retreat') && draft.source === 'editor');
  check('they are a private note to the writer', one('SELECT body FROM draft_notes WHERE draft_id = ?', id).body.includes('youth retreat iowa synthetic'));
  // A double press, or the button pressed again after Back: the same form is one story.
  const twice = fieldsOf(formsOf((await get(PAGE, 'editor')).text).find((x) => x.includes('value="write"')));
  const both = await Promise.all([req('editor', 'POST', PAGE, twice), req('editor', 'POST', PAGE, twice)]);
  check('a double press makes one story', both[0].status === 303 && both[0].loc === both[1].loc && drafts() === n + 2, `${both.map((x) => x.loc)} ${drafts() - n}`);
  // Rejected meanwhile and pressed again on purpose: another one. (Put back at once for what follows.)
  const same = Number(/(\d+)$/.exec(both[0].loc)?.[1]);
  run("UPDATE drafts SET status = 'rejected' WHERE id = ?", same);
  const again = await req('editor', 'POST', PAGE, twice);
  check('not when that one was rejected', again.status === 303 && again.loc !== both[0].loc && drafts() === n + 3, again.loc);
  const extra = Number(/(\d+)$/.exec(again.loc)?.[1]);
  run('DELETE FROM draft_notes WHERE draft_id = ?', extra); run('DELETE FROM drafts WHERE id = ?', extra);
  check('and another form another one', (await form('editor', PAGE, ['value="write"'])).loc !== both[0].loc && drafts() === n + 3);
  run("CREATE TRIGGER synthetic_no_notes BEFORE INSERT ON draft_notes BEGIN SELECT RAISE(ABORT, 'synthetic'); END");
  r = await form('editor', PAGE, ['value="write"']);
  run('DROP TRIGGER synthetic_no_notes');
  check('when the note can’t be saved, no story is made and it says so', r.status === 503 && r.text.includes('No story was started') && drafts() === n + 3, `${r.status} ${drafts() - n}`);
  run('DELETE FROM draft_notes WHERE draft_id > ?', id); run('DELETE FROM drafts WHERE id > ?', id);
  r = await form('editor', PAGE, ['value="write"'], { row: 'not-a-row' });
  check('only words that are in the figures', r.status === 409 && drafts() === n + 1);
  check('a writer, who may not see the words, cannot post', (await req('writer', 'POST', PAGE, { action: 'write', row: 'x', page_user: String(PEOPLE.writer.id) })).status === 403 && drafts() === n + 1);
  r = await form('editor', PAGE, ['action="/api/admin/stories/edit"']);
  const edit = Number(/\/admin\/drafts\/(\d+)/.exec(r.loc)?.[1]);
  check('“Improve this story” opens the live story the usual way', edit > 0 && one('SELECT slug FROM drafts WHERE id = ?', edit).slug === 'synthetic-one', `${r.status} ${r.loc}`);
  check('no story changed', live() === stories);

  check('public pages are byte for byte as before', (await publicPages()) === before);
  const audits = JSON.stringify(q('SELECT * FROM audit_log'));
  check('the audit holds no words, secrets or tokens', !/retreat|picnic|synthetic-gsc|synthetic-app/.test(audits) && audits.includes('searchconsole.property'));
  check('the log holds none either', !/retreat|picnic|synthetic-gsc/.test(logs.join('')));
  check('nothing about Google reached the pages', ![page, after, picking].some((t) => t.includes('synthetic-gsc') || t.includes(APP.client_secret)));
  check('the mock saw nothing odd', mock.state.problems.length === 0, mock.state.problems.join('; '));
}

async function safetyChecks() {
  section('when Google fails');
  const hasFigures = (t) => t.includes('synthetic church picnic');

  age(); mock.failNext({ status: 500 });
  let page = await open();
  check('a failure shows the kept figures with their age', hasFigures(page) && page.includes('could not give the figures') && page.includes('These are the figures from 1 days ago') === false && page.includes('These are the figures from'));
  mock.state.requests.length = 0;
  await open();
  check('and is not asked again straight away', apiCalls() === 0);

  for (const [name, rule, words] of [['a broken answer', { kind: 'broken' }, 'could not give'], ['an answer too large', { kind: 'huge' }, 'could not give'], ['a dropped connection', { kind: 'drop' }, 'did not answer'], ['a redirect', { kind: 'redirect' }, 'could not give'], ['no access to the property', { status: 403, reason: 'forbidden' }, 'can’t see that property'], ['the API not turned on', { status: 403, reason: 'accessNotConfigured' }, 'not turned on']]) {
    age(); mock.failNext(rule);
    page = await open();
    check(`${name}: said plainly, figures kept`, hasFigures(page) && page.includes(words), page.slice(page.indexOf('admin-error') - 20, page.indexOf('admin-error') + 200));
  }
  check('a redirect is not followed', !mock.state.requests.some((x) => x.path === '/elsewhere'));

  age(); mock.failNext({ status: 429, reason: 'rateLimitExceeded' });
  page = await open();
  check('429: told to wait', page.includes('asked us to wait') && state().wait_until - Date.now() > 14 * 60_000);
  mock.state.requests.length = 0;
  run('UPDATE searchconsole_settings SET asked_at = 0');
  const r = await form('editor', PAGE, ['value="latest"']);
  check('“Get the latest” waits it out too', apiCalls() === 0 && r.loc.includes('n=soon'));

  age();
  mock.state.access.clear();
  mock.state.requests.length = 0;
  page = await open();
  check('401: a new token is asked for once and the figures come', hasFigures(page) && mock.state.requests.filter((x) => x.path === '/token').length === 1 && state().problem === '');

  // Google says no to the renewal itself: that has to be waited out as well.
  age(); mock.state.access.clear(); mock.state.token429 = true;
  page = await open();
  check('429 from the sign-in address: told to wait', page.includes('role="alert"') && state().wait_until - Date.now() > 14 * 60_000, state().problem);
  mock.state.requests.length = 0;
  run('UPDATE searchconsole_settings SET asked_at = 0');
  const again = await form('editor', PAGE, ['value="latest"']);
  await open();
  check('“Get the latest” waits that out too', mock.state.requests.length === 0 && again.loc.includes('n=soon'), `${mock.state.requests.length} ${again.loc}`);
  mock.state.token429 = false;
  // Two screens at once: one reading, one renewal.
  age(); mock.state.access.clear(); mock.state.requests.length = 0; mock.state.delay = 40; mock.state.most = 0;
  await Promise.all([open(), open(), open()]);
  mock.state.delay = 0;
  check('three at once: one renewal, one request at a time', mock.state.requests.filter((x) => x.path === '/token').length === 1 && mock.state.most === 1, `${mock.state.requests.filter((x) => x.path === '/token').length} ${mock.state.most}`);

  age(); mock.state.empty = true;
  page = await open();
  check('no rows: says so', page.includes('Google has no search words') && page.includes('No words are close to the top of Google'));
  mock.state.empty = false;

  age(); await open();
  mock.state.access.clear(); mock.state.refresh.clear(); age();
  page = await open();
  check('a revoked sign-in says “Connect again”, not an error page', page.includes('Connect again') && state().ended === 1 && hasFigures(page));
  const connect = await get(CONNECT, 'admin');
  check('and so does the connection', connect.status === 200 && connect.text.includes('Google ended the connection'));
  mock.state.requests.length = 0;
  await open();
  check('and nothing more is asked', mock.state.requests.length === 0);
  let done = await finish(await signIn());
  check('connecting again keeps the property and works', done.loc.includes('n=signed') && state().property === 'sc-domain:localhost' && state().ended === 0 && hasFigures(await open()), `${done.status} ${done.loc}`);

  section('disconnecting');
  const revoked = mock.state.revoked.length;
  done = await form('stale', CONNECT, ['value="disconnect"']);
  check('disconnect needs a second factor again', done.status >= 400 && mock.state.revoked.length === revoked);
  done = await form('admin', CONNECT, ['value="disconnect"']);
  check('disconnect revokes at Google and forgets everything', done.loc.includes('n=disconnected') && mock.state.revoked.length === revoked + 1 && !kept() && !state().property, `${done.status} ${done.loc}`);
  page = await open();
  check('the screen is back to not connected', page.includes('Not connected yet') && !hasFigures(page));
  await finish(await signIn());
  await chooseProperty(`${BASE}/`);
  mock.state.refresh.clear(); mock.state.access.clear();
  done = await form('admin', CONNECT, ['value="disconnect"']);
  check('the token is removed even when Google cannot revoke', done.loc.includes('n=forgotten') && (await open()).includes('Not connected yet'), done.loc);

  await finish(await signIn());
  await chooseProperty(`${BASE}/`);
  const count = mock.state.revoked.length;
  done = await saveApp('admin', { client_id: 'synthetic-other.apps.googleusercontent.com', client_secret: 'synthetic-other-secret' });
  check('changing the app ends the old sign-in', done.loc.includes('n=saved') && mock.state.revoked.length === count + 1 && (await open()).includes('Not connected yet'));
  await saveApp();
  await finish(await signIn());
  await chooseProperty(`${BASE}/`);
  done = await form('admin', CONNECT, ['value="remove"'], { confirm: 'yes' });
  check('removing the details ends the connection', done.loc.includes('n=removed') && !kept() && !one("SELECT 1 FROM app_state WHERE key = 'audience_scrub_pending'") && (await open()).includes('Not connected yet'), done.loc);

  section('the server’s own settings');
  await stop();
  await start(ROOT, { SEARCH_CONSOLE_CLIENT_ID: APP.client_id, SEARCH_CONSOLE_CLIENT_SECRET: APP.client_secret });
  const env = (await get(CONNECT, 'admin')).text;
  check('environment variables win and the secret is not shown', env.includes('Set by the server') && env.includes('value="start"') && !env.includes(APP.client_secret));
  done = await finish(await signIn());
  check('signing in works with nothing typed', done.loc.includes('n=signed') && (await chooseProperty(`${BASE}/`)).loc.includes('n=chosen') && hasFigures(await open()), done.text.slice(0, 200));
  // Google ends that sign-in: the words kept here can still be removed.
  mock.state.access.clear(); mock.state.refresh.clear(); age();
  await open();
  check('ended: the words are still kept', state().ended === 1 && !!kept());
  const off = await form('admin', CONNECT, ['value="disconnect"']);
  check('and Disconnect removes them', off.loc.includes('n=cleared') && !kept() && !state().property, `${off.status} ${off.loc}`);
  check('then there is nothing left to disconnect', !(await get(CONNECT, 'admin')).text.includes('value="disconnect"'));
  await stop();
  await start(ROOT, { NODE_ENV: 'production' });
  check('test addresses are refused in production', logs.join('').includes('[searchconsole] WARNING'));
  await saveApp();
  const sent = await form('admin', CONNECT, ['value="start"']);
  check('and the sign-in goes to Google’s own address', sent.loc.startsWith('https://accounts.google.com/o/oauth2/v2/auth?'), sent.loc.slice(0, 80));
  await stop();
  await start();
}

/** How long something took, in milliseconds, and what it gave. */
const timed = async (work) => { const t = Date.now(); const out = await work(); return [Date.now() - t, out]; };
const waits = (t) => /<div data-gs-figures[^>]*data-waiting/.test(t);
const settle = async (ms = 60_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (!mock.state.running && !waits((await get(PAGE, 'editor')).text)) return; };
const secrets = () => one("SELECT secrets FROM service_secrets WHERE service = 'searchconsole'")?.secrets ?? '';

async function slowChecks() {
  section('Google slow');
  feature('visitors');
  await sleep(1200);
  await saveApp();
  await finish(await signIn());
  await chooseProperty(`${BASE}/`);

  // Nothing kept yet, three periods at once, 1.5 s a request.
  mock.state.delay = 1500;
  const PERIODS = ['28d', '3m', '12m'];
  const firsts = await Promise.all(PERIODS.map((p) => timed(() => get(`${PAGE}?period=${p}`, 'editor'))));
  check('without figures the screen answers quickly, also three at once', firsts.every(([ms]) => ms < 4000), firsts.map(([ms]) => ms).join(' '));
  check('and says it is getting them', firsts.every(([, r]) => r.text.includes('Getting your figures from Google…') && waits(r.text)));
  const meta = /<noscript><meta http-equiv="refresh" content="(\d+);url=([^"]+)"/.exec(firsts[0][1].text);
  check('without JavaScript it looks again by itself', meta?.[1] === '5' && unescape(meta[2]).endsWith('period=28d&w=1'), String(meta));
  const last = (await get(`${PAGE}?w=40`, 'editor')).text;
  check('but not for ever: then there is a link', !last.includes('http-equiv="refresh"') && last.includes('Look again'));
  const asks = (who, headers = {}) => get('/api/admin/audience/search?period=28d', who, headers);
  let api = await asks('editor', { 'X-Page-User': String(PEOPLE.editor.id) });
  check('the page can ask whether they are here', api.status === 200 && JSON.parse(api.text).waiting === true, `${api.status} ${api.text.slice(0, 80)}`);
  check('nobody else can', (await asks(null)).status === 401 && (await asks('writer')).status >= 403 && (await asks('editor', { 'X-Page-User': '99999' })).status === 409);
  run('UPDATE sessions SET last_seen_at = last_seen_at - 600000 WHERE user_id = ?', PEOPLE.editor.id);
  const seen = one('SELECT last_seen_at FROM sessions WHERE user_id = ?', PEOPLE.editor.id).last_seen_at;
  await asks('editor');
  check('asking is not activity', one('SELECT last_seen_at FROM sessions WHERE user_id = ?', PEOPLE.editor.id).last_seen_at === seen);
  mock.state.delay = 20;
  for (let i = 0; i < 300 && !PERIODS.every((p) => kept(p)); i++) await sleep(100);
  check('the figures of all three arrive with nobody waiting', PERIODS.every((p) => kept(p)) && mock.state.most === 1, String(mock.state.most));

  // Kept figures: shown at once.
  mock.state.delay = 1000; age();
  const at = one("SELECT fetched_at FROM searchconsole_reports WHERE period = '28d'").fetched_at;
  let [ms, r] = await timed(() => get(PAGE, 'editor'));
  check('kept figures are shown at once', ms < 1500 && r.text.includes('synthetic church picnic'), `${ms} ms`);
  check('and it says newer ones are coming', r.text.includes('Getting newer figures…') && waits(r.text) && !r.text.includes('value="latest"'));
  mock.state.delay = 0;
  await settle();
  check('they are newer afterwards', one("SELECT fetched_at FROM searchconsole_reports WHERE period = '28d'").fetched_at > at && !(await get(PAGE, 'editor')).text.includes('Getting newer figures'));
  mock.state.delay = 500;
  [ms, r] = await timed(() => form('editor', PAGE, ['value="latest"']));
  check('“Get the latest” does not hold the page either', ms < 1500 && r.status === 303 && (await get(PAGE, 'editor')).text.includes('Getting newer figures…'), `${ms} ms ${r.status}`);
  mock.state.delay = 0;
  await settle();

  // What a stopped process left behind.
  age(); mock.state.access.clear();
  run("INSERT OR REPLACE INTO app_state (key, value, updated_at) VALUES ('searchconsole_renewing', 'synthetic-stopped', ?)", Date.now());
  [ms] = await timed(async () => { await get(PAGE, 'editor'); await settle(); });
  check('a renewal claim left by a stopped process costs a few seconds', ms < 9000 && state().problem === '' && state().asked_at > 0, `${ms} ms ${state().problem}`);

  mock.state.sitesDelay = 20_000;
  [ms, r] = await timed(() => get(`${CONNECT}?change=1`, 'admin'));
  check('the list of properties is not waited for longer than 15 s', ms < 15_500 && r.status === 200 && r.text.includes('did not answer'), `${ms} ms`);
  mock.state.sitesDelay = 0;

  section('long lists');
  // 6,000 searches with more clicks than the one worth working on, which Google puts last.
  const day = mock.lastDay;
  const many = (count, extra = []) => (body) => {
    const dims = body.dimensions ?? [];
    if (dims[0] === 'date') return [{ keys: [day], clicks: 1, impressions: 1, position: 1 }];
    if (!dims.length) return [{ clicks: 9, impressions: 99, position: 5 }];
    const rows = Array.from({ length: count }, (_, i) => ({ keys: [`made up popular words ${i}`, `${BASE}/stories/synthetic-two`], clicks: 3, impressions: 4, position: 2 }));
    for (const [words, page] of extra) rows.push({ keys: [words, `${BASE}${page}`], clicks: 0, impressions: 700, position: 11 });
    const seen = new Set();
    return rows.map((x) => ({ ...x, keys: dims.join() === 'query' ? [x.keys[0]] : dims.join() === 'page' ? [x.keys[1]] : x.keys })).filter((x) => { const k = x.keys.join('\n'); return !seen.has(k) && seen.add(k); });
  };
  mock.state.hostile = many(6000, [['few clicks but often shown', '/stories/synthetic-one']]);
  age();
  let page = await open();
  check('words with few clicks are found behind thousands with more', page.includes('few clicks but often shown') && kept().close[0]?.words === 'few clicks but often shown', JSON.stringify(kept().close.slice(0, 2)));
  check('with their page', kept().close[0]?.path === '/stories/synthetic-one' && page.includes('This story already shows for these words'));
  check('only what the screen needs is kept', JSON.stringify(kept()).length < 300 * 1024 && kept().words.length <= 500);
  // Google puts searches with equal clicks in another order for each request.
  mock.state.shuffle = true;
  mock.state.hostile = (body) => many(12_000)(body).map((x) => (body.dimensions?.length && body.dimensions[0] !== 'date' ? { ...x, clicks: 0, impressions: 100, position: 11 } : x));
  age();
  page = await open();
  check('a search that comes back twice is counted once', kept().words.length === 500 && kept().words.every((w) => w.shown === 100) && kept().close.every((w) => w.shown === 100), JSON.stringify([...new Set(kept().words.map((w) => w.shown))]));
  check('and it says that others were missed', kept().wordsCut && page.includes('Some of those with the fewest clicks are missing'));
  mock.state.shuffle = false;
  // More pairs than Google gives: 24,999 pages of popular words come before.
  mock.state.hostile = (body) => {
    const dims = (body.dimensions ?? []).join();
    return dims === 'query,page' ? many(30_000, [['cut off words', '/stories/synthetic-one']])(body) : dims === 'query' ? many(10, [['cut off words', '/x']])(body) : many(10)(body);
  };
  age();
  let worst = 0, enough = false;
  const pinging = (async () => { while (!enough) { const t = performance.now(); await get('/admin/login'); worst = Math.max(worst, performance.now() - t); await sleep(5); } })();
  page = await open();
  enough = true; await pinging;
  check('when the pairs were cut it says it could not tell', page.includes('cut off words') && page.includes('We could not tell which page shows for these words') && !page.includes('No page of this site stands out'));
  console.log(`   the slowest other request while 25,000 rows were read: ${Math.round(worst)} ms`);
  check('and other requests get their turn', worst < 400, `${Math.round(worst)} ms`);
  for (const bad of ['9999-99-99', '2999-12-31', 'not-a-day']) {
    mock.state.hostile = (body) => (body.dimensions?.[0] === 'date' ? [{ keys: [bad] }] : []);
    age(); await open();
    check(`a last day of ${bad} is not believed`, state().problem === '' && kept().now.to <= day && kept().now.to > '2026-01-01', JSON.stringify(kept().now));
  }
  mock.state.hostile = null;
  age(); await open();

  section('changed meanwhile');
  // Turned off while a reading is going on: Google is asked nothing more.
  age(); mock.state.delay = 400; mock.state.requests.length = 0;
  await get(PAGE, 'editor'); await sleep(300);
  const before = one('SELECT MAX(fetched_at) AS at FROM searchconsole_reports').at;
  feature(); await sleep(1_600);
  const until = apiCalls(); await sleep(1_500);
  check('turning visitor numbers off stops a reading', apiCalls() === until && until < 7 && one('SELECT MAX(fetched_at) AS at FROM searchconsole_reports').at === before, `${until} ${apiCalls()}`);
  feature('visitors'); mock.state.delay = 0; await sleep(1_200);
  await open('admin');
  // Disconnect while a reading is going on.
  age(); mock.state.delay = 400; mock.state.requests.length = 0;
  const reading = get(PAGE, 'editor'); await sleep(900);
  await req('admin', 'POST', CONNECT, { action: 'disconnect', page_user: String(PEOPLE.admin.id) });
  const asked = apiCalls();
  await reading; await sleep(1500);
  page = (await get(PAGE, 'editor')).text;
  check('disconnected during a reading: gone, and not “ended by Google”', !kept() && state().ended === 0 && state().problem === '' && page.includes('Not connected yet') && !page.includes('Google ended the connection'), JSON.stringify(state()));
  check('and the reading stopped', apiCalls() - asked <= 1, String(apiCalls() - asked));
  mock.state.delay = 0;
  await finish(await signIn()); await chooseProperty(`${BASE}/`);
  // The same while the list of properties is still coming.
  mock.state.access.clear(); mock.state.sitesDelay = 1000;
  const coming = get(`${CONNECT}?change=1`, 'admin');
  await sleep(300);
  await req('admin', 'POST', CONNECT, { action: 'disconnect', page_user: String(PEOPLE.admin.id) });
  await coming;
  mock.state.sitesDelay = 0;
  check('disconnected while the properties are read: not “ended by Google” either', state().ended === 0 && (await get(PAGE, 'editor')).text.includes('Not connected yet'), JSON.stringify(state()));
  await finish(await signIn()); await chooseProperty(`${BASE}/`);
  // Google refuses the old sign-in just after a new one is finished.
  let b = await signIn();
  mock.state.refresh.clear(); mock.state.access.clear(); mock.state.renewDelay = 1200;
  const list = get(`${CONNECT}?change=1`, 'admin');
  await sleep(300);
  r = await finish(b);
  await list;
  mock.state.renewDelay = 0;
  check('a new sign-in is never marked ended by the old one', r.loc.includes('n=signed') && state().ended === 0 && (await open()).includes('synthetic church picnic'), `${r.loc} ended ${state().ended}`);
  // A disconnect, and the property chosen by someone whose list was still coming.
  mock.state.sitesDelay = 1200;
  const version = String(state().version);
  const choosing = req('admin', 'POST', CONNECT, { action: 'property', property: `${BASE}/`, version, page_user: String(PEOPLE.admin.id) });
  await sleep(300);
  run('UPDATE searchconsole_settings SET generation = generation + 1');
  r = await choosing;
  mock.state.sitesDelay = 0;
  check('a property is not saved for a connection that changed', r.status === 409, `${r.status} ${r.loc}`);

  // Google takes its time to end the sign-in.
  b = await signIn();
  mock.state.revokeDelay = 6000;
  const going = timed(() => req('admin', 'POST', CONNECT, { action: 'disconnect', page_user: String(PEOPLE.admin.id) }));
  await sleep(500);
  check('the tokens and words are gone before Google answers', !secrets().includes('refresh') && !kept() && !state().property);
  mock.state.revokeDelay = 0;
  r = await finish(b);
  const [took, done] = await going;
  check('nobody waits long for it', took < 5000 && done.loc.includes('n=forgotten'), `${took} ms ${done.loc}`);
  check('a sign-in that finishes meanwhile is refused as a whole', r.status === 400 && !secrets().includes('refresh') && !state().property && (await get(PAGE, 'editor')).text.includes('Not connected yet'), `${r.status} ${r.loc}`);
  await sleep(3500);
  check('and none of its access is left at Google', mock.state.refresh.size === 0, String(mock.state.refresh.size));

  section('who, and for how long');
  await finish(await signIn()); await chooseProperty(`${BASE}/`); await open();
  withDb((d) => {
    const now = Date.now();
    d.prepare("INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES ('narrow', 'Narrow', 0, 1, ?, ?)").run(now, now);
    d.exec("INSERT INTO role_permissions (role_id, permission, scope) VALUES ('narrow', 'audience.view', 'sections'), ('narrow', 'searchconsole.view', 'all')");
    person(d, 'narrow', { role: 'narrow' });
    d.prepare("INSERT INTO user_sections (user_id, section) VALUES (?, 'news')").run(PEOPLE.narrow.id);
  });
  const own = await get('/admin/audience', 'narrow');
  check('someone with the numbers of their sections only', own.status === 200 && !own.text.includes(`href="${PAGE}"`), String(own.status));
  const tried = [await get(PAGE, 'narrow'), await get(`${PAGE}?download=words`, 'narrow'), await req('narrow', 'POST', PAGE, { action: 'latest', page_user: String(PEOPLE.narrow.id) }), await get('/api/admin/audience/search', 'narrow')];
  check('does not see the whole site’s words: page, spreadsheet, action, question', tried.every((x) => x.status === 403 || x.status === 404), tried.map((x) => x.status).join(' '));
  const signed = (await get(CONNECT, 'admin')).text;
  check('signing in as someone else: told to remove the old access', signed.includes('sign in with a different Google account') && signed.includes('myaccount.google.com/connections'));

  const confirm = (await get('/admin/audience/settings?confirm=delete', 'admin')).text;
  check('deleting all visitor numbers says the search words go too', confirm.includes('Google search words kept here'));
  r = await req('admin', 'POST', '/admin/audience/settings', { action: 'delete', page_user: String(PEOPLE.admin.id) });
  check('and they do', r.loc.includes('n=deleted') && !kept(), r.loc);
  await open();
  await open('editor', `${PAGE}?period=3m`);
  run("UPDATE searchconsole_reports SET fetched_at = ? WHERE period = '28d'", Date.now() - 31 * 86400000);
  await stop(); await start();
  await get(PAGE, 'writer');
  for (let i = 0; i < 100 && kept(); i++) await sleep(100);
  check('the daily cleanup drops figures older than 30 days, and only those', !kept() && !!kept('3m'));
  check('the features screen says what stays', (await get('/admin/features', 'admin')).text.includes('the Google sign-in stays until an administrator disconnects it'));
  check('the log holds no words or tokens', !/popular words|few clicks|synthetic-gsc/.test(logs.join('')));
  check('the mock saw nothing odd', mock.state.problems.length === 0, mock.state.problems.join('; '));
  await form('admin', CONNECT, ['value="remove"'], { confirm: 'yes' });
}

async function browserChecks() {
  section('the browser');
  if (!process.env.PLAYWRIGHT_ROOT) { console.log('SKIP  browser checks (set PLAYWRIGHT_ROOT)'); return; }
  if (!findPlaywright()) return;
  const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'node_modules', 'x.js'));
  const { chromium } = await import(pathToFileURL(require.resolve('playwright')).href).then((m) => m.default ?? m);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  const axe = process.env.AXE_JS ? fs.readFileSync(process.env.AXE_JS, 'utf8') : '';
  if (!axe) console.log('SKIP  axe (set AXE_JS)');
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  if (!server || server.exitCode !== null || server.signalCode !== null) await start();
  if (!PEOPLE.admin) { people(); story('synthetic-one', 'A made-up retreat story'); story('synthetic-two', 'A made-up pantry story'); }
  feature('visitors');
  await sleep(1200);
  run('DELETE FROM searchconsole_settings'); run('DELETE FROM searchconsole_reports'); run("DELETE FROM service_secrets WHERE service = 'searchconsole'");
  const errors = [];
  const openPage = async (who, { width = 1280, height = 900, dark = false, js = true } = {}) => {
    run('UPDATE users SET new_dashboard = ?, color_scheme = ? WHERE id = ?', dark ? 1 : 0, dark ? 'dark' : 'device', PEOPLE[who].id);
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce', javaScriptEnabled: js, ...(dark ? { colorScheme: 'dark' } : {}) });
    const [name, value] = PEOPLE[who].cookie.split('=');
    await context.addCookies([{ name, value, domain: 'localhost', path: '/', secure: true }]);
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/status of (400|403|404|409|502)/.test(m.text())) errors.push(m.text()); });
    return { context, page };
  };
  const look = async (page, name) => {
    check(`${name}: no sideways scroll`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), String(await page.evaluate(() => document.documentElement.scrollWidth)));
    const small = await page.$$eval('main :is(button, summary, input:not([type=hidden]):not([type=checkbox]):not([type=radio]), a.gs-button, a.gs-page, .au-tabs a, .au-periods a, .au-save a, label.gs-choice, label.gs-check)', (els) => els.filter((el) => { const b = el.getBoundingClientRect(); return b.width > 2 && b.height > 2 && b.height < 43.5; }).map((el) => `${el.tagName} ${el.textContent.trim().slice(0, 30)} ${Math.round(el.getBoundingClientRect().height)}`));
    check(`${name}: targets are 44px`, small.length === 0, small.slice(0, 5).join('; '));
    if (!axe) return;
    await page.addScriptTag({ content: axe });
    const found = await page.evaluate(async () => (await window.axe.run(document, { resultTypes: ['violations'] })).violations.map((v) => ({ id: v.id, nodes: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) })));
    check(`axe: ${name}`, found.length === 0, JSON.stringify(found).slice(0, 600));
  };
  const views = [[1280, false, '1280'], [1280, true, '1280-dark'], [390, false, '390'], [390, true, '390-dark'], [360, false, '360']];
  const each = async (name, url, extra) => {
    for (const [width, dark, tag] of views) {
      const { context, page } = await openPage('admin', { width, dark });
      await page.goto(BASE + url);
      await look(page, `${name} at ${tag}`);
      if (SHOTS && width !== 360) {
        await page.screenshot({ path: path.join(SHOTS, `${name}-${tag}.png`), fullPage: true });
        if (extra) await page.locator(extra).screenshot({ path: path.join(SHOTS, `close-${tag}.png`) });
      }
      await context.close();
    }
  };
  await each('not-connected', PAGE);
  for (const width of [360, 390]) {
    const { context, page } = await openPage('admin', { width });
    await page.goto(BASE + PAGE);
    const tops = await page.$$eval('.au-tabs a', (els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
    check(`the three tabs are on one line at ${width}`, tops.length === 3 && new Set(tops).size === 1, tops.join(' '));
    await context.close();
  await each('connect-empty', CONNECT);
  await saveApp();
  await finish(await signIn());
  await each('choose-property', CONNECT);
  {
    // The first figures, watched: the screen fills itself.
    await chooseProperty(`${BASE}/`);
    mock.state.delay = 60_000;
    await each('waiting-first', PAGE);
    const { context, page } = await openPage('admin');
    await page.goto(BASE + PAGE);
    check('waiting for the first figures', await page.locator('text=Getting your figures from Google…').isVisible());
    await stop(); mock.state.delay = 700; await start();
    run("DELETE FROM app_state WHERE key LIKE 'searchconsole%'");
    const plain = await openPage('admin', { js: false });
    await plain.page.goto(BASE + PAGE);
    await page.goto(BASE + PAGE);
    check('it waits again', await page.locator('text=Getting your figures from Google…').isVisible());
    await page.waitForSelector('text=synthetic church picnic', { timeout: 30_000 }).catch(() => {});
    check('the figures appear by themselves', await page.locator('.gs-table >> text=synthetic church picnic').count() === 1 && await page.locator('text=Getting your figures').count() === 0);
    // Someone waiting on the card's own link is taken along.
    run('DELETE FROM searchconsole_reports');
    await page.goto(BASE + PAGE);
    await page.focus('text=Look again').catch(() => {});
    await page.waitForSelector('.gs-table >> text=synthetic church picnic', { timeout: 30_000 }).catch(() => {});
    check('also for someone on “Look again”, who starts at the figures', await page.evaluate(() => document.activeElement?.tagName === 'H2' && document.querySelector('.gs-table') !== null));
    check('and it is said to a screen reader', (await page.locator('[data-gs-said]').textContent()).includes('newest figures are shown'));
    await plain.page.waitForSelector('text=synthetic church picnic', { timeout: 30_000 }).catch(() => {});
    check('also without JavaScript', await plain.page.locator('.gs-table >> text=synthetic church picnic').count() === 1);
    await plain.context.close();

    // Newer figures: the old ones stay until then.
    age(); run("UPDATE searchconsole_reports SET data = replace(data, 'synthetic church picnic', 'synthetic older words')");
    await page.goto(BASE + PAGE);
    check('kept figures show while newer ones are read', await page.locator('.gs-table >> text=synthetic older words').count() === 1 && await page.locator('text=Getting newer figures…').isVisible());
    await page.waitForSelector('.gs-table >> text=synthetic church picnic', { timeout: 30_000 }).catch(() => {});
    check('then the newer ones take their place', await page.locator('.gs-table >> text=synthetic older words').count() === 0 && await page.locator('text=Getting newer figures…').count() === 0);
    // Nothing moves under someone who is using it.
    age(); await page.goto(BASE + PAGE);
    await page.focus('.gs-close button >> nth=0');
    await page.waitForSelector('text=Google answered. Show the result', { timeout: 30_000 }).catch(() => {});
    check('someone using a button there keeps it and gets a link', await page.evaluate(() => document.activeElement?.closest('.gs-close') !== null && document.querySelector('.gs-newer a') !== null));
    await context.close();
    mock.state.delay = 60_000; age();
    await each('newer', PAGE);
    await stop(); mock.state.delay = 0; await start();
    run("DELETE FROM app_state WHERE key LIKE 'searchconsole%'");
    await open('admin');
  }
  }

  // The whole flow by keyboard without JavaScript.
  {
    const { context, page } = await openPage('admin', { js: false });
    await page.goto(`${BASE}${CONNECT}?change=1`);
    await page.focus(`input[value="${BASE}/"]`);
    await page.keyboard.press('Space');
    await page.focus('button:has-text("Use this property")');
    await page.keyboard.press('Enter');
    await page.waitForSelector('text=The property was saved.');
    check('choosing works by keyboard without JavaScript', state().property === `${BASE}/`);
    await open('admin');
    await page.goto(BASE + PAGE);
    const drafts = one('SELECT COUNT(*) AS n FROM drafts').n;
    await page.focus('.gs-close button:has-text("Write a story")');
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/admin\/drafts\/\d+/);
    check('writing a story works without JavaScript', one('SELECT COUNT(*) AS n FROM drafts').n === drafts + 1);
    await context.close();
  }
  await each('figures', PAGE, 'section[aria-labelledby="gs-close"]');
  {
    const { context, page } = await openPage('admin');
    await page.goto(BASE + PAGE);
    check('secondary buttons have a border', await page.$$eval('button.gs-button.secondary', (els) => els.length > 0 && els.every((el) => getComputedStyle(el).borderTopWidth === '1px')));
    await context.close();
  }
  {
    const { context, page } = await openPage('admin', { width: 360 });
    await page.goto(`${BASE}${PAGE}?all=1`);
    await look(page, 'every word at 360');
    check('script in the words did not run', await page.evaluate(() => window.pwned === undefined));
    await context.close();
  }
  mock.state.access.clear(); mock.state.refresh.clear(); age();
  await open('admin');
  await each('ended', PAGE);
  await each('ended-connect', CONNECT);
  check('no errors in the browser', errors.length === 0, errors.slice(0, 3).join(' | '));
}

await mock.listen(MOCK_PORT);
try {
  if (ONLY.includes('rules')) rulesChecks();
  if (ONLY.includes('old')) await oldRelease();
  if (ONLY.includes('server')) await serverChecks();
  if (ONLY.includes('safety')) await safetyChecks();
  if (ONLY.includes('slow')) { if (!server) await start(); if (!PEOPLE.admin) { people(); story('synthetic-one', 'A made-up retreat story'); story('synthetic-two', 'A made-up pantry story'); } await slowChecks(); }
  if (ONLY.includes('browser')) await browserChecks();
} finally {
  await browser?.close();
  second?.kill();
  await stop();
  await mock.close();
  if (fails && process.env.VERBOSE) console.log(logs.join('').slice(-3000));
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
