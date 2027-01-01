#!/usr/bin/env node
// The new dashboard, step 1 (issue #250), against the BUILT server: for every role the menu, the pages that open and
// direct addresses agree; Home counts what its links list and never shows a hidden draft; the switch is a plain form post
// that changes only one's own choice; switched off, the dashboard is what it was. Throwaway DATA_DIR, synthetic data only,
// no network.
//   npm run build
//   node scripts/test-new-dashboard.mjs      # from the repo root; PORT (default 13250, and PORT+1 for the earlier release)
// BASE_REF (default origin/main) is the release "switched off" is compared with; BASE_ROOT uses an already built checkout.
// Browser checks need Playwright: PLAYWRIGHT_ROOT (default /opt/node-tools), CHROMIUM_PATH. SHOTS=<folder> saves screenshots.
import { withoutSearchDetails } from './without-search-details.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 13250);
const BASE = `http://localhost:${PORT}`;
const OLD = `http://localhost:${PORT + 1}`;
const AUTH_SECRET = 'synthetic-new-dashboard-' + 's'.repeat(40);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-newdash-'));
const dataDir = path.join(scratch, 'data');
let passes = 0, fails = 0, db;
const servers = [], logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const add = (sql, ...a) => Number(run(sql, ...a).lastInsertRowid);
const sha = (v) => createHash('sha256').update(v).digest('hex');
const unescape = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// ---------- data ----------
const P = {};
const DAY = 86400000;
function session(id) {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', sha(token), id, now, now, now + DAY, now);
  return token;
}
function person(key, { role = 'editor', access = 'contributor', sections = [], roleId = null, extras = [] } = {}) {
  const now = Date.now();
  const id = add('INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', `${key}@synthetic.invalid`, `Synthetic ${key}`, role, access, 'active', now, now, now);
  if (roleId) run('UPDATE users SET role_id = ? WHERE id = ?', roleId, id);
  for (const s of sections) run('INSERT INTO user_sections (user_id, section) VALUES (?, ?)', id, s);
  for (const [permission, effect, scope, ends] of extras) run('INSERT INTO user_permissions (user_id, permission, effect, scope, ends_at, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, permission, effect, scope, ends, now);
  P[key] = { id, token: session(id) };
}
function customRole(id, grants) {
  run('INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES (?, ?, 0, 1, 1, 1)', id, `Synthetic ${id}`);
  for (const [p, s] of [['stories.write', 'all'], ...grants]) run('INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES (?, ?, ?)', id, p, s);
}
const SINGLES = [['stories.edit', 'all'], ['stories.publish', 'all'], ['stories.publish', 'sections'], ['stories.reject', 'all'], ['calendar.view', 'all'], ['media.use', 'all'], ['media.manage', 'all'], ['author.manage', 'all'], ['church.manage', 'all'], ['topic.manage', 'all'], ['issue.manage', 'all'], ['page.manage', 'all'], ['navigation.manage', 'all'], ['sections.manage', 'all'], ['homepage.manage', 'all'], ['chrome.manage', 'all'], ['appearance.manage', 'all'], ['backups.manage', 'all'], ['editors.view', 'all'], ['people.manage', 'all'], ['roles.manage', 'all'], ['activity.view', 'all'], ['security.manage', 'all'], ['organization.manage', 'all']];
const BODY = 'A made-up sample body long enough to be read.';
let stamp = 1000;
function draft(title, { by = null, s = 'news', source = 'editor', status = 'new', review = 'submitted', assignee = null, publishAt = null, error = null, kind = null, when = null, email = null } = {}) {
  stamp += 10;
  const announcement = kind ? JSON.stringify({ kind, eventDate: when ?? '', location: '', links: [], videoUrl: '' }) : null;
  return add(`INSERT INTO drafts (status, source, title, dek, section, area, body, review_state, review_version, created_at, created_by, updated_at, assignee_id, publish_at, publish_at_by, publish_error, announcement, submitter_name, submitter_email)
    VALUES (?, ?, ?, 'A made-up summary.', ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, status, source, title, s, s === 'news' ? 'conference' : s === 'youth' ? 'youth' : '', BODY, review, stamp, by, stamp, assignee, publishAt, publishAt ? P.admin.id : null, error, announcement, email ? 'Sam Sample' : null, email);
}
const chicago = (offset) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(Date.now() + offset * DAY);

function seed(dir, root) {
  db = openDatabase(dir);
  runMigrations(db, readMigrationsFromDir(path.join(root, 'src/lib/db/migrations')));
  run('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, 1)', 'git_adopted_at', '1');
}
function fill() {
  person('admin', { role: 'admin', access: 'full' });
  person('editor', { access: 'full' });
  person('section', { access: 'section', sections: ['youth'] });
  person('writer');
  person('other');
  person('quiet', { access: 'full' });
  SINGLES.forEach(([p, s], i) => { const id = `custom-${i}`; customRole(id, [[p, s]]); const key = `only ${p} ${s}`; person(key, { roleId: id, sections: s === 'sections' ? ['youth'] : [] }); });
  customRole('custom-bare', []);
  person('bare', { roleId: 'custom-bare' });
  person('extra', { extras: [['page.manage', 'grant', 'all', null], ['stories.publish', 'grant', 'all', Date.now() + DAY]] });
  person('limited', { access: 'full', extras: [['calendar.view', 'remove', 'all', null], ['media.use', 'remove', 'all', null]] });
  person('expired', { extras: [['page.manage', 'grant', 'all', Date.now() - DAY]] });
  person('paused', { access: 'full' });
  run('UPDATE users SET paused_until = ? WHERE id = ?', Date.now() + DAY, P.paused.id);

  draft('Synthetic form news waiting', { source: 'form', email: 'sam.sample@synthetic.invalid' });
  draft('Synthetic agent youth waiting', { source: 'agent', s: 'youth' });
  draft('Synthetic writer story waiting', { by: P.writer.id });
  draft('Synthetic writer unfinished', { by: P.writer.id, review: 'draft' });
  draft('Synthetic writer changes asked', { by: P.writer.id, review: 'changes' });
  draft('Synthetic editor unfinished', { by: P.editor.id, review: 'draft' });
  draft('Synthetic youth assigned', { s: 'youth', by: P.other.id, review: 'draft', assignee: P.writer.id });
  draft('Synthetic hidden news', { by: P.other.id, review: 'draft' });
  draft('Synthetic scheduled soon', { publishAt: Date.now() + 2 * DAY });
  draft('Synthetic schedule failed', { publishAt: Date.now() - 3600000, error: 'save_failed' });
  draft('Synthetic draft event', { kind: 'event', when: chicago(20), review: 'draft' });
  run("INSERT INTO stories (slug, title, dek, section, area, author, church, date, body, featured, draft, status, source, published_at, updated_at, announcement) VALUES ('synthetic-live-event', 'Synthetic live event', 'x', 'news', 'conference', 'Synthetic Author', '', '2026-01-02', 'Made up.', 0, 0, 'live', 'editor', 1, 1, ?)", JSON.stringify({ kind: 'event', eventDate: chicago(10), location: '', links: [], videoUrl: '' }));
}

// ---------- servers and requests ----------
async function start(root, port, dir) {
  const s = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dir, SITE_URL: `http://localhost:${port}`, AUTH_SECRET, RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', SCHEDULE_CHECK_MS: '3600000', NO_PROXY: 'localhost,127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  servers.push(s);
  s.stdout.on('data', (d) => logs.push(String(d)));
  s.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { await fetch(`http://localhost:${port}/admin/login`); return true; } catch { await sleep(200); } }
  return false;
}
async function req(who, method, url, fields, { jar, origin, base = BASE, token } = {}) {
  const t = token ?? (who ? P[who].token : '');
  const cookies = [t ? `__Host-imc_session=${t}` : '', ...Object.entries(jar ?? {}).map(([k, v]) => `${k}=${v}`)].filter(Boolean).join('; ');
  const h = cookies ? { Cookie: cookies } : {};
  if (method !== 'GET') h.Origin = origin ?? base;
  let body;
  if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(base + url, { method, headers: h, body, redirect: 'manual' });
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(';'); const i = pair.indexOf('=');
    if (jar) { if (/max-age=0/i.test(c) || i === pair.length - 1) delete jar[pair.slice(0, i)]; else jar[pair.slice(0, i)] = pair.slice(i + 1); }
  }
  return { status: res.status, text: await res.text(), loc: res.headers.get('location') ?? '', cookies: res.headers.getSetCookie() };
}
const get = (who, url, o) => req(who, 'GET', url, undefined, o);
const snapshot = () => sha(JSON.stringify(q("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('sessions', 'app_state', 'sqlite_sequence') AND name NOT LIKE 'stories_fts%' ORDER BY name").map((t) => [t.name, q(`SELECT * FROM "${t.name}"`)])));
const setNew = (key, on) => run('UPDATE users SET new_dashboard = ? WHERE id = ?', on ? 1 : 0, P[key].id);

/** The whole menu of the new dashboard: "More". The sidebar has all of it but the settings screens (issue #254). */
const moreOf = (html) => html.split('aria-label="All of the dashboard"')[1]?.split('</nav>')[0] ?? '';
const navOf = (html) => html.split('aria-label="Editor navigation"')[1]?.split('</nav>')[0] ?? '';
const hrefs = (html) => [...html.matchAll(/<a[^>]*?href="([^"]*)"/g)].map((m) => unescape(m[1]));
const uniq = (a) => [...new Set(a)];
const draftIds = (html) => uniq([...html.matchAll(/href="\/admin\/drafts\/(\d+)"/g)].map((m) => Number(m[1])));
const mainOf = (html) => html.split('<main')[1]?.split('</main>')[0] ?? '';

/** Every address the dashboard's menus can name. */
const PLACES = ['/admin/my-work', '/admin/calendar', '/admin', '/admin/announcements', '/admin/events', '/admin/published', '/admin/authors', '/admin/churches', '/admin/topics', '/admin/media', '/admin/issues', '/admin/pages', '/admin/navigation', '/admin/organization', '/admin/features', '/admin/search', '/admin/google', '/admin/publishing-rules', '/admin/redirects', '/admin/site-check', '/admin/sections', '/admin/homepage', '/admin/backups', '/admin/storage', '/admin/header-footer', '/admin/appearance', '/admin/style-guide', '/admin/security', '/admin/services', '/admin/notices', '/admin/editors', '/admin/roles', '/admin/audit', '/admin/account', '/admin/profile'];

async function agreement() {
  const people = Object.keys(P).filter((k) => k !== 'paused');
  const titles = q('SELECT id, title FROM drafts');
  for (const who of people) {
    setNew(who, false);
    const before = await get(who, '/admin/my-work');
    const oldPlaces = uniq([...hrefs(navOf(before.text)), '/admin/profile']).sort();
    setNew(who, true);
    const snap = snapshot();
    const home = await get(who, '/admin/home');
    check(`${who}: Home opens`, home.status === 200, `${home.status} ${home.loc}`);
    const nav = hrefs(moreOf(home.text));
    const settingsPage = nav.includes('/admin/settings') ? await get(who, '/admin/settings') : null;
    // Issue #251: the current dashboard's four lists are one place in the new menu, Content; they keep their addresses.
    const LISTS = ['/admin', '/admin/announcements', '/admin/events', '/admin/published'];
    const places = uniq(nav.filter((h) => PLACES.includes(h))).sort();
    check(`${who}: the new menu leads to the same places as the current one`, places.join() === oldPlaces.filter((h) => !LISTS.includes(h)).join(), `${places} / ${oldPlaces}`);
    check(`${who}: the new menu has Content, and it opens`, nav.includes('/admin/content') && (await get(who, '/admin/content')).status === 200);
    for (const url of LISTS) check(`${who}: ${url} still opens exactly when the current menu shows it`, ((await get(who, url)).status === 200) === oldPlaces.includes(url));
    for (const url of PLACES.filter((u) => !LISTS.includes(u))) {
      const r = await get(who, url);
      check(`${who}: ${url} opens exactly when the menu shows it`, (r.status === 200) === nav.includes(url), `${r.status} ${nav.includes(url)}`);
    }
    for (const url of uniq(nav)) check(`${who}: menu link ${url} opens`, (await get(who, url)).status === 200);
    if (settingsPage) {
      const listed = hrefs(mainOf(settingsPage.text)).sort();
      const inMenu = uniq(hrefs(moreOf(home.text).split('data-group="settings"')[1] ?? '')).filter((h) => h !== '/admin/settings').sort();
      const side = hrefs(navOf(home.text));
      check(`${who}: the sidebar is the same menu without the settings screens`, side.join() === nav.filter((h) => !inMenu.includes(h)).join(), `${side} / ${nav}`);
      check(`${who}: the Settings page lists what the menu's Settings lists`, settingsPage.status === 200 && listed.join() === inMenu.join(), `${listed} / ${inMenu}`);
      for (const url of listed) check(`${who}: Settings link ${url} opens`, (await get(who, url)).status === 200);
    }
    const start = home.text.split('class="nd-start"')[1]?.split('</ul>')[0] ?? '';
    check(`${who}: "New" offers a page exactly to those who may make one`, start.includes('href="/admin/pages"') === nav.includes('/admin/pages'));
    check(`${who}: "New" offers a photo exactly to those with the library`, start.includes('href="/admin/media#upload"') === nav.includes('/admin/media'));
    check(`${who}: "New" offers story, announcement and event`, ['story', 'announcement', 'event'].every((k) => start.includes(`value="${k}"`)));
    check(`${who}: Home shows the website, and "Edit home page" exactly to those with that screen`, home.text.includes('<iframe data-home-preview="/"') && mainOf(home.text).includes('href="/admin/homepage"') === nav.includes('/admin/homepage'));
    check(`${who}: no page views while counting is off`, !home.text.includes('id="views"'));
    check(`${who}: the phone bar is there with More`, home.text.includes('class="nd-bar"') && home.text.includes('All of the dashboard'));

    // Counts and hidden drafts.
    const main = mainOf(home.text);
    // Issue #252: Review is its own screen; its queue is what the filtered drafts list shows.
    if (nav.includes('/admin/review')) {
      const list = await get(who, '/admin/review');
      const ids = [...mainOf(list.text).matchAll(/data-queue="(\d+)"/g)].map((m) => Number(m[1]));
      check(`${who}: the Review queue is what the filtered list shows`, [...ids].sort().join() === [...draftIds(mainOf((await get(who, '/admin?kind=all&check=yes&sort=created_asc')).text))].sort().join(), ids.join());
      const h1 = /<h1>([^<]*)<\/h1>/.exec(main)?.[1] ?? '';
      const n = ids.length === 0 ? /caught up/.test(h1) : h1.startsWith(`${ids.length} draft`);
      check(`${who}: Home counts what Review lists (${ids.length})`, list.status === 200 && n, `${h1} / ${ids.length}`);
      const badge = /data-group="review"[\s\S]*?<\/a>/.exec(navOf(home.text))?.[0] ?? '';
      check(`${who}: the Review badge says the same`, ids.length ? badge.includes(`>${ids.length}</span>`) : !badge.includes('nav-count'), badge.slice(-160));
      if (ids.length) check(`${who}: "Next up" is the oldest waiting one`, main.includes(`href="/admin/review?draft=${Math.min(...ids)}">Start reviewing`), ids.join());
    } else {
      check(`${who}: without Review, Home says nothing about checking`, !main.includes('Start reviewing') && !main.includes('check=yes') && !main.includes('/admin/review'));
    }
    for (const [, key, n] of main.matchAll(/data-work="(\w+)"[\s\S]*?class="nd-num">(\d+)</g)) {
      const list = await get(who, `/admin?kind=all&work=${key}&sort=due`);
      check(`${who}: My work "${key}" counts what its list shows (${n})`, draftIds(mainOf(list.text)).length === Number(n), `${draftIds(mainOf(list.text)).length}`);
    }
    const mine = /data-count="mine">(\d+)</.exec(main)?.[1];
    if (mine) check(`${who}: unfinished drafts count matches its list`, draftIds(mainOf((await get(who, '/admin?kind=all&work=mine')).text)).length === Number(mine));
    for (const id of draftIds(main)) check(`${who}: draft ${id} on Home opens`, (await get(who, `/admin/drafts/${id}`)).status === 200);
    for (const d of titles) {
      if (!main.includes(d.title)) continue;
      check(`${who}: "${d.title}" on Home is one they may open`, (await get(who, `/admin/drafts/${d.id}`)).status === 200);
    }
    check(`${who}: no submitter email on Home`, !home.text.includes('sam.sample@'));
    check(`${who}: looking around writes nothing`, snapshot() === snap);
  }
  const home = async (who) => mainOf((await get(who, '/admin/home')).text);
  // Issue #348: the next draft's own photo shows on Home.
  const waiting = one("SELECT id FROM drafts WHERE title = 'Synthetic form news waiting'").id;
  const picture = add("INSERT INTO draft_photos (draft_id, path, ext, alt, position, created_at, media_key) VALUES (?, ?, 'jpg', 'Synthetic picture', 0, 1, 'next-up')", waiting, `${waiting}/next.jpg`);
  check('"Next up" shows the draft’s photo from the dashboard’s own address', (await home('admin')).includes(`src="/api/admin/photos/${picture}"`));
  run('UPDATE draft_photos SET path = NULL, url = ? WHERE id = ?', 'https://example.org/synthetic.jpg', picture);
  check('...and a photo from a web address as it is', (await home('admin')).includes('src="https://example.org/synthetic.jpg"'));
  run('DELETE FROM draft_photos WHERE id = ?', picture);
  const bare = await home('admin');
  check('a draft with no photo shows no picture in "Next up"', bare.includes('id="next"') && !bare.split('id="next"')[1].split('</section>')[0].includes('<img'));
  // Issue #350: pictures of the latest stories, and page views only while counting is on and only for those with Audience.
  const now = Date.now();
  const story = add("INSERT INTO stories (slug, title, dek, section, area, author, church, date, body, featured, draft, status, source, published_at, updated_at) VALUES ('synthetic-pictured', 'Synthetic pictured story', 'x', 'news', 'conference', 'Synthetic Author', '', '2026-01-02', 'Made up.', 0, 0, 'live', 'editor', ?, ?)", now, now);
  run("INSERT INTO story_photos (story_id, position, kind, path, alt, sha256, bytes) VALUES (?, 0, 'lead', 'stories/synthetic-pictured/lead.jpg', 'Synthetic', ?, 1)", story, 'a'.repeat(64));
  const published = add("INSERT INTO drafts (status, source, title, dek, section, area, body, created_at, updated_at, slug, published_at, published_commit) VALUES ('published', 'editor', 'Synthetic pictured story', 'x', 'news', 'conference', 'Made up.', 1, 1, 'synthetic-pictured', ?, 'db')", now);
  check('"Latest on the site" shows the story’s picture', (await home('admin')).includes('src="/media/stories/synthetic-pictured/lead.jpg"'));
  run("INSERT OR REPLACE INTO feature_settings (id, config, version, updated_at) VALUES (1, ?, 1, 1)", JSON.stringify({ on: ['visitors'] }));
  run('INSERT INTO audience_days (day, kept) VALUES (?, 1)', chicago(0));
  // Today is in the total and not in the comparison, so the two are said apart.
  for (let i = 1; i <= 14; i++) { run('INSERT INTO audience_days (day, kept) VALUES (?, 1)', chicago(-i)); run("INSERT INTO audience_pages (day, path, views) VALUES (?, '/', ?)", chicago(-i), i > 7 ? 100 : 50); }
  run("INSERT INTO audience_pages (day, path, views) VALUES (?, '/stories/synthetic-pictured', 7)", chicago(0));
  await sleep(2500);
  const seen = await home('admin');
  check('the change says which days it compares, apart from the total', /Down \d+% on \d+ finished days, compared with the same days the week before\./.test(seen) && !seen.includes('the 7 days before'), seen.split('id="views"')[1]?.slice(0, 600));
  check('with counting on, an administrator sees the week’s page views and the most read story', seen.includes('id="views"') && seen.includes('<b data-views>307</b>') && seen.includes('Synthetic pictured story'), seen.split('id="views"')[1]?.slice(0, 600));
  check('a Contributor never sees page views', !(await home('writer')).includes('id="views"'));
  const own = await home('section');
  check('a Section editor sees only their own sections’ views', own.includes('id="views"') && own.includes('<b data-views>0</b>') && own.includes('Your own sections only.'), own.split('id="views"')[1]?.slice(0, 600));
  for (const table of ['feature_settings', 'audience_days', 'audience_pages']) run(`DELETE FROM ${table}`);
  run('DELETE FROM drafts WHERE id = ?', published);
  run('DELETE FROM story_photos WHERE story_id = ?', story);
  run('DELETE FROM stories WHERE id = ?', story);
  await sleep(2500);
  const w = await home('writer');
  check('a Contributor gets a Home for writing: drafts, changes first, no review', w.includes('Your drafts') && w.indexOf('Synthetic writer changes asked') < w.indexOf('Pick up where') && w.includes('id="problems"') && !w.includes('Synthetic form news waiting') && !w.includes('Synthetic hidden news'), '');
  const s = await home('section');
  check('a section editor sees their section waiting, not another', s.includes('Synthetic agent youth waiting') && !s.includes('Synthetic form news waiting'));
  const a = await home('admin');
  check('a failed schedule comes first for someone who can fix it', a.indexOf('Synthetic schedule failed') > 0 && a.indexOf('Synthetic schedule failed') < a.indexOf('id="next"'));
  check('Coming up has the scheduled draft and both events', ['Synthetic scheduled soon', 'Synthetic live event', 'Synthetic draft event'].every((t) => a.includes(t)));
  check('someone without the calendar gets no "Coming up"', !(await home('limited')).includes('id="coming"'));
  const p = await get('paused', '/admin/home');
  check('a paused account gets nothing', p.status === 302 && p.loc.startsWith('/admin/login') && !p.text.includes('Synthetic'), `${p.status} ${p.loc}`);
  check('signed out, Home goes to sign-in', (await get(null, '/admin/home')).status === 302 && (await get(null, '/admin/settings')).status === 302);
}

async function theSwitch() {
  for (const k of Object.keys(P)) setNew(k, false);
  const post = (who, fields, o) => req(who, 'POST', '/api/admin/dashboard', fields, o);
  const page = await get('writer', '/admin/my-work');
  check('the current dashboard offers the new one as a plain form', /<form method="post" action="\/api\/admin\/dashboard"><input type="hidden" name="page_user" value="\d+"[^>]*><input type="hidden" name="to" value="new"[^>]*><button type="submit"/.test(page.text));
  for (const url of ['/admin/home', '/admin/settings']) {
    const r = await get('admin', url);
    check(`not switched: ${url} goes to the usual start`, r.status === 302 && r.loc === '/admin', `${r.status} ${r.loc}`);
  }
  check('not switched: a writer at Home goes to My work', (await get('writer', '/admin/home')).loc === '/admin/my-work');
  check('not switched: /admin/login leads where it did', (await get('writer', '/admin/login')).loc === '/admin/my-work' && (await get('admin', '/admin/login')).loc === '/admin');
  const audits = one('SELECT COUNT(*) n FROM audit_log').n;
  const others = () => JSON.stringify(q('SELECT id, new_dashboard, updated_at, role, access, role_id FROM users WHERE id <> ?', P.writer.id));
  const before = others();
  let r = await post('writer', { to: 'new', page_user: String(P.writer.id), id: String(P.admin.id) });
  check('switching is a form post that lands on Home', r.status === 303 && r.loc === '/admin/home', `${r.status} ${r.loc} ${r.text.slice(0, 80)}`);
  check('...stored with the account, and only one’s own', one('SELECT new_dashboard n FROM users WHERE id = ?', P.writer.id).n === 1 && others() === before);
  check('...with no audit entry', one('SELECT COUNT(*) n FROM audit_log').n === audits);
  check('it follows them to another device', (await get(null, '/admin/home', { token: session(P.writer.id) })).status === 200);
  check('after sign-in they land on Home', (await get('writer', '/admin/login')).loc === '/admin/home');
  const jar = {};
  await get(null, '/admin/settings', { jar });
  check('a signed-out visit to Settings is remembered for after sign-in', (await get('admin', '/admin/login', { jar })).loc === '/admin/settings');
  r = await post('writer', { to: 'current', page_user: String(P.admin.id) });
  check('a form from another person’s page changes nothing', r.status === 409 && one('SELECT new_dashboard n FROM users WHERE id = ?', P.writer.id).n === 1, `${r.status}`);
  r = await post('writer', { to: 'current', page_user: String(P.writer.id) }, { origin: 'https://evil.invalid' });
  check('a cross-origin post is refused', r.status === 403 && one('SELECT new_dashboard n FROM users WHERE id = ?', P.writer.id).n === 1);
  check('an unknown choice is refused', (await post('writer', { to: 'other' })).status === 400);
  check('a GET changes nothing', (await get('writer', '/api/admin/dashboard')).status === 405);
  check('signed out, it is refused', (await post(null, { to: 'new' })).status >= 300);
  r = await post('writer', { to: 'current', page_user: String(P.writer.id) });
  check('and back, to where they started before', r.status === 303 && r.loc === '/admin/my-work' && one('SELECT new_dashboard n FROM users WHERE id = ?', P.writer.id).n === 0, `${r.status} ${r.loc}`);

  // Every existing page works inside the new frame.
  setNew('admin', true);
  for (const url of [...PLACES, '/admin/review', `/admin/drafts/${one('SELECT id FROM drafts').id}`, `/admin/drafts/${one('SELECT id FROM drafts').id}/notes`, '/admin/drafts/999999', '/admin?kind=all&check=yes&sort=created_asc']) {
    const x = await get('admin', url);
    check(`new frame: ${url}`, [200, 404].includes(x.status) && x.text.includes('class="nd-bar"') && /<main id="main"/.test(x.text) && x.text.includes('<h1') && x.text.includes('class="skip"'), `${x.status}`);
  }
  const filtered = await get('admin', '/admin?kind=all&check=yes&sort=created_asc');
  check('the Review list says what it is filtered to and keeps it in its form', filtered.text.includes('Waiting for my review') && filtered.text.includes('name="check" value="yes"'));
  check('...and Review is the current menu item there', /href="\/admin\/review"[^>]*aria-current="page"/.test(navOf(filtered.text)), navOf(filtered.text).slice(0, 600));

  const more = filtered.text.split('aria-label="All of the dashboard"')[1].split('</nav>')[0];
  check('...the only one, in More as well', (more.match(/aria-current="page"/g) ?? []).length === 1 && (navOf(filtered.text).match(/aria-current="page"/g) ?? []).length === 1);
  const waiting = draftIds(mainOf(filtered.text));
  const bulk = await req('admin', 'POST', '/admin/bulk', [['action', 'reject'], ['kind', 'draft'], ['back', '/admin?kind=all&check=yes&sort=created_asc'], ...waiting.slice(0, 1).flatMap((id) => [['id', String(id)], [`v_${id}`, String(one('SELECT updated_at u FROM drafts WHERE id = ?', id).u)]])]);
  check('bulk actions from Review lead back to Review', bulk.status === 200 && mainOf(bulk.text).includes('check=yes'), `${bulk.status} ${bulk.loc} ${mainOf(bulk.text).slice(0, 400)}`);
  const jar3 = {};
  await get(null, '/admin?kind=all&check=yes&sort=created_asc', { jar: jar3 });
  check('...and so does signing in for it', (await get('admin', '/admin/login', { jar: jar3 })).loc === '/admin?kind=all&check=yes&sort=created_asc', (await get('admin', '/admin/login', { jar: jar3 })).loc);
  check('Home says when backups were never set up, to those who manage them', (await get('admin', '/admin/home')).text.includes('id="backups-notice"'));
  setNew('editor', true);
  check('...and to nobody else', !(await get('editor', '/admin/home')).text.includes('id="backups-notice"'));

  // "See the dashboard as this role".
  const jar2 = {};
  const viewed = await req('admin', 'POST', '/admin/roles', { action: 'view', role: 'contributor', page_user: String(P.admin.id) }, { jar: jar2 });
  check('see-as starts', viewed.status === 303 && Object.keys(jar2).length > 0, `${viewed.status} ${viewed.loc}`);
  check('...on the new dashboard’s Home', viewed.loc === '/admin/home', viewed.loc);
  const snap = snapshot();
  const v = await get('admin', '/admin/home', { jar: jar2 });
  check('see-as Home is read only and reduced', v.status === 200 && v.text.includes('Read only') && !hrefs(moreOf(v.text)).includes('/admin/roles') && !hrefs(navOf(v.text)).some((h) => h.includes('check=yes') || h === '/admin/review'), `${v.status}`);
  const forms = [...v.text.matchAll(/<form[^>]*method="post"[^>]*>[\s\S]*?<\/form>/g)].map((m) => m[0]).filter((f) => !f.includes('view-as/stop') && !f.includes('/api/admin/logout'));
  check('...no other form in it goes anywhere', forms.length > 0 && forms.every((f) => f.includes('action="/admin/view-as/closed"') || [...f.matchAll(/<button[^>]*>/g)].every((b) => / disabled/.test(b[0]))), forms.filter((f) => !f.includes('view-as/closed')).join('\n').slice(0, 300));
  check('...and switching is refused there', (await req('admin', 'POST', '/api/admin/dashboard', { to: 'current', page_user: String(P.admin.id) }, { jar: jar2 })).status === 403);
  await get('admin', '/admin/settings', { jar: jar2 });
  check('...and it writes nothing', snapshot() === snap);
}

// ---------- switched off: what it was ----------
function release(ref) {
  if (process.env.BASE_ROOT) return process.env.BASE_ROOT;
  const dir = path.join(scratch, 'release'); fs.mkdirSync(dir);
  try { execFileSync('sh', ['-c', 'git archive "$1" -o "$2/r.tar" && tar -x -f "$2/r.tar" -C "$2"', 'sh', ref, dir], { cwd: ROOT, stdio: 'ignore' }); } catch { return null; }
  let m = ROOT; while (!fs.existsSync(path.join(m, 'node_modules/astro')) && path.dirname(m) !== m) m = path.dirname(m);
  fs.symlinkSync(path.join(m, 'node_modules'), path.join(dir, 'node_modules'));
  execFileSync(process.execPath, [path.join(m, 'node_modules/astro/bin/astro.mjs'), 'build'], { cwd: dir, stdio: 'ignore' });
  return dir;
}
async function unchanged() {
  const old = release(process.env.BASE_REF || 'origin/main');
  if (!old) { console.log('SKIP  comparing with the earlier release: it is not in this checkout'); return; }
  for (const k of Object.keys(P)) setNew(k, false);
  run('PRAGMA wal_checkpoint(TRUNCATE)');
  const copy = path.join(scratch, 'data-old'); fs.cpSync(dataDir, copy, { recursive: true });
  if (!(await start(old, PORT + 1, copy))) { check('the earlier release starts', false, logs.slice(-5).join('')); return; }
  const id = one("SELECT id FROM drafts WHERE title = 'Synthetic writer unfinished'").id;
  const css = async (html, base) => {
    let all = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('');
    for (const m of html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)) all += await (await fetch(base + m[1])).text();
    return all.replace(/\s+/g, '').replace(/data-astro-cid-\w+/g, '');
  };
  // Since dark mode (#298) a color is written as a token with the old value behind it. With no dark set sent, both
  // spellings are the same color, so each var() of the dashboard's is read as what it stands for before comparing.
  const colors = (sheet) => {
    const set = Object.fromEntries([...(/body\.admin\{(--adm-navy:[^}]*)\}/.exec(sheet)?.[1] ?? '').matchAll(/(--adm-[\w-]+):([^;]+)/g)].map((m) => [m[1], m[2]]));
    // Allowed: the type label on a public card (issue #259); a rule for body:not(.admin) never reaches the dashboard.
    let out = sheet.replace(/body:not\(\.admin\)[^{}]*\.kicker-type\{[^{}]*\}/g, ''), was;
    do { was = out; out = out.replace(/var\((--adm-[\w-]+)(?:,((?:[^()]|\([^()]*\))*))?\)/, (all, name, fallback) => set[name] ?? fallback ?? all.replace('var(', 'VAR(')); } while (out !== was);
    // The build may then write a rule's declarations in another order.
    return out.replace(/\{([^{}]*)\}/g, (all, body) => `{${body.split(';').filter(Boolean).sort().join(';')}}`);
  };
  // Allowed: what #257 added to a draft page (the plain upload form, and Audio in the module library).
  const audio = (s) => s.replace(/<noscript>\s*<form class="ed-card ed-audio-plain"(?:(?!<\/noscript>)[\s\S])*<\/noscript>/, '')
    .replace(/<button\b[^>]*data-add-module="audio"(?:(?!<\/button>)[\s\S])*<\/button>/g, '').replace(/<label\b[^>]*><input\b[^>]*data-pin-module="audio"[^>]*>\s*Audio\s*<\/label>/g, '').replace('>16 modules<', '>15 modules<');
  // Allowed differences: the one new form, the menu links #246, #255 and #296 added, asset names and the space between tags.
  // The schedule form's one new hidden field (issue #255) says which zone the page showed.
  // Scroll scenes (issue #274): one more choice under Story design, and its name in the sentence about them.
  const scenes = (s) => s.replace(/<label class="ed-design"[^>]*><input[^>]*value="scrollScenes"(?:(?!<\/label>)[\s\S])*<\/label>/g, '').replaceAll('Feature, Photo essay and Scroll scenes', 'Feature and Photo essay');
  const normal = (s) => scenes(audio(withoutSearchDetails(s))).replace(/<li><a href="\/admin\/site-check" title="Site check"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/g, '').replace(/<li><a href="\/admin\/redirects" title="Old links"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/, '').replace(/<li><a href="\/admin\/search" title="Reader search"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/g, '').replace(/<li><a href="\/admin\/google" title="Google and sharing"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/g, '').replace(/<li><a href="\/admin\/publishing-rules" title="Publishing rules"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/, '').replace(/<li><a href="\/admin\/storage" title="Media storage"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/, '').replace(/<li><a href="\/admin\/style-guide" title="Style guide"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/g, '').replace(/<li><a href="\/admin\/features" title="Features"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/, '').replace('<input type="hidden" name="zone" value="America/Chicago">', '').replace(/<form method="post" action="\/api\/admin\/dashboard">(?:(?!<\/form>)[\s\S])*<\/form>/, '').replace(/<li><a href="\/admin\/security" title="Sign-in and security"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/, '').replace(/<li><a href="\/admin\/organization" title="Organization"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, '').replace(/<link rel="stylesheet"[^>]*>/g, '').replace(/<script\b[^>]*src="[^"]*"[^>]*><\/script>/g, '<script></script>').replace(/<script type="module">[\s\S]*?<\/script>/g, '<script></script>')
    .replace(/(^|[\s;{}])\/\/ [^\n]*\n/g, '$1\n').replace(/\s+/g, ' ').replace(/> </g, '><').replaceAll(`localhost:${PORT + 1}`, `localhost:${PORT}`).replace(/data-astro-cid-\w+(="true")?/g, '');
  for (const who of ['admin', 'writer']) {
    for (const url of ['/admin', '/admin/announcements', '/admin/events', '/admin/my-work', '/admin/calendar', '/admin/published', '/admin/media', `/admin/drafts/${id}`, '/admin/pages', '/admin/login']) {
      const a = await get(who, url), b = await get(who, url, { base: OLD });
      const x = normal(a.text), y = normal(b.text);
      let i = 0; while (i < x.length && x[i] === y[i]) i++;
      check(`switched off, ${who} ${url} is the page it was`, a.status === b.status && x === y, `${a.status}/${b.status} ${JSON.stringify(x.slice(i - 80, i + 80))} | ${JSON.stringify(y.slice(i - 80, i + 80))}`);
      if (url === '/admin' || url === '/admin/my-work') {
        const wraps = (s) => s.replace(/(\.article ?h1\{[^}]*?);overflow-wrap:break-word/g, '$1'); // very long words in a headline (issue #274)
        const [c, d] = [wraps(colors(await css(a.text, BASE))), wraps(colors(await css(b.text, OLD)))];
        let j = 0; while (j < c.length && c[j] === d[j]) j++;
        check(`switched off, ${who} ${url} is styled as it was`, c === d && !c.includes('body.nd'), `${c.length} ${d.length} ${c.slice(j - 80, j + 200)} | ${d.slice(j - 80, j + 100)}`);
      }
    }
  }
  setNew('writer', true);
  const o = await get('writer', '/admin/my-work', { base: OLD });
  check('an earlier release reads the same data', o.status === 200);
}

// ---------- in a browser ----------
async function browser() {
  let chromium;
  try { ({ chromium } = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || '/opt/node-tools', 'package.json'))('playwright')); } catch { console.log('SKIP  browser checks (no Playwright)'); return; }
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
  const shots = process.env.SHOTS;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  for (const k of ['admin', 'writer', 'editor']) setNew(k, true);
  const open = async (who, width, opts = {}) => {
    const ctx = await b.newContext({ viewport: { width, height: width < 768 ? 780 : 900 }, ...opts });
    await ctx.addCookies([{ name: '__Host-imc_session', value: P[who].token, domain: 'localhost', path: '/', secure: true }]);
    return ctx.newPage();
  };
  const draftId = one("SELECT id FROM drafts WHERE title = 'Synthetic writer unfinished'").id;
  const pages = ['/admin/home', '/admin/settings', '/admin?kind=all&check=yes&sort=created_asc', '/admin', '/admin/published', '/admin/calendar', '/admin/media', '/admin/my-work', '/admin/editors', `/admin/drafts/${draftId}`];
  const problems = [];
  for (const width of [360, 390, 768, 911, 1023, 1024, 1280]) {
    const page = await open('admin', width);
    page.on('pageerror', (e) => problems.push(e.message));
    for (const url of pages) {
      await page.goto(BASE + url);
      // Compared with the current dashboard, so only sideways scrolling the new frame adds is counted.
      const over = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      const wide = await over();
      if (wide > 0) {
        setNew('admin', false); await page.goto(BASE + (url === '/admin/home' || url === '/admin/settings' ? '/admin' : url));
        const was = await over(); setNew('admin', true); await page.goto(BASE + url);
        check(`${width}px ${url}: no sideways scrolling of its own`, !url.includes('home') && !url.includes('settings') && wide <= was, `${wide} (current dashboard ${was})`);
      } else check(`${width}px ${url}: no sideways scrolling`, true);
      const bar = await page.evaluate(() => { const n = document.querySelector('.nd-bar'); const s = getComputedStyle(n); return { shown: s.display !== 'none', position: s.position, items: [...n.querySelectorAll(':scope > ul > li > a, :scope > ul > li > details > summary')].filter((e) => e.offsetParent || getComputedStyle(n).position === 'fixed').map((e) => { const r = e.getBoundingClientRect(); return { t: e.textContent.trim().replace(/\s.*/, ''), w: r.width, h: r.height }; }).filter((e) => e.w > 0) }; });
      const editor = url.startsWith('/admin/drafts/');
      check(`${width}px ${url}: the bottom bar is for windows under 1024px`, bar.shown === width < 1024);
      if (width < 1024 && !editor) {
        check(`${width}px ${url}: Home, Review, New, Content, More, 44px each`, bar.position === 'fixed' && bar.items.map((i) => i.t.replace(/\d.*/, '')).join() === 'Home,Review,New,Content,More' && bar.items.every((i) => i.w >= 44 && i.h >= 44), JSON.stringify(bar));
        await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
        const gap = await page.evaluate(() => { const all = [...document.querySelectorAll('main *')].filter((e) => e.checkVisibility() && !e.closest('.visually-hidden')).map((e) => [e.getBoundingClientRect().bottom, `${e.tagName}.${e.className}`]).sort((a, b) => b[0] - a[0]); return [document.querySelector('.nd-bar').getBoundingClientRect().top - all[0][0], all[0][1]]; });
        check(`${width}px ${url}: the bar covers nothing at the end of the page`, gap[0] >= -0.5, gap.join(' '));
      }
      if (width < 1024 && editor) check(`${width}px editor: no fixed bar of ours`, bar.position !== 'fixed' && bar.items.map((i) => i.t).join() === 'Home,More', JSON.stringify(bar));
    }
    // What the menu lists can be reached on screen at this size, not only in the HTML.
    await page.goto(BASE + '/admin/home');
    const seen = new Set();
    const look = async () => { for (const h of await page.evaluate(() => [...document.querySelectorAll('.adm-side a, .nd-bar a, .nd-settings a')].filter((e) => e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().width > 0 && ((l) => l && l.getBoundingClientRect().width > 1)(e.querySelector('.adm-label') ?? e)).map((e) => e.getAttribute('href')))) seen.add(h); };
    await look();
    if (width < 1024) { await page.locator('.nd-bar-more summary').click(); await look(); }
    else for (const url of ['/admin', '/admin/settings']) { await page.goto(BASE + url); await look(); }
    // Content (#251) stands for the four earlier lists.
    const missing = ['/admin/content', ...PLACES.filter((x) => x !== '/admin/profile' && !['/admin', '/admin/announcements', '/admin/events', '/admin/published'].includes(x))].filter((x) => !seen.has(x));
    check(`${width}px: every screen in the menu can be reached by a visible, named link`, missing.length === 0, missing.join());
    await page.context().close();
  }
  // Short windows: a phone held sideways, and 400% zoom. Everything in New and More can be scrolled to.
  for (const [width, height] of [[667, 331], [740, 360], [320, 256]]) {
    const page = await open('admin', width);
    await page.setViewportSize({ width, height });
    await page.goto(BASE + '/admin/home');
    for (const which of ['new', 'more']) {
      await page.locator(`.nd-bar-${which} summary`).click();
      const lost = await page.evaluate((which) => {
        const sheet = document.querySelector(`.nd-sheet-${which}`), out = [];
        for (const e of sheet.querySelectorAll('a, button')) {
          e.scrollIntoView({ block: 'nearest' });
          const r = e.getBoundingClientRect(), b = sheet.getBoundingClientRect();
          if (r.top < Math.max(0, b.top) - 1 || r.bottom > b.bottom + 1 || b.top < 0) out.push(`${e.textContent.trim().slice(0, 20)} ${r.top}`);
        }
        return out;
      }, which);
      check(`${width}x${height}: everything in ${which} can be reached`, lost.length === 0, lost.join('; '));
      await page.locator(`.nd-bar-${which} summary`).click();
    }
    await page.context().close();
  }
  check('no script errors', problems.length === 0, problems.join('; '));

  // A focused field is never under the bar.
  let page = await open('admin', 390);
  await page.goto(BASE + '/admin/editors');
  let covered = '';
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    covered += await page.evaluate(() => { const e = document.activeElement; if (!e || e.closest('.nd-bar') || !e.closest('main')) return ''; const r = e.getBoundingClientRect(); return r.height && r.bottom > document.querySelector('.nd-bar').getBoundingClientRect().top + 0.5 && r.height < 300 ? `${e.tagName}.${e.className} ${e.textContent.slice(0, 30)} ${r.top} ${r.bottom} ${scrollY}/${document.documentElement.scrollHeight};` : ''; });
  }
  check('tabbing on a phone never leaves focus under the bar', covered === '', covered);
  // Issue #349: ticking must not move the list, and the instructions stay. Issue #350: the website picture runs nothing.
  for (const url of ['/admin/content', '/admin/published', '/admin']) {
    const wide = await open('admin', 1280);
    await wide.goto(BASE + url);
    const boxes = wide.locator('input.bulk-item');
    if (await boxes.count()) {
      const at = () => wide.evaluate(() => [document.querySelector('input.bulk-item').getBoundingClientRect().top + scrollY, getComputedStyle(document.querySelector('.bulk-buttons')).visibility, document.querySelector('.bulk-help').checkVisibility(), document.querySelector('.bulk-count').checkVisibility()]);
      const onTop = () => wide.evaluate(() => { const link = [...document.querySelectorAll('a')].filter((a) => a.closest('.ct-row, .adm-table tbody')).pop(); if (!link) return false; link.scrollIntoView({ block: 'start' }); const r = link.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + 4, r.top + r.height / 2); scrollTo(0, 0); return !!hit?.closest('.bulk-bar'); });
      await wide.setViewportSize({ width: 1280, height: 300 });
      check(`${url}: with nothing ticked the bulk bar lies over no row`, !(await onTop()));
      await wide.setViewportSize({ width: 1280, height: 900 });
      const before = await at();
      await boxes.first().check();
      const after = await at();
      check(`${url}: ticking shows the bulk buttons without moving the row, and the instructions stay`, Math.abs(after[0] - before[0]) < 1 && before[1] === 'hidden' && after[1] === 'visible' && before[2] && after[2] && before[3] && after[3], JSON.stringify([before, after]));
    }
    await wide.context().close();
  }
  const framed = await open('admin', 1280);
  const counted = [], said = [];
  framed.on('request', (r) => { if (r.url().includes('/api/count')) counted.push(r.url()); });
  framed.on('console', (m) => { if (m.type() === 'error') said.push(m.text()); });
  await framed.goto(BASE + '/admin/home');
  await framed.waitForFunction(() => document.querySelector('iframe[data-home-preview]')?.contentDocument?.querySelector('h1'), null, { timeout: 15000 }).catch(() => {});
  await framed.waitForTimeout(1500);
  const inside = await framed.evaluate(() => { const d = document.querySelector('iframe[data-home-preview]').contentDocument; return [!!d?.querySelector('h1'), d?.querySelectorAll('script').length]; });
  check('the website picture shows the home page, holds no script, counts nothing and reports no error', inside[0] && inside[1] === 0 && !counted.length && !said.length, JSON.stringify([inside, counted, said]));
  await framed.context().close();

  // Keyboard: skip link first, More opens, Escape closes and returns, no scroll jump.
  await page.goto(BASE + '/admin/home');
  await page.keyboard.press('Tab');
  check('the skip link comes first', await page.evaluate(() => document.activeElement.classList.contains('skip')));
  const more = page.locator('.nd-bar-more summary');
  await more.focus();
  const y = await page.evaluate(() => scrollY);
  await page.keyboard.press('Enter');
  check('More opens the full menu from the keyboard', await page.locator('.nd-sheet-more a[href="/admin/settings"]').isVisible() && await page.locator('.nd-sheet-more a[href="/admin/roles"]').isVisible());
  await page.keyboard.press('Tab');
  check('...focus goes into it', await page.evaluate(() => !!document.activeElement.closest('.nd-sheet-more')));
  await page.keyboard.press('Escape');
  check('...Escape closes it and goes back to the button, without a jump', await page.evaluate((y) => document.activeElement === document.querySelector('.nd-bar-more summary') && !document.querySelector('.nd-bar-more details').open && scrollY === y, y));
  check('Home is marked as the current page', await page.locator('.nd-bar-home a[aria-current="page"]').count() === 1);
  await page.locator('.nd-bar-new summary').click();
  check('New opens the ways to start', await page.locator('.nd-sheet-new button').first().isVisible());
  if (shots) await page.screenshot({ path: path.join(shots, 'new-menu-390.png') });
  await page.locator('main h1').click();
  check('a press elsewhere closes it', !(await page.locator('.nd-bar-new details').evaluate((d) => d.open)));
  await page.context().close();

  // Without JavaScript.
  page = await open('writer', 390, { javaScriptEnabled: false });
  await page.goto(BASE + '/admin/home');
  await page.locator('.nd-bar-more summary').click();
  check('no JavaScript: More opens', await page.locator('.nd-sheet-more a[href="/admin/my-work"]').isVisible());
  await page.locator('.nd-bar-more summary').click();
  await page.locator('.nd-bar-new summary').click();
  const drafts = one('SELECT COUNT(*) n FROM drafts').n;
  await Promise.all([page.waitForURL(/\/admin\/drafts\/\d+/), page.locator('.nd-sheet-new button').first().click()]);
  check('no JavaScript: New starts a story', one('SELECT COUNT(*) n FROM drafts').n === drafts + 1);
  run('DELETE FROM drafts WHERE id = (SELECT MAX(id) FROM drafts)');
  await page.goto(BASE + '/admin/home');
  await page.locator('.nd-bar-more summary').click();
  await Promise.all([page.waitForURL(/\/admin\/my-work/), page.getByRole('button', { name: 'Back to the current dashboard' }).locator('visible=true').click()]);
  check('no JavaScript: back to the current dashboard', one('SELECT new_dashboard n FROM users WHERE id = ?', P.writer.id).n === 0);
  await Promise.all([page.waitForURL(/\/admin\/home/), page.getByRole('button', { name: 'Try the new dashboard' }).click()]);
  check('no JavaScript: and try the new one', one('SELECT new_dashboard n FROM users WHERE id = ?', P.writer.id).n === 1);
  await page.context().close();

  if (shots) {
    for (const width of [390, 1280]) {
      for (const [who, url, name] of [['admin', '/admin/home', 'home-admin'], ['writer', '/admin/home', 'home-contributor'], ['admin', '/admin/published', 'old-page'], ['admin', '/admin/settings', 'settings'], ['admin', `/admin/drafts/${draftId}`, 'editor']]) {
        page = await open(who, width);
        await page.goto(BASE + url);
        await page.screenshot({ path: path.join(shots, `${name}-${width}.png`), fullPage: name.startsWith('home') || name === 'settings' });
        if (name === 'home-admin') {
          await page.locator(width < 1024 ? '.nd-bar-more summary' : '.nd-new summary').click();
          await page.screenshot({ path: path.join(shots, `${width < 768 ? 'phone-menu' : 'new-menu'}-${width}.png`) });
        }
        await page.context().close();
      }
    }
  }
  await b.close();
}

try {
  seed(dataDir, ROOT);
  fill();
  if (!(await start(ROOT, PORT, dataDir))) throw new Error('the server did not start: ' + logs.join(''));
  section('menu, pages and addresses'); await agreement();
  section('the switch and the frame'); await theSwitch();
  section('switched off'); await unchanged();
  section('browser'); await browser();
  const bad = logs.join('').split('\n').filter((l) => /TypeError|\[ERROR\]|uncaught|SQLite error/i.test(l));
  check('the servers logged no errors', bad.length === 0, bad.slice(0, 3).join(' | '));
} catch (err) {
  fails++;
  console.log('FAIL  the suite stopped: ' + (err?.stack || err));
} finally {
  for (const s of servers) s.kill();
  db?.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
