#!/usr/bin/env node
// Visitor numbers (issue #279), against the BUILT server: (1) the rules, (2) off: nothing anywhere and every public page
// is what the release before sends, (3) counting from the page in a browser, (4) hostile calls, (5) the organization's
// day, restarts, (6) the Audience screen, periods, scopes, spreadsheets, settings, (7) axe and 360px, (8) an upgrade from
// an earlier release and that release on the newer database. Nothing about a visitor may reach the database or the log.
// Throwaway DATA_DIR, synthetic data only, no network, no email.
//   npm run build
//   node scripts/test-audience.mjs     # from the repo root; PORT (default 28450, also PORT+1)
// BASE_REF (default origin/main) is the release compared with, BASE_ROOT an already built checkout of it. OLD_ROOT is an
// already built earlier release for the upgrade. Browser parts need playwright (PLAYWRIGHT_ROOT, CHROMIUM_PATH,
// CHROMIUM_NO_SANDBOX=1) and AXE_JS. SHOTS=<folder> saves screenshots with 90 days of made-up numbers.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase, readMigrationsFromDir, runMigrations } from '../src/lib/db/db-core.mjs';
import * as R from '../src/lib/audience-rules.ts';
import { COUNT_SCRIPT, stampCounting } from '../src/lib/audience-script.ts';
import { FEATURE_KEYS, STARTS_OFF } from '../src/lib/features-rules.ts';
import { featureOn, featuresOff, forgetFeatures } from '../src/lib/features.ts';
import * as P7 from '../src/lib/permissions.ts';
import { withoutEntranceScript } from './without-entrance-script.mjs';
import { findPlaywright } from './test-browser.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 28450), BASE = `http://localhost:${PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-audience-'));
const SHOTS = process.env.SHOTS || '';
const PUBLISH = 'synthetic-publish-' + 'p'.repeat(32);
const AGENT_UA = 'Mozilla/5.0 (X11; Linux x86_64) Synthetic/1.0 Safari/537.36';
const SECRET_QUERY = 'q-synthetic-private-words';
let passes = 0, fails = 0, db, browser, server;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${String(extra).slice(0, 600)}`); } return ok; };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(100); } return false; }
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const total = (table = 'audience_pages') => Number(one(`SELECT COALESCE(SUM(views), 0) n FROM ${table}`).n);
const clear = () => { for (const t of ['pages', 'sources', 'campaigns', 'days']) run(`DELETE FROM audience_${t}`); };
const localDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
const plain = (html) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const views = (p) => Number(one('SELECT COALESCE(SUM(views), 0) n FROM audience_pages WHERE path = ?', p).n);

async function start(root, dir, extra = {}) {
  await stop();
  server = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: dir, SITE_URL: BASE, AUTH_SECRET: 'synthetic-audience-' + 's'.repeat(40), RESEND_API_KEY: '', EMAIL_API_URL: '', PUBLISH_TOKEN: PUBLISH, TURNSTILE_SECRET_KEY: '', DISCORD_WEBHOOK_URL: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', SCHEDULE_CHECK_MS: '3600000', TRUST_PROXY: 'true', AUDIENCE_FLUSH_MS: '100', NODE_OPTIONS: '--require ' + path.join(ROOT, 'scripts/test-dns-preload.cjs'), NO_PROXY: 'localhost,127.0.0.1', ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => logs.push(String(d))); server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { await fetch(`${BASE}/admin/login`); return true; } catch { await sleep(200); } }
  throw new Error('the server did not start: ' + logs.join('').slice(-2000));
}
async function stop(signal = 'SIGTERM') {
  if (!server) return null;
  const s = server; server = undefined;
  if (s.exitCode !== null || s.signalCode !== null) return s.signalCode;
  const done = new Promise((r) => s.once('exit', (code, sig) => r(sig ?? code)));
  s.kill(signal);
  const killer = setTimeout(() => s.kill('SIGKILL'), 5000);
  const how = await done; clearTimeout(killer);
  return how;
}
function build(ref) {
  const dir = path.join(scratch, 'release'); fs.mkdirSync(dir);
  execFileSync('sh', ['-c', 'git archive "$1" -o "$2/r.tar" && tar -x -f "$2/r.tar" -C "$2"', 'sh', ref, dir], { cwd: ROOT, stdio: 'ignore' });
  let m = ROOT; while (!fs.existsSync(path.join(m, 'node_modules/astro')) && path.dirname(m) !== m) m = path.dirname(m);
  fs.symlinkSync(path.join(m, 'node_modules'), path.join(dir, 'node_modules'));
  execFileSync(process.execPath, [path.join(m, 'node_modules/astro/bin/astro.mjs'), 'build'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

// ---------- synthetic data ----------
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
async function req(who, method, url, fields, { headers = {}, body: raw, origin } = {}) {
  const h = { 'User-Agent': AGENT_UA, ...(who ? { Cookie: `__Host-imc_session=${P[who].token}` } : {}) };
  if (method !== 'GET') h.Origin = origin ?? BASE;
  let body = raw;
  if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers: { ...h, ...headers }, body, redirect: 'manual' });
  const bytes = Buffer.from(await res.arrayBuffer());
  return { status: res.status, text: bytes.toString('utf8'), bytes, loc: res.headers.get('location') ?? '', headers: res.headers };
}
const get = (url, who, o) => req(who, 'GET', url, undefined, o);
const post = (url, fields, who = 'admin', o) => req(who, 'POST', url, fields, o);

let address = 0;
const nextAddress = () => `203.0.${(++address >> 8) % 250}.${address % 250}`;
/** One call to the counting address, as the script of a page makes it. */
function count(body, headers = {}, { raw, origin, ip = nextAddress() } = {}) {
  const h = { 'Content-Type': 'text/plain;charset=UTF-8', Origin: origin ?? BASE, 'User-Agent': AGENT_UA, 'X-Forwarded-For': ip, ...headers };
  for (const k of Object.keys(h)) if (h[k] === null) delete h[k];
  return fetch(`${BASE}/api/count`, { method: 'POST', headers: h, body: raw ?? JSON.stringify(body) });
}
const settle = () => sleep(350);

const features = (on) => run("INSERT INTO feature_settings (id, version, config, updated_at) VALUES (1, 1, ?1, 1) ON CONFLICT (id) DO UPDATE SET config = ?1, version = version + 1", JSON.stringify({ on }));
const STORY = '2026-11-02-synthetic-harvest', YOUTH = '2026-11-03-synthetic-camp', PATHFINDER = '2026-11-04-synthetic-hike';

async function seedStories() {
  for (const [date, title, sec, area] of [['2026-11-02', 'synthetic harvest', 'news', 'conference'], ['2026-11-03', 'synthetic camp', 'youth', 'pathfinders'], ['2026-11-04', 'synthetic hike', 'features', '']]) {
    const slugTitle = title.replaceAll('-', ' ');
    const r = await fetch(`${BASE}/api/publish`, { method: 'POST', headers: { Authorization: `Bearer ${PUBLISH}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ newsletter: { name: 'Synthetic', issueDate: date }, stories: [{ ref: 'a', title: slugTitle, section: sec, area: area || undefined, author: 'Synthetic Author', body: 'Synthetic Studio text that is long enough to read.', photos: [] }] }) });
    if (!r.ok) throw new Error(`publish: ${r.status} ${await r.text()}`);
  }
}
const slugs = () => q("SELECT slug FROM stories WHERE slug LIKE '2026-11-0%synthetic%' ORDER BY date").map((r) => r.slug);

/** The bytes of the database and its write-ahead log, as text to search. */
const raw = (dir) => fs.readdirSync(dir).filter((f) => f.includes('.db')).map((f) => fs.readFileSync(path.join(dir, f)).toString('latin1')).join('');

// ================= the rules =================
function rules() {
  check('a page address is tidied', R.readPagePath('/news/') === '/news' && R.readPagePath('/') === '/' && R.readPagePath('/news/conference/page/3/') === '/news/conference' && R.readPagePath('/stories/a-b') === '/stories/a-b');
  for (const bad of ['', 'news', '/a?x=1', '/a#b', '//evil', '/a/../b', '/a/%2e', '/<script>', 'http://example.org/', '/' + 'a'.repeat(300), 5, null, {}]) check(`not a page address: ${JSON.stringify(bad)?.slice(0, 30)}`, R.readPagePath(bad) === null);
  check('a host is lower case without www', R.cleanHost('WWW.Google.COM.') === 'google.com' && R.cleanHost('a.b.example.org') === 'a.b.example.org');
  for (const bad of ['', 'localhost', '127.0.0.1', '10.0.0.5', '[::1]', 'user@example.org', 'example.org:80', 'example.org/path', 'janes-laptop.local', 'jane-doe.home', 'desk.lan', 'intranet.corp.internal', 'files.corp', 'nas.home.arpa', 'adsl-203-0-113-7.dyn.example.net', '203-0-113-7.example.net', 'a b.com', 'x'.repeat(130) + '.com', 7]) check(`not a host: ${String(bad).slice(0, 30)}`, R.cleanHost(bad) === null);
  const groups = { 'google.com': 'search', 'google.co.uk': 'search', 'bing.com': 'search', 'duckduckgo.com': 'search', 'news.google.com': 'search', 'facebook.com': 'social', 'm.facebook.com': 'social', 'instagram.com': 'social', 'x.com': 'social', 'youtube.com': 'social', 't.co': 'social', 'mail.google.com': 'email', 'outlook.office365.com': 'email', 'example.org': 'sites', 'notfacebook.com': 'sites', 'google.evil.example': 'sites', '': 'direct', other: 'other' };
  for (const [host, group] of Object.entries(groups)) check(`${host || '(none)'} is ${group}`, R.sourceGroup(host) === group, R.sourceGroup(host));
  check('tags are tidied', R.cleanTag(' Spring Camp ') === 'spring-camp' && R.cleanTag('News_Letter.2') === 'news_letter.2' && R.cleanTag('spring-2027-03-14') === 'spring-2027-03-14' && R.cleanTag('bulletin-20270314') === 'bulletin-20270314');
  for (const bad of ['pat@example.org', 'pat.at.example.com', '515-555-0123', '5155550123', 'call-515.555.0123', 'a b<script>', 'é', 'x'.repeat(41), '', 9, null]) check(`dropped tag: ${String(bad).slice(0, 30)}`, R.cleanTag(bad) === '', R.cleanTag(bad));
  for (const bad of ['jane.doe.gmail.com', 'jane_doe_gmail.com', 'jane-doe-gmail-com', 'janedoegmail.com', 'janedoe_at_gmail', 'jane.at.example.co.uk', 'jane-at-example-org', 'jane_doe.att.net', '816-555', '20261201-816555', '2026-12-01816555', '515-555-2026']) check(`dropped as someone’s: ${bad}`, R.cleanTag(bad) === '', R.cleanTag(bad));
  for (const good of ['2026-12', '20261201', '202612', '2026-12-01', '12-01-2026', 'news-12-2026', '2026-2027', 'fall-2026', 'camp-at-lake-west', 'look-at-us', 'gmail', 'yahoo.com', 'mail.yahoo.com', 'issue-1234', 'watch-live']) check(`kept: ${good}`, R.cleanTag(good) === good, R.cleanTag(good));
  for (const good of ['july-14-2026', 'december-25-2026', 'sept-21-2026', 'camp-meeting-may-29-2027', 'may-29-31-2027', 'july14th', 'week-52-2026', '12-25-26', 'psalm-119-105-112', 'christmas-at-the-church', 'concert-at-first-church', 'lunch-at-central-church', 'meet-at-the-info-table', 'great-outlook-2027', 'vbs-2027-at-church', 'july-14-2026-7pm', 'july-14-2026-2']) check(`an ordinary name is kept: ${good}`, R.cleanTag(good) === good, R.cleanTag(good));
  for (const bad of ['psalm-515-555-0123', 'july-515-555-2026', 'may-8165550142', 'week-515-555-0123', '816-12-25-2601', 'janedoeatgmail', 'jane-at-first.church', 'jane-at-gmail-now', 'janedoeatgmail-2026', 'may-5-2026-555-0123']) check(`still dropped: ${bad}`, R.cleanTag(bad) === '', R.cleanTag(bad));
  check('an address split over the three tags is dropped with them', R.cleanTags('jane.doe', 'at', 'gmail.com').join('') === '' && R.cleanTags('newsletter', 'email', 'camp-at-lake-west').join() === 'newsletter,email,camp-at-lake-west');
  check('a number split over the three tags is dropped with them', [['816', '555', '0142'], ['816', '', '5550142'], ['81655', 'email', '50142']].every((t) => R.cleanTags(...t).join('') === '' || (t[2] === '5550142' && R.cleanTags(...t)[2] === '')), JSON.stringify(R.cleanTags('816', '555', '0142')));
  check('dates in more than one tag are kept', R.cleanTags('newsletter-2026', 'email', '2026-12-01').join() === 'newsletter-2026,email,2026-12-01' && R.cleanTags('2026-12', '', '20261201').join() === '2026-12,,20261201');
  check('spreadsheet cells can’t be formulas', ['=1+1', '+1', '-1', '@x', '\tx', '\rx'].every((v) => R.csvCell(v).replace(/^"/, '').startsWith("'")) && R.csvCell('a,"b"') === '"a,""b"""' && R.csvCell(12) === '12');
  check('a spreadsheet file starts with the UTF-8 mark', Buffer.from(R.csvFile([['a']]), 'utf8').subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])));
  check('months kept are counted back safely', R.keptFrom('2027-05-31', 3) === '2027-02-28' && R.keptFrom('2027-03-15', 25) === '2025-02-15' && R.keptFrom('2027-01-01', 13) === '2025-12-01');
  check('periods are a short list', R.readPeriod('7') === 7 && R.readPeriod('365') === 365 && R.readPeriod('8') === 28 && R.readPeriod(null) === 28);
  check('the script is under 1 KB, parses, has no lookbehind and keeps nothing', Buffer.byteLength(COUNT_SCRIPT) < 1024 && !/\(\?<[=!]|cookie|localStorage|sessionStorage|indexedDB/.test(COUNT_SCRIPT) && !!new Function(COUNT_SCRIPT), Buffer.byteLength(COUNT_SCRIPT));
  check('the script is put before the end of a built page', stampCounting('<body>x</body></html>') === `<body>x<script>${COUNT_SCRIPT}</script></body></html>` && stampCounting('no body') === 'no body');
}

/** Parts that load straight from the source: the limits' memory, and features with an unreadable database. */
async function alone() {
  section('the limits forget, and an unreadable database');
  process.env.AUDIENCE_LIMIT_MS = '400';
  const L = await import('../src/lib/audience-limit.ts');
  check('an address is held for the limit', L.allowed('192.0.2.1') && L.addressesHeld() === 1);
  await sleep(700);
  check('and forgotten by itself, with no other report', L.addressesHeld() === 0, L.addressesHeld());
  let ok = 0; for (let i = 0; i < 200; i++) if (L.allowed('192.0.2.2')) ok++;
  check('120 in a stretch', ok === 120, ok);
  L.noteLeftOut('2027-01-01');
  check('reports past the limit are remembered for their day only', L.countingTrouble('2027-01-01').leftOut && !L.countingTrouble('2027-01-02').leftOut);
  delete process.env.AUDIENCE_LIMIT_MS;

  const bad = path.join(scratch, 'unreadable'); fs.mkdirSync(bad);
  fs.writeFileSync(path.join(bad, 'imconnected.db'), 'this is not a database, only made-up words'.repeat(50));
  const was = process.env.DATA_DIR; process.env.DATA_DIR = bad;
  check('unreadable at the first look: every feature that starts off is off, and no other', JSON.stringify([...featuresOff()].sort()) === JSON.stringify([...STARTS_OFF].sort()) && ['visitors', 'designs', 'newsletters', 'familynotices', 'groups', 'languages', 'magazine'].every((k) => !featureOn(k)) && FEATURE_KEYS.filter((k) => !STARTS_OFF.includes(k)).every((k) => featureOn(k)), featuresOff().join());
  if (was === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = was;
  forgetFeatures();
}

// ================= off =================
const PUBLIC = ['/', '/news/', '/youth/', '/submit/', '/search/', '/confirm/', '/announcements/', '/issues/', '/stories.json', '/rss.xml', '/api/navigation', '/not-a-page/'];
async function off() {
  section('switched off: as the release before');
  const dir = path.join(scratch, 'data');
  const base = process.env.BASE_ROOT || build(process.env.BASE_REF || 'origin/main');
  // This build first (it takes in the archived stories), then both read the same database.
  await start(ROOT, dir);
  db = openDatabase(dir);
  await get('/');
  check('the archived stories are taken in first', await until(() => !!one("SELECT 1 FROM app_state WHERE key = 'git_adopted_at'"), 60000));
  await seedStories();
  const pages = [...PUBLIC, `/stories/${slugs().at(-1)}/`];
  // The one thing that is the time of asking.
  const same = (r) => withoutEntranceScript(r.text).replace(/"generated":\s*"[^"]*"/, '');
  await start(base, dir);
  const was = {};
  for (const p of pages) was[p] = await get(p);
  await start(ROOT, dir);
  for (const p of pages) {
    const now = await get(p);
    check(`${p} is byte for byte the same`, now.status === was[p].status && same(now) === same(was[p]) && (p === '/stories.json' || withoutEntranceScript(now.bytes.toString('latin1')) === withoutEntranceScript(was[p].bytes.toString('latin1'))), `${was[p].status} ${now.status} ${was[p].bytes.length} ${now.bytes.length}`);
    check(`${p} has no counting script`, !now.text.includes('/api/count'));
  }
  check('the counting address is not there', (await count({ p: '/' })).status === 404 && (await get('/api/count')).status === 404);
  person('admin', 'admin');
  check('nor the screens', (await get('/admin/audience', 'admin')).status === 404 && (await get('/admin/audience/settings', 'admin')).status === 404 && !(await get('/admin', 'admin')).text.includes('/admin/audience'));
  await settle();
  check('and nothing is stored', total() === 0 && total('audience_sources') === 0 && total('audience_campaigns') === 0);
  await stop();
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close();
  const lock = new DatabaseSync(path.join(dir, 'imconnected.db'));
  lock.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE;');
  server = undefined;
  const starting = start(ROOT, dir);
  await starting;
  const locked = await get('/submit/');
  check('off, and the database locked at the first look: still no script', locked.status === 200 && !locked.text.includes('/api/count'), locked.status);
  lock.exec('COMMIT'); lock.close();
  await start(ROOT, dir);
  db = openDatabase(dir);
  return { dir, pages };
}

// ================= on: the calls =================
async function calls(dir, pages) {
  section('switched on: pages carry the script');
  features(['visitors', 'groups']);
  await sleep(1200);
  for (const p of pages.filter((p) => !/\.(json|xml)$|^\/api\//.test(p))) {
    const r = await get(p);
    const wanted = p !== '/confirm/' && p !== '/not-a-page/';
    check(`${p} ${wanted ? 'has the script once' : 'has no script'}`, r.text.split(COUNT_SCRIPT).length - 1 === (wanted ? 1 : 0), `${r.status} ${r.text.split(COUNT_SCRIPT).length - 1}`);
  }
  check('feeds have none', !(await get('/stories.json')).text.includes('/api/count'));
  check('the dashboard has none', !(await get('/admin', 'admin')).text.includes('/api/count') && !(await get('/admin/login')).text.includes('/api/count'));
  const preview = await post('/admin/appearance/preview', { theme: 'wheat', page_user: String(P.admin.id) });
  check('a preview has none', preview.status === 200 && !preview.text.includes('/api/count'), preview.status);
  const home = await post('/admin/homepage/preview', { design: 'classic', block: 'latest_issue', 'show_latest_issue': '1' });
  check('nor does the home page preview', !home.text.includes('/api/count'), home.status);

  section('counting and what is refused');
  clear();
  const [story] = slugs();
  const good = ['/', '/news/', '/news/conference/', '/news/page/2/', `/stories/${story}/`, '/search/', '/submit/', '/issues/', '/churches/', '/announcements/'];
  for (const p of good) check(`${p} is counted`, (await count({ p })).status === 204);
  await settle();
  check('each under its own tidy address', views('/') === 1 && views('/news') === 2 && views('/news/conference') === 1 && views(`/stories/${story}`) === 1 && views('/search') === 1 && total() === good.length, JSON.stringify(q('SELECT * FROM audience_pages')));
  const before = total();
  const unknown = ['/admin', '/admin/login', '/api/count', '/stories/made-up', `/stories/${story}/more`, '/news/made-up', '/pages/nothing', '/authors/nobody', '/topics/none', '/issues/99999', '/issues/77', '/a/b/c', '/groups/nothing', '/language/xx', '/..', '/constructor', '/__proto__', '/toString', '/family-notices', `/${'a'.repeat(190)}`, '/?x=1', 'https://example.org/'];
  for (const p of unknown) await count({ p });
  for (let i = 0; i < 300; i++) await count({ p: `/made-up-${i}` });
  await settle();
  check('made-up and private addresses add nothing', total() === before && Number(one('SELECT COUNT(*) n FROM audience_pages').n) === 9, JSON.stringify(q('SELECT * FROM audience_pages')));
  for (const body of ['', 'x', '{', 'null', '[]', '"a"', '{"p":5}', '{"p":["/"]}', '{"p":{"a":1}}', `{"p":"/","x":"${'y'.repeat(5000)}"}`, 'a'.repeat(3_000_000)]) {
    const r = await count(null, {}, { raw: body });
    check(`an odd body is answered and ignored (${body.slice(0, 20)}, ${body.length})`, r.status === 204 || r.status === 413 || r.status === 403, r.status);
  }
  await settle();
  check('none of them counted', total() === before, total());
  const refused = [['Do Not Track', { DNT: '1' }], ['Global Privacy Control', { 'Sec-GPC': '1' }], ['no user agent', { 'User-Agent': '' }], ['a crawler', { 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)' }], ['a headless browser', { 'User-Agent': 'Mozilla/5.0 HeadlessChrome/140.0' }], ['curl', { 'User-Agent': 'curl/8.0' }], ['a signed-in editor', { Cookie: `__Host-imc_session=${P.admin.token}` }], ['another site’s page', { Origin: 'https://elsewhere.example' }], ['no origin', { Origin: null }], ['a cross-site fetch', { 'Sec-Fetch-Site': 'cross-site' }]];
  for (const [name, headers] of refused) check(`${name}: answered the same`, (await count({ p: '/' }, headers)).status === 204);
  await settle();
  check('and none of them counted', total() === before, total());
  const seen = one('SELECT last_seen_at FROM sessions WHERE user_id = ?', P.admin.id).last_seen_at;
  await count({ p: '/' }, { Cookie: `__Host-imc_session=${P.admin.token}` });
  const r = await count({ p: '/' });
  check('the address opens no session and sets no cookie', one('SELECT last_seen_at FROM sessions WHERE user_id = ?', P.admin.id).last_seen_at === seen && !r.headers.get('set-cookie') && r.headers.get('cache-control') === 'no-store');

  section('pages that carry the script are counted, pages nobody can open are not');
  features(['visitors', 'groups', 'familynotices']);
  const stamp = Date.now();
  for (const [table, extra] of [['authors', "'[]', 1"], ['churches', "'[]', 1"]]) run(`INSERT INTO ${table} (slug, name, other_names, visible, created_at, updated_at) VALUES ('synthetic-nobody', 'Synthetic Nobody', ${extra}, ?, ?), ('synthetic-shown', 'Synthetic Shown', ${extra}, ?, ?)`, stamp, stamp, stamp, stamp);
  for (const table of ['topics', 'series']) run(`INSERT INTO ${table} (slug, name, name_key, created_at, updated_at) VALUES ('synthetic-nobody', 'Synthetic Nobody', 'synthetic nobody', ?, ?), ('synthetic-shown', 'Synthetic Shown', 'synthetic shown', ?, ?)`, stamp, stamp, stamp, stamp);
  const id = (table) => one(`SELECT id FROM ${table} WHERE slug = 'synthetic-shown'`).id;
  run("UPDATE stories SET author = 'Synthetic Shown', author_id = ?, church = 'Synthetic Shown', church_id = ?, topics = ?, series_id = ?, series_part = 1, rev = rev + 1 WHERE slug = ?", id('authors'), id('churches'), JSON.stringify([id('topics')]), id('series'), story);
  await start(ROOT, dir);
  for (const p of ['/submit/thanks/', '/family-notices/send/']) {
    const r = await get(p);
    await count({ p }); await settle();
    check(`${p} has the script and is counted`, r.status === 200 && r.text.includes('/api/count') && views(p.replace(/\/$/, '')) === 1, `${r.status} ${views(p.replace(/\/$/, ''))}`);
  }
  for (const kind of ['authors', 'churches', 'topics', 'series']) {
    const open = await get(`/${kind}/synthetic-shown/`), none = await get(`/${kind}/synthetic-nobody/`);
    await count({ p: `/${kind}/synthetic-shown/` }); await count({ p: `/${kind}/synthetic-nobody/` }); await settle();
    check(`${kind}: counted with a live story, not without one`, open.status === 200 && none.status === 404 && views(`/${kind}/synthetic-shown`) === 1 && views(`/${kind}/synthetic-nobody`) === 0, `${open.status} ${none.status} ${views(`/${kind}/synthetic-shown`)} ${views(`/${kind}/synthetic-nobody`)}`);
  }
  await count({ p: '/style-guide' }); await count({ p: '/family-notices' }); await settle();
  check('nor the style guide while it has no public page; the family notices list, there while the feature is on, is counted', views('/style-guide') === 0 && views('/family-notices') === 1, `${views('/style-guide')} ${views('/family-notices')}`);

  section('one address is limited');
  await settle();
  const at = views('/news');
  for (let i = 0; i < 200; i++) await count({ p: '/news/' }, {}, { ip: '198.51.100.77' });
  await settle();
  check('at most 120 a minute from one address', views('/news') - at === 120, views('/news') - at);
  for (const url of ['/admin/audience', '/admin/audience/settings']) {
    const text = plain((await get(url, 'admin')).text);
    check(`${url} says some were left out, and nothing about a proxy`, text.includes('Some views were not counted today') && !text.includes('TRUST_PROXY'));
  }
  await start(ROOT, dir, { TRUST_PROXY: '' });
  check('without a proxy nothing is said', !/TRUST_PROXY|not counted today/.test(plain((await get('/admin/audience', 'admin')).text)));
  person('reader');
  await count({ p: '/news/' }, { 'X-Forwarded-For': null });
  check('nor for a direct visit', !(await get('/admin/audience', 'admin')).text.includes('TRUST_PROXY'));
  for (let i = 0; i < 130; i++) await count({ p: '/news/' }, {}, { ip: `198.51.100.${i}` });
  for (const url of ['/admin/audience', '/admin/audience/settings']) {
    const text = plain((await get(url, 'admin')).text);
    check(`${url}: a proxy the server was not told about is said, with what to do`, text.includes('set TRUST_PROXY') && text.includes('Some views were not counted today') && !text.includes('198.51.100'));
  }
  const reader = plain((await get('/admin/audience', 'reader')).text);
  check('someone who can’t change it only learns that views were left out', reader.includes('Some views were not counted today') && !reader.includes('TRUST_PROXY'));
  const cold = path.join(scratch, 'heap'); fs.mkdirSync(cold);
  await start(ROOT, dir, { AUDIENCE_LIMIT_MS: '1000', NODE_OPTIONS: `--require ${path.join(ROOT, 'scripts/test-dns-preload.cjs')} --heapsnapshot-signal=SIGUSR2 --diagnostic-dir=${cold}` });
  await count({ p: '/' }, {}, { ip: '198.51.100.231' });
  await sleep(2500);
  await count({ p: '/' }, {}, { ip: '198.51.100.232' });
  server.kill('SIGUSR2');
  const heap = () => fs.readdirSync(cold).find((f) => f.endsWith('.heapsnapshot'));
  let size = -1;
  await until(() => { const f = heap(); if (!f) return false; const now = fs.statSync(path.join(cold, f)).size; const same = now > 1e6 && now === size; size = now; return same; }, 60000);
  const snapshot = fs.readFileSync(path.join(cold, heap()));
  check('an address is in the server’s memory just after its report', snapshot.includes('198.51.100.232'));
  check('and nowhere in it a while later', !snapshot.includes('198.51.100.231'));
  fs.rmSync(cold, { recursive: true });
  await start(ROOT, dir);

  section('where from, and campaigns');
  run('DELETE FROM audience_sources'); run('DELETE FROM audience_campaigns');
  const src = () => Object.fromEntries(q('SELECT host, SUM(views) v FROM audience_sources GROUP BY host').map((x) => [x.host, x.v]));
  await count({ p: '/', r: 'www.Google.com' });
  await count({ p: '/', r: '' });
  await count({ p: '/', r: 'localhost' });
  await count({ p: '/' });
  await count({ p: '/', r: 'https://private.example.org/secret/path?token=abc123' });
  await count({ p: '/', r: '10.1.2.3' });
  await settle();
  check('only a host name is kept; our own and moving inside the site are not arrivals', JSON.stringify(src()) === JSON.stringify({ '': 1, 'google.com': 1, other: 3 }) || JSON.stringify(src()) === JSON.stringify({ '': 1, 'google.com': 1, other: 2 }), JSON.stringify(src()));
  for (let i = 0; i < 260; i++) await count({ p: '/', r: `host-${i}.example.org` });
  await settle();
  const hosts = Number(one("SELECT COUNT(*) n FROM audience_sources WHERE host NOT IN ('', 'other')").n);
  check('at most 200 websites a day, the rest together', hosts === 200 && src().other >= 60, `${hosts} ${src().other}`);
  await count({ p: '/', r: '', source: 'Bulletin', medium: 'Print Ad', campaign: 'Spring Camp' });
  await count({ p: '/', r: '', source: 'pat@example.org', medium: 'email', campaign: '515-555-0123' });
  await count({ p: '/', r: '', source: '<b>', medium: '=1+1', campaign: 'x'.repeat(200) });
  await settle();
  const camp = q('SELECT source, medium, campaign, views FROM audience_campaigns ORDER BY campaign DESC, source');
  check('tags are tidied, addresses and telephone numbers dropped', JSON.stringify(camp) === JSON.stringify([{ source: 'bulletin', medium: 'print-ad', campaign: 'spring-camp', views: 1 }, { source: '', medium: 'email', campaign: '', views: 1 }]), JSON.stringify(camp));
  for (let i = 0; i < 160; i++) await count({ p: '/', r: '', campaign: `made-up-${i}` });
  await settle();
  check('at most 100 campaigns a day, the rest together', Number(one('SELECT COUNT(*) n FROM audience_campaigns').n) === 101 && one("SELECT views v FROM audience_campaigns WHERE source = 'other'")?.v >= 60, one('SELECT COUNT(*) n FROM audience_campaigns').n);

  section('nothing about the visitor is kept');
  await count({ p: `/stories/${story}/`, r: 'referrer.example.org', q: SECRET_QUERY, source: 'ok' }, { 'User-Agent': 'Mozilla/5.0 SyntheticAgentMarker/7', 'X-Forwarded-For': '192.0.2.199' }, { ip: '192.0.2.199' });
  await settle();
  const file = raw(dir), log = logs.join('');
  for (const [name, needle] of [['an address', '192.0.2.199'], ['a limited address', '198.51.100.77'], ['a proxied address', '198.51.100.12'], ['a user agent', 'SyntheticAgentMarker'], ['a referrer path', '/secret/path'], ['a referrer query', 'token=abc123'], ['an email in a tag', 'pat@example.org'], ['a telephone number', '515-555-0123'], ['other words sent along', SECRET_QUERY]]) {
    check(`${name} is not in the database`, !file.includes(needle));
    check(`${name} is not in the log`, !log.includes(needle));
  }
  const columns = q("SELECT m.name t, p.name c FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.name LIKE 'audience_%' AND m.type = 'table' AND m.name NOT IN ('audience_settings', 'audience_days', 'audience_links')").map((x) => `${x.t.slice(9)}.${x.c}`).sort().join();
  check('the tables hold days, names and totals only', q('PRAGMA table_info(audience_days)').map((x) => x.name).join() === 'day,kept' && columns === 'campaigns.campaign,campaigns.day,campaigns.medium,campaigns.source,campaigns.views,pages.day,pages.path,pages.views,sources.day,sources.host,sources.views', columns);
}

// ================= the browser =================
async function page(context, url) { const tab = await context.newPage(); await tab.goto(BASE + url); return tab; }
async function visitor({ dnt, gpc, prerender, referrer, width = 1280 } = {}) {
  const context = await browser.newContext({ userAgent: AGENT_UA, viewport: { width, height: 900 } });
  // A driven browser says so and is not counted; these tests stand in for a person.
  await context.addInitScript(([d, g, p]) => {
    Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });
    if (d) Object.defineProperty(Navigator.prototype, 'doNotTrack', { get: () => '1' });
    if (g) Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { get: () => true });
    if (p) { window.__pre = true; Object.defineProperty(Document.prototype, 'prerendering', { get: () => window.__pre }); }
  }, [dnt, gpc, prerender]);
  if (referrer) await context.setExtraHTTPHeaders({});
  return context;
}
async function inBrowser() {
  section('counting from the page in a browser');
  const playwright = findPlaywright();
  if (!playwright) return;
  const { chromium } = playwright;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  clear();
  const [story] = slugs();
  let context = await visitor();
  const errors = [];
  let tab = await context.newPage();
  tab.on('pageerror', (e) => errors.push(e.message));
  await tab.goto(`${BASE}/stories/${story}/?utm_source=Bulletin&utm_medium=email&utm_campaign=spring&private=${SECRET_QUERY}`, { referer: 'https://www.facebook.com/some/private/post?id=12345' });
  check('a page open for a moment is counted', await until(() => views(`/stories/${story}`) === 1), total());
  check('with where from and the campaign', await until(() => one("SELECT views v FROM audience_sources WHERE host = 'facebook.com'")?.v === 1 && one('SELECT 1 FROM audience_campaigns WHERE source = ? AND campaign = ?', 'bulletin', 'spring') !== undefined), JSON.stringify(q('SELECT * FROM audience_sources')));
  const arrived = () => `${total('audience_sources')} ${total('audience_campaigns')}`;
  await tab.reload();
  check('a reload counts again, but not as a second arrival', await until(() => views(`/stories/${story}`) === 2) && arrived() === '1 1', arrived());
  await tab.goto(BASE + '/issues/');
  await until(() => views('/issues') === 1);
  const came = arrived();
  await tab.goBack();
  check('nor does Back to a page that is loaded again', await tab.evaluate(() => performance.getEntriesByType('navigation')[0].type) === 'back_forward' && await until(() => views(`/stories/${story}`) === 3) && arrived() === came, `${came} ${arrived()}`);
  await tab.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  const arrivals = total('audience_sources');
  check('a page brought back with Back counts again, without a second arrival', await until(() => views(`/stories/${story}`) === 4) && total('audience_sources') === arrivals, `${views(`/stories/${story}`)} ${total('audience_sources')}`);
  for (const [url, at] of [['/', '/'], ['/submit/', '/submit'], ['/search/?q=' + SECRET_QUERY, '/search']]) {
    const was = views(at);
    await tab.goto(BASE + url);
    check(`${url} counts`, await until(() => views(at) === was + 1), views(at));
  }
  check('the words searched for are kept nowhere', !raw(path.join(scratch, 'data')).includes(SECRET_QUERY));
  const was = total();
  await tab.goto(BASE + '/news/');
  await tab.goto(BASE + '/youth/');
  await sleep(1600);
  check('a page left at once is not counted', views('/news') === 0 && total() === was + 1, `${views('/news')} ${total() - was}`);
  check('no errors in the pages, and nothing kept in the browser', errors.length === 0 && (await context.cookies()).length === 0 && (await tab.evaluate(() => localStorage.length + sessionStorage.length)) === 0, errors.join());
  await context.close();

  for (const [name, options] of [['Do Not Track', { dnt: true }], ['Global Privacy Control', { gpc: true }], ['a page only loaded ahead', { prerender: true }]]) {
    const at = total();
    context = await visitor(options);
    tab = await page(context, '/');
    await sleep(1600);
    check(`${name}: not counted`, total() === at, total() - at);
    if (options.prerender) {
      await tab.evaluate(() => { window.__pre = false; document.dispatchEvent(new Event('prerenderingchange')); });
      check('and counted once it is shown', await until(() => total() === at + 1));
    }
    await context.close();
  }
  const at = total();
  context = await browser.newContext({ userAgent: AGENT_UA });
  await page(context, '/');
  await sleep(1600);
  check('a driven browser is not counted', total() === at);
  await context.close();
  context = await visitor();
  await context.addCookies([{ name: '__Host-imc_session', value: P.admin.token, domain: 'localhost', path: '/', secure: true, httpOnly: true }]);
  await page(context, '/');
  await sleep(1600);
  check('someone signed in to the dashboard is not counted', total() === at);
  await context.close();
}

// ================= days and restarts =================
async function days(dir) {
  section('the organization’s day, and restarts');
  clear();
  await start(ROOT, dir, { NODE_OPTIONS: `--require ${path.join(ROOT, 'scripts/test-dns-preload.cjs')} --require ${path.join(ROOT, 'scripts/test-clock-preload.cjs')}`, TEST_NOW: '2027-03-01T05:59:55Z' });
  await count({ p: '/' });
  await sleep(6500);
  await count({ p: '/' });
  await settle();
  const rows = q('SELECT day, views FROM audience_pages ORDER BY day');
  check('midnight in Chicago starts a new day', JSON.stringify(rows) === JSON.stringify([{ day: '2027-02-28', views: 1 }, { day: '2027-03-01', views: 1 }]), JSON.stringify(rows));
  clear();
  await start(ROOT, dir, { AUDIENCE_FLUSH_MS: '3600000' });
  for (let i = 0; i < 5; i++) await count({ p: '/', r: 'example.org' });
  check('a view is not a write: nothing is stored yet', total() === 0);
  const how = await stop('SIGTERM');
  check('the day is noted as one of counting', q('SELECT day, kept FROM audience_days').map((x) => `${x.day} ${x.kept}`).join() === `${localDay()} 1`);
  check('stopping writes what was waiting, and the server still ends', total() === 5 && total('audience_sources') === 5 && (how === 'SIGTERM' || how === 0), `${total()} ${how}`);
  await start(ROOT, dir, { AUDIENCE_FLUSH_MS: '3600000' });
  await count({ p: '/' });
  await stop('SIGINT');
  check('and Ctrl-C does the same, adding to the day', total() === 6, total());
  run('DELETE FROM audience_days');
  features([]);
  await start(ROOT, dir, { AUDIENCE_DAY_MS: '100' });
  await sleep(1500);
  check('off: no day is noted', q('SELECT * FROM audience_days').length === 0);
  features(['visitors', 'groups', 'familynotices']);
  check('on: the day is noted without a single reader', await until(() => q('SELECT day FROM audience_days').map((x) => x.day).join() === localDay()) && total() === 6);
  await start(ROOT, dir);
  await count({ p: '/' });
  await settle();
  const locker = openDatabase(dir);
  locker.exec('BEGIN IMMEDIATE');
  const t0 = Date.now();
  await count({ p: '/' });
  await settle();
  const answered = (await get('/')).status === 200 && Date.now() - t0 < 2500;
  locker.exec('COMMIT'); locker.close();
  check('a busy database holds nobody up and the count is written later', answered && (await until(() => total() === 8)), `${answered} ${total()}`);
  // The timer that notes the day meets the same lock and does not wait for it either.
  await stop();
  run('DELETE FROM audience_days');
  await start(ROOT, dir, { AUDIENCE_DAY_MS: '2500' });
  const held = openDatabase(dir);
  held.exec('BEGIN IMMEDIATE');
  let slowest = 0;
  for (const until_ = Date.now() + 4500; Date.now() < until_;) {
    const t = Date.now();
    await get('/');
    slowest = Math.max(slowest, Date.now() - t);
    await sleep(50);
  }
  held.exec('COMMIT'); held.close();
  check('noting the day never holds a page up', slowest < 2000 && q('SELECT * FROM audience_days').length <= 1, `${slowest} ms`);
  check('and it is noted once the database is free', await until(() => q('SELECT * FROM audience_days').length === 1));
}

// ================= the screen =================
const D = {};
function fill(dir) {
  clear();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
  const [a, b, c] = slugs();
  const page = db.prepare('INSERT INTO audience_pages (day, path, views) VALUES (?, ?, ?)');
  // Sixteen days of round numbers: story views are 10 a day this week and 5 a day before that.
  for (let i = 0; i < 16; i++) {
    const day = R.addDays(today, -i);
    page.run(day, `/stories/${a}`, i < 7 ? 6 : 3);
    page.run(day, `/stories/${b}`, i < 7 ? 3 : 1);
    page.run(day, `/stories/${c}`, i < 7 ? 1 : 1);
  }
  page.run(today, '/', 5);
  run("INSERT INTO audience_sources (day, host, views) VALUES (?, 'google.com', 9), (?, 'facebook.com', 4), (?, '', 3), (?, 'example.org', 2)", today, today, today, today);
  run("INSERT INTO audience_campaigns (day, source, medium, campaign, views) VALUES (?, 'bulletin', 'email', 'spring', 4), (?, 'bulletin', 'email', 'needle-small', 2), (?, 'x', '', 'needle-one', 1)", today, today, today);
  D.today = today; D.a = a; D.b = b; D.c = c;
}
async function screen(dir) {
  section('the Audience screen');
  person('admin2', 'admin'); P.admin = P.admin2; // the sessions of before the clock was moved have run out
  person('editor');
  person('writer', 'editor', { access: 'contributor' });
  person('youth', 'editor', { access: 'section', sections: ['youth'] });
  run("INSERT INTO site_groups (key, name, position) VALUES ('synthetic-north', 'Synthetic North', 1)");
  person('comm', 'editor', { access: 'contributor', roleId: 'communicator', groups: ['synthetic-north'] });
  run('DELETE FROM audience_pages');
  let r = await get('/admin/audience', 'admin');
  check('with nothing counted it says so plainly', r.status === 200 && r.text.includes('No numbers yet') && !r.text.includes('class="au-plot"'), r.status);
  fill(dir);
  run("UPDATE stories SET group_key = 'synthetic-north', rev = rev + 1 WHERE slug = ?", D.c);
  await sleep(1200);
  r = await get('/admin/audience?days=7', 'admin');
  check('seven days: the total, and finished days compared with the same days before', r.status === 200 && r.text.includes('class="au-number">75<') && r.text.includes('Up 100%: 60 on 6 finished days, 30 on the same days of the 7 days before.') && r.text.includes('Today so far is not in the comparison.'), (r.text.match(/au-number[\s\S]{0,200}/) || [''])[0]);
  check('a chart with a title and a description, and a table of every day', r.text.includes('role="img"') && r.text.includes('<title id="au-svg-t">') && r.text.includes('<desc id="au-svg-d">') && r.text.includes('See the numbers in a table') && (r.text.match(/<th scope="row">[A-Z][a-z]+ \d+, \d{4}<\/th>/g) || []).length === 7);
  check('today is drawn and named as not over', r.text.includes('class="au-today"') && r.text.includes('Today is not over yet') && r.text.includes('so far'));
  check('each page says how it changed on the same days', new RegExp(`${D.a}/"[\\s\\S]{0,300}>42<[\\s\\S]{0,120}>\\+18<`).test(r.text));
  check('top pages and stories with titles and links', r.text.includes(`href="/stories/${D.a}/"`) && r.text.includes('synthetic harvest') && r.text.includes('Home page'));
  check('where from, in groups, and campaigns', ['Search engines', 'Social media', 'Direct or unknown', 'Other websites', 'google.com', 'spring', 'bulletin'].every((t) => r.text.includes(t)));
  check('small campaigns are counted, not named', r.text.includes('Small campaigns: 2') && !r.text.includes('needle-') && r.text.includes('never put a person’s name'));
  check('it says what the numbers are', r.text.includes('page views, not people') && r.text.includes('some visitors are not counted'));
  r = await get('/admin/audience?days=28', 'admin');
  check('a period that reaches before counting began is not compared', r.text.includes('Nothing earlier to compare with yet.') && r.text.includes('Counting started on'));
  check('an unknown period is 28 days', (await get('/admin/audience?days=9999', 'admin')).text.includes('aria-current="page">28 days'));
  for (const days of ['90', '365']) check(`${days} days opens`, (await get(`/admin/audience?days=${days}`, 'admin')).status === 200);
  check('the editor sees everything', (await get('/admin/audience?days=7', 'editor')).text.includes('Where visitors came from'));
  check('a writer is refused, a visitor is sent to sign in', (await get('/admin/audience', 'writer')).status === 403 && (await get('/admin/audience')).status === 302);
  r = await get('/admin/audience?days=7', 'youth');
  check('a section editor sees their section’s stories only', r.status === 200 && r.text.includes('class="au-number">21<') && r.text.includes(D.b) && !r.text.includes(D.a) && !r.text.includes(D.c) && !r.text.includes('google.com') && !r.text.includes('Most read pages') && r.text.includes('your own sections'), (r.text.match(/au-number[\s\S]{0,100}/) || [''])[0]);
  r = await get('/admin/audience?days=7', 'comm');
  check('a conference communicator sees their conference’s stories only', r.status === 200 && r.text.includes('class="au-number">7<') && r.text.includes(D.c) && !r.text.includes(D.a) && !r.text.includes('google.com'), (r.text.match(/au-number[\s\S]{0,100}/) || [''])[0]);
  for (const who of ['youth', 'comm']) for (const what of ['sources', 'campaigns']) check(`${who}: no ${what} spreadsheet`, (await get(`/admin/audience?download=${what}`, who)).status === 404);
  r = await get('/admin/audience?days=7&download=pages', 'youth');
  check('their spreadsheet holds only theirs', r.status === 200 && r.text.includes(D.b) && !r.text.includes(D.a));

  await comparisons();
  await names(dir);
  fill(dir);

  section('spreadsheets');
  run('UPDATE stories SET title = ?, rev = rev + 1 WHERE slug = ?', '=HYPERLINK("http://evil.example","x"), made up', D.a);
  run("INSERT INTO audience_campaigns (day, source, medium, campaign, views) VALUES (?, '-cmd', '', '-2', 5), (?, '=x', '', '', 1)", D.today, D.today);
  await sleep(1200);
  r = await get('/admin/audience?days=7&download=pages', 'admin');
  check('CSV: UTF-8 with its mark, as a file', r.bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) && /text\/csv; charset=utf-8/.test(r.headers.get('content-type')) && /attachment; filename="audience-pages-[\d-]+-to-[\d-]+\.csv"/.test(r.headers.get('content-disposition')));
  check('CSV: a title that looks like a formula is made harmless', r.text.includes(`"'=HYPERLINK(""http://evil.example"",""x""), made up"`), r.text.slice(0, 300));
  check('CSV: so are tags', (await get('/admin/audience?days=7&download=campaigns', 'admin')).text.includes("'-cmd,,'-2,5"));
  check('CSV: days and sources', (await get('/admin/audience?days=7&download=days', 'admin')).text.includes(`${D.today},`) && (await get('/admin/audience?days=7&download=sources', 'admin')).text.includes('Search engines,google.com,9'));
  r = await get('/admin/audience?days=7&download=campaigns', 'admin');
  check('CSV: small campaigns are not named there either', r.text.includes('Small campaigns: 3') && !r.text.includes('needle-'), r.text);
  check('CSV: an unknown file is not found', (await get('/admin/audience?download=__proto__', 'admin')).status === 404);
  r = await get('/admin/audience?days=7', 'admin');
  check('a title with markup stays text', !r.text.includes('="http://evil.example"') && r.text.includes('=HYPERLINK(&quot;'));

  section('settings: how long, and deleting');
  for (const who of ['editor', 'youth', 'writer']) check(`${who}: settings are refused`, (await get('/admin/audience/settings', who)).status === 403 && (await post('/admin/audience/settings', { action: 'delete', page_user: String(P[who].id) }, who)).status === 403 && total() > 0);
  const version = () => one('SELECT version v FROM audience_settings WHERE id = 1')?.v ?? 0;
  r = await get('/admin/audience/settings', 'admin');
  check('25 months to begin with', r.status === 200 && /<option value="25" selected/.test(r.text) && r.text.includes('name="page_user"'));
  run("INSERT INTO audience_pages (day, path, views) VALUES ('2020-01-01', '/', 3), (?, '/news', 3)", R.addDays(D.today, -200));
  run("INSERT INTO audience_campaigns (day, source, medium, campaign, views) SELECT ?, 'needle-old-' || value, 'email', 'needle-old-tag', 1 FROM json_each(?)", R.addDays(D.today, -200), JSON.stringify(Array.from({ length: 300 }, (_, i) => i)));
  const save = (months, ver = version(), who = 'admin', pageUser = P[who].id) => post('/admin/audience/settings', { months: String(months), version: String(ver), page_user: String(pageUser) }, who);
  r = await save(3);
  check('a shorter time is saved and older numbers go at once', r.status === 303 && version() === 1 && !one("SELECT 1 FROM audience_pages WHERE day < ?", R.keptFrom(D.today, 3)) && total() > 0, `${r.status} ${r.loc}`);
  check('and are in no database file any more', await until(() => !raw(dir).includes('needle-old')) && !one("SELECT 1 FROM app_state WHERE key = 'audience_scrub_pending'"));
  check('a stale version is a conflict', (await save(13, 0)).status === 409 && one('SELECT months m FROM audience_settings').m === 3);
  check('another person’s page is refused', (await save(13, 1, 'admin', P.editor.id)).status === 409 && version() === 1);
  check('a time that is not on the list is refused', (await save(999)).status === 400 && version() === 1);
  check('the change is in the activity log, with names of fields only', one("SELECT detail d FROM audit_log WHERE action = 'audience.settings'")?.d === '{"version":1,"changed":["months"]}', JSON.stringify(q("SELECT * FROM audit_log WHERE action LIKE 'audience.%'")));
  run("INSERT INTO audience_pages (day, path, views) VALUES ('2020-01-01', '/', 3)");
  await stop(); await start(ROOT, dir);
  await get('/admin', 'admin');
  check('the daily cleanup removes what is past its time', await until(() => !one("SELECT 1 FROM audience_pages WHERE day = '2020-01-01'")));
  r = await get('/admin/audience/settings?confirm=delete', 'admin');
  check('deleting asks first, and asking deletes nothing', r.status === 200 && r.text.includes('Delete all visitor numbers?') && total() > 0);
  run("INSERT INTO audience_campaigns (day, source, medium, campaign, views) SELECT ?, 'needle-new-' || value, 'email', 'needle-new-tag', 1 FROM json_each(?)", D.today, JSON.stringify(Array.from({ length: 300 }, (_, i) => i)));
  await start(ROOT, dir, { AUDIENCE_FLUSH_MS: '3600000' });
  // A deletion that fails takes nothing with it, also not what waits in memory.
  await count({ p: '/news/' });
  const [waitingFor, rowsBefore] = [views('/news'), total()];
  run("CREATE TRIGGER synthetic_stop BEFORE DELETE ON audience_campaigns BEGIN SELECT RAISE(ABORT, 'synthetic'); END");
  r = await post('/admin/audience/settings', { action: 'delete', page_user: String(P.admin.id) });
  check('a deletion that fails deletes nothing and says so', r.status === 503 && r.text.includes('Nothing was deleted') && total() === rowsBefore, r.status);
  run('DROP TRIGGER synthetic_stop');
  await get('/admin/audience', 'admin');
  check('and what was waiting is still written', views('/news') === waitingFor + 1, `${waitingFor} ${views('/news')}`);
  await count({ p: '/news/' });
  r = await post('/admin/audience/settings', { action: 'delete', page_user: String(P.admin.id) });
  check('then deletes everything', r.status === 303 && total() === 0 && total('audience_sources') === 0 && total('audience_campaigns') === 0 && !!one("SELECT 1 FROM audit_log WHERE action = 'audience.delete_all'"));
  check('no deleted number is in a database file', await until(() => !raw(dir).includes('needle-')), 'found');
  await get('/admin/audience', 'admin');
  check('what waited in memory does not come back', total() === 0);
  await count({ p: '/youth/' });
  await get('/admin/audience', 'admin');
  check('and counting goes on', total() === 1 && views('/youth') === 1);
  const reading = openDatabase(dir);
  reading.exec('BEGIN'); reading.prepare('SELECT COUNT(*) FROM audience_pages').get();
  await post('/admin/audience/settings', { action: 'delete', page_user: String(P.admin.id) });
  r = await get('/admin/audience/settings', 'admin');
  check('while something else reads the database the screen says a copy is left', r.text.includes('a copy is still in the database files') && !!one("SELECT 1 FROM app_state WHERE key = 'audience_scrub_pending'"));
  reading.exec('COMMIT'); reading.close();
  check('and it is cleared later', await until(() => !one("SELECT 1 FROM app_state WHERE key = 'audience_scrub_pending'"), 8000) && !(await get('/admin/audience/settings', 'admin')).text.includes('a copy is still'));
  await start(ROOT, dir);
  const cross = await post('/admin/audience/settings', { action: 'delete', page_user: String(P.admin.id) }, 'admin', { origin: 'https://elsewhere.example' });
  check('another site cannot post it', cross.status === 403);
}

// ================= fair comparisons =================
async function comparisons() {
  section('fair comparisons, gaps, and how long numbers are kept');
  const put = (days, n = 10) => { for (const i of days) run('INSERT INTO audience_pages (day, path, views) VALUES (?, ?, ?)', R.addDays(D.today, -i), '/', n); };
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  const text = async (days) => plain((await get(`/admin/audience?days=${days}`, 'admin')).text);
  const months = (m) => run('INSERT INTO audience_settings (id, months, version, updated_at) VALUES (1, ?1, 1, 1) ON CONFLICT (id) DO UPDATE SET months = ?1', m);
  clear(); put(range(1, 20));
  let t = await text(7);
  check('steady readers with today just begun: the same', t.includes('About the same: 60 on 6 finished days, 60 on the same days'), t.slice(0, 900));
  clear(); put(range(0, 6)); put([12, 13, 14, 15]);
  t = await text(7);
  check('off for most of the week before: not compared, and it says why', t.includes('Counting was off on too many days') && !/Up \d/.test(t), t.slice(0, 900));
  clear(); put(range(0, 60).filter((i) => i < 33 || i > 35));
  t = await text(28);
  check('off for three days in the month before: those days and the parts beside them are left out on both sides', t.includes('About the same: 220 on 22 finished days, 220 on the same days') && t.includes('left out'), t.slice(0, 900));
  clear(); put([...range(0, 4), ...range(9, 30)]);
  let r = await get('/admin/audience?days=28', 'admin');
  const points = JSON.parse(r.text.match(/data-points="([^"]*)"/)[1].replaceAll('&quot;', '"').replaceAll('&#34;', '"'));
  check('days counting was off are a gap in the chart, not zeros', points.filter(([, v]) => v === null).length === 4 && (r.text.match(/class="au-gap"/g) || []).length === 1 && (r.text.match(/class="au-line" d="([^"]*)"/)[1].match(/M/g) || []).length === 2 && r.text.includes('counting was off') && r.text.includes('Not counted'), JSON.stringify(points.slice(-12)));
  r = await get('/admin/audience?days=28&download=days', 'admin');
  check('and blank in the spreadsheet', (r.text.match(/,,Not counted/g) || []).length === 4 && r.text.includes(`${D.today},10,Not over yet`), r.text.slice(-300));
  clear(); put([...range(0, 4), ...range(6, 30)]);
  run('INSERT INTO audience_days (day) VALUES (?)', R.addDays(D.today, -5));
  t = (await get('/admin/audience?days=7&download=days', 'admin')).text;
  check('a day of counting without a reader is a zero', t.includes(`${R.addDays(D.today, -5)},0,`), t);
  // Retention.
  clear(); put(range(0, 400)); months(3);
  await stop(); await start(ROOT, path.join(scratch, 'data')); await get('/admin', 'admin');
  await until(() => !one('SELECT 1 FROM audience_pages WHERE day < ?', R.keptFrom(D.today, 3)));
  const twelve = (await get('/admin/audience?days=365', 'admin')).text;
  t = plain(twelve);
  check('the first day left by the time they are kept is not called the start', t.includes('Numbers are kept from') && !t.includes('Counting started on'), t.slice(0, 900));
  t = await text(90);
  check('a period longer than half of what is kept says so', t.includes('Numbers are kept for 3 months, which is too short to compare these 90 days with the 90 days before.') && !t.includes('Nothing earlier'), t.slice(0, 900));
  check('a shorter one is compared', (await text(28)).includes('27 finished days'));
  months(25);
  check('also after a longer time is chosen', (await text(365)).includes('Numbers are kept from'));
  run('DELETE FROM audience_settings');
  check('12 months: the days under the chart carry their year', (() => { const m = /class="au-x"[^>]*>([\s\S]*?)<\/div>/.exec(twelve); return m && (m[1].match(/, \d{4}</g) || []).length === 3; })());
  // A page without a view in the period.
  clear(); put(range(0, 20));
  run('INSERT INTO audience_pages (day, path, views) VALUES (?, ?, 9)', R.addDays(D.today, -10), `/stories/${D.a}`);
  t = (await get('/admin/audience?days=7&download=pages', 'admin')).text;
  check('a page nobody opened in the period is not listed', !t.includes(D.a) && (await text(7)).includes('No story was read'), t);
}

async function names(dir) {
  section('names of hidden things, and looking as another role');
  clear();
  run("INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES ('r_numbers', 'Synthetic numbers', 0, 1, 1, 1)");
  run("INSERT INTO role_permissions (role_id, permission, scope) VALUES ('r_numbers', 'audience.view', 'all')");
  person('numbers', 'editor', { access: 'contributor', roleId: 'r_numbers' });
  for (const [table, on] of [['authors', 'visible = 0'], ['churches', 'visible = 0'], ['topics', 'hidden = 1'], ['series', 'hidden = 1']]) {
    run(`UPDATE ${table} SET name = 'Hidden ${table} name', ${on} WHERE slug = 'synthetic-nobody'`);
    run('INSERT INTO audience_pages (day, path, views) VALUES (?, ?, 5)', D.today, `/${table}/synthetic-nobody`);
  }
  for (const url of ['/admin/audience?days=7', '/admin/audience?days=7&download=pages']) {
    const theirs = (await get(url, 'numbers')).text, mine = (await get(url, 'admin')).text;
    for (const table of ['authors', 'churches', 'topics', 'series']) check(`${url}: a hidden name in ${table} is for people who manage them; others see the address`, !theirs.includes(`Hidden ${table} name`) && theirs.includes(`/${table}/synthetic-nobody/`) && mine.includes(`Hidden ${table} name`));
  }
  await start(ROOT, dir, { AUDIENCE_FLUSH_MS: '3600000' });
  await count({ p: '/news/' });
  const look = await post('/admin/roles', { action: 'view', role: 'editor', page_user: String(P.admin.id) });
  const view = /__Host-imc_view=[^;]*/.exec(look.headers.getSetCookie().join('\n'))?.[0];
  const before = total();
  const r = await get('/admin/audience?days=7', null, { headers: { Cookie: `__Host-imc_session=${P.admin.token}; ${view}` } });
  check('looking as another role opens the screen and writes nothing', !!view && r.status === 200 && r.text.includes('Stop seeing as') && total() === before, `${look.status} ${view} ${r.status} ${total() - before}`);
  await get('/admin/audience?days=7', 'admin');
  check('opening it oneself writes what waited', total() === before + 1);
  await start(ROOT, dir);
}

// ================= how it looks =================
/** Ninety days of believable made-up numbers. */
function believable() {
  clear();
  run("UPDATE stories SET title = 'Made-up harvest supper fills the fellowship hall', rev = rev + 1 WHERE slug = ?", D.a);
  run("UPDATE stories SET title = 'Pathfinders plan a sample spring campout', rev = rev + 1 WHERE slug = ?", D.b);
  run("UPDATE stories SET title = 'A sample hike and a short devotional', rev = rev + 1 WHERE slug = ?", D.c);
  const page = db.prepare('INSERT INTO audience_pages (day, path, views) VALUES (?, ?, ?)');
  const source = db.prepare('INSERT INTO audience_sources (day, host, views) VALUES (?, ?, ?)');
  const campaign = db.prepare('INSERT INTO audience_campaigns (day, source, medium, campaign, views) VALUES (?, ?, ?, ?, ?)');
  let seed = 7;
  const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let i = 179; i >= 0; i--) {
    const day = R.addDays(D.today, -i);
    const week = new Date(`${day}T12:00:00Z`).getUTCDay();
    const lift = (week === 6 ? 60 : week === 5 ? 25 : 0) + Math.round((179 - i) / 4);
    for (const [p, base] of [['/', 60], [`/stories/${D.a}`, 34], [`/stories/${D.b}`, 22], [`/stories/${D.c}`, 12], ['/news', 16], ['/announcements', 9], ['/submit', 3]]) page.run(day, p, base + lift + rnd(14));
    for (const [h, base] of [['', 30], ['google.com', 26], ['facebook.com', 18], ['bing.com', 4], ['mail.google.com', 6], ['example.org', 5], ['instagram.com', 4]]) source.run(day, h, base + rnd(8));
    if (week === 5) campaign.run(day, 'bulletin', 'print', 'sample-spring-campout', 9 + rnd(9));
    if (week === 2) campaign.run(day, 'newsletter', 'email', 'sample-monthly-news', 30 + rnd(20));
  }
}
async function looks(dir) {
  if (!browser) return; // inBrowser() has already said why
  section('axe, 360px, keyboard, and no JavaScript');
  believable();
  await sleep(1200);
  const open = async (width, { dark = false, js = true } = {}) => {
    run('UPDATE users SET color_scheme = ? WHERE id = ?', dark ? 'dark' : 'light', P.admin.id);
    const context = await browser.newContext({ viewport: { width, height: 900 }, javaScriptEnabled: js, colorScheme: dark ? 'dark' : 'light', reducedMotion: 'reduce' });
    await context.addCookies([{ name: '__Host-imc_session', value: P.admin.token, domain: 'localhost', path: '/', secure: true, httpOnly: true }]);
    return context;
  };
  const sideways = (tab) => tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const shot = async (tab, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await tab.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }); } };
  const axe = process.env.AXE_JS ? fs.readFileSync(process.env.AXE_JS, 'utf8') : '';
  check('axe is there to run', !!axe);
  for (const newer of [0, 1]) {
    run('UPDATE users SET new_dashboard = ? WHERE id = ?', newer, P.admin.id);
    for (const dark of [false, true]) {
      const context = await open(1280, { dark }), tab = await context.newPage();
      for (const [name, url] of [['audience', '/admin/audience?days=90'], ['settings', '/admin/audience/settings'], ['confirm', '/admin/audience/settings?confirm=delete']]) {
        await tab.goto(BASE + url);
        await tab.evaluate(() => document.querySelectorAll('details').forEach((d) => { d.open = d.closest('main') !== null || d.open; }));
        if (axe) {
          await tab.evaluate(axe);
          const bad = await tab.evaluate(async () => (await window.axe.run(document.querySelector('main'), { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`));
          check(`axe ${newer ? 'new' : 'old'} dashboard, ${dark ? 'dark' : 'light'}, ${name}`, bad.length === 0, bad.join(' ; '));
        }
        if (name === 'audience' && newer) { await tab.reload(); await shot(tab, `audience-1280-${dark ? 'dark' : 'light'}`); }
        if (name === 'settings' && newer && !dark) await shot(tab, 'settings-1280');
      }
      await context.close();
    }
  }
  for (const width of [360, 390]) {
    const context = await open(width), tab = await context.newPage();
    for (const url of ['/admin/audience?days=28', '/admin/audience/settings']) {
      await tab.goto(BASE + url);
      await tab.evaluate(() => document.querySelectorAll('main details').forEach((d) => { d.open = true; }));
      check(`${width}px: ${url} does not scroll sideways`, (await sideways(tab)) <= 0, await sideways(tab));
      const small = await tab.evaluate(() => [...document.querySelectorAll('main a, main button, main select, main summary')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && !e.closest('p:not(.au-save), label') && b.height < 43.5; }).map((e) => `${e.tagName} ${e.textContent.trim().slice(0, 30)} ${e.getBoundingClientRect().height}`));
      check(`${width}px: ${url} has 44px targets`, small.length === 0, small.join(' | '));
    }
    await tab.goto(BASE + '/admin/audience?days=28');
    await shot(tab, `audience-${width}`);
    await context.close();
  }
  if (SHOTS) {
    run('CREATE TEMP TABLE kept_pages AS SELECT * FROM audience_pages'); run('CREATE TEMP TABLE kept_days AS SELECT * FROM audience_days');
    run('DELETE FROM audience_pages WHERE day BETWEEN ? AND ?', R.addDays(D.today, -14), R.addDays(D.today, -10));
    run('DELETE FROM audience_days WHERE day BETWEEN ? AND ?', R.addDays(D.today, -14), R.addDays(D.today, -10));
    for (const [width, dark] of [[1280, false], [1280, true], [390, false]]) {
      const c = await open(width, { dark }), t = await c.newPage();
      await t.goto(BASE + '/admin/audience?days=28');
      await shot(t, `audience-gap-${width}${dark ? '-dark' : ''}`);
      await c.close();
    }
    clear(); run('INSERT INTO audience_pages SELECT * FROM kept_pages'); run('INSERT OR IGNORE INTO audience_days SELECT * FROM kept_days');
  }
  let context = await open(1280), tab = await context.newPage();
  const errors = [];
  tab.on('pageerror', (e) => errors.push(e.message));
  await tab.goto(BASE + '/admin/audience?days=7');
  await tab.focus('.au-plot');
  const last = await tab.textContent('.au-read');
  await tab.keyboard.press('ArrowLeft');
  const before = await tab.textContent('.au-read');
  await tab.keyboard.press('Home');
  const first = await tab.textContent('.au-read');
  check('the chart is read with the keyboard', /: [\d,]+ page views so far/.test(last) && before !== last && first !== before && (await tab.isVisible('.au-cross')), `${last} / ${before} / ${first}`);
  const box = await tab.locator('.au-plot').boundingBox();
  await tab.mouse.move(box.x + box.width - 1, box.y + 100);
  check('and with a pointer', (await tab.textContent('.au-read')) === last);
  await shot(tab, 'audience-1280-pointer');
  check('no errors on the screen', errors.length === 0, errors.join());
  await context.close();
  context = await open(1280, { js: false }); tab = await context.newPage();
  await tab.goto(BASE + '/admin/audience?days=7');
  await tab.click('summary:has-text("See the numbers in a table")');
  check('without JavaScript the chart and every number are there', (await tab.isVisible('.au-line')) && (await tab.locator('.au-scroll table').first().locator('tbody tr').count()) === 7);
  await tab.click('a:has-text("90 days")');
  check('and periods are links', tab.url().endsWith('days=90'));
  await tab.goto(BASE + '/admin/audience/settings');
  await tab.selectOption('#au-months', '13');
  await Promise.all([tab.waitForURL(/n=saved/), tab.click('button:has-text("Save")')]);
  check('and settings save', one('SELECT months m FROM audience_settings').m === 13);
  await context.close();
  run('UPDATE users SET new_dashboard = 1 WHERE id = ?', P.admin.id);
  clear();
  await sleep(1200);
  context = await open(1280); tab = await context.newPage();
  await tab.goto(BASE + '/admin/audience');
  await shot(tab, 'audience-empty');
  await context.close();
  context = await open(390); tab = await context.newPage();
  await tab.goto(BASE + '/admin/audience');
  await shot(tab, 'audience-empty-390');
  await context.close();
}

// ================= an earlier release =================
/** The migration by itself: nobody loses or gains the right to give someone a built-in role. */
function seeding() {
  section('who may give which role, before and after the migration');
  db?.close();
  const dir = path.join(scratch, 'data-roles');
  db = openDatabase(dir);
  const all = readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations'));
  runMigrations(db, all.filter((m) => m.name < '087'));
  // Managers with every mix of scopes of a built-in role's rights, and with one right missing.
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
    if (from === 'communicator') make('stories for all, email for a group', rights.map((x) => [x.p, x.p === 'newsletter.edit' ? 'group' : 'all']));
  }
  const was = process.env.DATA_DIR; process.env.DATA_DIR = dir;
  const LEVEL = { editor: 'full', section: 'section', contributor: 'contributor', communicator: 'contributor' };
  const reaches = [{ sections: [], groups: [] }, { sections: ['news'], groups: ['north'] }, { sections: ['news', 'youth'], groups: ['north', 'south'] }];
  const judge = () => {
    const who = (id, role, at) => ({ id, role: 'editor', status: 'active', access: LEVEL[role] ?? 'contributor', roleId: role, rolePermissions: own(role).map((x) => [x.p, x.s]), extras: [], sections: at.sections, groups: at.groups, groupsStored: at.groups });
    return new Map(made.flatMap(([role, name]) => reaches.flatMap((mine, i) => Object.keys(LEVEL).flatMap((target) => reaches.map((theirs, j) => [`${name} (${i}) may give ${target} (${j})`, P7.holdsAll(who(9, role, mine), who(10, target, theirs))])))));
  };
  const could = judge();
  runMigrations(db, all.filter((m) => m.name.startsWith('087')));
  const can = judge(), changed = [...could].filter(([k, v]) => can.get(k) !== v).map(([k, v]) => `${k}: was ${v}`);
  check(`who may give which built-in role is as before for ${made.length} kinds of manager (${could.size} cases, ${[...could.values()].filter(Boolean).length} allowed)`, changed.length === 0 && [...could.values()].filter(Boolean).length > 50, changed.join(' ; '));
  const got = Object.fromEntries(q("SELECT r.name n, p.scope s FROM role_permissions p JOIN roles r ON r.id = p.role_id WHERE p.permission = 'audience.view' AND r.builtin = 0").map((x) => [x.n.replace('Synthetic ', ''), x.s]));
  check('nobody is given a wider reach than their other rights', got['section as it is'] === 'sections' && got['communicator as it is'] === 'group' && got['section for all'] === 'all' && got['communicator for all'] === 'all' && !Object.keys(got).some((n) => n.startsWith('contributor') || n === 'editor less one'), JSON.stringify(got));
  if (was === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = was;
}

async function upgrade(pages) {
  const old = process.env.OLD_ROOT;
  if (!old) return console.log('-- upgrade: OLD_ROOT not set, skipped');
  section('an upgrade, and the earlier release on the newer database');
  db.close();
  const dir = path.join(scratch, 'data-old');
  await start(old, dir);
  db = openDatabase(dir);
  await seedStories();
  person('admin', 'admin');
  run("INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES ('r_full', 'Synthetic manager', 0, 1, 1, 1), ('r_small', 'Synthetic helper', 0, 1, 1, 1)");
  run("INSERT INTO role_permissions (role_id, permission, scope) SELECT 'r_full', permission, scope FROM role_permissions WHERE role_id = 'editor' UNION SELECT 'r_full', 'people.manage', 'all'");
  run("INSERT INTO role_permissions (role_id, permission, scope) VALUES ('r_small', 'people.manage', 'all'), ('r_small', 'stories.write', 'all')");
  const [story] = slugs();
  const was = (await get(`/stories/${story}/`)).status;
  await start(ROOT, dir);
  const grants = q("SELECT role_id || ':' || scope g FROM role_permissions WHERE permission = 'audience.view' ORDER BY role_id").map((x) => x.g).join();
  check('migration 087 seeds the built-in roles, and a manager who holds all of one of them', grants === 'admin:all,communicator:group,editor:all,r_full:all,section:sections', grants);
  check('it starts switched off', (await count({ p: '/' })).status === 404 && !(await get('/')).text.includes('/api/count') && total() === 0);
  features(['visitors']);
  await sleep(1200);
  await count({ p: `/stories/${story}/` });
  check('switched on, it counts', await until(() => total() === 1), total());
  await start(old, dir);
  check('the earlier release runs on the newer database', (await get(`/stories/${story}/`)).status === was && (await get('/')).status === 200 && (await get('/admin', 'admin')).status === 200 && total() === 1);
  check('and lets the people be seen', (await get('/admin/editors', 'admin')).status === 200);
}

// ================= run =================
try {
  rules();
  await alone();
  const { dir, pages } = await off();
  await calls(dir, pages);
  await inBrowser();
  await days(dir);
  await screen(dir);
  await looks(dir);
  await stop();
  seeding();
  await upgrade(pages);
  const log = logs.join('');
  check('no address of any caller was ever logged', !/203\.0\.\d+\.\d+|198\.51\.100|192\.0\.2\./.test(log), log.slice(0, 500));
  check('the busy database was mentioned once, without details', log.split('[audience] could not write the totals: database is locked').length === 2);
  check('and nothing else went wrong', !/Unhandled|TypeError|ReferenceError/.test(log) && log.split('[audience]').length === 3 && log.includes('[audience] could not delete the totals: synthetic'), (log.match(/.*(\[audience\]|Unhandled|TypeError|ReferenceError).*/) || [''])[0]);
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
