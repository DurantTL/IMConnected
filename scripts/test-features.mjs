#!/usr/bin/env node
// Features on or off (issue #296), against the BUILT server: (1) with nothing saved every page, feed and API answer is what
// the release before sends, (2) who may change them, conflicts, (3) each feature off alone hides its own places and no
// other, all off, and on again is identical, (4) nothing is deleted or changed, saves and publishing while off,
// (5) pages without JavaScript and at 360px, (6) a damaged row, (7) the release before on the newer database.
// Throwaway DATA_DIR, synthetic data only, no network, no email.
//   npm run build
//   node scripts/test-features.mjs        # from the repo root; PORT (default 27310, also PORT+1)
// BASE_REF (default origin/main) is the release compared with; BASE_ROOT uses an already built checkout.
// Browser parts need playwright (PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1); SHOTS=<folder> saves screenshots.
import { withoutSearchDetails } from './without-search-details.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { FEATURE_KEYS } from '../src/lib/features-rules.ts';
import { withoutEntranceScript } from './without-entrance-script.mjs';
import { findPlaywright } from './test-browser.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 27310), OLD_PORT = PORT + 1;
const BASE = `http://localhost:${PORT}`, OLD = `http://localhost:${OLD_PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-features-'));
const dataDir = path.join(scratch, 'data'), oldDir = path.join(scratch, 'data-old');
const SHOTS = process.env.SHOTS || '';
const AGENT = 'synthetic-agent-' + 'a'.repeat(32), PUBLISH = 'synthetic-publish-' + 'p'.repeat(32);
let passes = 0, fails = 0, db, browser;
const logs = [], servers = new Map();
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } return ok; };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const diff = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return `${JSON.stringify(a.slice(Math.max(0, i - 120), i + 120))} | ${JSON.stringify(b.slice(Math.max(0, i - 120), i + 120))}`; };

async function start(root, port, dir, extra = {}) {
  await stop(port);
  const s = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dir, SITE_URL: BASE, AUTH_SECRET: 'synthetic-features-' + 's'.repeat(40), RESEND_API_KEY: '', EMAIL_API_URL: '', PUBLISH_TOKEN: PUBLISH, AGENT_API_TOKEN: AGENT, TURNSTILE_SECRET_KEY: '', DISCORD_WEBHOOK_URL: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', SCHEDULE_CHECK_MS: '3600000', SUBMIT_RATE_LIMIT: '100', NODE_OPTIONS: '--require ' + path.join(ROOT, 'scripts/test-dns-preload.cjs'), NO_PROXY: 'localhost,127.0.0.1', ...extra },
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

// ---------- synthetic data ----------
const P = {};
function person(key, role = 'editor', roleId = null) {
  const now = Date.now(), token = randomBytes(32).toString('base64url');
  const id = Number(run("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, 'full', 'active', ?, ?, ?)", `${key}@e2e-mail.com`, `Synthetic ${key}`, role, now, now, now).lastInsertRowid);
  if (roleId) run('UPDATE users SET role_id = ? WHERE id = ?', roleId, id);
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', createHash('sha256').update(token).digest('hex'), id, now, now, now + 10 * 86_400_000, now);
  P[key] = { id, token };
}
async function req(who, method, url, fields, { base = BASE, origin, headers = {}, json } = {}) {
  const h = { ...headers, ...(who ? { Cookie: `__Host-imc_session=${P[who].token}` } : {}) };
  if (method !== 'GET') h.Origin = origin ?? BASE;
  let body;
  if (json) { body = JSON.stringify(json); h['Content-Type'] = 'application/json'; delete h.Origin; }
  else if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(base + url, { method, headers: h, body, redirect: 'manual' });
  const text = await res.text();
  let data = null; try { data = JSON.parse(text); } catch { /* a page */ }
  return { status: res.status, text, data, loc: res.headers.get('location') ?? '', headers: res.headers };
}
const get = (url, who, o) => req(who, 'GET', url, undefined, o);
const post = (url, fields, who = 'admin', o) => req(who, 'POST', url, fields, o);
const agent = (method, url, json) => req(null, method, url, undefined, { headers: { Authorization: `Bearer ${AGENT}` }, json });

const EVENT = '2027-02-22-synthetic-supper', NOTICE = 'synthetic-notice', STORY = 'synthetic-story';
const IMG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082', 'hex');
const SHA = createHash('sha256').update(IMG).digest('hex');
const PHOTOS = {};
const DRAFTS = {};
const future = '2099-03-09';

function seed() {
  const now = Date.parse('2026-12-01T12:00:00Z'), today = new Date().toISOString().slice(0, 10);
  person('admin', 'admin'); person('admin2', 'admin'); person('editor');
  person('modern', 'admin'); // the newer dashboard: Settings, its search, Help and Home
  run('UPDATE users SET new_dashboard = 1 WHERE id = ?', P.modern.id);
  run("INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES ('custom-x', 'Synthetic custom', 0, 1, 1, 1)");
  run("INSERT INTO role_permissions (role_id, permission, scope) VALUES ('custom-x', 'features.manage', 'all')");
  person('custom', 'editor', 'custom-x');
  run("INSERT INTO newsletter_issues (number, date, title, created_at, updated_at) VALUES (1, '2026-11-20', '', ?, ?)", now, now);
  run("INSERT INTO churches (id, slug, name, type, visible, created_at, updated_at) VALUES (1, 'synthetic-hill', 'Synthetic Hill', 'church', 1, ?, ?)", now, now);
  run("INSERT INTO profile_slugs (kind, slug, profile_id) VALUES ('church', 'synthetic-hill', 1)");
  run("INSERT INTO topics (id, slug, name, name_key, created_at, updated_at) VALUES (1, 'synthetic-topic', 'Synthetic topic', 'synthetic topic', ?, ?)", now, now);
  run("INSERT INTO series (id, slug, name, name_key, created_at, updated_at) VALUES (1, 'synthetic-series', 'Synthetic series', 'synthetic series', ?, ?)", now, now);
  run("INSERT INTO site_navigation (id, version, items, updated_at, newsletter_signup) VALUES (1, 1, ?, ?, 'https://signup.example.org/join')", JSON.stringify([
    { id: 'news', label: 'News', href: '/news/', visible: true }, { id: 'announcements', label: 'Announcements', href: '/announcements/', visible: true },
    { id: 'issues', label: 'Issues', href: '/issues/', visible: true }, { id: 'link-1', label: 'Directory', href: '/churches/', visible: true },
    { id: 'link-2', label: 'Send it in', href: '/submit/', visible: true }, { id: 'link-3', label: 'A topic', href: '/topics/synthetic-topic/', visible: true },
  ]), now);
  fs.mkdirSync(path.join(dataDir, 'media/stories'), { recursive: true });
  const story = (slug, title, date, announcement) => {
    fs.mkdirSync(path.join(dataDir, 'media/stories', slug), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'media/stories', slug, `${SHA}.png`), IMG);
    const image = `/media/stories/${slug}/${SHA}.png`;
    const id = Number(run("INSERT INTO stories (slug, title, dek, section, area, author, church, church_id, date, body, status, source, published_at, updated_at, draft, newsletter_issue, announcement, topics, series_id, series_part, image, image_alt, key_points) VALUES (?, ?, 'A synthetic summary.', 'news', 'churches', 'Pat Example', 'Synthetic Hill', 1, ?, 'Synthetic body about the lantern supper.', 'live', 'editor', ?, ?, 0, 1, ?, '[1]', 1, 1, ?, 'A made-up picture', '[\"A synthetic point\"]')", slug, title, date, now, now, announcement, image).lastInsertRowid);
    run("INSERT INTO story_photos (story_id, position, kind, path, sha256, alt, bytes) VALUES (?, 0, 'lead', ?, ?, 'A made-up picture', ?)", id, `stories/${slug}/${SHA}.png`, SHA, IMG.length);
    PHOTOS[slug] = image;
  };
  story(STORY, 'Synthetic harvest story', today, null);
  story(EVENT, 'Synthetic supper', today, JSON.stringify({ kind: 'event', eventDate: future, location: 'Hall', links: [] }));
  story(NOTICE, 'Synthetic notice', today, JSON.stringify({ kind: 'announcement', links: [] }));
  const draft = (key, title, announcement) => {
    DRAFTS[key] = Number(run("INSERT INTO drafts (status, source, title, dek, section, area, author, church, church_id, date, body, created_at, updated_at, announcement, topics, series_id, series_part, newsletter_issue, key_points) VALUES ('new', 'editor', ?, '', 'news', 'churches', 'Pat Example', 'Synthetic Hill', 1, ?, ?, ?, ?, ?, '[1]', 1, 1, 1, '[\"A synthetic point\"]')", title, today, 'Synthetic draft body text for the features test. '.repeat(5), now, now, announcement).lastInsertRowid);
  };
  draft('story', 'Synthetic draft story', null);
  draft('event', 'Synthetic draft supper', JSON.stringify({ kind: 'event', eventDate: future, location: 'Hall', links: [] }));
  draft('notice', 'Synthetic draft notice', JSON.stringify({ kind: 'announcement', links: [] }));
}

// ---------- turning features on and off, through the screen ----------
const version = () => one('SELECT version FROM feature_settings WHERE id = 1')?.version ?? 0;
async function save(off, { who = 'admin', ver = version(), pageUser, origin } = {}) {
  const fields = [['version', String(ver)], ['page_user', String(pageUser ?? P[who].id)], ...FEATURE_KEYS.filter((k) => !off.includes(k)).map((k) => ['on', k])];
  return post('/admin/features', fields, who, { origin });
}
async function turnOff(off) {
  const r = await save(off);
  check(`saved with off: ${off.join(',') || 'nothing'}`, r.status === 303 && /n=(saved|unchanged)$/.test(r.loc), `${r.status} ${r.loc} ${r.text.slice(0, 200)}`);
}

// ---------- where each feature shows ----------
const mainMenu = (html, href) => new RegExp(`<a[^>]*href="${href.replace(/[?]/g, '\\?')}"[^>]*>`).test(html);
async function probe() {
  const at = {};
  const pages = {};
  const page = async (url, who) => (pages[`${who ?? ''} ${url}`] ??= await get(url, who));
  const home = await page('/'), story = await page(`/stories/${STORY}/`), submit = await page('/submit/'), nav = (await get('/api/navigation')).data;
  const feed = (await get('/stories.json')).text, rss = (await get('/rss.xml')).text, search = (await get('/api/search?q=synthetic')).text;
  const sections = (await agent('GET', '/api/agent/sections')).data, studio = (await req(null, 'GET', '/api/stories?status=all', undefined, { headers: { Authorization: `Bearer ${PUBLISH}` } })).text;
  const editor = await page(`/admin/drafts/${DRAFTS.story}`, 'admin'), dash = await page('/admin', 'admin'), help = await page('/admin/help', 'modern'), content = await page('/admin/content', 'admin');
  const photo = async (slug) => (await get(PHOTOS[slug])).status === 200;
  for (const [key, slug, title] of [['announcements', NOTICE, 'Synthetic notice'], ['events', EVENT, 'Synthetic supper']]) {
    const kind = key === 'events' ? 'event' : 'announcement';
    at[`${key}: its page`] = (await get(`/stories/${slug}/`)).status === 200;
    at[`${key}: its photo`] = await photo(slug);
    at[`${key}: the feed`] = feed.includes(title);
    at[`${key}: RSS`] = rss.includes(title);
    at[`${key}: search`] = search.includes(slug);
    at[`${key}: the board`] = (await page('/announcements/')).text.includes(`data-board-kind="${kind}"`);
    at[`${key}: its list in the dashboard`] = (await page(`/admin/${key}`, 'admin')).status === 200;
    at[`${key}: its menu item`] = mainMenu(dash.text, `/admin/${key}`);
    at[`${key}: the editor’s type`] = editor.text.includes(`name="announcementKind" value="${kind}"`);
    at[`${key}: the public form’s choice`] = submit.text.includes(`name="kind" value="${kind}"`);
    at[`${key}: the agent’s guide`] = !!sections.announcement?.kinds.includes(kind);
  }
  at['events: the home page spotlight'] = home.text.includes('data-event-spotlight>');
  at['form: the Submit page'] = submit.status === 200;
  at['form: the thanks page'] = (await page('/submit/thanks/')).status === 200;
  at['form: the header button'] = home.text.includes('header-submit');
  at['form: the story page’s ask'] = /<a[^>]*href="\/submit\/"[^>]*>Submit a Story/.test(story.text.replace(/<header class="site-header[\s\S]*?<\/header>/, ''));
  at['form: the menu link'] = nav.items.some((i) => i.href === '/submit/');
  at['form: /api/navigation’s button'] = !!nav.chrome.header.submit;
  at['form: the home page call'] = home.text.includes('class="cta"');
  at['listen: the story’s button'] = story.text.includes('data-listen-start');
  at['churches: the directory'] = (await page('/churches/')).status === 200;
  at['churches: a church page'] = (await page('/churches/synthetic-hill/')).status === 200;
  at['churches: /api/churches'] = (await page('/api/churches')).status === 200;
  at['churches: the story’s link'] = story.text.includes('href="/churches/synthetic-hill/"');
  at['churches: the menu link'] = nav.items.some((i) => i.href === '/churches/');
  at['churches: the screen'] = (await page('/admin/churches', 'admin')).status === 200;
  at['churches: the dashboard menu'] = mainMenu(dash.text, '/admin/churches');
  at['churches: the editor’s choice'] = editor.text.includes('name="churchPage"');
  at['topics: topic page'] = (await page('/topics/synthetic-topic/')).status === 200;
  at['topics: series page'] = (await page('/series/synthetic-series/')).status === 200;
  at['topics: the story’s links'] = story.text.includes('href="/topics/synthetic-topic/"') && story.text.includes('href="/series/synthetic-series/"');
  at['topics: the menu link'] = nav.items.some((i) => i.href === '/topics/synthetic-topic/');
  at['topics: the screen'] = (await page('/admin/topics', 'admin')).status === 200;
  at['topics: the dashboard menu'] = mainMenu(dash.text, '/admin/topics');
  at['topics: the editor’s choices'] = editor.text.includes('name="topicsWas"');
  at['calendar: the screen'] = (await page('/admin/calendar', 'admin')).status === 200;
  at['calendar: the menu item'] = mainMenu(dash.text, '/admin/calendar');
  at['newsletter: /issues/'] = (await page('/issues/')).status === 200;
  at['newsletter: an issue'] = (await page('/issues/1/')).status === 200;
  at['newsletter: the story’s line'] = story.text.includes('Originally published in');
  at['newsletter: the signup link'] = story.text.includes('signup.example.org') && !!nav.newsletterSignup;
  at['newsletter: the home page'] = home.text.includes('href="/issues/1/"');
  at['newsletter: the menu link'] = nav.items.some((i) => i.href === '/issues/');
  at['newsletter: the screen'] = (await page('/admin/issues', 'admin')).status === 200;
  at['newsletter: the dashboard menu'] = mainMenu(dash.text, '/admin/issues');
  at['newsletter: the editor’s field'] = editor.text.includes('name="newsletterIssuePresent"');
  at['newsletter: the agent’s guide'] = !!sections.newsletterIssue;
  // The story itself is there whatever is off.
  at['always: the story'] = story.status === 200 && feed.includes('Synthetic harvest story') && search.includes(STORY) && studio.includes('Synthetic harvest story');
  at['always: Content lists the event, the notice and the story'] = ['Synthetic supper', 'Synthetic notice', 'Synthetic harvest story'].every((t) => content.text.includes(t));
  at['always: the home page and Help'] = home.status === 200 && help.status === 200;
  return at;
}

/** Everything a visitor or a program can read, for "identical again". */
const PAGES = ['/', '/news/', '/news/churches/', `/stories/${STORY}/`, `/stories/${EVENT}/`, `/stories/${NOTICE}/`, '/announcements/', '/issues/', '/issues/1/', '/churches/', '/churches/synthetic-hill/', '/topics/synthetic-topic/', '/series/synthetic-series/', '/stories.json', '/rss.xml', '/api/navigation', '/api/churches', '/submit/', '/submit/thanks/', '/search/', '/confirm/', '/no-such-page/', '/api/search?q=synthetic'];
const same = (s) => withoutEntranceScript(withoutSearchDetails(s)).replace(/("generated":\s*)"[^"]*"/g, '$1""').replace(/(\/_astro\/[^"' )]*?)\.[A-Za-z0-9_-]{8}\.(js|css)/g, '$1.$2').replaceAll(`localhost:${OLD_PORT}`, `localhost:${PORT}`);
async function snapshot(base = BASE) {
  const out = {};
  for (const url of PAGES) { const r = await get(url, null, { base }); out[url] = `${r.status} ${same(r.text)}`; }
  out['agent sections'] = (await req(null, 'GET', '/api/agent/sections', undefined, { base, headers: { Authorization: `Bearer ${AGENT}` } })).text.replace(/"styleGuide":\{[^{}]*\},?/, '').replace(/,\}/g, '}');
  out['studio list'] = same((await req(null, 'GET', '/api/stories?status=all', undefined, { base, headers: { Authorization: `Bearer ${PUBLISH}` } })).text);
  return out;
}
const identical = (name, a, b) => { for (const key of Object.keys(a)) check(`${name}: ${key}`, a[key] === b[key], diff(a[key], b[key])); };
/** The dashboard without its new menu links (Features, Reader search from issue #262, Publishing rules from issue #304, Media storage from issue #258, Style guide from issue #260) and card, its no-JavaScript video form, stylesheets and script names. */
const sameAdmin = (s) => same(s).replaceAll('Feature, Photo essay and Scroll scenes', 'Feature and Photo essay').replace(/<label class="ed-design"><input[^>]*value="scrollScenes"(?:(?!<\/label>)[\s\S])*<\/label>/g, '').replace(/<li>\s*<a href="\/admin\/(?:features|storage|style-guide|publishing-rules|redirects|search|google|site-check)"(?:(?!<\/li>)[\s\S])*<\/li>/g, '')
  .replace(/<form class="ed-card ed-audio-plain" method="post" action="\/api\/admin\/drafts\/\d+\/video"(?:(?!<\/form>)[\s\S])*<\/form>/g, '')
  .replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, '').replace(/<link rel="stylesheet"[^>]*>/g, '').replace(/<script\b[^>]*src="[^"]*"[^>]*><\/script>/g, '').replace(/<script type="module">[\s\S]*?<\/script>/g, '').replace(/data-astro-cid-\w+(="true")?/g, '').replace(/\s+/g, ' ').replace(/> </g, '><');
const DASHBOARD = ['/admin', '/admin/content', '/admin/events', '/admin/announcements', '/admin/published', '/admin/review', '/admin/calendar', '/admin/my-work', '/admin/churches', '/admin/topics', '/admin/issues'];

/** Every row that is not the setting itself, its audit entries or sign-in bookkeeping. */
const stored = () => JSON.stringify(['stories', 'story_photos', 'drafts', 'draft_photos', 'site_navigation', 'homepage_layout', 'site_chrome', 'topics', 'series', 'churches', 'newsletter_issues'].map((t) => [t, q(`SELECT * FROM ${t}`)]));

try {
  db = openDatabase(dataDir);
  runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  run('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, 1)', 'git_adopted_at', '1');
  seed();
  if (!(await start(ROOT, PORT, dataDir))) throw new Error('the server did not start: ' + logs.join(''));
  check('migration 068: the table is there, empty, and only the administrator is seeded', !!one("SELECT 1 FROM schema_migrations WHERE name = '068_features.sql'") && version() === 0 && one("SELECT group_concat(role_id) r FROM role_permissions WHERE permission = 'features.manage' AND role_id <> 'custom-x'").r === 'admin');
  for (let i = 0; i < 40 && !(await get('/api/search?q=synthetic')).data?.ok; i++) await sleep(250);

  section('nothing saved: the same as the release before');
  const old = release(process.env.BASE_REF || 'origin/main');
  if (!old) console.log('SKIP  comparing with the earlier release: it is not in this checkout');
  else {
    run('PRAGMA wal_checkpoint(TRUNCATE)');
    fs.cpSync(dataDir, oldDir, { recursive: true });
    if (check('the earlier release starts', await start(old, OLD_PORT, oldDir), logs.slice(-5).join(''))) {
      for (let i = 0; i < 40 && !(await get('/api/search?q=synthetic', null, { base: OLD })).data?.ok; i++) await sleep(250);
      identical('nothing saved', await snapshot(OLD), await snapshot());
      for (const url of [...DASHBOARD, `/admin/drafts/${DRAFTS.story}`, `/admin/drafts/${DRAFTS.event}`]) {
        const a = await get(url, 'admin'), b = await get(url, 'admin', { base: OLD });
        const clean = (s) => sameAdmin(s).replace(/(name="(?:upload_id|csrf|nonce)" value=")[^"]*/g, '$1');
        check(`nothing saved: ${url} reads as it did`, a.status === b.status && clean(a.text) === clean(b.text), `${a.status}/${b.status} ${diff(clean(a.text), clean(b.text))}`);
      }
      for (const url of ['/admin', '/admin/content']) {
        const a = await get(url, 'modern'), b = await get(url, 'modern', { base: OLD });
        const clean = (s) => sameAdmin(s).replace(/<a[^>]*href="\/admin\/search"(?:(?!<\/a>)[\s\S])*<\/a>/g, "").replace(/<a[^>]*href="\/admin\/features"(?:(?!<\/a>)[\s\S])*<\/a>/g, '');
        check(`nothing saved (newer dashboard): ${url} reads as it did`, a.status === 200 && clean(a.text) === clean(b.text), `${a.status}/${b.status} ${diff(clean(a.text), clean(b.text))}`);
      }
      await stop(OLD_PORT);
    }
  }

  section('who, refused, conflicts');
  let r = await get('/admin/features', 'admin');
  // The content types (issues #259 and #310) and the podcast feed start off, so with nothing saved they are the ones not ticked.
  const TYPES = ['videos', 'podcasts', 'galleries', 'livestreams', 'documents', 'podcastfeed', 'groups', 'magazine', 'languages', 'familynotices', 'designs', 'newsletters', 'social', 'visitors']; // conferences (#267), the magazine (#269), languages (#271), family notices (#270), Studio (#273), social posts (#277)
  check('the screen lists every feature, ticked unless it starts off, with a page user', r.status === 200 && FEATURE_KEYS.every((k) => new RegExp(`value="${k}" checked`).test(r.text) === !TYPES.includes(k)) && r.text.includes('name="page_user"'));
  r = await get('/admin/settings', 'modern');
  check('Settings lists Features, its search and quick search find it, and Help explains it', r.text.includes('/admin/features') && (await get('/admin/settings?q=turn+off+events', 'modern')).text.includes('/admin/features') && (await get('/admin/find?q=features', 'modern')).text.includes('/admin/features') && (await get('/admin/help', 'modern')).text.includes('/admin/features'));
  check('the menu has it for administrators only', (await get('/admin', 'admin')).text.includes('href="/admin/features"') && !(await get('/admin', 'editor')).text.includes('/admin/features'));
  check('an anonymous visitor is sent to sign in', (await get('/admin/features')).status === 302);
  for (const who of ['editor', 'custom']) check(`${who}: the screen and saving are refused`, (await get('/admin/features', who)).status === 403 && (await save(['listen'], { who })).status === 403 && version() === 0);
  check('a wrong Origin is refused', (await save(['listen'], { origin: 'https://evil.example' })).status === 403 && version() === 0);
  check('another person’s open page is refused', (await save(['listen'], { pageUser: P.editor.id })).status === 409 && version() === 0);
  check('saving nothing new writes no row', (await save(TYPES)).loc === '/admin/features?n=unchanged' && version() === 0);
  await turnOff(['listen', ...TYPES]);
  r = await save(['calendar'], { who: 'admin2', ver: 0 });
  check('a stale save is a 409 that saves nothing and keeps the ticks', r.status === 409 && version() === 1 && !/value="calendar" checked/.test(r.text) && /value="listen" checked/.test(r.text) && /Saved now: <strong[^>]*>off</.test(r.text) && r.text.includes('name="version" value="1"'), String(r.status));
  const entry = one("SELECT detail, target FROM audit_log WHERE action = 'features.update'");
  check('audited by feature keys only', entry.target === 'site:features' && entry.detail === JSON.stringify({ version: 1, turnedOff: ['listen'], turnedOn: [] }), entry.detail);
  await turnOff([]);

  section('each feature off alone');
  const on = await probe(); // opens the draft once, which marks it Opened: so before the snapshot
  const before = await snapshot(), rows = stored();
  for (const [name, value] of Object.entries(on)) check(`all on: ${name}`, value);
  for (const key of FEATURE_KEYS) {
    await turnOff([key]);
    const now = await probe();
    for (const [name, value] of Object.entries(now)) {
      // The board's page is gone only when both of its types are; each type's card goes with its type.
      // Without the public form there is no choice on it either.
      const gone = name.startsWith(`${key}:`) || (key === 'form' && name.endsWith('the public form’s choice'));
      check(`${key} off: ${name} ${gone ? 'is gone' : 'stays'}`, value === !gone);
    }
  }

  section('all off');
  await turnOff([...FEATURE_KEYS]);
  const none = await probe();
  for (const [name, value] of Object.entries(none)) check(`all off: ${name}`, value === name.startsWith('always:'));
  for (const url of ['/submit/', '/submit/thanks/', '/churches/', '/api/churches', '/topics/synthetic-topic/', '/issues/', '/announcements/', `/stories/${EVENT}/`]) {
    r = await get(url);
    check(`all off: ${url} is an uncached 404`, r.status === 404 && /no-store/.test(r.headers.get('cache-control') ?? ''), `${r.status} ${r.headers.get('cache-control')}`);
  }
  for (const url of ['/', '/search/', '/confirm/', '/no-such-page/', `/stories/${STORY}/`, '/news/']) {
    const text = (await get(url)).text;
    check(`all off: ${url} links to nothing that is off`, !/href="\/(submit|churches|topics|series|issues)(\/|")/.test(text), /href="\/(submit|churches|topics|series|issues)[^"]*"/.exec(text)?.[0]);
  }
  check('all off: the header button and footer links are gone from /api/navigation', (await get('/api/navigation')).data.chrome.header.submit === null);
  for (const url of ['/admin/events', '/admin/announcements', '/admin/calendar', '/admin/churches', '/admin/topics', '/admin/issues']) check(`all off: ${url} is 404`, (await get(url, 'admin')).status === 404);
  for (const [url, who = 'admin'] of [['/admin'], ['/admin/content'], ['/admin/published'], ['/admin/review'], ['/admin/my-work'], ['/admin', 'modern'], ['/admin/settings', 'modern'], ['/admin/help', 'modern'], ['/admin/find?q=calendar', 'modern'], ['/admin/settings?q=newsletter', 'modern']]) {
    const res = await get(url, who), text = res.text;
    check(`all off (${who}): ${url} opens and links to no screen that is off`, res.status === 200 && !/href="\/admin\/(events|announcements|calendar|churches|topics|issues)["?/#]/.test(text), /href="\/admin\/(events|announcements|calendar|churches|topics|issues)[^"]*"/.exec(text)?.[0]);
  }
  r = await get('/admin/content', 'admin');
  check('all off: Content still lists the event, labelled', r.text.includes('Synthetic supper') && r.text.includes('turned off'));
  r = await get('/admin/published', 'admin');
  check('all off: Published labels the hidden items and offers no link to them', r.text.includes('turned off') && !r.text.includes(`href="/stories/${EVENT}/"`));

  section('nothing is changed; editing and publishing are refused with a reason');
  check('turning everything off changed no stored row', stored() === rows);
  for (const [key, id] of [['event', DRAFTS.event], ['notice', DRAFTS.notice]]) {
    r = await get(`/admin/drafts/${id}`, 'admin');
    check(`${key} draft: opens, says why it can’t change`, r.status === 200 && r.text.includes('turned off'), String(r.status));
    const v = one('SELECT updated_at FROM drafts WHERE id = ?', id).updated_at;
    for (const action of ['save', 'publish', 'submit', 'approve', 'schedule']) {
      r = await post(`/api/admin/drafts/${id}/${action}`, { version: String(v), title: 'Changed', body: 'Changed', publishAt: '2099-01-01T09:00', page_user: String(P.admin.id) }, 'admin', { headers: { Accept: 'application/json' } });
      // Save answers the editor's script; the buttons are plain form posts, sent back to the draft with the reason.
      const refused = action === 'save' ? r.status === 403 && /turned off/.test(r.text) : r.status === 303 && /e=feature_off/.test(r.loc);
      check(`${key} draft: ${action} is refused`, refused, `${r.status} ${r.loc} ${r.text.slice(0, 160)}`);
    }
  }
  r = await post(`/api/admin/stories/edit`, { slug: EVENT, page_user: String(P.admin.id) });
  check('editing a live event that is off is refused', /e=feature_off/.test(r.loc) || r.status === 403, `${r.status} ${r.loc}`);
  check('none of it changed a row', stored() === rows);
  r = await req(null, 'GET', `/images/stories/${EVENT}/old.png`);
  check('the old photo address of a hidden item answers like one that never existed', r.status === 404, `${r.status} ${r.loc}`);
  r = await req(null, 'POST', '/submit/', {});
  check('posting to the hidden form page is not the page either', r.status === 404, String(r.status));
  const studio = (slugTitle) => ({ newsletter: { name: 'Synthetic Issue', issueDate: '2027-02-22' }, stories: [{ ref: 'a', title: slugTitle, section: 'news', area: 'churches', author: 'Studio Author', body: 'A made-up body.', photos: [] }] });
  r = await req(null, 'POST', '/api/publish', undefined, { headers: { Authorization: `Bearer ${PUBLISH}` }, json: studio('Synthetic supper') });
  check('Studio cannot publish over a hidden event: the whole request is refused', r.status >= 400 && r.status < 500 && /turned off/.test(r.text) && stored() === rows, `${r.status} ${r.text.slice(0, 200)}`);

  section('the agent and the public form while off');
  const draftCount = () => one('SELECT COUNT(*) n FROM drafts').n;
  const n0 = draftCount();
  const sent = (extra) => ({ title: 'Synthetic agent item', body: 'A made-up body that is long enough for the agent to send to the review queue.', section: 'news', area: 'churches', author: 'Agent', sourceUrl: 'https://example.test/a/1', ...extra });
  for (const [why, extra] of [['an event', { announcement: { kind: 'event', eventDate: future } }], ['an announcement', { announcement: { kind: 'announcement' } }], ['a newsletter issue', { newsletterIssue: { number: 1, date: '2026-11-20' } }]]) {
    r = await agent('POST', '/api/agent/stories', sent(extra));
    check(`agent: ${why} is refused with a stable reason`, r.status === 403 && r.data?.reason === 'feature_off', `${r.status} ${r.text.slice(0, 200)}`);
  }
  r = await agent('POST', '/api/agent/stories/reopen', { slug: EVENT, requestId: 'features-reopen-1', changes: { title: 'Changed' } });
  check('agent: a hidden live event cannot be reopened', r.status === 403 && r.data?.reason === 'feature_off', `${r.status} ${r.text.slice(0, 200)}`);
  check('agent: nothing was stored', draftCount() === n0);
  r = await agent('POST', '/api/agent/stories', sent({}));
  check('agent: an ordinary story is still taken', r.status === 201, `${r.status} ${r.text.slice(0, 200)}`);
  const submitAs = async (kind) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries({ kind, name: 'Riley Sample', email: 'riley@e2e-mail.com', church: 'Synthetic Hill', section: 'news', area: 'churches', title: `Synthetic form ${kind}`, body: 'Synthetic story text for the features test. '.repeat(6), eventDate: future, consent: 'yes', website: '', t: Date.now() - 20_000 })) fd.append(k, String(v));
    const res = await fetch(`${BASE}/api/submit`, { method: 'POST', headers: { Origin: BASE, Accept: 'application/json' }, body: fd });
    return { status: res.status, text: await res.text() };
  };
  const n1 = draftCount();
  r = await submitAs('story');
  check('form off: the endpoint answers 404 with a readable message', r.status === 404 && /not taking submissions/.test(r.text) && draftCount() === n1, `${r.status} ${r.text}`);
  await turnOff(['events', 'announcements']);
  for (const kind of ['event', 'announcement']) { r = await submitAs(kind); check(`${kind} off: the form refuses it in words`, r.status === 403 && /was not sent/.test(r.text) && draftCount() === n1, `${r.status} ${r.text}`); }
  r = await submitAs('story');
  check('a story is still taken', r.status === 200 && draftCount() === n1 + 1, `${r.status} ${r.text}`);
  r = await get('/submit/');
  check('the form asks for a story only', r.status === 200 && !r.text.includes('value="event"') && !r.text.includes('value="announcement"') && /<fieldset[^>]* hidden[^>]*>\s*<legend[^>]*>What are you sending/.test(r.text) && /id="event-fields" hidden/.test(r.text));

  section('a scheduled publish stops');
  run('UPDATE drafts SET publish_at = ?, publish_at_by = ? WHERE id = ?', Date.now() - 1000, P.admin.id, DRAFTS.event);
  await start(ROOT, PORT, dataDir, { SCHEDULE_CHECK_MS: '300', SCHEDULE_START_DELAY_MS: '100' });
  await get('/');
  for (let i = 0; i < 50 && !one('SELECT publish_error FROM drafts WHERE id = ?', DRAFTS.event).publish_error; i++) await sleep(200);
  const held = one('SELECT status, publish_error, publish_fail_count, publish_at FROM drafts WHERE id = ?', DRAFTS.event);
  check('not published: the reason is stored and it is not tried again', held.status === 'new' && held.publish_error === 'feature_off' && held.publish_fail_count >= 3 && held.publish_at !== null, JSON.stringify(held));
  r = await get('/admin/home', 'modern');
  check('Home names the stopped publish and why', /data-problem="schedule"/.test(r.text) && r.text.includes('Scheduled publish stopped: this type is turned off'), String(r.status));
  r = await get(`/admin/drafts/${DRAFTS.event}`, 'admin');
  check('its page offers Unschedule and Reject', r.text.includes(`/api/admin/drafts/${DRAFTS.event}/unschedule`) && r.text.includes(`/api/admin/drafts/${DRAFTS.event}/reject`) && r.text.includes('Once its type is turned on again'));
  r = await post(`/api/admin/drafts/${DRAFTS.event}/unschedule`, { version: String(one('SELECT updated_at u FROM drafts WHERE id = ?', DRAFTS.event).u), page_user: String(P.admin.id) });
  check('and Unschedule works while it is off', r.status === 303 && one('SELECT publish_at p FROM drafts WHERE id = ?', DRAFTS.event).p === null, `${r.status} ${r.loc}`);
  run('UPDATE drafts SET publish_at = NULL, publish_at_by = NULL, publish_fail_count = 0, publish_error = NULL, publish_error_at = NULL, publish_claimed_at = NULL WHERE id = ?', DRAFTS.event);
  await start(ROOT, PORT, dataDir);

  const playwright = findPlaywright();
  if (playwright) {
    section('without JavaScript, at 360px, and saves while off keep data');
    const { chromium } = playwright;
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
    const open = async (width, javaScriptEnabled) => {
      const context = await browser.newContext({ viewport: { width, height: 900 }, javaScriptEnabled, reducedMotion: 'reduce' });
      await context.addCookies([{ name: '__Host-imc_session', value: P.admin.token, domain: 'localhost', path: '/', secure: true, httpOnly: true }]);
      return context;
    };
    let context = await open(360, false), tab = await context.newPage();
    await turnOff([]);
    await tab.goto(BASE + '/admin/features');
    await tab.getByLabel('Topics and series').uncheck();
    await tab.getByLabel('Churches and schools').uncheck();
    await tab.getByLabel('Newsletter issues').uncheck();
    await Promise.all([tab.waitForURL(/n=saved/), tab.getByRole('button', { name: 'Save' }).click()]);
    check('no JavaScript: the screen saves', (await get('/churches/')).status === 404 && (await get('/issues/')).status === 404);
    const small = await tab.evaluate(() => [...document.querySelectorAll('.ft-item label, .ft-group summary, .ft-form button')].filter((e) => e.getBoundingClientRect().height < 44).length);
    check('360px: every control is at least 44px tall and nothing scrolls sideways', small === 0 && (await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0, String(small));
    await tab.focus('input[value="listen"]');
    await tab.keyboard.press('Space');
    await Promise.all([tab.waitForURL(/n=saved/), tab.press('input[value="listen"]', 'Enter')]);
    check('keyboard: Space and Enter save', (await get(`/stories/${STORY}/`)).text.includes('data-listen-start') === false);
    const kept = () => JSON.stringify(one('SELECT church_id, topics, series_id, series_part, newsletter_issue, key_points, church, announcement FROM drafts WHERE id = ?', DRAFTS.story));
    const was = kept();
    await tab.goto(BASE + `/admin/drafts/${DRAFTS.story}`);
    await tab.fill('#f-title', 'Synthetic draft story, saved while off');
    await Promise.all([tab.waitForURL(/n=saved/), tab.locator('#save-btn:visible, #mobile-save-btn:visible').first().click()]);
    check('a draft saved while features are off keeps its church, topics, series and issue', one('SELECT title FROM drafts WHERE id = ?', DRAFTS.story).title.endsWith('saved while off') && kept() === was, `${was} ${kept()}`);
    run("UPDATE drafts SET title = 'Synthetic draft story', status = 'new' WHERE id = ?", DRAFTS.story);
    await context.close();

    section('a page opened before the switch');
    await turnOff([]);
    context = await open(1280, true); tab = await context.newPage();
    const errors = []; tab.on('pageerror', (e) => errors.push(e.message)); tab.on('dialog', (d) => d.accept());
    await tab.goto(`${BASE}/admin/drafts/${DRAFTS.story}`, { waitUntil: 'networkidle' });
    await turnOff(['events', 'newsletter']);
    const status = tab.locator('#save-status'), stands = kept();
    await tab.locator('input[name="announcementKind"][value="event"]').check({ force: true });
    await tab.locator('#save-btn').click();
    await tab.waitForFunction(() => /turned off on this site, so nothing was saved/.test(document.getElementById('save-status').textContent), null, { timeout: 15000 });
    check('choosing a type that was turned off is said, and nothing is stored', kept() === stands && !/Last saved/.test(await status.textContent()));
    await tab.locator('input[name="announcementKind"][value="story"]').check({ force: true });
    await tab.locator('select[name="newsletterIssue"]').evaluate((e) => { e.value = e.value ? '' : [...e.options].find((o) => o.value).value; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); });
    await tab.locator('#save-btn').click();
    await tab.waitForFunction(() => /newsletter issue was not saved/.test(document.getElementById('save-status').textContent), null, { timeout: 15000 });
    check('a newsletter issue that could not be saved is said; the rest is saved', kept() === stands && /Last saved/.test(await status.textContent()));
    await turnOff([]);
    await tab.goto(`${BASE}/admin/drafts/${DRAFTS.event}`, { waitUntil: 'networkidle' });
    await turnOff(['events']);
    await tab.fill('#f-title', 'Typed while it was turned off');
    await tab.locator('#save-btn').click();
    await tab.locator('#conflict:visible, .ed-dock :text("turned off")').first().waitFor({ timeout: 15000 });
    check('an open event says its type was turned off, and keeps the words', /turned off/.test(await tab.locator('.ed-dock').innerText()) && await tab.inputValue('#f-title') === 'Typed while it was turned off' && errors.length === 0, errors.join());
    r = await req('admin', 'POST', `/api/admin/drafts/${DRAFTS.story}/save`, { version: String(one('SELECT updated_at u FROM drafts WHERE id = ?', DRAFTS.story).u), title: 'x', announcementKind: 'event', page_user: String(P.admin.id) }, { headers: { Accept: 'text/html' } });
    check('without JavaScript it is said too', r.status === 303 && /e=type_off/.test(r.loc), `${r.status} ${r.loc}`);
    await context.close();
    run("UPDATE drafts SET title = 'Synthetic draft story', status = 'new' WHERE id = ?", DRAFTS.story);
    await turnOff(['topics', 'churches', 'newsletter', 'listen']);

    if (SHOTS) {
      section('screenshots');
      fs.mkdirSync(SHOTS, { recursive: true });
      await turnOff(['events', 'churches', 'newsletter']);
      for (const width of [390, 1280]) {
        context = await open(width, true); tab = await context.newPage();
        for (const [name, url] of [['features', '/admin/features'], ['home', '/'], ['submit', '/submit/'], ['content', '/admin/content'], ['editor', `/admin/drafts/${DRAFTS.story}`], ['story', `/stories/${STORY}/`], ['editor-event-off', `/admin/drafts/${DRAFTS.event}`]]) {
          await tab.goto(BASE + url, { waitUntil: 'networkidle' });
          const wide = await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          check(`${url} fits at ${width}px`, wide <= 0, String(wide));
          await tab.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), fullPage: true });
        }
        await context.close();
      }
    }
  }

  section('on again: identical');
  await turnOff([]);
  const studioDrafts = one("SELECT COUNT(*) n FROM drafts WHERE source IN ('agent', 'form')").n;
  run("DELETE FROM drafts WHERE source IN ('agent', 'form')");
  check('(the two items taken while off are removed before comparing)', studioDrafts === 2, String(studioDrafts));
  identical('on again', before, await snapshot());
  const after = await probe();
  check('on again: every place is back', Object.values(after).every(Boolean), JSON.stringify(Object.entries(after).filter(([, v]) => !v)));

  section('a damaged row');
  run("UPDATE feature_settings SET config = ?, version = version + 1", JSON.stringify({ off: 'events' }));
  await sleep(1200);
  check('a bad value reads as everything on', (await get('/churches/')).status === 200 && (await get('/submit/')).status === 200);
  run("UPDATE feature_settings SET config = ?, version = version + 1", JSON.stringify({ off: ['later-feature', 'churches', 7] }));
  await sleep(1200);
  check('an unknown feature is ignored, a known one applies', (await get('/churches/')).status === 404 && (await get('/submit/')).status === 200);
  await turnOff([]);
  check('a save keeps what this release does not know', one('SELECT config FROM feature_settings').config.includes('later-feature'), one('SELECT config FROM feature_settings').config);
  run('ALTER TABLE feature_settings RENAME TO feature_settings_away');
  await sleep(1200);
  check('an unreadable table means everything on, never an error', (await get('/churches/')).status === 200 && (await get('/')).status === 200 && (await get('/submit/')).status === 200);
  run('ALTER TABLE feature_settings_away RENAME TO feature_settings');

  if (old) {
    section('the release before on the newer database');
    await turnOff([...FEATURE_KEYS]);
    await stop(PORT);
    check('it starts', await start(old, OLD_PORT, dataDir));
    for (const url of ['/', `/stories/${STORY}/`, `/stories/${EVENT}/`, '/submit/', '/churches/']) check(`it serves ${url}`, (await get(url, null, { base: OLD })).status === 200);
    check('its dashboard opens and it leaves the row alone', (await get('/admin', 'admin', { base: OLD })).status === 200 && (await get('/admin/roles', 'admin', { base: OLD })).status === 200 && JSON.parse(one('SELECT config FROM feature_settings').config).off.length >= FEATURE_KEYS.length);
    await stop(OLD_PORT);
  }
} catch (err) {
  fails++;
  console.log('FAIL  stopped: ' + (err?.stack || err));
  console.log(logs.slice(-15).join(''));
} finally {
  await browser?.close();
  for (const port of [...servers.keys()]) await stop(port);
  db?.close();
  if (!process.env.KEEP) fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
