#!/usr/bin/env node
// The style guide (issue #260), against the BUILT server: (1) the rules, the wording finder and the contrast numbers,
// (2) with nothing saved every page, feed and API answer is what the release before sends, (3) the settings screen with
// no JavaScript, who may use it, refused values and conflicts, (4) escaping, the reading page and the saved copy,
// (5) the public link and its cache, (6) the agent route, (7) the suggestions in the classic editor, the new editor and
// Review, (8) the release before on the newer database. Throwaway DATA_DIR, synthetic data only, no network.
//   npm run build
//   node scripts/test-style-guide.mjs       # from the repo root; PORT (default 18260, also PORT+1)
// BASE_REF (default origin/main) is the release compared with; BASE_ROOT uses an already built checkout. SKIP_BROWSER=1,
// SHOTS=<folder>, PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1.
import { withoutSearchDetails } from './without-search-details.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import * as G from '../src/lib/style-guide.ts';
import { findWording, inertInMarkdown, occurrences } from '../src/lib/wording.ts';
import { withoutEntranceScript } from './without-entrance-script.mjs';
import { findPlaywright } from './test-browser.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 18260), OLD_PORT = PORT + 1;
const BASE = `http://localhost:${PORT}`, OLD = `http://localhost:${OLD_PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-guide-'));
const dataDir = path.join(scratch, 'data'), oldDir = path.join(scratch, 'data-old');
const SHOTS = process.env.SHOTS || '';
const AGENT = 'synthetic-agent-' + 'a'.repeat(32), PUBLISH = 'synthetic-publish-' + 'p'.repeat(32);
let passes = 0, fails = 0, db, browser;
const logs = [], servers = new Map();
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const add = (sql, ...a) => Number(run(sql, ...a).lastInsertRowid);
const diff = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return `${JSON.stringify(a.slice(Math.max(0, i - 100), i + 100))} | ${JSON.stringify(b.slice(Math.max(0, i - 100), i + 100))}`; };

async function start(root, port, dir) {
  const s = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dir, SITE_URL: BASE, AUTH_SECRET: 'synthetic-style-guide-' + 's'.repeat(40), AGENT_API_TOKEN: AGENT, PUBLISH_TOKEN: PUBLISH, RESEND_API_KEY: '', TURNSTILE_SECRET_KEY: '', DISCORD_WEBHOOK_URL: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', SCHEDULE_CHECK_MS: '3600000', NO_PROXY: 'localhost,127.0.0.1' },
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
function release(ref) {
  if (process.env.BASE_ROOT) return process.env.BASE_ROOT;
  const dir = path.join(scratch, 'release'); fs.mkdirSync(dir);
  try { execFileSync('sh', ['-c', 'git archive "$1" -o "$2/r.tar" && tar -x -f "$2/r.tar" -C "$2"', 'sh', ref, dir], { cwd: ROOT, stdio: 'ignore' }); } catch { return null; }
  let m = ROOT; while (!fs.existsSync(path.join(m, 'node_modules/astro')) && path.dirname(m) !== m) m = path.dirname(m);
  fs.symlinkSync(path.join(m, 'node_modules'), path.join(dir, 'node_modules'));
  execFileSync(process.execPath, [path.join(m, 'node_modules/astro/bin/astro.mjs'), 'build'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

const P = {};
function person(key, role = 'editor', roleId = null) {
  const now = Date.now(), token = randomBytes(32).toString('base64url');
  const id = add("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, 'full', 'active', ?, ?, ?)", `${key}@synthetic.invalid`, `Synthetic ${key}`, role, now, now, now);
  if (roleId) run('UPDATE users SET role_id = ? WHERE id = ?', roleId, id);
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', createHash('sha256').update(token).digest('hex'), id, now, now, now + 10 * 86_400_000, now);
  P[key] = { id, token };
}
async function req(who, method, url, fields, { base = BASE, origin, headers = {} } = {}) {
  const h = { ...(who ? { Cookie: `__Host-imc_session=${P[who].token}` } : {}), ...headers };
  if (method !== 'GET') h.Origin = origin ?? BASE;
  let body;
  if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(base + url, { method, headers: h, body, redirect: 'manual' });
  return { status: res.status, text: await res.text(), loc: res.headers.get('location') ?? '', headers: res.headers };
}
const get = (url, who, o) => req(who, 'GET', url, undefined, o);
const post = (url, fields, who = 'admin', o) => req(who, 'POST', url, fields, o);
const agent = (url, o = {}) => get(url, null, { ...o, headers: { Authorization: `Bearer ${AGENT}` } });

const BODY = 'The youth group met on Sunday. They sang and served lunch to visitors.\n\nRead more at [our youth group page](https://example.org/youth-group) today.';
const draft = (title, { dek = 'The youth group served lunch.', body = BODY, blocks = null, review = 'draft' } = {}) =>
  add("INSERT INTO drafts (status, source, title, dek, section, area, body, author, date, review_state, created_at, created_by, updated_at, story_blocks) VALUES ('new', ?, ?, ?, 'news', 'conference', ?, 'Pat Example', '2027-02-20', ?, ?, ?, ?, ?)",
    review === 'draft' ? 'editor' : 'form', title, dek, body, review, Date.now(), review === 'draft' ? P.admin.id : null, Date.now(), blocks ? JSON.stringify(blocks) : '[]');

/** Save through the screen as a form post. `over` replaces fields; `words` are [write, instead, why]. */
const version = () => one('SELECT version FROM style_guide WHERE id = 1')?.version ?? 0;
const config = () => JSON.parse(one('SELECT config FROM style_guide WHERE id = 1')?.config ?? '{}');
async function save({ on = true, publicLink = false, parts = {}, words = [['young adults', 'youth', '']], who = 'admin', ver = version(), pageUser, origin, more } = {}) {
  const f = [['version', String(ver)], ['page_user', String(pageUser ?? P[who].id)], ...Object.entries(parts)];
  if (on) f.push(['on', '1']);
  if (publicLink) f.push(['publicLink', '1']);
  if (more) f.push(['more', '1']);
  for (const [write, instead, why] of words) f.push(['write', write], ['instead', instead], ['why', why ?? '']);
  return post('/admin/style-guide', f, who, { origin });
}

// ---------- the rules ----------
function rules() {
  const pairs = [{ write: 'young adults', instead: 'youth', why: 'r' }, { write: 'church family', instead: 'church', why: '' }, { write: 'Sabbath', instead: 'Saturday', why: '' }, { write: 'email', instead: 'e-mail', why: '' }];
  const found = (text, names, md) => findWording(text, pairs, names, md).map((m) => `${m.found}>${m.write}`).join('|');
  const is = (name, text, want, names = [], md = true) => check('wording: ' + name, found(text, names, md) === want, `${found(text, names, md)} != ${want}`);
  is('a whole word, keeping its capital', 'Youth came. The youth sang.', 'Youth>Young adults|youth>young adults');
  is('not part of a word', 'youthful youths youth-led pre-youth youth_1', '');
  is('a possessive still counts', 'the youth’s choir', 'youth>young adults');
  is('a term with a capital is found only as written', 'Saturday saturday SATURDAY', 'Saturday>Sabbath');
  is('a hyphenated term', 'Send an e-mail now.', 'e-mail>email');
  is('the words already right are left alone', 'our church family and the church', 'church>church family');
  is('not inside a link or an address', '[youth](https://example.org/youth) https://youth.example.org youth@example.org [youth][1] <https://youth.example.org>', '');
  is('not inside quotation marks', 'She said “the youth sang” and "youth" but youth served.', 'youth>young adults');
  is('an unclosed quotation hides the rest of its paragraph only', '“The youth\n\nThe youth served.', 'youth>young adults');
  is('not inside a quoted line or code', '> the youth\nstill quoted youth\n\n`youth`\n\n```\nyouth\n```\n\n    youth\n\n{{photo 1}}', '');
  is('not inside a person’s or church’s name', 'Youth Example and Hill Church met.', '', ['Youth Example', 'Hill Church']);
  is('not where it looks like part of a name', 'We met at Grace Church with Youth Leaders.', '');
  is('plain text is not read as Markdown', '> youth', 'youth>young adults', [], false);
  check('wording: Markdown characters are never put in by a press', !inertInMarkdown('a b', 2, '*b*') && !inertInMarkdown('a b', 2, '[b](x)') && !inertInMarkdown('- x', 0, '-x') && !inertInMarkdown('x', 0, '1. x') && inertInMarkdown('a b', 2, '9 a.m.'));
  is('nothing in square brackets: it may be a link defined elsewhere', 'See the [youth] page. [Youth sang][] and youth.\n\n[youth]: https://example.org/a', 'youth>young adults');
  is('an address with brackets in it', '[us](/wiki/(b)/youth/x) and youth', 'youth>young adults');
  is('an escaped bracket in a link', '[a \\] youth](/youth) and youth', 'youth>young adults');
  is('code with two marks, and code that never ends', '``youth ` youth`` youth\n\n`youth youth\n\nyouth', 'youth>young adults|youth>young adults');
  is('a hyphenated term that looks like part of a name', 'At the E-Mail Sunday event', '');
  const put = (text, word, write) => { const at = text.indexOf(word); return inertInMarkdown(text, at, write, at + word.length); };
  check('wording: a figure is not offered where it would begin a list', !put('Ten. That is all.', 'Ten', '10') && !put('- Ten. That', 'Ten', '10') && !put('> Ten) That', 'Ten', '10') && !put('a\nTen. That', 'Ten', '10') && put('Ten people came.', 'Ten', '10') && put('We were Ten. Then', 'Ten', '10'));
  check('wording: beside bold marks only a word that keeps them working', !put('**youth**', 'youth', 'youth (all)') && put('**youth**', 'youth', 'young adults'));
  check('wording: Show counts whole words written just so', JSON.stringify(occurrences('Church churches church, “church” church-led church', 'church')) === JSON.stringify([[16, 22], [25, 31], [44, 50]]));
  const heavy = (n, make) => Array.from({ length: n }, (_, i) => make(i));
  for (const [name, text, list, who] of [
    ['100 long terms that begin alike', 'a '.repeat(10000), heavy(100, (i) => ({ write: 'x', instead: `${'a '.repeat(30)}${i % 2 ? 'a b' : 'b'}`, why: '' })), []],
    ['100 long terms that all but match', 'a '.repeat(9999) + 'b', heavy(100, () => ({ write: 'x', instead: `${'a '.repeat(38)}b`, why: '' })), []],
    ['5,000 names that begin alike', 'grace '.repeat(3300), pairs, heavy(5000, (i) => `Grace Church ${i}`)],
    ['5,000 names of its own words', 'grace hill '.repeat(1800), pairs, heavy(5000, (i) => (i % 2 ? 'Grace Hill Grace Grace' : 'Hill Grace Grace'))],
    ['brackets and code', '[`(\\'.repeat(5000), pairs, []], ['code marks of every length', heavy(190, (i) => '`'.repeat(i + 1)).join(' '), pairs, []],
  ]) { const from = performance.now(); findWording(text, list, who, true); const took = performance.now() - from; check(`wording: ${name} takes well under half a second`, took < 500, `${took.toFixed(0)}ms`); }
  const long = 'The youth served lunch at church on Saturday. '.repeat(450).slice(0, 20000), hostile = '[“`<{'.repeat(4000);
  let t = performance.now(); const n = findWording(long, pairs, ['Pat Example'], true).length; findWording(hostile, pairs, [], true);
  t = performance.now() - t;
  check('wording: 20,000 characters, ordinary and hostile, in well under half a second', n > 1000 && t < 500, `${n} ${t.toFixed(0)}ms`);

  check('contrast: black on white is 21, a color on itself 1', G.contrast('#000', '#ffffff') === 21 && G.contrast('#0B3954', '#0B3954') === 1);
  check('contrast: known numbers', G.ratioText(G.contrast('#0B3954', '#ffffff')) === '12.1:1' && G.ratioText(G.contrast('#767676', '#ffffff')) === '4.5:1' && G.ratioText(4.4999) === '4.4:1', `${G.ratioText(G.contrast('#0B3954', '#ffffff'))} ${G.ratioText(G.contrast('#767676', '#ffffff'))}`);
  const css = fs.readFileSync(path.join(ROOT, 'src/styles/global.css'), 'utf8');
  for (const theme of ['current', 'wheat', 'cedar', 'brick']) {
    const list = G.swatches(G.themeTokens(css, theme, false));
    check(`colors (${theme}): ten tokens, each with a value, a ratio and advice`, list.length === 10 && list.every((c) => /^#[0-9A-F]{3,6}$/.test(c.value) && c.uses.length && c.advice), JSON.stringify(list.map((c) => c.token)));
  }
  const accent = G.swatches(G.themeTokens(css, 'current', true), [{ key: 'news', label: 'News' }]);
  check('colors: section accents join when they are on', accent.some((c) => c.name === 'News accent'));
  check('colors: the bright accent is not offered for text on white', /Not for text on white/.test(accent.find((c) => c.token === '--accent').advice));
  const faces = G.faces(G.themeTokens(css, 'current', false));
  check('lettering: the two real faces', faces.map((f) => f.name).join() === 'Source Sans 3,Source Serif 4');

  const html = G.textHtml('<img src=x onerror=alert(1)> **bold** [a](javascript:x)\nsecond line\n\n- one\n- two\n\n1. first\n2) next');
  check('words: paragraphs and lists, everything escaped', !/<img|<a /.test(html) && html.includes('&#60;img') && html.includes('**bold**') && html.includes('<br>second line') && html.includes('<ul><li>one</li><li>two</li></ul>') && html.includes('<ol><li>first</li><li>next</li></ol>'), html);
  const now = G.defaultGuide();
  const no = (input) => !G.normalizeGuide({ on: false, publicLink: false, parts: {}, words: [], ...input }, now).ok;
  check('refused: over-long parts and words, control characters, too many lines, repeats, no-ops', no({ parts: { voice: 'x'.repeat(3001) } }) && no({ parts: { voice: 'a\u202Eb' } }) && no({ words: [{ write: 'x'.repeat(61), instead: 'y' }] }) && no({ words: [{ write: 'x', instead: 'y', why: 'z'.repeat(161) }] }) && no({ words: [{ write: 'x', instead: '' }] }) && no({ words: [{ write: 'x', instead: '(y)' }] }) && no({ words: [{ write: 'x', instead: 'x' }] }) && no({ words: [{ write: 'a', instead: 'y' }, { write: 'b', instead: 'y' }] }) && no({ words: Array.from({ length: 101 }, (_, i) => ({ write: 'a' + i, instead: 'b' + i })) }));
  check('nothing is cut at the limit', G.normalizeGuide({ on: true, publicLink: false, parts: { voice: 'x'.repeat(3000) }, words: [] }, now).value?.parts.voice.length === 3000);
  check('an unreadable row is the guide turned off', ['nonsense', '[]', 'null', '{"on":"yes"}', undefined].every((v) => { const g = G.readGuideRow(v); return !g.on && !g.publicLink && !g.words.length; }));
}

// ---------- the same as the release before ----------
const PUBLIC = ['/', '/news/', '/stories/synthetic-story/', '/stories.json', '/rss.xml', '/api/navigation', '/api/churches', '/submit/', '/search/', '/confirm/', '/churches/', '/issues/', '/style-guide/', '/no-such-page/'];
const same = (s) => withoutEntranceScript(withoutSearchDetails(s)).replace(/("generated":\s*)"[^"]*"/g, '$1""').replace(/(\/_astro\/[^"' )]*?)\.[A-Za-z0-9_-]{8}\.(js|css)/g, '$1.$2').replaceAll(`localhost:${OLD_PORT}`, `localhost:${PORT}`);
/** The dashboard: also without the new menu and tab links, stylesheets and bundled script names (their hashes move). */
// (Uploaded video, issue #258, added a Media storage link and a second upload form; issue #304 the Publishing rules link; issue #262 the Reader search link. That release's own tests look at them.)
const sameAdmin = (s) => same(s).replaceAll('Feature, Photo essay and Scroll scenes', 'Feature and Photo essay').replace(/<label class="ed-design"><input[^>]*value="scrollScenes"(?:(?!<\/label>)[\s\S])*<\/label>/g, '').replace(/<li[^>]*>(?:(?!<\/li>)[\s\S])*\/admin\/(?:storage|publishing-rules|search|google|redirects|site-check)(?:(?!<\/li>)[\s\S])*<\/li>/g, '').replace(/<form\b[^>]*action="\/api\/admin\/drafts\/\d+\/video"[^>]*>[\s\S]*?<\/form>/g, '').replace(/<li[^>]*>(?:(?!<\/li>)[\s\S])*\/admin\/style-guide(?:(?!<\/li>)[\s\S])*<\/li>/g, '').replace(/<a [^>]*href="\/admin\/style-guide[^"]*"[^>]*>(?:(?!<\/a>)[\s\S])*<\/a>/g, '')
  .replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, '').replace(/<link rel="stylesheet"[^>]*>/g, '').replace(/<script\b[^>]*src="[^"]*"[^>]*><\/script>/g, '').replace(/<script type="module">[\s\S]*?<\/script>/g, '').replace(/data-astro-cid-\w+(="true")?/g, '').replace(/\s+/g, ' ').replace(/> </g, '><');
const scripts = (html) => (html.match(/<script\b[^>]*>/g) ?? []).length;

async function compare(old, plain) {
  run('PRAGMA wal_checkpoint(TRUNCATE)');
  fs.cpSync(dataDir, oldDir, { recursive: true });
  check('the release before starts', await start(old, OLD_PORT, oldDir), logs.slice(-5).join(''));
  for (const url of PUBLIC) {
    const a = await get(url), b = await get(url, null, { base: OLD });
    check(`nothing saved: ${url} is what it was`, a.status === b.status && same(a.text) === same(b.text), `${a.status}/${b.status} ${diff(same(a.text), same(b.text))}`);
  }
  for (const [url, o] of [['/api/stories', { headers: { Authorization: `Bearer ${PUBLISH}` } }]]) {
    const a = await get(url, null, o), b = await get(url, null, { ...o, base: OLD });
    check(`nothing saved: ${url} is what it was`, a.status === b.status && same(a.text) === same(b.text), diff(a.text, b.text));
  }
  const a = JSON.parse((await agent('/api/agent/sections')).text), b = JSON.parse((await agent('/api/agent/sections', { base: OLD })).text);
  const { styleGuide, ...rest } = a;
  check('the agent’s section list only gains styleGuide', JSON.stringify(rest) === JSON.stringify(b) && styleGuide.on === false && styleGuide.endpoint === '/api/agent/style-guide', JSON.stringify(styleGuide));
  for (const url of ['/admin', '/admin/settings', `/admin/drafts/${plain}`, `/admin/review?draft=${plain}`, '/admin/published', '/admin/account']) {
    for (const who of ['admin', 'editor']) {
      const x = await get(url, who), y = await get(url, who, { base: OLD });
      // The settings page itself gains the new entry; only administrators see it.
      if (url === '/admin/settings' && who === 'admin') continue;
      check(`nothing saved: ${url} (${who}) reads as it did`, x.status === y.status && sameAdmin(x.text) === sameAdmin(y.text) && scripts(x.text) === scripts(y.text), `${x.status}/${y.status} ${diff(sameAdmin(x.text), sameAdmin(y.text))}`);
    }
  }
}

let old = null;
try {
  rules();
  section('rules');
  db = openDatabase(dataDir);
  runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  run('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, 1)', 'git_adopted_at', '1');
  person('admin', 'admin'); person('admin2', 'admin'); person('editor');
  run("INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES ('custom-x', 'Synthetic custom', 0, 1, 1, 1)");
  run("INSERT INTO role_permissions (role_id, permission, scope) VALUES ('custom-x', 'stories.write', 'all'), ('custom-x', 'guide.manage', 'all')");
  person('custom', 'editor', 'custom-x');
  run("INSERT INTO stories (slug, title, dek, section, area, author, date, body, status, source, published_at, updated_at, draft) VALUES ('synthetic-story', 'Synthetic harvest story', 'A summary.', 'news', 'conference', 'Pat Example', '2027-02-21', 'Synthetic body text.', 'live', 'editor', 1, 1, 0)");
  const plain = draft('Youth serve a meal');
  if (!(await start(ROOT, PORT, dataDir))) throw new Error('the server did not start: ' + logs.join(''));
  check('migration 069: the table is there, no row, administrators hold the permission', !!one("SELECT 1 FROM schema_migrations WHERE name = '069_style_guide.sql'") && version() === 0 && !!one("SELECT 1 FROM role_permissions WHERE role_id = 'admin' AND permission = 'guide.manage'"));

  section('nothing saved: the same as the release before');
  old = release(process.env.BASE_REF || 'origin/main');
  if (!old) console.log('SKIP  comparing with the earlier release: it is not in this checkout');
  else { await compare(old, plain); await stop(OLD_PORT); }
  check('off: the reading page and copy are 404 to an editor, the public page 404 and uncached', (await get('/admin/style-guide/read', 'editor')).status === 404 && (await get('/admin/style-guide/copy', 'admin')).status === 404 && (await get('/style-guide/')).status === 404 && (await get('/style-guide/')).headers.get('cache-control') === 'no-store');
  check('off: the administrator’s reading page says so', (await get('/admin/style-guide/read', 'admin')).text.includes('The style guide is off'));
  let r = await agent('/api/agent/style-guide');
  check('off: the agent is told on: false and nothing else', r.status === 200 && r.text === '{"ok":true,"on":false}' && r.headers.get('cache-control').includes('no-store'), r.text);

  section('who, the screen without JavaScript, refusals, conflicts');
  r = await get('/admin/style-guide', 'admin');
  check('the screen has every box, the suggestions filled in', r.status === 200 && G.GUIDE_PARTS.every((p) => r.text.includes(`id="sg-${p.key}"`)) && r.text.includes('Put the most important news first.') && r.text.includes('name="page_user"'));
  check('signed out is sent to sign in', (await get('/admin/style-guide')).status === 302 && (await get('/admin/style-guide/read')).status === 302 && (await get('/admin/style-guide/copy')).status === 302);
  for (const who of ['editor', 'custom']) check(`${who}: settings and saving are refused`, (await get('/admin/style-guide', who)).status === 403 && (await save({ who })).status === 403 && version() === 0);
  check('a wrong Origin is refused', (await save({ origin: 'https://evil.example' })).status === 403 && version() === 0);
  check('another person’s open page is refused', (await save({ pageUser: P.editor.id })).status === 409 && version() === 0);
  r = await save({ words: [['x', '', '']], parts: { voice: 'Typed voice' } });
  check('a refused save says why and keeps what was typed', r.status === 400 && version() === 0 && r.text.includes('Wording line 1') && r.text.includes('Typed voice') && r.text.includes('value="x"'), String(r.status));
  r = await save({ parts: { voice: 'x'.repeat(3001) } });
  check('over the limit is refused, not cut', r.status === 400 && version() === 0 && r.text.includes('x'.repeat(3001)), String(r.status));
  r = await save({ more: true, words: [['kept', 'typed', '']] });
  check('“Add more lines” draws more and saves nothing', r.status === 200 && version() === 0 && (r.text.match(/name="instead"/g) ?? []).length === 9 && r.text.includes('value="kept"'), String((r.text.match(/name="instead"/g) ?? []).length));
  r = await save({ parts: { voice: 'Plain and kind.' }, words: [['young adults', 'youth', 'Our ministry’s name']] });
  check('a save is version 1, audited by field names only', r.loc === '/admin/style-guide?n=saved' && version() === 1 && JSON.parse(one("SELECT detail FROM audit_log WHERE action = 'guide.update'").detail).fields.join() === 'on,voice,words' && !/Plain and kind|young adults/.test(JSON.stringify(q('SELECT * FROM audit_log'))), `${r.status} ${r.loc}`);
  check('a suggestion left as it was is not stored', Object.keys(config().parts).join() === 'voice');
  r = await save({ parts: { voice: 'Plain and kind.' }, words: [['young adults', 'youth', 'Our ministry’s name']] });
  check('saving nothing new changes nothing', r.loc === '/admin/style-guide?n=unchanged' && version() === 1);
  r = await save({ ver: 0, who: 'admin2', parts: { voice: 'Typed over' } });
  check('a stale save is a 409 that saves nothing, keeps the typed text and shows what is saved', r.status === 409 && version() === 1 && config().parts.voice === 'Plain and kind.' && r.text.includes('Typed over') && r.text.includes('Saved now') && r.text.includes('Plain and kind.') && r.text.includes('name="version" value="1"'), String(r.status));
  r = await save({ on: false, ver: version(), words: [['young adults', 'youth', 'Our ministry’s name']] });
  check('turning it off keeps the words', r.status === 303 && config().on === false && config().words.length === 1 && config().parts.voice === 'Plain and kind.');
  run("UPDATE style_guide SET config = json_set(config, '$.later', 'kept', '$.parts.newer', 'kept too')");

  section('hostile words, the reading page, the saved copy');
  const HOSTILE = '<img src=x onerror=alert(1)></textarea><script>alert(2)</script> "quoted" & more';
  await save({ parts: { voice: HOSTILE, logo: '- keep <b>space</b>' }, words: [['<b>bold</b>', 'youth', '</script><script>alert(3)</script>']] });
  check('what a later release stored is kept', config().later === 'kept' && config().parts.newer === 'kept too');
  for (const [url, who] of [['/admin/style-guide', 'admin'], ['/admin/style-guide/read', 'editor'], [`/admin/drafts/${plain}`, 'editor'], [`/admin/review?draft=${plain}`, 'editor']]) {
    r = await get(url, who);
    const bad = /<img src=x|<script>alert|<b>bold|<b>space/.exec(r.text.replace(/="[^"]*"/g, '=""'));
    check(`${url} never makes markup of saved words`, r.status === 200 && !bad, `${r.status} ${bad ? r.text.slice(bad.index - 200, bad.index + 60) : ''}`);
  }
  r = await get('/admin/style-guide/read', 'editor');
  check('everyone signed in reads the whole guide while it is on', ['Colors', 'Lettering', 'Logo use', 'Voice', 'Names and titles', 'Dates and numbers', 'Photos', 'Social media', 'Words we use'].every((h) => r.text.includes(`>${h}</h2>`)) && /12\.\d:1 against/.test(r.text) && r.text.includes('Source Serif 4') && !r.text.includes('Change the style guide'), String(r.status));
  r = await get('/admin/style-guide/copy', 'editor');
  check('the copy is one file: a download with no script and nothing fetched', r.status === 200 && /attachment; filename="style-guide\.html"/.test(r.headers.get('content-disposition')) && !/<script|<link|@import|url\(|(?:src|href)="(?!data:)/.test(r.text) && (r.text.match(/data:image\/svg\+xml;base64,/g) ?? []).length === 2 && r.text.includes('Words we use') && !/<img src=x/.test(r.text), String(r.status));

  section('names in the wording list');
  run("INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES ('custom-w', 'Synthetic writer', 0, 1, 1, 1)");
  run("INSERT INTO role_permissions (role_id, permission, scope) VALUES ('custom-w', 'stories.write', 'all'), ('custom-w', 'stories.edit', 'all')");
  person('writer', 'editor', 'custom-w');
  for (const table of ['authors', 'churches']) for (const [name, shown] of [['Open', 1], ['Hidden', 0]]) add(`INSERT INTO ${table} (slug, name, other_names, visible, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)`, `synthetic-${name.toLowerCase()}`, `${name} ${table}`, JSON.stringify([`${name} ${table} alias`]), shown);
  await save({ words: [['young adults', 'youth', '']] });
  const sent = async (who) => JSON.parse(/<script type="application\/json" id="wording-data">([^<]*)</.exec((await get(`/admin/drafts/${plain}`, who)).text)[1]).names.sort().join('|');
  check('someone who looks after neither list gets main names only', await sent('writer') === 'Open authors|Open churches', await sent('writer'));
  check('an editor gets other names too, never those of a hidden page', await sent('editor') === 'Open authors|Open authors alias|Open churches|Open churches alias', await sent('editor'));

  section('the public link');
  check('guide on, link off: 404', (await get('/style-guide/')).status === 404);
  await save({ publicLink: true, parts: { voice: 'Public voice.' }, words: [['Secretword', 'youth', '']] });
  r = await get('/style-guide/');
  check('link on: the written guide, colors, lettering and logo, not listed by search engines, without the wording list', r.status === 200 && r.text.includes('Public voice.') && r.text.includes('>Colors</h2>') && r.text.includes('Source Sans 3') && r.text.includes('imconnected-wordmark-ink.svg') && /name="robots" content="noindex/.test(r.text) && !r.text.includes('Secretword') && !r.text.includes('Words we use') && !/no-store/.test(r.headers.get('cache-control') ?? ''), `${r.status} ${r.headers.get('cache-control')}`);
  check('nothing on the site links to it', !(await get('/')).text.includes('/style-guide') && !(await get('/api/navigation')).text.includes('/style-guide'));
  await save({ publicLink: true, parts: { voice: 'Changed voice.' } });
  check('a save clears the cached page', (await get('/style-guide/')).text.includes('Changed voice.'));
  await save({ publicLink: false });
  r = await get('/style-guide/');
  check('link off again: 404, uncached, at once', r.status === 404 && r.headers.get('cache-control') === 'no-store');
  await save({ on: false, publicLink: true });
  check('guide off with the link ticked: 404', (await get('/style-guide/')).status === 404);

  section('the agent');
  await save({ parts: { voice: 'Agent voice.' }, words: [['young adults', 'youth', 'Why']] });
  r = await agent('/api/agent/style-guide');
  let a = JSON.parse(r.text);
  check('on: voice, names, dates, photos and wording as plain JSON', r.status === 200 && a.on === true && a.voice === 'Agent voice.' && a.names && a.datesAndNumbers && a.photos && JSON.stringify(a.wording) === JSON.stringify([{ write: 'young adults', insteadOf: 'youth', reason: 'Why' }]) && !('social' in a) && !('logo' in a) && r.headers.get('cache-control').includes('no-store') && !r.headers.get('access-control-allow-origin'), r.text);
  check('it needs the token and only reads', (await get('/api/agent/style-guide')).status === 401 && (await req(null, 'POST', '/api/agent/style-guide', [], { headers: { Authorization: `Bearer ${AGENT}` } })).status === 405);
  check('the section list says it is on', JSON.parse((await agent('/api/agent/sections')).text).styleGuide.on === true);

  if (process.env.SKIP_BROWSER) console.log('SKIP  the browser checks');
  else await editors();

  if (old) {
    section('the release before on the newer database');
    await stop(PORT);
    check('it starts on the database with migration 069', await start(old, OLD_PORT, dataDir), logs.slice(-5).join(''));
    for (const url of ['/', '/api/navigation', '/stories/synthetic-story/']) check(`rolled back: ${url} answers`, (await get(url, null, { base: OLD })).status === 200);
    for (const url of ['/admin', `/admin/drafts/${plain}`, '/admin/editors', '/admin/roles']) check(`rolled back: ${url} answers`, (await get(url, 'admin', { base: OLD })).status === 200);
    check('rolled back: there is no public page', (await get('/style-guide/', null, { base: OLD })).status === 404);
  }
  check('no server logged an error', !/TypeError|ReferenceError|SyntaxError|\[500\]/.test(logs.join('')), logs.join('').slice(-600));
} catch (err) {
  check('the run finished', false, err.stack);
} finally {
  await browser?.close();
  for (const port of [...servers.keys()]) await stop(port);
  db?.close();
  fs.rmSync(scratch, { recursive: true, force: true });
  console.log(`${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
}

// ---------- the editors, in a browser ----------
async function editors() {
  section('the suggestions in the editors');
  const playwright = findPlaywright();
  if (!playwright) return;
  const { chromium } = playwright;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
  await save({ publicLink: true, parts: {}, words: [['young adults', 'youth', 'Our ministry’s name'], ['church family', 'visitors', ''], ['*starred*', 'lunch', '']] });
  const errors = [];
  async function open(url, width) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 500 });
    await context.addCookies([{ name: '__Host-imc_session', value: P.admin.token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(BASE + url, { waitUntil: 'networkidle' });
    return page;
  }
  const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }); } };
  const list = (page) => page.locator('#wording li p').allTextContents();
  const value = (page, sel) => page.locator(sel).inputValue();
  const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  const small = (page) => page.locator('#wording button').evaluateAll((bs) => bs.filter((b) => { const r = b.getBoundingClientRect(); return r.width && (r.height < 44 || r.width < 44); }).length);
  const row = (id) => one('SELECT * FROM drafts WHERE id = ?', id);
  const saved = async (page, id, test) => { for (let i = 0; i < 300; i++) { if (test(row(id))) return true; await sleep(100); } return false; };

  for (const width of [390, 1280]) {
    const id = draft(`Youth serve a meal ${width}`);
    let page = await open(`/admin/drafts/${id}`, width);
    await page.locator('#wording li').first().waitFor();
    let lines = await list(page);
    check(`classic ${width}: the headline, summary and story are read; links are not`, lines.filter((l) => l.startsWith('Headline: “Youth”')).length === 1 && lines.filter((l) => l.startsWith('Summary: “youth”')).length === 1 && lines.filter((l) => l.startsWith('Story: “youth”')).length === 1 && lines.some((l) => l.includes('Our ministry’s name')), JSON.stringify(lines));
    check(`classic ${width}: a word that is Markdown is only shown`, await page.locator('#wording li', { hasText: '“lunch”' }).locator('button').allTextContents().then((t) => t.join() === 'Show,Show' || t.every((x) => x === 'Show')));
    check(`classic ${width}: opening changes and saves nothing`, row(id).title === `Youth serve a meal ${width}` && row(id).body === BODY && await value(page, '#f-body') === BODY);
    check(`classic ${width}: no sideways scroll, 44px buttons`, await overflow(page) <= 0 && await small(page) === 0, `${await overflow(page)}`);
    await shot(page, `classic-${width}`);
    await page.getByRole('button', { name: 'Show: “youth” to “young adults”' }).last().click();
    check(`classic ${width}: Show selects the word`, await page.evaluate(() => { const f = document.activeElement; return f.value.slice(f.selectionStart, f.selectionEnd); }) === 'youth');
    await page.locator('#wording li', { hasText: 'Story: “youth”' }).getByRole('button', { name: /^Replace/ }).click();
    check(`classic ${width}: Replace changes that word only`, await value(page, '#f-body') === BODY.replace('youth group met', 'young adults group met'), await value(page, '#f-body'));
    check(`classic ${width}: and is saved as typing is`, await saved(page, id, (d) => d.body.includes('young adults group met')));
    await page.locator('#f-body').focus();
    await page.keyboard.press('Control+z');
    check(`classic ${width}: the browser’s undo takes it back`, await value(page, '#f-body') === BODY, await value(page, '#f-body'));
    await page.locator('#f-body').fill('Nothing to change here.');
    await page.locator('#f-title').fill('A meal');
    await page.locator('input[name="dek"], textarea[name="dek"]').fill('A summary.');
    await page.locator('#wording').waitFor({ state: 'hidden' });
    check(`classic ${width}: the list follows the draft and goes when it is empty`, true);
    await page.context().close();

    // The new editor.
    const next = draft(`Youth serve a meal ${width}b`, { blocks: [{ id: 'module-a1', type: 'text', text: 'The youth group met.' }, { id: 'module-q1', type: 'quote', text: 'The youth sang.' }], body: 'The youth group met.\n\n> The youth sang.' });
    page = await open(`/admin/drafts/${next}`, width);
    await page.getByRole('button', { name: 'Try the new editor' }).click();
    await page.frameLocator('iframe.cv-frame').locator('[data-module-id="module-a1"]').waitFor();
    // On a small screen the panel is a sheet, put away again whenever the story takes the caret.
    const details = async () => {
      if (width >= 1024) await page.locator('#studio-tab-settings').click();
      else if (await page.locator('#ed-sidebar').getAttribute('data-sheet') !== 'open') await page.locator('[data-sheet-open="settings"]').click();
    };
    await details();
    await page.locator('#wording li').first().waitFor();
    lines = await list(page);
    check(`new editor ${width}: in Details, quotations left alone`, lines.filter((l) => l.startsWith('Story:')).length === 1 && await page.locator('#studio-panel-settings #wording').count() === 1, JSON.stringify(lines));
    check(`new editor ${width}: no sideways scroll, 44px buttons`, await overflow(page) <= 0 && await small(page) === 0, `${await overflow(page)}`);
    await shot(page, `new-editor-${width}`);
    await page.locator('#wording li', { hasText: 'Story: “youth”' }).getByRole('button', { name: /^Replace/ }).click();
    const words = () => page.frameLocator('iframe.cv-frame').locator('[data-module-id="module-a1"]').textContent();
    await sleep(300);
    check(`new editor ${width}: Replace goes through the page`, (await words()).includes('young adults group met'), await words());
    check(`new editor ${width}: and is saved`, await saved(page, next, (d) => d.story_blocks.includes('young adults group met') && d.story_blocks.includes('The youth sang.')));
    await page.locator('#blocks-undo').evaluate((b) => b.click());
    await sleep(300);
    check(`new editor ${width}: one undo takes it back`, (await words()).includes('The youth group met'), await words());
    await details();
    await page.locator('#wording li', { hasText: 'Headline:' }).getByRole('button', { name: /^Replace/ }).click();
    const title = () => page.frameLocator('iframe.cv-frame').locator('h1').textContent();
    await sleep(300);
    check(`new editor ${width}: the headline on the page follows`, (await title()).includes('Young adults serve') && (await value(page, '#f-title')).startsWith('Young adults'), await title());
    await page.locator('#blocks-undo').evaluate((b) => b.click());
    await sleep(300);
    check(`new editor ${width}: and one undo takes it back`, (await value(page, '#f-title')).startsWith('Youth serve'), await value(page, '#f-title'));
    await page.getByRole('button', { name: 'Back to the classic editor' }).evaluate((b) => b.click());
    check(`new editor ${width}: the list goes back under the story`, await page.locator('.ed-canvas > #wording').count() === 1);
    await page.context().close();

    // The new editor: Show takes the person to that very word, and a word that can't be put in is never "Replaced".
    const parts = [{ id: 'module-a1', type: 'text', text: 'Youths met. The youth\\\nyouth sang at [us](https://example.org/a_(youth)_b) and _some_ youth ate.' }, { id: 'module-l1', type: 'text', text: 'First:\n\n- the youth' }, { id: 'module-p1', type: 'text', text: 'The youth slept.' }];
    const third = draft(`${'Youth '}${'x'.repeat(134)}`, { blocks: parts, body: 'The youth.' });
    page = await open(`/admin/drafts/${third}`, width);
    await page.getByRole('button', { name: 'Try the new editor' }).click();
    const frame = page.frameLocator('iframe.cv-frame');
    await frame.locator('[data-module-id="module-a1"]').waitFor();
    const panel = async () => {
      if (width >= 1024) await page.locator('#studio-tab-settings').click();
      else if (await page.locator('#ed-sidebar').getAttribute('data-sheet') !== 'open') await page.locator('[data-sheet-open="settings"]').click();
    };
    const chosen = () => frame.locator('body').evaluate(() => { const s = getSelection(), r = s.getRangeAt(0), el = r.startContainer.parentElement, b = r.getBoundingClientRect(), all = el.closest('[data-title], [data-dek], [data-module-id]'), before = document.createRange(); before.setStart(all, 0); before.setEnd(r.startContainer, r.startOffset); return { text: String(s), in: all.hasAttribute('data-title') ? 'title' : all.hasAttribute('data-dek') ? 'dek' : all.dataset.moduleId, before: String(before), top: b.top }; });
    const show = async (hasText, nth = 0) => { await panel(); await page.locator('#wording li', { hasText }).nth(nth).getByRole('button', { name: /^Show/ }).click(); await sleep(150); return chosen(); };
    await panel();
    await page.locator('#wording li').first().waitFor();
    let c = await show('Summary: “youth”');
    check(`new editor ${width}: Show finds the summary’s word`, c.text === 'youth' && c.in === 'dek', JSON.stringify(c));
    c = await show('Story: “youth”', 2);
    check(`new editor ${width}: Show finds the third of three past a line break, a link and italics, not a longer word`, c.text === 'youth' && c.in === 'module-a1' && c.before.replace(/\s+/g, ' ').trim() === 'Youths met. The youth youth sang at us and some', JSON.stringify(c));
    if (width < 1024) check('new editor 390: and the sheet is out of the way', await page.locator('#ed-sidebar').getAttribute('data-sheet') === 'closed');
    await panel();
    await sleep(900); // The list is read again after a change of editor.
    const buttons = (hasText, nth = 0) => page.locator('#wording li', { hasText }).nth(nth).locator('button').allTextContents().then((t) => t.join());
    check(`new editor ${width}: no Replace where the word would not fit, or in a part changed as text`, await buttons('Headline:') === 'Show' && await buttons('Story: “youth”', 3) === 'Show' && await buttons('Story: “youth”', 4) === 'Replace,Show', `${await buttons('Headline:')} ${await buttons('Story: “youth”', 3)}`);
    await page.context().close();
    const plain = draft(`Youth plain ${width}`, { body: 'The [group](https://example.org/youth) of youth.\n\nThen the youth ate.' });
    page = await open(`/admin/drafts/${plain}`, width);
    await page.getByRole('button', { name: 'Try the new editor' }).click();
    await page.frameLocator('iframe.cv-frame').locator('.prose').waitFor();
    await panel();
    await page.locator('#wording li').first().waitFor();
    await page.locator('#wording li', { hasText: 'Story: “youth”' }).nth(1).getByRole('button', { name: /^Show/ }).click();
    await sleep(150);
    check(`new editor ${width}: and in a Markdown story`, await page.frameLocator('iframe.cv-frame').locator('body').evaluate(() => { const r = getSelection().getRangeAt(0); return `${getSelection()}|${r.startContainer.parentElement.closest('p').textContent}`; }) === 'youth|Then the youth ate.');
    await page.context().close();

    // Review.
    const read = draft(`Youth serve a meal ${width}c`, { review: 'submitted' });
    page = await open(`/admin/review?draft=${read}`, width);
    await page.locator('#wording li').first().waitFor();
    check(`review ${width}: no sideways scroll, 44px buttons`, await overflow(page) <= 0 && await small(page) === 0, `${await overflow(page)}`);
    await shot(page, `review-${width}`);
    await page.locator('#wording li', { hasText: 'Story: “youth”' }).getByRole('button', { name: /^Replace/ }).click();
    check(`review ${width}: Replace changes the words box, unsaved until Save`, (await value(page, 'textarea[name="body"]')).includes('young adults group met') && row(read).body === BODY);
    await page.getByRole('button', { name: 'Save words' }).click();
    check(`review ${width}: and Save keeps it`, await saved(page, read, (d) => d.body.includes('young adults group met')));
    await page.context().close();

    const built = draft(`A meal ${width}d`, { dek: 'A summary.', blocks: [{ id: 'module-a1', type: 'text', text: 'The youth group met.' }], body: 'The youth group met.', review: 'submitted' });
    page = await open(`/admin/review?draft=${built}`, width);
    await page.locator('#wording li').first().waitFor();
    const story = page.locator('#wording li', { hasText: 'Story: “youth”' });
    check(`review ${width}: a story built from parts is only shown`, await story.locator('button').allTextContents().then((t) => t.join() === 'Show'));
    await story.getByRole('button').click();
    check(`review ${width}: Show selects it in the drawn story`, await page.evaluate(() => String(getSelection())) === 'youth');
    await page.context().close();

    for (const [url, name] of [['/admin/style-guide', 'settings'], ['/admin/style-guide/read', 'reading'], ['/style-guide/', 'public']]) {
      page = await open(url, width);
      check(`${name} ${width}: no sideways scroll`, await overflow(page) <= 0, `${await overflow(page)}`);
      await shot(page, `${name}-${width}`);
      await page.context().close();
    }
  }
  check('no script errors in the browser', !errors.length, errors.join(' | '));
}
