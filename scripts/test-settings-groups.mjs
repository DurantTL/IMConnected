#!/usr/bin/env node
// Settings in eight groups, with search (issue #254), against the BUILT server: every built-in role, single-permission
// roles, extras and "See the dashboard as this role"; every settings screen reachable in both dashboards; search never
// names a screen the person can't open; every searched address and anchor exists; every settings screen in the menu is in
// a group. Throwaway DATA_DIR, synthetic data only, no network.
//   npm run build
//   node scripts/test-settings-groups.mjs      # from the repo root; PORT (default 17540)
// Browser checks need Playwright: PLAYWRIGHT_ROOT (default /opt/node-tools), CHROMIUM_PATH. SHOTS=<folder> saves screenshots.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { createServer } from 'vite';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 17540);
const BASE = `http://localhost:${PORT}`;
const AUTH_SECRET = 'synthetic-settings-groups-' + 's'.repeat(40);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-settings-'));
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
const SINGLES = [['stories.edit', 'all'], ['stories.publish', 'all'], ['stories.publish', 'sections'], ['stories.reject', 'all'], ['calendar.view', 'all'], ['media.use', 'all'], ['media.manage', 'all'], ['author.manage', 'all'], ['church.manage', 'all'], ['topic.manage', 'all'], ['issue.manage', 'all'], ['page.manage', 'all'], ['navigation.manage', 'all'], ['sections.manage', 'all'], ['homepage.manage', 'all'], ['chrome.manage', 'all'], ['appearance.manage', 'all'], ['backups.manage', 'all'], ['editors.view', 'all'], ['people.manage', 'all'], ['roles.manage', 'all'], ['activity.view', 'all'], ['security.manage', 'all'], ['organization.manage', 'all'], ['guide.manage', 'all'], ['redirects.manage', 'all']];
function seed(dir, root) {
  db = openDatabase(dir);
  runMigrations(db, readMigrationsFromDir(path.join(root, 'src/lib/db/migrations')));
  run('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, 1)', 'git_adopted_at', '1');
  // Conferences or groups (#267) and the magazine (#269) start off; on here so their screens and guides are checked.
  run(`INSERT INTO feature_settings (id, version, config, updated_at) VALUES (1, 1, '{"on":["groups","magazine","familynotices","languages","designs","newsletters","social","visitors"]}', 1)`);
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

const navOf = (html) => html.split('aria-label="Editor navigation"')[1]?.split('</nav>')[0] ?? '';
const hrefs = (html) => [...html.matchAll(/<a[^>]*?href="([^"]*)"/g)].map((m) => unescape(m[1]));
const uniq = (a) => [...new Set(a)];
const mainOf = (html) => html.split('<main')[1]?.split('</main>')[0] ?? '';
const tabsOf = (html) => /<nav class="nd-tabs"[^>]*>([\s\S]*?)<\/nav>/.exec(html)?.[1] ?? '';

// ---------- people ----------
function fill() {
  person('admin', { role: 'admin', access: 'full' });
  person('editor', { access: 'full' });
  person('section', { access: 'section', sections: ['youth'] });
  person('writer');
  SINGLES.forEach(([p, s], i) => { const id = `custom-${i}`; customRole(id, [[p, s]]); person(`only ${p} ${s}`, { roleId: id, sections: s === 'sections' ? ['youth'] : [] }); });
  customRole('custom-bare', []);
  person('bare', { roleId: 'custom-bare' });
  person('extra', { extras: [['navigation.manage', 'grant', 'all', null], ['backups.manage', 'grant', 'all', Date.now() + DAY]] });
  person('expired', { extras: [['navigation.manage', 'grant', 'all', Date.now() - DAY]] });
  person('limited', { access: 'full', extras: [['calendar.view', 'remove', 'all', null]] });
  // Most people have a password, never used to sign in; the writer has none, so "Password" leads to "Set a password".
  for (const k of Object.keys(P).filter((k) => k !== 'writer')) run("INSERT INTO password_credentials (user_id, hash, updated_at) VALUES (?, 'synthetic-unused', 1)", P[k].id);
}

// What the issue asks for, written here on its own: which screen is in which group.
const GROUPS = [
  ['Your organization', ['/admin/organization', '/admin/sections', '/admin/groups', '/admin/languages', '/admin/navigation']],
  ['Brand and style guide', ['/admin/appearance', '/admin/header-footer', '/admin/style-guide']],
  ['People and roles', ['/admin/editors', '/admin/roles', '/admin/notices', '/admin/security']],
  ['Publishing', ['/admin/publishing-rules', '/admin/homepage']],
  ['Features', ['/admin/features', '/admin/magazine/sections', '/admin/family-notices/settings']],
  ['Google and search', ['/admin/google', '/admin/search', '/admin/redirects']],
  ['Connections', ['/admin/services', '/admin/newsletter-services', '/admin/social/connect', '/admin/audience/search/connect']],
  ['Backups and upkeep', ['/admin/backups', '/admin/storage', '/admin/audience/settings', '/admin/site-check', '/admin/audit']],
  ['Just for you', ['/admin/account', '/admin/profile']],
];
const SCREEN_URLS = GROUPS.flatMap((g) => g[1]);
const groupOf = (url) => GROUPS.find((g) => g[1].includes(url));
const h1s = (html) => (html.match(/<h1[\s>]/g) ?? []).length;
const marked = (html) => (navOf(html).match(/aria-current="page"/g) ?? []).length;
const headings = (html) => [...mainOf(html).matchAll(/<h2 id="set-(?!found)[^"]*"[^>]*>([^<]*)</g)].map((m) => unescape(m[1]));
const resultsOf = (html) => /<section class="nd-results"[^>]*>([\s\S]*?)<\/section>/.exec(html)?.[1] ?? '';
/** The page without what the person themselves typed into the box. */
const visible = (html) => html.replace(/(<input id="settings-q"[^>]*?) value="[^"]*"/, '$1');
const links = (html) => [...resultsOf(html).matchAll(/<a href="([^"]*)"[^>]*><span class="nd-row-text"><strong>([^<]*)</g)].map((m) => ({ href: unescape(m[1]), label: unescape(m[2]) }));
const search = (who, text, o) => get(who, `/admin/settings?q=${encodeURIComponent(text)}`, o);

const pages = new Map();
/** Why `href` leads nowhere for this person, or ''. */
async function broken(who, href, o) {
  const [url, anchor] = href.split('#');
  const key = `${who} ${url} ${JSON.stringify(o ?? {})}`;
  if (!pages.has(key)) pages.set(key, await get(who, url, o));
  const r = pages.get(key);
  if (r.status !== 200) return `${href}: ${r.status}`;
  return anchor && !new RegExp(`\\sid="${anchor}"`).test(r.text) ? `${href}: no such place on the page` : '';
}

// ---------- the tables ----------
let M;
const LABEL = new Map();
async function tables() {
  process.env.DATA_DIR = dataDir; // the menu asks which features are on
  const vite = await createServer({ configFile: false, logLevel: 'error', server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  try {
    const S = await vite.ssrLoadModule('/src/lib/settings-map.ts');
    const A = await vite.ssrLoadModule('/src/lib/admin-menu.ts');
    const P2 = await vite.ssrLoadModule('/src/lib/permissions.ts');
    M = { entries: S.SETTINGS };
    const admin = { id: 1, status: 'active', role: 'admin', access: 'full', sections: [], extras: [] };
    for (const i of A.newMenu(admin).find((g) => g.key === 'settings').items) LABEL.set(i.href, i.label);
    check('every screen has a name to look for', SCREEN_URLS.every((u) => LABEL.get(u)));
    const grouped = S.SETTINGS_GROUPS.flatMap((g) => g.keys);
    check('eight groups for the organization, in the issue’s order, and the person’s own apart', S.SETTINGS_GROUPS.filter((g) => !g.personal).map((g) => g.label).join('; ') === GROUPS.slice(0, 8).map((g) => g[0]).join('; ') && S.SETTINGS_GROUPS.filter((g) => g.personal).map((g) => g.keys.join()).join() === 'account,profile');
    check('no screen is in two groups', new Set(grouped).size === grouped.length);
    check('every screen of a group has its words, and no words are left over', uniq(grouped).sort().join() === Object.keys(S.SCREENS).sort().join(), `${grouped} / ${Object.keys(S.SCREENS)}`);
    check('every single setting belongs to a screen in a group', S.SETTINGS.every((e) => grouped.includes(e.screen)), S.SETTINGS.filter((e) => !grouped.includes(e.screen)).map((e) => e.label).join());
    // Screens of the menu that are work, not settings. A new menu screen is in this list or in a group.
    const WORK = ['my-work', 'calendar', 'drafts', 'announcements', 'events', 'published', 'authors', 'churches', 'topics', 'media', 'designs', 'magazine', 'newsletters', 'social', 'audience', 'issues', 'pages', 'family-notices'];
    const unplaced = A.adminMenu(admin).flatMap((g) => g.items).filter((i) => !WORK.includes(i.key) && !grouped.includes(i.key));
    check('every settings screen in the menu is in a group', unplaced.length === 0, unplaced.map((i) => i.key).join());
    const settings = A.newMenu(admin).find((g) => g.key === 'settings').items;
    check('an administrator’s Settings holds every grouped screen', settings.map((i) => i.key).sort().join() === uniq(grouped).filter((k) => k !== 'podcast').sort().join(), settings.map((i) => i.key).join()); // the podcast feed's screen is there only when its feature is on
    check('every settings screen keeps Settings marked in the menu', grouped.every((k) => A.newGroupOf(k, false) === 'settings'));
    const may = (a) => P2.can(admin, a);
    const own = settings.filter((i) => i.key === 'account');
    check('with only My account allowed, nothing else is ever found', ['footer', 'roles', 'session length', 'reply-to', 'logo', 'invite', 'e', 'a', 'password'].every((t) => S.findSettings(t, own, () => true).every((f) => f.href.startsWith('/admin/account'))));
    for (const t of ['', '   ', '*', '((', '"', '__proto__', 'constructor', 'x'.repeat(5000), 'zzzz']) check(`search takes ${JSON.stringify(t.slice(0, 20))}`, S.findSettings(t, settings, may).length === 0, S.findSettings(t, settings, may).map((f) => f.label).join());
    check('accents and capitals don’t matter', S.findSettings('FÓOTER', settings, may)[0]?.href === '/admin/header-footer');
  } finally {
    await vite.close();
  }
}

// ---------- every person ----------
async function everyone() {
  for (const who of Object.keys(P)) {
    setNew(who, true);
    const snap = snapshot();
    const index = await get(who, '/admin/settings');
    check(`${who}: Settings opens with one h1`, index.status === 200 && h1s(index.text) === 1 && marked(index.text) === 1, `${index.status} ${h1s(index.text)} ${marked(index.text)}`);
    const listed = hrefs(mainOf(index.text));
    const opens = [];
    for (const url of SCREEN_URLS) if ((await get(who, url)).status === 200) opens.push(url);
    check(`${who}: Settings lists exactly the settings screens that open`, listed.slice().sort().join() === opens.slice().sort().join(), `${listed} / ${opens}`);
    const want = GROUPS.filter((g) => g[1].some((u) => opens.includes(u))).map((g) => g[0]);
    check(`${who}: only groups with something in them are shown`, headings(index.text).join('; ') === want.join('; '), headings(index.text).join('; '));
    check(`${who}: nothing is "coming soon"`, !/coming soon|not yet/i.test(mainOf(index.text)));
    const hidden = SCREEN_URLS.filter((u) => !opens.includes(u));
    const names = (html) => hidden.filter((u) => new RegExp(`href="${u}([#?/"])`).test(html));
    check(`${who}: the page's source never names a hidden screen`, names(index.text).length === 0, names(index.text).join());
    // Nor its words, outside the groups' own titles ("People and roles").
    const said = visible(index.text).split('<main')[1].split('</main>')[0].replace(/<h2[^>]*>[^<]*<\/h2>/g, '')
      // "Magazine sections" (issue #269) is its own screen, not the site's Sections.
      .replace(/magazine sections|sections of the print magazine/gi, '');
    const told = hidden.filter((u) => new RegExp(`\\b${LABEL.get(u)}\\b`, 'i').test(said.replace(/<[^>]*>/g, ' ')));
    check(`${who}: the page's words never name a hidden screen`, told.length === 0, told.join());

    // The group's tabs, on every screen of it.
    for (const url of opens) {
      const r = await get(who, url);
      const tabs = tabsOf(r.text), [label, members] = groupOf(url);
      const in_ = hrefs(tabs).filter((h) => h !== '/admin/settings');
      check(`${who}: ${url} has its group's tabs`, tabs.includes(`>${label}</strong>`) && in_.join() === members.filter((u) => opens.includes(u)).join(), `${in_}`);
      const current = [...tabs.matchAll(/<a href="([^"]*)" aria-current="true"/g)].map((m) => m[1]);
      check(`${who}: ${url} has one current tab, one current menu page and one h1`, current.join() === url && marked(r.text) === 1 && h1s(r.text) === 1, `${current} ${marked(r.text)} ${h1s(r.text)}`);
      check(`${who}: ${url} tabs name nothing hidden`, names(tabs).length === 0, names(tabs).join());
    }

    // Search: every setting and screen by its own name.
    const found = new Map();
    for (const text of uniq([...M.entries.map((e) => e.label), 'session', 'email', 'password', 'footer', 'roles', 'backup', 'menu', 'sections', 'people', 'connections', 'log'])) {
      const r = await search(who, text);
      if (r.status !== 200) check(`${who}: search "${text}"`, false, String(r.status));
      for (const l of links(r.text)) found.set(l.href, l.label);
      const bad = links(r.text).filter((l) => !opens.includes(l.href.split('#')[0].replace(/\/(email|new)$/, '')));
      if (bad.length || names(visible(r.text)).length) check(`${who}: search "${text}" finds only what they may open`, false, `${bad.map((l) => l.href)} ${names(visible(r.text))}`);
      const leaked = M.entries.filter((e) => hidden.includes(e.href.split('#')[0].replace(/\/(email|new)$/, '')) && visible(r.text).includes(`>${e.label}<`));
      if (leaked.length) check(`${who}: search "${text}" names no hidden setting`, false, leaked.map((e) => e.label).join());
    }
    const dead = [];
    for (const href of found.keys()) { const why = await broken(who, href); if (why) dead.push(why); }
    check(`${who}: every one of ${found.size} search results leads to a real screen and place`, found.size > 0 && dead.length === 0, dead.join('; '));
    if (who === 'admin') {
      const missing = M.entries.filter((e) => !found.has(e.href));
      check('an administrator finds every setting in the table', missing.length === 0, missing.map((e) => e.label).join());
    }
    const invite = links((await search(who, 'invite someone')).text).some((l) => l.href === '/admin/editors#inv-name');
    check(`${who}: "Invite someone" is offered only to those who may`, invite === ['admin', 'only people.manage all'].includes(who));
    check(`${who}: looking around writes nothing`, snapshot() === snap);
  }
}

async function search_() {
  const EXAMPLES = { logo: '/admin/header-footer', 'quiet hours': '/admin/account#quiet_start', 'session length': '/admin/security#sec-lifetimeDays', footer: '/admin/header-footer', 'reply-to': '/admin/services/email#mail-settings', 'Reply To': '/admin/services/email#mail-settings', 'how long am I signed in': '/admin/security#sec-lifetimeDays', 'invite a new user': '/admin/editors#inv-name', homepage: '/admin/homepage', colours: '/admin/appearance', signin: '/admin/security', logout: '/admin/security', signout: '/admin/account#sess', 'e-mail': '/admin/notices', 'two-factor': '/admin/security#sec-freshMinutes', mfa: '/admin/account#rc', authenticator: '/admin/account#rc', 'reset password': '/admin/account#password', 'remove user': '/admin/editors', 'hide a category': '/admin/sections', 'turn off emails': '/admin/notices', 'stop emails': '/admin/account#nt', colour: '/admin/appearance', 'newsletter signup': '/admin/navigation#newsletter-signup' };
  for (const [text, href] of Object.entries(EXAMPLES)) {
    const r = await search('admin', text);
    check(`search "${text}" leads to ${href}`, links(r.text).some((l) => l.href === href), links(r.text).map((l) => l.href).join());
  }
  check('the check of places would catch a missing place or screen', !!(await broken('admin', '/admin/security#no-such-place')) && !!(await broken('admin', '/admin/no-such-screen')) && !(await broken('admin', '/admin/security#sec-idleHours')));
  const none = await search('admin', 'zebra crossing');
  check('nothing found says so and offers every group', resultsOf(none.text).includes('No setting matches') && headings(none.text).length === 9 && h1s(none.text) === 1, headings(none.text).join());
  for (const text of ['"><script>alert(1)</script>', "' OR 1=1 --", '<img src=x onerror=alert(1)>', '%', '\u0000', '__proto__', 'constructor', 'x'.repeat(4000), '‮gnp.exe']) {
    const r = await search('admin', text);
    check(`hostile search ${JSON.stringify(text.slice(0, 24))}`, r.status === 200 && !visible(r.text).includes('<script>alert') && !visible(r.text).includes('<img src=x') && h1s(r.text) === 1 && links(r.text).length === 0, `${r.status} ${links(r.text).length}`);
  }
  check('the box keeps at most 100 characters', /value="x{100}"/.test((await search('admin', 'x'.repeat(4000))).text));
  const repeated = await get('admin', '/admin/settings?q=footer&q=roles');
  check('a repeated q uses the first', links(repeated.text).some((l) => l.href === '/admin/header-footer'));

  // Addresses under a screen belong to its group.
  const role = 'editor';
  const SUB = [['/admin/services/email', '/admin/services'], [`/admin/roles?role=${role}`, '/admin/roles'], ['/admin/sections/new', '/admin/sections'], ['/admin/notices?kind=review', '/admin/notices']];
  for (const [url, screen] of SUB) {
    const r = await get('admin', url);
    check(`${url} has ${screen}'s group with that tab marked`, r.status === 200 && new RegExp(`href="${screen}" aria-current="true"`).test(tabsOf(r.text)) && h1s(r.text) === 1, `${r.status}`);
  }
}

async function around() {
  // Old addresses, in the current dashboard.
  setNew('admin', false);
  for (const url of [...SCREEN_URLS, '/admin/services/email', '/admin/sections/new']) {
    const r = await get('admin', url);
    check(`current dashboard: ${url} opens without tabs`, r.status === 200 && !r.text.includes('nd-tabs'), `${r.status}`);
  }
  const gone = await get('admin', '/admin/settings?q=footer');
  check('not switched: Settings goes to the usual start', gone.status === 302 && gone.loc === '/admin', `${gone.status} ${gone.loc}`);
  setNew('admin', true);
  check('signed out, a search goes to sign-in', (await get(null, '/admin/settings?q=footer')).status === 302);
  const jar = {};
  await get(null, '/admin/settings?q=footer', { jar });
  check('...and signing in leads back to Settings', (await get('admin', '/admin/login', { jar })).loc === '/admin/settings');

  // "See the dashboard as this role": every result there opens too, though adding a section doesn't.
  const sectionsRole = `custom-${SINGLES.findIndex(([p]) => p === 'sections.manage')}`;
  for (const [roleId, seen] of [[sectionsRole, ['/admin/sections']], ['contributor', ['/admin/account', '/admin/profile']], ['editor', ['/admin/account', '/admin/profile']]]) {
    const view = {};
    const started = await req('admin', 'POST', '/admin/roles', { action: 'view', role: roleId, page_user: String(P.admin.id) }, { jar: view });
    check(`see-as ${roleId} starts`, started.status === 303 && Object.keys(view).length > 0, `${started.status}`);
    const snap = snapshot();
    const index = await get('admin', '/admin/settings', { jar: view });
    const listed = hrefs(mainOf(index.text));
    check(`see-as ${roleId}: Settings holds that role's screens`, index.status === 200 && seen.every((u) => listed.includes(u)) && !listed.includes('/admin/roles') && !listed.includes('/admin/security'), listed.join());
    for (const text of ['session length', 'reply-to', 'invite someone', 'roles']) {
      const r = await search('admin', text, { jar: view });
      check(`see-as ${roleId}: "${text}" finds nothing of the administrator's`, r.status === 200 && links(r.text).every((l) => listed.includes(l.href.split('#')[0])), links(r.text).map((l) => l.href).join());
    }
    for (const text of ['section', 'account', 'password']) {
      const dead = [];
      for (const l of links((await search('admin', text, { jar: view })).text)) { const r = await get('admin', l.href.split('#')[0], { jar: view }); if (r.status !== 200) dead.push(`${l.href} ${r.status}`); }
      check(`see-as ${roleId}: every result for "${text}" opens`, dead.length === 0, dead.join());
    }
    check(`see-as ${roleId}: the search form is a plain GET and still works`, index.text.includes('method="get" action="/admin/settings"'));
    const account = await get('admin', '/admin/account', { jar: view });
    check(`see-as ${roleId}: tabs on My account`, hrefs(tabsOf(account.text)).includes('/admin/profile') && !hrefs(tabsOf(account.text)).includes('/admin/roles'));
    check(`see-as ${roleId}: nothing is written`, snapshot() === snap);
  }
}

// ---------- the browser ----------
async function browser() {
  const root = process.env.PLAYWRIGHT_ROOT || '/opt/node-tools';
  let pw;
  try { pw = createRequire(path.join(root, 'x.js'))('playwright'); } catch { check('Playwright is available', false, root); return; }
  const b = await pw.chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium', args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  const open = async (who, width, extra = {}) => {
    const c = await b.newContext({ viewport: { width, height: 800 }, ...extra });
    await c.addCookies([{ name: '__Host-imc_session', value: P[who].token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
    return c.newPage();
  };
  const shots = process.env.SHOTS;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  setNew('admin', true); setNew('section', true);
  const problems = [];
  const over = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  for (const width of [360, 390, 768, 1024, 1280]) {
    const page = await open('admin', width);
    page.on('pageerror', (e) => problems.push(e.message));
    for (const url of ['/admin/settings', '/admin/settings?q=email', '/admin/settings?q=zebra', ...SCREEN_URLS, '/admin/services/email']) {
      await page.goto(BASE + url);
      // On a screen, what the tabs add: the screen's own width with and without them.
      const wide = await over(page);
      const without = url.startsWith('/admin/settings') ? 0 : await page.evaluate(() => { const n = document.querySelector('.nd-tabs'); if (n) n.style.display = 'none'; const w = document.documentElement.scrollWidth - innerWidth; if (n) n.style.display = ''; return w; });
      check(`${width}px ${url}: no sideways scrolling${url.startsWith('/admin/settings') ? '' : ' from the tabs'}`, wide <= Math.max(0, without), `${wide} ${without}`);
  // A mouse on a wide window gets the smaller scale of issue #349 (32px); touch, phones and narrow windows keep 44px.
      const small = await page.evaluate(() => [...document.querySelectorAll('.nd-tabs a, .nd-find input, .nd-find button, .nd-results a, .nd-settings a')].map((e) => { const r = e.getBoundingClientRect(); const min = (document.body.classList.contains('nd') && matchMedia('(min-width: 1024px) and (pointer: fine)').matches ? 31.5 : 43.5); return r.width < min || r.height < min ? `${e.textContent.trim()} ${r.width}x${r.height}` : ''; }).filter(Boolean));
      check(`${width}px ${url}: targets are large enough`, small.length === 0, small.join('; '));
    }
    await page.context().close();
  }
  check('no script errors', problems.length === 0, problems.join('; '));

  // Keyboard, without JavaScript.
  let page = await open('admin', 390, { javaScriptEnabled: false });
  await page.goto(BASE + '/admin/settings');
  await page.locator('#settings-q').focus();
  await page.keyboard.type('quiet hours');
  await Promise.all([page.waitForURL(/q=quiet/), page.keyboard.press('Enter')]);
  const hit = page.locator('.nd-results a', { hasText: 'Quiet hours' });
  await hit.focus();
  await Promise.all([page.waitForURL(/\/admin\/account/), page.keyboard.press('Enter')]);
  check('no JavaScript, keyboard: search, then the place', page.url().endsWith('#quiet_start') && await page.locator('#quiet_start').evaluate((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }), page.url());
  await page.locator('.nd-tabs a', { hasText: 'My profile' }).focus();
  await Promise.all([page.waitForURL(/\/admin\/profile/), page.keyboard.press('Enter')]);
  await page.goto(BASE + '/admin/settings?q=invite');
  await Promise.all([page.waitForURL(/\/admin\/editors/), page.locator('.nd-results a', { hasText: 'Invite someone' }).click()]);
  check('"Invite someone" opens the closed form', await page.locator('#inv-name').isVisible());
  await page.goBack(); await page.goto(BASE + '/admin/profile');
  check('no JavaScript: a tab opens its screen', await page.locator('.nd-tabs a[aria-current]').textContent() === 'My profile');
  await page.context().close();

  if (shots) {
    for (const width of [390, 1280]) {
      for (const [who, url, name] of [['admin', '/admin/settings', 'settings'], ['admin', '/admin/roles', 'screen-with-tabs'], ['admin', '/admin/settings?q=email', 'search'], ['section', '/admin/settings', 'section-editor'], ['section', '/admin/account', 'section-editor-account']]) {
        page = await open(who, width);
        await page.goto(BASE + url);
        await page.screenshot({ path: path.join(shots, `${name}-${width}.png`), fullPage: name !== 'screen-with-tabs' && name !== 'section-editor-account' });
        await page.context().close();
      }
    }
  }
  await b.close();
}

try {
  seed(dataDir, ROOT);
  fill();
  section('the tables'); await tables();
  if (!(await start(ROOT, PORT, dataDir))) throw new Error('the server did not start: ' + logs.join(''));
  section('every person'); await everyone();
  section('search'); await search_();
  section('around'); await around();
  section('browser'); await browser();
  const bad = logs.join('').split('\n').filter((l) => /TypeError|\[ERROR\]|uncaught|SQLite error/i.test(l));
  check('the server logged no errors', bad.length === 0, bad.slice(0, 3).join(' | '));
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
