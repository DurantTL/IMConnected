#!/usr/bin/env node
// Forward old addresses (issue #263), against the BUILT server: the rules (hostile addresses, targets, loops, missed-address
// junk, CSV), nothing saved = byte for byte the release before, forwards only where a page is not found, headers, the
// screen (permissions, conflicts, add, change, remove, import, export, try), missed addresses, floods, 10,000 forwards,
// an upgraded database, and the release before on the newer one.
// Throwaway DATA_DIR, synthetic data only, no network, no email.
//   npm run build
//   node scripts/test-redirects.mjs        # from the repo root; PORT (default 37100, also PORT+1)
// BASE_REF (default c23c1da, the last commit before forwarding) is the release compared with; BASE_ROOT uses an already built checkout.
// Browser parts need playwright (PLAYWRIGHT_ROOT, CHROMIUM_PATH); SHOTS=<folder> saves screenshots.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { withoutSearchDetails } from './without-search-details.mjs';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { withoutEntranceScript } from './without-entrance-script.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 37100), OLD_PORT = PORT + 1;
const BASE = `http://localhost:${PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-redirects-'));
const dataDir = path.join(scratch, 'data'), oldDir = path.join(scratch, 'data-old');
const SHOTS = process.env.SHOTS || '';
let passes = 0, fails = 0, db, browser;
const logs = [], servers = new Map();
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } return ok; };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const unescape = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

async function start(root, port, dir, extra = {}) {
  await stop(port);
  const s = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dir, SITE_URL: BASE, AUTH_SECRET: 'synthetic-redirects-' + 's'.repeat(40), RESEND_API_KEY: '', EMAIL_API_URL: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', SCHEDULE_CHECK_MS: '3600000', REDIRECT_FLUSH_MS: '200', NO_PROXY: 'localhost,127.0.0.1', ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  servers.set(port, s);
  s.stdout.on('data', (d) => logs.push(String(d))); s.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { await fetch(`http://localhost:${port}/admin/login`); return true; } catch { await sleep(200); } }
  return false;
}
async function stop(port) {
  const s = servers.get(port);
  if (!s) return;
  servers.delete(port);
  const done = new Promise((r) => s.once('exit', r)); s.kill(); await done;
}
function release() {
  if (process.env.BASE_ROOT) return process.env.BASE_ROOT;
  const ref = process.env.BASE_REF || 'c23c1da';
  const dir = path.join(scratch, 'release'); fs.mkdirSync(dir);
  execFileSync('sh', ['-c', 'git archive "$1" -o "$2/r.tar" && tar -x -f "$2/r.tar" -C "$2"', 'sh', ref, dir], { cwd: ROOT, stdio: 'ignore' });
  let m = ROOT; while (!fs.existsSync(path.join(m, 'node_modules/astro')) && path.dirname(m) !== m) m = path.dirname(m);
  fs.symlinkSync(path.join(m, 'node_modules'), path.join(dir, 'node_modules'));
  execFileSync(process.execPath, [path.join(m, 'node_modules/astro/bin/astro.mjs'), 'build'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

/** One request with the address sent exactly as written (fetch would tidy dot parts and backslashes away). */
function raw(address, { method = 'GET', headers = {}, port = PORT } = {}) {
  return new Promise((done, failed) => {
    const r = http.request({ host: '127.0.0.1', port, path: address, method, headers: { host: `localhost:${port}`, connection: 'close', ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => done({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8'), loc: res.headers.location ?? '' }));
    });
    r.on('error', failed);
    r.end();
  });
}

// ---------- people and requests ----------
const P = {};
function person(key, role = 'editor', roleId = null) {
  const now = Date.now(), token = randomBytes(32).toString('base64url');
  const id = Number(run("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, 'full', 'active', ?, ?, ?)", `${key}@synthetic.invalid`, `Synthetic ${key}`, role, now, now, now).lastInsertRowid);
  if (roleId) run('UPDATE users SET role_id = ? WHERE id = ?', roleId, id);
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', createHash('sha256').update(token).digest('hex'), id, now, now, now + 10 * 86_400_000, now);
  P[key] = { id, token };
}
async function req(who, method, url, fields, { multipart, origin } = {}) {
  const h = who ? { Cookie: `__Host-imc_session=${P[who].token}` } : {};
  if (method !== 'GET') h.Origin = origin ?? BASE;
  let body;
  if (multipart) body = multipart;
  else if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' });
  return { status: res.status, text: unescape(await res.text()), loc: res.headers.get('location') ?? '', headers: res.headers };
}
const PAGE = '/admin/redirects';
const screen = (who = 'admin', query = '') => req(who, 'GET', PAGE + query);
const act = (fields, who = 'admin', o) => req(who, 'POST', PAGE, { page_user: String(P[who].id), ...fields }, o);
const add = (from, to, type = '301', who = 'admin') => act({ action: 'save', id: '0', version: '0', from, to, type }, who);
const forwards = () => q('SELECT * FROM redirects ORDER BY id');
const bySource = (s) => one('SELECT * FROM redirects WHERE source = ?', s);
const clear = () => { run('DELETE FROM redirects'); run('DELETE FROM redirect_missed'); };
const errorOf = (html) => /<p class="admin-error" role="alert"[^>]*>([\s\S]*?)<\/p>/.exec(html)?.[1].replace(/<[^>]+>/g, '') ?? '';
async function upload(text, who = 'admin') {
  const form = new FormData();
  form.set('page_user', String(P[who].id));
  form.set('action', 'preview');
  form.set('file', new Blob([text], { type: 'text/csv' }), 'synthetic.csv');
  return req(who, 'POST', PAGE, undefined, { multipart: form });
}
const hidden = (html, name) => new RegExp(`name="${name}" value="([^"]*)"`).exec(html.slice(html.indexOf('id="preview"')))?.[1] ?? '';
const groupOf = (html, title) => new RegExp(`<summary[^>]*>${title} \\((\\d+)\\)</summary>([\\s\\S]*?)</details>`).exec(html);

// ---------- the rules alone ----------
async function rules() {
  section('the rules');
  const vite = await (await import('vite')).createServer({ configFile: false, logLevel: 'error', server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  try {
    const R = await vite.ssrLoadModule('/src/lib/redirect-rules.ts');
    for (const bad of ['', 'x', '//evil.example', '/a//b', '/a/../b', '/a/./b', '/%2e%2e/b', '/a/%2e', '/a\\b', '/a%5cb', '/a%5Cb', '/a%2fb', '/a%2F..%2Fb', '/a%00b', '/a%0d%0aSet-Cookie:x', '/a%7f', '/a%e2%80%a8b', '/a%zz', '/a%', '/%ff', '/a%3Fb', '/a%23b', '/' + 'a'.repeat(500), '/' + '%61'.repeat(600)])
      check(`path ${JSON.stringify(bad.slice(0, 30))} is refused`, R.readPath(bad) === null, JSON.stringify(R.readPath(bad)));
    const read = R.readPath('/Old-News/Caf%C3%89%20Day/');
    check('a path is decoded once, without the last slash, ASCII case ignored', read.path === '/Old-News/CafÉ Day' && read.key === '/old-news/cafÉ day', JSON.stringify(read));
    check('decoding happens once only', R.readPath('/a%252e%252e').path === '/a%2e%2e');
    check('500 characters is the limit', R.readPath('/' + 'a'.repeat(499)) && !R.readPath('/' + 'a'.repeat(500)));
    for (const bad of ['', 'old', '//x', '/', '/*', '/a?b=1', '/a#b', '/a*', '/*/a', '/admin', '/Admin/drafts', '/api/x', '/media/a.jpg', '/page-media/1/a.jpg', '/_astro/a.js', '/a/../b', '/%61dmin'])
      check(`old address ${JSON.stringify(bad)} is refused`, 'error' in R.readSource(bad));
    for (const bad of ['', 'news', 'javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,x', 'http://plain.example', '//evil.example', '/\\evil.example', '/.//evil.example', '/%2e//evil.example', '/a/..//evil.example', 'https://user@evil.example', 'https://user:pw@evil.example', 'https://@evil.example', 'https://evil.example:8443/x', '/a b', '/a\nb', '/admin', '/api/x', '/%61dmin', '/media/x', '/a*b', '/x/*?y'])
      check(`new address ${JSON.stringify(bad)} is refused`, 'error' in R.readTarget(bad), JSON.stringify(R.readTarget(bad)));
    check('this site’s full address is stored as an address on the site', R.readTarget('https://here.example/news?a=1', 'here.example').target === '/news?a=1');
    const index = new R.RuleIndex();
    const rule = (from, to) => { const s = R.readSource(from), t = R.readTarget(to); return { key: s.key, folder: s.folder, target: t.target, permanent: true }; };
    const added = (from, to) => { const r = rule(from, to); const why = index.problem(r); if (!why) index.add(r); return why; };
    check('an ordinary forward', added('/a', '/b') === '');
    check('the same old address twice', /already forwarded/.test(added('/A/', '/c')));
    check('to itself', /same address/.test(added('/self', '/Self/?x=1')));
    check('a chain forward', /forwarded somewhere else/.test(added('/z', '/a')));
    check('a chain backward', /already forwards here/.test(added('/b', '/c')));
    check('a folder', added('/old/*', '/fresh/*') === '');
    check('a chain into a folder', /forwarded somewhere else/.test(added('/y', '/old/page')));
    check('a forward from inside a target folder', /already forwards here/.test(added('/fresh/page', '/elsewhere')));
    check('a folder back into itself', /into itself/.test(added('/loop/*', '/loop/more/*')) && /into itself/.test(added('/loop/*', '/loop/page')));
    check('a new folder that holds the old one', /go round/.test(added('/deep/er/*', '/deep/*')));
    check('two folders to each other', added('/one/*', '/two/*') === '' && added('/two/*', '/one/*') !== '');
    check('only a folder keeps the rest', /whole folder/.test(added('/solo', '/x/*')));
    check('a folder over a target', /already forwards here/.test(added('/fresh/*', '/q')));
    check('a removed forward no longer counts', (index.remove(rule('/a', '/b')), added('/b', '/c') === ''));
    const dest = (from, to, asked, query = '') => { const s = R.readSource(from), t = R.readTarget(to); return R.destination({ source_key: s.key, folder: Number(s.folder), target: t.target, permanent: 1 }, R.readPath(asked), query); };
    check('the query is carried on this site', dest('/a', '/b?x=1#top', '/a', 'y=2') === '/b?x=1&y=2#top', dest('/a', '/b?x=1#top', '/a', 'y=2'));
    check('the query is not carried to another site', dest('/a', 'https://other.example/b', '/a', 'y=2') === 'https://other.example/b');
    check('the rest of a folder is carried, encoded', dest('/o/*', '/n/*', '/O/Some%20Page/two') === '/n/Some%20Page/two', dest('/o/*', '/n/*', '/O/Some%20Page/two'));
    check('a folder to the top never makes //', dest('/o/*', '/*', '/o/evil.example') === '/evil.example');
    check('never to the address it came from', dest('/o/*', '/*', '/o/o/x') === '/o/x' && dest('/a', '/a', '/a') === null);
    for (const junk of ['/wp-login', '/wp-login.php', '/index.PHP', '/.env', '/a/.git/config', '/wp-admin/x', '/favicon.ico', '/robots.txt', '/me@example.org', '/call/515-555-0100', '/n/1234567890', '/reset/abcdef0123456789abcdef0123456789', '/images/stories/a/b.jpg', '/' + 'a'.repeat(201),
      '/reset/AbCdEfGhIjKlMnOpQrStUvWxYzAbCdEf-gh', '/unsub/jane%2540example.org', '/x/123e4567-e89b-42d3-a456-426614174000', '/go/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlLXN5bnRoZXRpYw', '/v/kT9xQ2mZ7p', '/i/3f9a1c7be20d', '/i/k3v9x2m7q1ab'])
      check(`missed: ${junk.slice(0, 40)} is not kept`, !R.worthKeeping(R.readPath(junk)));
    for (const real of ['/camp-2024', '/2024/05/12/spring-supper', '/news/2024-05-12-supper', '/About-Us', '/old-site/page.html', '/Sabbath-School/quarterly-lessons-for-the-whole-family-2024', '/youth/camp-meeting-2024-schedule-for-families', '/PathfinderCamporee', '/CampMeeting2024', '/campmeeting2024schedule', '/youthrally2024photos', '/NewsAndEventsCalendar', '/IowaMissouriCampMeeting2024', '/news/iowa-missouri-camp-meeting-draws-record-crowd'])
      check(`missed: ${real} is kept`, R.worthKeeping(R.readPath(real)));
    for (const [typed, stored] of [['/a%2520b', '/a%20b'], ['/100%25', '/100%'], ['/caf%C3%A9/*', '/café/*'], ['/a b', '/a b']]) {
      const once = R.readSource(typed);
      check(`${typed} is the same after every round trip`, once.source === stored && JSON.stringify(R.readSource(R.sourceText(once.source))) === JSON.stringify(once), JSON.stringify(once));
    }
    check('this site with a dot after its name is this site', R.readTarget('https://stories.example.org./dot', 'stories.example.org').target === '/dot');
    const lines = R.parseImport('\ufeffold,new,type\r\n/a,/b\r\n\r\n/c /d\n"/e, f",/g,temporary\n/h,/i,sometimes\n/j\n"/k,/l\n\t/m\t/n\t302\n');
    check('lines are read with their numbers', lines.map((l) => `${l.line}:${l.error ? 'x' : `${l.from}>${l.to}>${l.permanent}`}`).join('|') === '2:/a>/b>undefined|4:/c>/d>undefined|5:/e, f>/g>false|6:x|7:x|8:x|9:/m>/n>false', JSON.stringify(lines));
    check('more than 5,000 rows is refused', 'error' in R.parseImport('/a /b\n'.repeat(5001)) && Array.isArray(R.parseImport('/a /b\n'.repeat(5000))));
    const csv = R.exportCsv([{ source: '=SUM(1)', target: '@x', permanent: 1 }, { source: '/a, "b"', target: '/c', permanent: 0 }]);
    check('the export guards formulas and quotes', csv === 'old,new,type\r\n\'=SUM(1),\'@x,permanent\r\n"/a, ""b""",/c,temporary\r\n', JSON.stringify(csv));
    check('the export reads back', R.parseImport(csv)[1].from === '/a, "b"');
  } finally { await vite.close(); }
}

// ---------- the site ----------
function seed(dir, root) {
  db = openDatabase(dir);
  runMigrations(db, readMigrationsFromDir(path.join(root, 'src/lib/db/migrations')));
  run('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, 1)', 'git_adopted_at', '1');
  const now = Date.parse('2026-06-01T12:00:00Z');
  const story = (slug, title, draft) => run("INSERT INTO stories (slug, title, section, area, author, date, body, status, source, published_at, updated_at, draft) VALUES (?, ?, 'news', 'churches', 'Pat Example', '2026-06-01', 'Synthetic body about a lantern supper.', 'live', 'editor', ?, ?, ?)", slug, title, now, now, draft);
  story('synthetic-story', 'Synthetic harvest story', 0);
  story('synthetic-hidden', 'Synthetic hidden story', 1);
}
const MISSING = ['/no-such-page', '/no-such-page/', '/a/b/c/d/e/f', '/old-news/item?x=1', '/stories/nope/', '/pages/nope/', '/news/nope/', '/images/stories/nope/nope.jpg', '/.env', '/wp-login.php', '/_astro/nope.js', '/media/nope.jpg', '/api/nope', '/admin/nope', '/stories/synthetic-hidden/'];
const FOUND = ['/', '/news/', '/stories/synthetic-story/', '/search/', '/submit/', '/stories.json', '/rss.xml', '/columns/', '/api/navigation'];
const same = (s) => withoutEntranceScript(withoutSearchDetails(s)).replace(/("generated":\s*)"[^"]*"/g, '$1""').replace(/(\/_astro\/[^"' )]*?)\.[A-Za-z0-9_-]{8}\.(js|css)/g, '$1.$2').replaceAll(`localhost:${OLD_PORT}`, `localhost:${PORT}`);
async function everything(port) {
  const out = new Map();
  for (const url of [...MISSING, ...FOUND]) for (const method of ['GET', 'HEAD']) {
    const r = await raw(url, { port, method });
    // The new link preview tags (issue #264) are taken out of the text, so its length is checked by itself instead.
    if (method === 'GET' && r.headers['content-length'] && Number(r.headers['content-length']) !== Buffer.byteLength(r.text)) check(`${url}: the stated length is the real one`, false, r.headers['content-length']);
    const headers = Object.fromEntries(Object.entries(r.headers).filter(([k]) => !(k === 'content-length' && /html/.test(r.headers['content-type'] ?? '')) && !['date', 'etag', 'last-modified', 'x-page-cache'].includes(k)));
    out.set(`${method} ${url}`, JSON.stringify([r.status, headers, same(r.text)]));
  }
  return out;
}

async function main() {
  await rules();
  const old = release();
  seed(oldDir, old);
  check('the release before starts', await start(old, OLD_PORT, oldDir), logs.slice(-5).join(''));
  const before = await everything(OLD_PORT);
  await stop(OLD_PORT);
  db.close();

  section('an upgraded database, with nothing saved');
  fs.cpSync(oldDir, dataDir, { recursive: true });
  check('the new release starts on the old database', await start(ROOT, PORT, dataDir), logs.slice(-5).join(''));
  db = openDatabase(dataDir);
  const after = await everything(PORT);
  check('the migration ran and seeds the administrator only', !!one("SELECT 1 AS x FROM schema_migrations WHERE name = '074_redirects.sql'") && q("SELECT role_id FROM role_permissions WHERE permission = 'redirects.manage'").map((r) => r.role_id).join() === 'admin');
  const differ = [...before.keys()].filter((k) => before.get(k) !== after.get(k));
  check('every page and every 404 is byte for byte what it was, headers too', differ.length === 0, differ.map((k) => `${k}: ${before.get(k).slice(0, 200)} | ${after.get(k).slice(0, 200)}`).join('\n'));

  person('admin', 'admin'); person('admin2', 'admin'); person('editor'); person('writer');
  run("INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES ('custom-links', 'Synthetic links', 0, 1, 1, 1)");
  run("INSERT INTO role_permissions (role_id, permission, scope) VALUES ('custom-links', 'redirects.manage', 'all')");
  person('links', 'editor', 'custom-links');

  section('who may');
  for (const [who, status] of [['admin', 200], ['links', 200], ['editor', 403], ['writer', 403]]) {
    check(`${who}: the screen answers ${status}`, (await screen(who)).status === status);
    check(`${who}: the export answers ${status}`, (await screen(who, '?download=1')).status === status);
  }
  for (const who of ['editor', 'writer']) check(`${who}: a post is refused and changes nothing`, (await add('/x', '/news', '301', who)).status === 403 && forwards().length === 0);
  const out = await req(null, 'GET', PAGE);
  check('signed out goes to sign-in', out.status === 302 && out.loc === '/admin/login');
  check('another site’s form is refused', (await add('/x', '/news')).status === 303 && (await req('admin', 'POST', PAGE, { action: 'save' }, { origin: 'https://evil.example' })).status === 403);
  clear();
  let r = await act({ page_user: String(P.admin2.id), action: 'save', id: '0', version: '0', from: '/x', to: '/news', type: '301' });
  check('a page opened by someone else changes nothing', r.status === 409 && forwards().length === 0);

  section('forwarding');
  r = await add('/No-Such-Page/', '/news/');
  check('a forward is added', r.status === 303 && r.loc === `${PAGE}?n=added` && forwards().length === 1, `${r.status} ${r.loc} ${errorOf(r.text)}`);
  for (const url of ['/no-such-page', '/no-such-page/', '/NO-SUCH-PAGE', '/no-such%2Dpage/']) {
    const f = await raw(url);
    check(`${url} is forwarded for good`, f.status === 301 && f.loc === '/news/' && f.headers['cache-control'] === 'public, max-age=300' && f.text === '', `${f.status} ${f.loc} ${f.headers['cache-control']}`);
  }
  let f = await raw('/no-such-page?utm=1&b=%20', { method: 'HEAD' });
  check('the query is carried, for HEAD too', f.status === 301 && f.loc === '/news/?utm=1&b=%20', f.loc);
  f = await raw('/no-such-page', { headers: { host: 'evil.example', 'x-forwarded-host': 'evil.example' } });
  check('the request’s host never chooses where', f.loc === '/news/', f.loc);
  f = await raw('/no-such-page', { method: 'POST' });
  check('only reading is forwarded', f.status !== 301, `${f.status}`);
  await add('/temp', 'https://other.example.org/page', '302');
  f = await raw('/temp?secret=1');
  check('temporary, to another site, without the query', f.status === 302 && f.loc === 'https://other.example.org/page', `${f.status} ${f.loc}`);

  // Real pages win: forwards for addresses that are pages change nothing.
  clear();
  const pages = ['/news', '/stories/synthetic-story', '/search', '/submit', '/stories.json', '/rss.xml', '/columns'];
  for (const [i, p] of pages.entries()) {
    const res = await add(p, `/elsewhere-${i}`);
    check(`saving a forward over ${p} is allowed, and says a page is there`, res.loc === `${PAGE}?n=${p === '/columns' ? 'added' : 'occupied'}`, `${res.status} ${res.loc} ${errorOf(res.text)}`);
  }
  for (const p of pages) {
    const got = await raw(`${p}/`.replace(/(\.(json|xml))\/$/, '$1'));
    check(`${p}: the page or the site’s own redirect wins`, p === '/columns' ? got.status === 301 && got.loc === '/features/' : got.status === 200, `${got.status} ${got.loc}`);
  }
  check('the screen says readers still see the page', (await screen('admin', '?n=occupied')).text.includes('readers still see that page'));
  for (const p of ['/admin/nope', '/api/nope', '/media/nope.jpg', '/_astro/nope.js', '/page-media/nope']) {
    run("INSERT OR IGNORE INTO redirects (source, source_key, folder, target, permanent, created_at, updated_at) VALUES (?, ?, 0, '/news', 1, 1, 1)", p, p);
    const got = await raw(p);
    check(`${p}: never forwarded, even with a stored row`, got.status !== 301 && got.status !== 302 || !got.loc.startsWith('/news'), `${got.status} ${got.loc}`);
  }
  clear();

  section('hostile addresses');
  await add('/h', '/news/');
  await add('/folder/*', '/top/*');
  check('keeping the rest at the very top of the site is refused', (await add('/other/*', '/*')).status === 400);
  for (const p of ['//evil.example', '//folder//evil.example', '/folder//evil.example', '/folder/%2F%2Fevil.example', '/folder/..%2F..%2Fevil', '/folder/%5Cevil.example', '/folder/\\evil.example', '/folder/a%0d%0aX-Bad:%201', '/h%00', '/h/../h', '/%2e%2e/h', '/folder/' + 'a'.repeat(600)]) {
    const got = await raw(p);
    check(`${p.slice(0, 40)}: no open redirect`, !got.headers['x-bad'] && (!got.loc || (got.loc.startsWith('/') && !got.loc.startsWith('//') && !got.loc.startsWith('/\\'))), `${got.status} ${got.loc}`);
  }
  f = await raw('/folder/evil.example');
  check('the rest of a folder stays on this site', f.loc === '/top/evil.example', f.loc);
  f = await raw('/h?a=%0d%0aX-Bad:%201');
  check('an encoded line break in the query stays encoded', f.status === 301 && !f.headers['x-bad'] && f.loc === '/news/?a=%0d%0aX-Bad:%201', f.loc);

  section('folders');
  clear();
  await add('/old/*', '/fresh/*');
  await add('/old/archive/*', '/news/');
  await add('/old/archive/special', '/search/');
  for (const [from, to] of [['/old/a/b', '/fresh/a/b'], ['/OLD/Some%20Page?q=1', '/fresh/Some%20Page?q=1'], ['/old/archive/x/y', '/news/'], ['/old/archive/special', '/search/'], ['/old/archive', '/fresh/archive']]) {
    const got = await raw(from);
    check(`${from} goes to ${to}`, got.status === 301 && got.loc === to, `${got.status} ${got.loc}`);
  }
  check('a folder does not cover its own address', (await raw('/old')).status === 404);

  section('loops and chains on the screen');
  clear();
  await add('/a', '/b');
  for (const [from, to, words] of [['/c', '/c', 'same address'], ['/b', '/c', 'already forwards here'], ['/b', '/a', 'forwarded somewhere else'], ['/c', '/a', 'forwarded somewhere else'], ['/a', '/d', 'already forwarded'], ['/f/*', '/f/in/*', 'into itself'], ['/features/x', '/columns/x', 'sends readers on to /features/x'], ['/q', 'javascript:alert(1)', 'starts with / or https'], ['/q', '//evil.example', 'starts with / or https'], ['nope', '/news', 'starts with one /']]) {
    const res = await add(from, to);
    check(`${from} -> ${to} is refused: ${words}`, res.status === 400 && errorOf(res.text).includes(words) && forwards().length === 1, `${res.status} ${errorOf(res.text)}`);
  }
  r = await add('/q', '/columns/');
  check('a new address that the site itself sends on is refused', r.status === 400 && /sends readers on to \/features\//.test(errorOf(r.text)), errorOf(r.text));
  check('typed text is given back', r.text.includes('value="/columns/"') && r.text.includes('value="/q"'));

  section('change, remove, conflicts');
  let row = bySource('/a');
  r = await act({ action: 'save', id: String(row.id), version: String(row.version), from: '/a', to: '/e', type: '302' });
  check('a forward is changed', r.status === 303 && bySource('/a').target === '/e' && bySource('/a').permanent === 0 && bySource('/a').version === 2, errorOf(r.text));
  r = await act({ action: 'save', id: String(row.id), version: String(row.version), from: '/a', to: '/f', type: '301' });
  check('an old version changes nothing', r.status === 409 && bySource('/a').target === '/e');
  r = await act({ action: 'remove', id: String(row.id), version: '1' });
  check('an old version removes nothing', r.status === 409 && forwards().length === 1);
  const edit = await screen('admin', `?edit=${row.id}`);
  check('the edit form holds the forward', edit.text.includes('Change this forward') && edit.text.includes('value="/a"') && edit.text.includes('value="/e"') && /<option value="302" selected/.test(edit.text));
  r = await act({ action: 'remove', id: String(row.id), version: '2' });
  check('removed', r.status === 303 && forwards().length === 0);
  check('the address is a 404 again', (await raw('/a')).status === 404);
  const audit = q("SELECT action, target, detail FROM audit_log WHERE action LIKE 'redirect.%'");
  check('the audit names ids only, never an address', audit.length >= 3 && audit.every((a) => /^redirect:\d+$/.test(a.target) && !a.detail) && ['redirect.add', 'redirect.update', 'redirect.remove'].every((n) => audit.some((a) => a.action === n)), JSON.stringify(audit.slice(-3)));

  section('an address with a % in it');
  await add('/a%2520b', '/news/');
  const pct = bySource('/a%20b');
  const opened = /name="from"[^>]*value="([^"]*)"/.exec((await screen('admin', `?edit=${pct.id}`)).text)?.[1];
  await act({ action: 'save', id: String(pct.id), version: String(pct.version), from: opened, to: '/news/', type: '302' });
  check('changing only its kind keeps the address', bySource('/a%20b')?.permanent === 0 && (await raw('/a%2520b')).status === 302, `${opened} ${JSON.stringify(forwards())}`);
  await add('/100%25', '/news/');
  const csv = (await screen('admin', '?download=1')).text;
  const back = new FormData(); for (const [k, v] of Object.entries({ page_user: String(P.admin.id), action: 'preview' })) back.set(k, v);
  back.set('file', new Blob([csv]), 'old-links.csv');
  const reread = await fetch(`http://localhost:${PORT}${PAGE}`, { method: 'POST', headers: { Origin: `http://localhost:${PORT}`, Cookie: `__Host-imc_session=${P.admin.token}` }, body: back });
  check('the download can be imported again: everything is there already', (await reread.text()).includes('0 to add, 0 to change, 2 skipped, 0 refused'), String(reread.status));
  clear();

  section('hidden items');
  const archive = fs.readdirSync(path.join(ROOT, 'dist/client/images/stories'))[0];
  const lost = `/images/stories/${archive}/${fs.readdirSync(path.join(ROOT, 'dist/client/images/stories', archive))[0]}`;
  await add('/images/stories/*', '/news/*');
  const [a1, a2] = [await raw(lost), await raw('/images/stories/not-there/photo.jpg')];
  check('a folder forward treats a hidden photo like one that never was', a1.status === a2.status && a1.loc === lost.replace('/images/stories/', '/news/') && a2.loc === '/news/not-there/photo.jpg', `${a1.status} ${a1.loc} | ${a2.status} ${a2.loc}`);
  clear();
  await add(lost, '/news/');
  check('and a forward for just that photo works', (await raw(lost)).loc === '/news/');
  clear();
  check('a hidden story is not found', (await raw('/stories/synthetic-hidden/')).status === 404);
  r = await add('/stories/synthetic-hidden/', '/news/', '301', 'links');
  check('saving a forward for a hidden story says nothing about it', r.loc === `${PAGE}?n=added`, `${r.loc} ${errorOf(r.text)}`);
  check('readers are then forwarded', (await raw('/stories/synthetic-hidden/')).loc === '/news/');
  r = await screen('links', `?try=${encodeURIComponent('/stories/synthetic-hidden/')}`);
  check('nothing on the screen names it', !r.text.includes('Synthetic hidden story') && r.text.includes('Readers are sent to /news/'));
  clear();

  section('try an address');
  await add('/gone', '/news/', '302');
  await add('/search', '/nowhere');
  const tried = async (v) => /<p class="rd-answer" role="status"[^>]*>([\s\S]*?)<\/p>/.exec((await screen('admin', `?try=${encodeURIComponent(v)}`)).text)?.[1] ?? '';
  for (const [v, words] of [['/gone?x=1', 'Readers are sent to /news/?x=1, for now (302).'], ['/news/', 'Readers see a page at this address.'], ['/search', 'A forward never replaces a page'], ['/columns/a', 'The site itself sends readers to /features/a'], ['/really-not', 'couldn’t find that page'], ['/admin/x', 'never apply'], ['//evil.example', 'not an address on this site'], ['https://evil.example', 'not an address on this site']]) {
    const got = await tried(v);
    check(`trying ${v}`, got.includes(words), got);
  }
  await sleep(500);
  check('trying is not counted as use', bySource('/gone').hits === 0, `${bySource('/gone').hits}`);
  await raw('/gone'); await raw('/gone'); await raw('/gone', { method: 'HEAD' });
  await sleep(700);
  check('use is counted with its last day', bySource('/gone').hits === 2 && /^\d{4}-\d\d-\d\d$/.test(bySource('/gone').last_day) && bySource('/gone').version === 1, JSON.stringify(bySource('/gone')));

  section('search, paging, export');
  clear();
  for (let i = 0; i < 120; i++) run("INSERT INTO redirects (source, source_key, folder, target, permanent, created_at, updated_at) VALUES (?, ?, 0, '/news', 1, 1, 1)", `/p${String(i).padStart(3, '0')}`, `/p${String(i).padStart(3, '0')}`);
  r = await screen();
  check('fifty to a page', r.text.includes('Page 1 of 3') && r.text.includes('aria-label="Remove /p049"') && !r.text.includes('aria-label="Remove /p050"'));
  r = await screen('admin', '?page=3');
  check('the last page', r.text.includes('aria-label="Remove /p119"') && r.text.includes('Page 3 of 3'));
  r = await screen('admin', '?q=p11');
  check('search narrows the list', r.text.includes('/p110') && !r.text.includes('aria-label="Remove /p050"'));
  check('a search for % matches nothing', (await screen('admin', '?q=%25')).text.includes('No forward matches that.'));
  r = await screen('admin', '?download=1');
  check('the export is a CSV file', r.headers.get('content-type').startsWith('text/csv') && /attachment/.test(r.headers.get('content-disposition')) && r.headers.get('cache-control') === 'no-store' && r.text.split('\r\n').length === 122 && r.text.startsWith('old,new,type\r\n/p000,/news,permanent\r\n'), r.text.slice(0, 80));

  section('import');
  clear();
  await add('/keep', '/news/');
  await add('/change', '/news/');
  const file = 'old,new,type\n/one,/news/\n/change,/search/,temporary\n/keep,/news/\n/one,/news/\n/one,/search/\n/two,/one\n/three,javascript:alert(1)\n/four\n/five/*,/six/*\n';
  r = await upload(file);
  const counts = () => ['Will be added', 'Will be changed', 'Skipped', 'Refused'].map((t) => groupOf(r.text, t)?.[1]).join();
  check('the preview says what would happen', r.status === 200 && counts() === '2,1,2,4', `${r.status} ${counts()} ${errorOf(r.text)}`);
  const refused = groupOf(r.text, 'Refused')[2];
  check('with line numbers and reasons', ['Line 6:', 'Line 2 already says', 'Line 7:', 'forwarded somewhere else', 'Line 8:', 'Line 9:'].every((w) => refused.includes(w)) && !refused.includes('Line 5:'), refused.replace(/\s+/g, ' '));
  check('a preview writes nothing', forwards().length === 2 && bySource('/change').target === '/news/');
  const confirm = { action: 'apply', revision: hidden(r.text, 'revision'), data: hidden(r.text, 'data') };
  await add('/meanwhile', '/news/');
  let done = await act(confirm);
  check('forwards changed since the preview: nothing is imported', done.status === 409 && forwards().length === 3 && done.text.includes('Preview of the import'), `${done.status} ${forwards().length}`);
  done = await act({ ...confirm, revision: hidden(done.text, 'revision') });
  check('the confirmed step imports', done.status === 303 && done.loc === `${PAGE}?n=imported&added=2&changed=1` && forwards().length === 5 && bySource('/change').target === '/search/' && bySource('/change').permanent === 0 && bySource('/five/*').folder === 1, `${done.status} ${done.loc} ${forwards().length}`);
  const imp = one("SELECT detail FROM audit_log WHERE action = 'redirect.import' ORDER BY id DESC");
  check('the import is audited with counts only', imp.detail === '{"added":2,"changed":1,"skipped":2,"refused":4}', imp.detail);
  check('too many rows', (await upload('/a /b\n'.repeat(5001))).status === 400);
  r = await upload('x'.repeat(1024 * 1024 + 1));
  check('more than 1 MB', r.status === 413 && /1 MB/.test(errorOf(r.text)), `${r.status}`);
  check('an empty file', (await upload('old,new\n')).status === 400);
  check('not a file at all', (await act({ action: 'preview' })).status === 400);
  const n = forwards().length;
  run("CREATE TRIGGER synthetic_fail BEFORE INSERT ON redirects WHEN NEW.source = '/half-b' BEGIN SELECT RAISE(ABORT, 'synthetic'); END");
  r = await upload('/half-a /news\n/half-b /news\n');
  done = await act({ action: 'apply', revision: hidden(r.text, 'revision'), data: hidden(r.text, 'data') });
  check('nothing half imported', done.status === 500 && forwards().length === n, `${done.status} ${forwards().length}`);
  run('DROP TRIGGER synthetic_fail');
  clear();
  r = await upload(Array.from({ length: 5000 }, (_, i) => `/imported-${i} /news`).join('\n'));
  done = await act({ action: 'apply', revision: hidden(r.text, 'revision'), data: hidden(r.text, 'data') });
  check('5,000 rows go in', done.status === 303 && forwards().length === 5000, `${done.status} ${forwards().length} ${errorOf(done.text)}`);

  section('missed addresses');
  clear();
  await raw('/before-on'); await sleep(500);
  check('off at first', one('SELECT COUNT(*) AS n FROM redirect_missed').n === 0 && (await screen()).text.includes('Missed addresses are not being kept.'));
  r = await act({ action: 'missed', on: '1', version: '0' });
  check('switched on', r.status === 303 && (await screen()).text.includes('Missed addresses are being kept.'), `${r.status} ${errorOf(r.text)}`);
  check('an old version of the switch is refused', (await act({ action: 'missed', on: '0', version: '0' })).status === 409);
  await sleep(1100);
  for (const p of ['/camp-2024', '/camp-2024?who=me', '/Camp-2024/', '/x.php', '/.env', '/wp-login', '/me@example.org']) await raw(p);
  await raw('/head-only', { method: 'HEAD' });
  await sleep(700);
  let kept = q('SELECT * FROM redirect_missed');
  check('only the path, counted, junk left out', kept.length === 1 && kept[0].path === '/camp-2024' && kept[0].hits === 3 && Object.keys(kept[0]).sort().join() === 'first_day,hits,last_day,path,path_key', JSON.stringify(kept));
  r = await screen();
  check('the row offers to forward and remove', r.text.includes(`href="${PAGE}?from=%2Fcamp-2024#add"`) && r.text.includes('aria-label="Remove /camp-2024"'));
  check('“Forward it” fills the form', (await screen('admin', '?from=%2Fcamp-2024')).text.includes('value="/camp-2024"'));
  await add('/camp-2024', '/news/');
  check('a forwarded address leaves the list', one('SELECT COUNT(*) AS n FROM redirect_missed').n === 0);
  run("INSERT INTO redirect_missed VALUES ('/ancient', '/ancient', 9, '2020-01-01', '2020-01-02'), ('/one', '/one', 1, '2099-01-01', '2099-01-01'), ('/two', '/two', 1, '2099-01-01', '2099-01-01')");
  r = await screen();
  check('after 90 days an entry goes', !r.text.includes('/ancient') && one("SELECT COUNT(*) AS n FROM redirect_missed").n === 2);
  run("INSERT INTO redirect_missed VALUES ('/ancient', '/ancient', 9, '2020-01-01', '2020-01-02')");
  await stop(PORT);
  await start(ROOT, PORT, dataDir);
  await req('admin', 'GET', '/admin').catch(() => {});
  for (let i = 0; i < 60 && one("SELECT COUNT(*) AS n FROM redirect_missed WHERE path = '/ancient'").n; i++) await sleep(100);
  check('and with the daily cleanup, when nobody opens the screen', one("SELECT COUNT(*) AS n FROM redirect_missed WHERE path = '/ancient'").n === 0);
  await act({ action: 'miss_remove', path: '/one' });
  check('one is removed', q('SELECT path FROM redirect_missed').map((m) => m.path).join() === '/two');
  check('all needs the tick', (await act({ action: 'miss_clear' })).status === 400 && one('SELECT COUNT(*) AS n FROM redirect_missed').n === 1);
  await act({ action: 'miss_clear', confirm: 'yes' });
  check('all are removed', one('SELECT COUNT(*) AS n FROM redirect_missed').n === 0);
  run('CREATE TRIGGER synthetic_fail BEFORE INSERT ON redirect_missed BEGIN SELECT RAISE(ABORT, \'synthetic\'); END');
  const plain = await raw('/write-fails');
  await sleep(500);
  check('a write that fails never touches the 404', plain.status === 404 && (await raw('/write-fails')).status === 404);
  run('DROP TRIGGER synthetic_fail');

  section('floods');
  const rss = () => Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${servers.get(PORT).pid}/status`, 'utf8'))[1]) / 1024;
  const flood = async (from, count) => { for (let i = from; i < from + count; i += 40) await Promise.all(Array.from({ length: 40 }, (_, j) => raw(`/flood-${i + j}-x`))); };
  await flood(0, 2000);
  await sleep(600);
  const warm = rss();
  const t0 = Date.now();
  await flood(2000, 8000);
  const took = Date.now() - t0;
  await sleep(600);
  const rows = one('SELECT COUNT(*) AS n FROM redirect_missed').n;
  check(`a flood keeps at most 500 addresses (${rows})`, rows > 0 && rows <= 500);
  check(`memory stays level (${warm.toFixed(0)} to ${rss().toFixed(0)} MB)`, rss() - warm < 150);
  check(`the server keeps answering (8,000 in ${took} ms)`, took < 90_000 && (await raw('/')).status === 200);
  run('DELETE FROM redirect_missed');
  for (let i = 0; i < 500; i++) run('INSERT INTO redirect_missed VALUES (?, ?, 2, ?, ?)', `/junk-${i}`, `/junk-${i}`, '2026-01-01', '2099-01-01');
  await raw('/a-real-old-page'); await sleep(700); await raw('/a-real-old-page'); await sleep(700);
  check('junk cannot shut a new address out of the list', one("SELECT hits FROM redirect_missed WHERE path = '/a-real-old-page'")?.hits === 2 && one('SELECT COUNT(*) AS n FROM redirect_missed').n <= 500);
  check('an import row cap holds in the table', one('SELECT COUNT(*) AS n FROM redirect_missed').n <= 500);

  section('speed with 10,000 forwards');
  await act({ action: 'missed', on: '0', version: '1' });
  clear();
  const timed = async (url) => { const t = []; for (let i = 0; i < 300; i++) { const s = process.hrtime.bigint(); await raw(url); t.push(Number(process.hrtime.bigint() - s) / 1e6); } return t.sort((a, b) => a - b)[150]; };
  await timed('/speed/a/b/c');
  const none404 = await timed('/speed/a/b/c'), none200 = await timed('/news/');
  db.exec('BEGIN');
  const ins = db.prepare("INSERT INTO redirects (source, source_key, folder, target, permanent, created_at, updated_at) VALUES (?, ?, ?, '/news', 1, 1, 1)");
  for (let i = 0; i < 10_000; i++) ins.run(i % 10 ? `/many-${i}` : `/many-${i}/*`, `/many-${i}`, i % 10 ? 0 : 1);
  db.exec('COMMIT');
  const full404 = await timed('/speed/a/b/c'), full200 = await timed('/news/');
  check(`a 404 costs under 2 ms more (${none404.toFixed(2)} to ${full404.toFixed(2)} ms)`, full404 - none404 < 2);
  check(`a page costs the same (${none200.toFixed(2)} to ${full200.toFixed(2)} ms)`, full200 - none200 < 1.5);
  check('a forward among 10,000 works', (await raw('/many-9999')).loc === '/news' && (await raw('/many-9990/x')).loc === '/news');
  r = await add('/over', '/news');
  check('no more than 10,000', r.status === 400 && /10,000/.test(errorOf(r.text)), errorOf(r.text));

  section('a page that is turned off');
  clear();
  await add('/submit', '/news/');
  check('the page wins while it is on', (await raw('/submit/')).status === 200);
  run("INSERT INTO feature_settings (id, config, version, updated_at) VALUES (1, ?, 1, 1)", JSON.stringify({ off: ['form'] }));
  await sleep(1500);
  const off = (await raw('/submit/'));
  check('once it is off, the forward applies', off.status === 301 && off.loc === '/news/', `${off.status} ${off.loc}`);
  run('DELETE FROM feature_settings');
  await sleep(1500);

  await browsers();

  section('the release before on the newer database');
  clear();
  await add('/no-such-page', '/news/');
  await stop(PORT);
  db.close();
  fs.rmSync(oldDir, { recursive: true, force: true });
  fs.cpSync(dataDir, oldDir, { recursive: true });
  check('it starts', await start(old, OLD_PORT, oldDir), logs.slice(-5).join(''));
  const again = await everything(OLD_PORT);
  const changed = [...before.keys()].filter((k) => k.includes('no-such') && before.get(k) !== again.get(k));
  check('it forwards nothing and answers as before', changed.length === 0 && JSON.parse(again.get('GET /news/'))[0] === 200, changed.join());
  db = openDatabase(oldDir);
  check('the forwards are left as they were', forwards().length === 1);
}

async function browsers() {
  section('in a browser');
  let playwright;
  try { playwright = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || '/opt/node-tools', 'node_modules/x.js'))('playwright'); } catch { console.log('      (playwright not available; browser parts skipped)'); return; }
  browser = await playwright.chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
  clear();
  run('UPDATE redirect_settings SET missed_on = 1');
  run("INSERT INTO redirect_missed VALUES ('/camp-2024', '/camp-2024', 18, '2099-01-01', '2099-01-02'), ('/about-us-old', '/about-us-old', 3, '2099-01-01', '2099-01-01')");
  await add('/old-news/*', '/news/*');
  await add('/give', 'https://giving.example.org/synthetic', '302');
  await add('/Sabbath-School/quarterly-lessons-for-the-whole-family-and-a-very-long-address', '/features/');
  const open = async (width, js = true) => {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, javaScriptEnabled: js });
    await ctx.addCookies([{ name: '__Host-imc_session', value: P.admin.token, url: BASE.replace('http:', 'https:'), httpOnly: true, secure: true }].map(({ url, ...c }) => ({ ...c, domain: 'localhost', path: '/' })));
    const page = await ctx.newPage();
    return { ctx, page };
  };
  const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }); } };
  const fits = async (page, name) => {
    const bad = await page.evaluate(() => ({
      wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      small: [...document.querySelectorAll('main a.rd-link, main button, main summary, main input:not([type=hidden]):not([type=checkbox]), main select, main label.rd-check')].filter((e) => e.getClientRects().length && e.getBoundingClientRect().height < 43.5).map((e) => `${e.tagName} ${e.textContent.trim().slice(0, 30)} ${e.getBoundingClientRect().height}`),
    }));
    check(`${name}: no sideways scroll, targets at least 44px`, bad.wide <= 0 && bad.small.length === 0, JSON.stringify(bad));
  };
  for (const width of [1280, 390, 360]) {
    const { ctx, page } = await open(width, width !== 360);
    await page.goto(`${BASE}${PAGE}`);
    check(`${width}px: the screen opens`, await page.locator('h1', { hasText: 'Old links' }).count() === 1);
    await fits(page, `${width}px screen`);
    if (width !== 360) await shot(page, `screen-${width}`);
    await page.fill('#rd-try', '/old-news/spring-supper');
    await page.getByRole('button', { name: 'Try it' }).click();
    check(`${width}px: try answers`, (await page.locator('.rd-answer').textContent()).includes('Readers are sent to /news/spring-supper'));
    if (width !== 360) await shot(page, `try-${width}`);
    await page.setInputFiles('#rd-file', { name: 'synthetic.csv', mimeType: 'text/csv', buffer: Buffer.from('old,new\n/sermons-archive,/features/\n/give,https://giving.example.org/new\n/old-news/*,/news/*\n/loop,/loop\n') });
    await page.getByRole('button', { name: 'Preview the import' }).click();
    check(`${width}px: the preview shows`, await page.locator('#preview').count() === 1);
    await fits(page, `${width}px preview`);
    if (width !== 360) await shot(page, `preview-${width}`);
    if (width === 360) {
      await page.getByRole('button', { name: /^Import 2 forwards/ }).click();
      check('without scripts the import goes through', (await page.locator('.admin-ok').textContent()).includes('Imported. 1 added, 1 changed.'));
      await page.fill('#rd-from', '/keyboard-old');
      await page.fill('#rd-to', '/news/');
      await page.press('#rd-to', 'Enter');
      check('the keyboard adds a forward, without scripts', !!bySource('/keyboard-old'));
    }
    await ctx.close();
  }
  await browser.close();
  browser = undefined;
}

try {
  await main();
} catch (err) {
  fails++;
  console.log('FAIL  crashed:', err?.stack ?? err, logs.slice(-15).join(''));
} finally {
  await browser?.close();
  await stop(PORT); await stop(OLD_PORT);
  try { db?.close(); } catch { /* closed */ }
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
