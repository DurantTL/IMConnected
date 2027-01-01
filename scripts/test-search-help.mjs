#!/usr/bin/env node
// Quick search and Help of the new dashboard (issue #253), against the BUILT server: for every built-in role, single
// permission roles, extras and "See the dashboard as this role", search and Help name nothing the person can't open;
// every guide's address and #id exists; no script means plain pages; the dialog asks only while someone types; Ctrl+K
// leaves the editors' words alone; the tour. Throwaway DATA_DIR, synthetic data only, no network.
//   npm run build
//   node scripts/test-search-help.mjs      # from the repo root; PORT (default 19530)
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
const PORT = Number(process.env.PORT || 19530);
const BASE = `http://localhost:${PORT}`;
const AUTH_SECRET = 'synthetic-search-help-' + 's'.repeat(40);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-searchhelp-'));
const dataDir = path.join(scratch, 'data');
let passes = 0, fails = 0, db, server;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (sql, ...a) => db.prepare(sql).all(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const add = (sql, ...a) => Number(run(sql, ...a).lastInsertRowid);
const sha = (v) => createHash('sha256').update(v).digest('hex');
const unescape = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// ---------- data ----------
const P = {};
const DAY = 86400000;
function person(key, { role = 'editor', access = 'contributor', sections = [], roleId = null, extras = [], newDashboard = true } = {}) {
  const now = Date.now();
  const id = add('INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', `${key}@synthetic.invalid`, `Synthetic ${key}`, role, access, 'active', now, now, now);
  if (roleId) run('UPDATE users SET role_id = ? WHERE id = ?', roleId, id);
  for (const s of sections) run('INSERT INTO user_sections (user_id, section) VALUES (?, ?)', id, s);
  for (const [permission, effect, scope, ends] of extras) run('INSERT INTO user_permissions (user_id, permission, effect, scope, ends_at, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, permission, effect, scope, ends, now);
  const token = randomBytes(32).toString('base64url');
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', sha(token), id, now, now, now + DAY, now);
  run('UPDATE users SET new_dashboard = ? WHERE id = ?', newDashboard ? 1 : 0, id);
  P[key] = { id, token };
}
function customRole(id, grants) {
  run('INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES (?, ?, 0, 1, 1, 1)', id, `Synthetic ${id}`);
  for (const [p, s] of [['stories.write', 'all'], ...grants]) run('INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES (?, ?, ?)', id, p, s);
}
const SINGLES = [['stories.edit', 'all'], ['stories.publish', 'all'], ['stories.publish', 'sections'], ['stories.reject', 'all'], ['calendar.view', 'all'], ['media.use', 'all'], ['media.manage', 'all'], ['author.manage', 'all'], ['church.manage', 'all'], ['topic.manage', 'all'], ['issue.manage', 'all'], ['page.manage', 'all'], ['navigation.manage', 'all'], ['sections.manage', 'all'], ['homepage.manage', 'all'], ['chrome.manage', 'all'], ['appearance.manage', 'all'], ['backups.manage', 'all'], ['editors.view', 'all'], ['people.manage', 'all'], ['roles.manage', 'all'], ['activity.view', 'all'], ['security.manage', 'all']];

const D = {};
let stamp = 1000;
function draft(title, { by = null, s = 'news', source = 'editor', status = 'new', body = 'A made-up sample body long enough to be read.', email = null, review = 'submitted' } = {}) {
  stamp += 10;
  return add(`INSERT INTO drafts (status, source, title, dek, section, area, body, review_state, created_at, created_by, updated_at, submitter_name, submitter_email)
    VALUES (?, ?, ?, 'A made-up summary.', ?, ?, ?, ?, ?, ?, ?, ?, ?)`, status, source, title, s, s === 'news' ? 'conference' : s === 'youth' ? 'youth' : '', body, review, stamp, by, stamp, email ? 'Sam Sample' : null, email);
}
function fill() {
  person('admin', { role: 'admin', access: 'full' });
  person('editor', { access: 'full' });
  person('section', { access: 'section', sections: ['youth'] });
  person('writer');
  person('other');
  person('old', { access: 'full', newDashboard: false });
  SINGLES.forEach(([p, s], i) => { const id = `custom-${i}`; customRole(id, [[p, s]]); person(`only ${p} ${s}`, { roleId: id, sections: s === 'sections' ? ['youth'] : [] }); });
  customRole('custom-own', [['stories.edit', 'own'], ['stories.publish', 'own'], ['stories.reject', 'own']]);
  person('own', { roleId: 'custom-own' });
  customRole('custom-bare', []);
  person('bare', { roleId: 'custom-bare' });
  person('extra', { extras: [['navigation.manage', 'grant', 'all', null], ['backups.manage', 'grant', 'all', Date.now() + DAY]] });
  person('limited', { access: 'full', extras: [['calendar.view', 'remove', 'all', null]] });
  D.mine = draft('Zephyr writer picnic', { by: P.writer.id, review: 'draft' });
  D.theirs = draft('Zephyr other secret', { by: P.other.id });
  D.youth = draft('Zephyr youth rally', { s: 'youth', source: 'form', email: 'hidden-zephyr@synthetic.invalid', body: 'Made-up words with a quokka in them, long enough.' });
  D.news = draft('Zephyr news note', { source: 'form' });
  D.rejected = draft('Zephyr rejected thing', { status: 'rejected' });
  for (let i = 1; i <= 12; i++) draft(`Plentiful made-up item ${i}`, { source: 'form' });
  draft('Campfire plans', { source: 'form' });
  // A live story whose open draft has a new title: found first by either.
  add(`INSERT INTO stories (slug, title, dek, section, area, author, church, date, body, status, source, published_at, updated_at) VALUES ('lighthouse-tale', 'Lighthouse tale', 'x', 'news', 'conference', '', '', '2026-01-05', 'Made-up words.', 'live', 'editor', 1000, 1000)`);
  run("UPDATE drafts SET slug = 'lighthouse-tale' WHERE id = ?", draft('Renamed piece', { source: 'form' }));
  for (let i = 1; i <= 45; i++) draft(`Made-up filler ${i}`, { source: 'form', body: 'A made-up body that names a campfire, a lighthouse and something renamed in passing.' });
  draft('Heading sample', { source: 'form', body: '## nd find\n\nMade-up words.\n\n## nd help\n\nMore made-up words.' });
  draft('Percent 100% sure', { source: 'form' });
  draft('<img src=x onerror=alert(1)> Zephyr markup', { source: 'form' });
}

// ---------- server and requests ----------
async function start() {
  server = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: ROOT,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: dataDir, SITE_URL: BASE, AUTH_SECRET, RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', SCHEDULE_CHECK_MS: '3600000', PHOTO_TWINS_DELAY_MS: '3600000', NO_PROXY: 'localhost,127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => logs.push(String(d)));
  server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { await fetch(`${BASE}/admin/login`); return true; } catch { await sleep(200); } }
  return false;
}
async function req(who, method, url, fields, { jar = {}, headers = {} } = {}) {
  const cookies = [who ? `__Host-imc_session=${P[who].token}` : '', ...Object.entries(jar).map(([k, v]) => `${k}=${v}`)].filter(Boolean).join('; ');
  const h = { ...(cookies ? { Cookie: cookies } : {}), ...headers };
  if (method !== 'GET') h.Origin = BASE;
  let body;
  if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' });
  for (const c of res.headers.getSetCookie()) { const [pair] = c.split(';'); const i = pair.indexOf('='); if (/max-age=0/i.test(c) || i === pair.length - 1) delete jar[pair.slice(0, i)]; else jar[pair.slice(0, i)] = pair.slice(i + 1); }
  return { status: res.status, text: await res.text(), loc: res.headers.get('location') ?? '' };
}
const get = (who, url, o) => req(who, 'GET', url, undefined, o);
const api = async (who, text, o) => { const r = await get(who, `/api/admin/find?q=${encodeURIComponent(text)}`, o); return { ...r, data: r.status === 200 ? JSON.parse(r.text) : null }; };
const items = (data, id) => data.groups.find((g) => g.id === id)?.items ?? [];
const all = (data) => data.groups.flatMap((g) => g.items);
const snapshot = () => sha(JSON.stringify(q("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('sessions', 'app_state', 'sqlite_sequence') AND name NOT LIKE 'stories_fts%' ORDER BY name").map((t) => [t.name, q(`SELECT * FROM "${t.name}"`)])));
const mainOf = (html) => html.split('<main')[1]?.split('</main>')[0] ?? '';
const guidesOf = (html) => [...mainOf(html).matchAll(/<details class="nd-guide" id="g-([^"]+)"[^>]*>([\s\S]*?)<\/details>/g)].map((m) => ({
  id: m[1],
  title: unescape(/<summary>([^<]*)</.exec(m[2])[1]),
  steps: [...m[2].matchAll(/<li>([\s\S]*?)<\/li>/g)].map((x) => unescape(x[1])),
  href: unescape(/<a class="cms-btn secondary" href="([^"]*)"/.exec(m[2])?.[1] ?? ''),
}));

/** Why `href` does not lead there for this person, or ''. */
const seen = new Map();
async function broken(who, href, o) {
  const [url, hash] = href.split('#');
  const key = `${who} ${url} ${JSON.stringify(o?.jar ?? '')}`;
  if (!seen.has(key)) seen.set(key, await get(who, url, o));
  const res = seen.get(key);
  if (res.status !== 200) return `${href} answers ${res.status}`;
  return hash && !res.text.includes(`id="${hash}"`) ? `${href} has no #${hash}` : '';
}

// The names of screens, as guide text would say them, and where each lives: written here on its own.
const NAMED = [
  [/\bunder Content\b/i, '/admin/content'], [/\bReview\b(?! changes| the new section| & publish)/, '/admin/review'], [/\bCalendar\b/, '/admin/calendar'],
  [/\bphoto library\b|“Choose from library”/i, '/admin/media'], [/\bMy work\b/, '/admin/my-work'], [/\bSettings\b/, '/admin/settings'],
  [/\bNewsletter issues\b/, '/admin/issues'], [/\bAuthors\b/, '/admin/authors'], [/\bChurches\b/, '/admin/churches'],
  [/\bPages\b/, '/admin/pages'], [/\bPeople\b/, '/admin/editors'], [/\bRoles\b/, '/admin/roles'], [/\bBackups\b/, '/admin/backups'],
  [/\bAppearance\b/, '/admin/appearance'], [/\bHome page layout\b/, '/admin/homepage'], [/\bWebsite menu\b/, '/admin/navigation'],
];
async function checkGuides(who, o, tag = who) {
  const page = await get(who, '/admin/help', o);
  check(`${tag}: Help opens`, page.status === 200);
  const guides = guidesOf(page.text);
  for (const g of guides) {
    if (g.href) { const why = await broken(who, g.href, o); check(`${tag}: guide ${g.id} takes you there`, !why, why); }
    for (const [re, url] of NAMED) if (re.test(`${g.title} ${g.steps.join(' ')}`)) { const why = await broken(who, url, o); check(`${tag}: guide ${g.id} names only what they can open (${url})`, !why, why); }
  }
  return guides;
}

async function run_() {
  db = openDatabase(dataDir);
  runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  run('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, 1)', 'git_adopted_at', '1');
  // Conferences or groups (#267) and the magazine (#269) start off; on here so their screens and guides are checked.
  run(`INSERT INTO feature_settings (id, version, config, updated_at) VALUES (1, 1, '{"on":["groups","magazine","familynotices","languages","designs","newsletters","social","visitors"]}', 1)`);
  fill();
  if (!(await start())) throw new Error('server did not start\n' + logs.join(''));
  const everyone = Object.keys(P).filter((k) => k !== 'old');
  const before = snapshot();

  section('the guides');
  const vite = await createServer({ configFile: false, server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  let GUIDES;
  try { ({ GUIDES } = await vite.ssrLoadModule('/src/lib/help-guides.ts')); } finally { await vite.close(); }
  check('guide ids are unique', new Set(GUIDES.map((g) => g.id)).size === GUIDES.length);
  check('a missing #id is caught', /has no #nowhere/.test(await broken('admin', '/admin/account#nowhere')));
  check('a missing address is caught', /answers 404/.test(await broken('admin', '/admin/nowhere')));
  for (const g of GUIDES) { const why = await broken('admin', g.href); check(`guide ${g.id}: its address and #id exist`, !why, why); }
  const adminGuides = await checkGuides('admin');
  check('an administrator is shown every guide but the writers-only one', adminGuides.length === GUIDES.filter((g) => !g.id.startsWith('type-')).length - 1 && !adminGuides.some((g) => g.id === 'submit' || g.id.startsWith('type-')), `${adminGuides.length} of ${GUIDES.length}`); // the content types start off (issue #259)
  const shown = new Map([['admin', adminGuides]]);
  for (const who of everyone.filter((k) => k !== 'admin')) shown.set(who, await checkGuides(who));
  const ids = (who) => shown.get(who).map((g) => g.id);
  check('a writer: writing and sending in, no publishing or people', ids('writer').includes('submit') && !['publish', 'send-back', 'unpublish', 'fix-live', 'invite', 'roles', 'backups', 'menu', 'pages'].some((i) => ids('writer').includes(i)), ids('writer').join());
  check('a role with only publishing has no reject step', !JSON.stringify(shown.get('only stories.publish all')).includes('Reject draft') && JSON.stringify(shown.get('editor')).includes('Reject draft'));
  check('who publishes only their own work is told how, and not to send it in', ['publish-own', 'fix-live', 'unpublish'].every((i) => ids('own').includes(i)) && !['submit', 'publish', 'send-back'].some((i) => ids('own').includes(i)) && JSON.stringify(shown.get('own')).includes('Reject draft'), ids('own').join());
  check('an editor is told how to publish their own story', ids('editor').includes('publish-own') && !ids('writer').includes('publish-own'));
  // Every “quoted” name is somewhere in the dashboard's own source, so a renamed button can't leave a wrong guide.
  const source = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? source(`${dir}/${f.name}`) : /\.(astro|ts|js)$/.test(f.name) && !['help-guides.ts', 'help.astro', 'new-find.js', 'settings-map.ts'].includes(f.name) ? [fs.readFileSync(path.join(ROOT, dir, f.name), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')] : []));
  const code = ['src/pages/admin', 'src/components', 'src/lib', 'src/scripts'].flatMap(source).join('\n').replace(/&rsquo;/g, '’').replace(/&amp;/g, '&');
  const word = (w) => new RegExp(`(^|[>'"\`}:]|\\n)\\s*${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w])`, 'm');
  check('a name no screen has is caught', !word('Publish everything').test(code));
  for (const g of GUIDES) for (const st of g.steps) for (const [, w] of (st.text ?? st).matchAll(/“([^”]+)”/g)) check(`guide ${g.id}: “${w}” is on a screen`, word(w).test(code));
  check('an extra right adds its guide', ids('extra').includes('menu') && ids('extra').includes('backups') && !ids('writer').includes('menu'));
  check('a right taken away removes its guide', !ids('limited').includes('calendar') && ids('editor').includes('calendar'));
  check('the screen you are on comes first', guidesOf((await get('admin', '/admin/help?on=backups')).text)[0]?.id === 'backups' && guidesOf((await get('admin', '/admin/help?on=review')).text)[0]?.id === 'publish');
  check('an unknown screen changes nothing', guidesOf((await get('admin', '/admin/help?on=%3Cx%3E')).text).length === adminGuides.length);
  const found = guidesOf((await get('admin', '/admin/help?q=alt+text')).text);
  check('guides are searched by everyday words', found.length === 1 && found[0].id === 'add-photos', found.map((g) => g.id).join());
  check('no match is said', (await get('admin', '/admin/help?q=quokka')).text.includes('No guide matches'));
  check('a guide a person lacks is not found by searching', guidesOf((await get('writer', '/admin/help?q=invite+someone')).text).length === 0 && guidesOf((await get('admin', '/admin/help?q=invite+someone')).text).length === 1);
  const home = (await get('writer', '/admin/calendar')).text;
  check('Help knows the screen it was opened from', home.includes('href="/admin/help?on=calendar"'));

  section('search results');
  for (const who of everyone) {
    for (const words of ['zephyr', 'password', 'people', 'backup', 'new', 'review', 'a', 'page', 'photo']) {
      const r = await api(who, words);
      if (r.status !== 200) { check(`${who}: search ${words}`, false, String(r.status)); continue; }
      for (const item of all(r.data)) {
        if (!item.href?.startsWith('/admin')) continue;
        const why = await broken(who, item.href);
        check(`${who}: "${words}" names only what opens (${item.href})`, !why, why);
      }
    }
  }
  const titles = async (who, words) => items((await api(who, words)).data, 'stories').map((i) => i.label);
  const writer = await titles('writer', 'zephyr');
  check('a writer finds only their own draft', JSON.stringify(writer) === '["Zephyr writer picnic"]', writer.join());
  const sect = await titles('section', 'zephyr');
  check('a section editor finds their section only', JSON.stringify(sect) === '["Zephyr youth rally"]', sect.join());
  const editor = await titles('editor', 'zephyr');
  check('an editor finds them all, rejected left out', editor.length === 5 && !editor.includes('Zephyr rejected thing'), editor.join());
  const raw = (await get('admin', '/api/admin/find?q=quokka')).text;
  check('a match in the body gives the title only', raw.includes('Zephyr youth rally') && !raw.includes('quokka in them') && !raw.includes('synthetic.invalid') && !raw.includes('Sam Sample'), raw);
  const fire = (await api('editor', 'campfire')).data;
  check('a title match comes first, however many newer ones only mention it', items(fire, 'stories')[0].label === 'Campfire plans' && items(fire, 'stories').length === 8 && !!fire.more, items(fire, 'stories')[0].label);
  for (const w of ['lighthouse', 'renamed']) check(`a live story with a renamed draft comes first for "${w}"`, (await titles('editor', w))[0] === 'Lighthouse tale', (await titles('editor', w))[0]);
  check('contact details are never matched', (await titles('admin', 'hidden-zephyr')).length === 0 && (await titles('admin', 'Sam Sample')).length === 0);
  const many = (await api('editor', 'plentiful')).data;
  check('at most eight of a kind, and Content holds the rest without a count', items(many, 'stories').length === 8 && many.more === '/admin/content?q=plentiful' && !/\b12\b/.test(JSON.stringify(many.more)), JSON.stringify(many.more));
  check('LIKE characters are only characters', (await titles('editor', '100%')).join() === 'Percent 100% sure' && (await titles('editor', '%')).length === 1 && (await titles('editor', '_')).length === 0);
  check('quotes and long words are harmless', (await api('editor', "'; DROP TABLE drafts; --" + 'x'.repeat(5000))).status === 200);
  check('nothing asked, nothing answered', all((await api('admin', '  ')).data).length === 0);
  const made = (await api('writer', 'new')).data;
  check('actions are what New offers', items(made, 'actions').map((i) => i.label).join() === 'New story,New announcement,New event,Add a photo', JSON.stringify(items(made, 'actions')));
  check('a page is offered only to who manages pages', items((await api('admin', 'new page')).data, 'actions').some((i) => i.label === 'New page') && !items((await api('writer', 'new page')).data, 'actions').length);
  check('screens and settings', items((await api('admin', 'backup')).data, 'screens').length === 0 && items((await api('admin', 'backup')).data, 'settings').some((i) => i.href.startsWith('/admin/backups')) && items((await api('writer', 'backup')).data, 'settings').length === 0);
  check('the old dashboard has no search or Help', (await api('old', 'zephyr')).status === 404 && (await get('old', '/admin/find')).status === 302 && (await get('old', '/admin/help')).status === 302);
  const oldHome = (await get('old', '/admin')).text;
  check('the old dashboard is sent none of it', !/nd-find|nd-help|data-find|data-help|\/api\/admin\/find/.test(oldHome));
  check('signed out is refused', (await api(null, 'zephyr')).status === 401 && (await get(null, '/admin/find')).status === 302);
  check('another person on this computer gets no list', (await api('admin', 'zephyr', { headers: { 'X-Page-User': String(P.writer.id) } })).status === 409);
  check('only GET', (await req('admin', 'POST', '/api/admin/find', { q: 'x' })).status === 405);

  section('without JavaScript');
  const plain = (await get('writer', '/admin/find?q=zephyr')).text;
  check('the page gives the same results', mainOf(plain).includes('Zephyr writer picnic') && !plain.includes('other secret') && mainOf(plain).includes(`href="/admin/drafts/${D.mine}"`) && mainOf(plain).includes('1 result'));
  const start_ = mainOf((await get('writer', '/admin/find?q=new+story')).text);
  check('an action is a form post', start_.includes('action="/api/admin/drafts/new"') && start_.includes('name="kind" value="story"'));
  const markup = mainOf((await get('admin', '/admin/find?q=markup')).text);
  check('a title is text, never markup', markup.includes('&lt;img') && !markup.includes('<img src=x'));
  const top = (await get('writer', '/admin/content')).text;
  check('Search and Help are ordinary links', /<a class="nd-tool" href="\/admin\/find" data-find/.test(top) && /<a class="nd-tool" href="\/admin\/help\?on=content" data-help/.test(top));
  check('the tour is not offered', /<button[^>]*data-tour hidden/.test((await get('writer', '/admin/help')).text));
  check('search and Help changed nothing', snapshot() === before);

  section('see the dashboard as a role');
  const roles = q('SELECT id, version FROM roles ORDER BY id').filter((r) => ['contributor', 'editor', 'custom-bare'].includes(r.id));
  for (const role of roles) {
    const jar = {};
    const r = await req('admin', 'POST', '/admin/roles', { action: 'view', role: role.id, version: role.version, page_user: P.admin.id }, { jar });
    if (!Object.keys(jar).length) { check(`view as ${role.id} starts`, false, `${r.status} ${r.loc}`); continue; }
    const o = { jar };
    const guides = await checkGuides('admin', o, `as ${role.id}`);
    check(`as ${role.id}: no people or backup guides`, !guides.some((g) => ['invite', 'roles', 'backups'].includes(g.id)), guides.map((g) => g.id).join());
    for (const words of ['zephyr', 'new', 'people', 'backup', 'password']) {
      const res = await api('admin', words, o);
      check(`as ${role.id}: search answers`, res.status === 200, String(res.status));
      if (!res.data) continue;
      check(`as ${role.id}: nothing to start`, items(res.data, 'actions').length === 0);
      for (const item of all(res.data)) if (item.href?.startsWith('/admin')) { const why = await broken('admin', item.href, o); check(`as ${role.id}: "${words}" names only what opens (${item.href})`, !why, why); }
    }
    check(`as ${role.id}: the plain page opens`, (await get('admin', '/admin/find?q=zephyr', o)).status === 200);
  }
  check('the read-only view changed nothing', snapshot() === before);

  await browser();
}

async function browser() {
  let chromium;
  try { ({ chromium } = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || '/opt/node-tools', 'package.json'))('playwright')); } catch { console.log('SKIP  browser checks (no Playwright)'); return; }
  section('in the browser');
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
  const problems = [], asked = [];
  const open = async (who, width, extra = {}) => {
    const context = await b.newContext({ viewport: { width, height: 800 }, ...extra });
    await context.addCookies([{ name: '__Host-imc_session', value: P[who].token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
    const page = await context.newPage();
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
    page.on('request', (r) => { if (r.url().includes('/api/admin/find')) asked.push(r.url()); });
    return page;
  };
  const shots = process.env.SHOTS;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }); };
  // A mouse on a wide window gets the smaller scale of issue #349 (32px); touch, phones and narrow windows keep 44px.
  const small = (page, sel) => page.$$eval(sel, (els) => els.filter((e) => e.getClientRects().length).map((e) => { const r = e.getBoundingClientRect(); return { t: e.textContent.trim().slice(0, 30), w: Math.round(r.width), h: Math.round(r.height) }; }).filter((r) => { const min = Math.ceil((document.body.classList.contains('nd') && matchMedia('(min-width: 1024px) and (pointer: fine)').matches ? 31.5 : 43.5)); return r.w < min || r.h < min; }));
  const wide = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const focused = (page) => page.evaluate(() => `${document.activeElement?.tagName} ${document.activeElement?.textContent?.trim().slice(0, 40)}`);
  const count = (page) => page.locator('#nd-find [role=status]').textContent();

  for (const width of [360, 390, 768, 1024, 1280]) {
    const page = await open('admin', width);
    await page.goto(`${BASE}/admin/content`);
    check(`${width}: Search and Help are visible`, (await page.isVisible('.adm-top [data-find]')) && (await page.isVisible('.adm-top [data-help]')));
    check(`${width}: 44px targets in the top bar`, (await small(page, '.adm-top .nd-tool')).length === 0, JSON.stringify(await small(page, '.adm-top .nd-tool')));
    check(`${width}: no sideways scrolling`, (await wide(page)) <= 0);
    asked.length = 0;
    await page.click('.adm-top [data-find]');
    await sleep(700);
    check(`${width}: the open dialog asks nothing by itself`, asked.length === 0 && (await page.isVisible('#nd-find-q')));
    await page.keyboard.type('zephyr', { delay: 20 });
    await page.waitForFunction(() => document.querySelector('#nd-find [data-find-results] a'));
    await sleep(600);
    check(`${width}: typing asks once it pauses`, asked.length === 1, asked.join());
    check(`${width}: the number is said`, (await count(page)) === '5 results', await count(page));
    check(`${width}: results: 44px, inside the window`, (await small(page, '#nd-find a, #nd-find button, #nd-find input')).length === 0 && (await page.$eval('#nd-find', (d) => d.scrollWidth <= d.clientWidth && d.getBoundingClientRect().right <= innerWidth && d.getBoundingClientRect().left >= 0)), JSON.stringify(await small(page, '#nd-find a, #nd-find button, #nd-find input')));
    check(`${width}: a title is text, never markup`, (await page.$$('#nd-find img')).length === 0);
    if (width === 390 || width === 1280) await shot(page, `search-${width}`);
    await page.keyboard.press('ArrowDown');
    const one = await focused(page);
    await page.keyboard.press('ArrowDown');
    const two = await focused(page);
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    check(`${width}: arrows move through results and back to the box`, one.startsWith('A ') && two !== one && (await page.evaluate(() => document.activeElement.id)) === 'nd-find-q', `${one} / ${two}`);
    await page.keyboard.press('Escape');
    check(`${width}: Escape closes and focus goes back`, !(await page.isVisible('#nd-find')) && (await page.evaluate(() => document.activeElement.matches('.adm-top [data-find]'))), await focused(page));

    await page.click('.adm-top [data-help]');
    if (width < 640) {
      await page.waitForURL(/\/admin\/help\?on=content/);
      check(`${width}: Help is a full page on a phone`, (await page.isVisible('main #help-body')) && (await wide(page)) <= 0);
    } else {
      await page.waitForSelector('#nd-help[open] .nd-guide');
      check(`${width}: Help is a panel`, page.url().endsWith('/admin/content') && (await page.$eval('#nd-help', (d) => d.scrollWidth <= d.clientWidth && d.getBoundingClientRect().right <= innerWidth)));
    }
    const root = width < 640 ? 'main' : '#nd-help';
    check(`${width}: Help 44px`, (await small(page, `${root} summary, ${root} input[type=search], ${root} button`)).length === 0, JSON.stringify(await small(page, `${root} summary, ${root} input[type=search], ${root} button`)));
    if (width === 390 || width === 1280) await shot(page, `help-${width}`);
    await page.click(`${root} .nd-guide summary >> nth=0`);
    if (width === 390 || width === 1280) await shot(page, `guide-${width}`);
    await page.fill(`${root} #help-q`, 'alt text');
    await page.press(`${root} #help-q`, 'Enter');
    await page.waitForFunction((r) => document.querySelectorAll(`${r} .nd-guide`).length === 1, root);
    check(`${width}: Help searches`, true);
    if (width >= 640) {
      await page.keyboard.press('Escape');
      check(`${width}: Escape closes Help and focus goes back`, !(await page.isVisible('#nd-help')) && (await page.evaluate(() => document.activeElement.matches('[data-help]'))), await focused(page));
      await page.click('.adm-top [data-help]');
      await page.waitForSelector('#nd-help[open] .nd-guide');
    }

    // The tour, started by the person.
    await page.click(`${root} [data-tour]`);
    await page.waitForSelector('.nd-tour');
    const stops = [];
    for (let i = 0; i < 8 && (await page.$('.nd-tour')); i++) {
      stops.push(await page.textContent('.nd-tour h2'));
      const r = await page.evaluate(() => { const c = document.querySelector('.nd-tour').getBoundingClientRect(); const s = document.querySelector('.nd-spot'); const t = s?.getBoundingClientRect(); return { inside: c.left >= 0 && c.right <= innerWidth && c.top >= 0 && c.bottom <= innerHeight, spot: !!t, covered: !!t && t.left < c.right && t.right > c.left && t.top < c.bottom && t.bottom > c.top }; });
      check(`${width}: tour stop ${i + 1} is in the window and shows its part uncovered`, r.inside && r.spot && !r.covered, `${stops.at(-1)} ${JSON.stringify(r)}`);
      check(`${width}: tour 44px`, (await small(page, '.nd-tour button')).length === 0);
      if (i === 2 && (width === 390 || width === 1280)) await shot(page, `tour-${width}`);
      await page.keyboard.press('Enter'); // focus stays on Next, then Finish
    }
    check(`${width}: five stops by keyboard`, stops.join() === 'The menu,New,Review,Content,Help', stops.join());
    check(`${width}: nothing left marked`, !(await page.$('.nd-spot')) && (await wide(page)) <= 0);
    await page.context().close();
  }

  // The tour says nothing of parts the person doesn't have, Escape and Skip end it, and it never starts by itself.
  const page = await open('writer', 1280, { reducedMotion: 'reduce' });
  await page.goto(`${BASE}/admin/help`);
  await sleep(300);
  check('the tour never starts by itself', !(await page.$('.nd-tour')));
  await page.click('main [data-tour]');
  const stops = [];
  for (let i = 0; i < 8 && (await page.$('.nd-tour')); i++) { stops.push(await page.textContent('.nd-tour h2')); await page.click('.nd-tour [data-next]'); }
  check('a writer’s tour has no Review', stops.join() === 'The menu,New,Content,Help', stops.join());
  await page.click('main [data-tour]');
  await page.keyboard.press('Escape');
  check('Escape ends the tour', !(await page.$('.nd-tour')));
  await page.click('main [data-tour]');
  await page.click('.nd-tour [data-skip]');
  check('Skip ends the tour', !(await page.$('.nd-tour')));
  check('no motion in the tour or dialogs', await page.evaluate(() => document.getAnimations().length === 0));

  // Ctrl+K and Command+K.
  await page.goto(`${BASE}/admin/content`);
  for (const chord of ['Control+k', 'Meta+k']) {
    await page.focus('.adm-top [data-help]');
    await page.keyboard.press(chord);
    check(`${chord} opens search`, await page.isVisible('#nd-find-q'));
    await page.keyboard.press('Escape');
    check(`${chord}: focus returns`, await page.evaluate(() => document.activeElement.matches('[data-help]')));
  }
  await page.click('.adm-top [data-help]');
  await page.waitForSelector('#nd-help[open] .nd-guide');
  await page.keyboard.press('Control+k');
  check('never over an open dialog', !(await page.isVisible('#nd-find-q')));
  await page.keyboard.press('Escape');

  // A slow earlier answer never replaces a newer one.
  await page.route('**/api/admin/find?q=plent', async (route) => { await sleep(1200); await route.continue(); });
  await page.keyboard.press('Control+k');
  asked.length = 0;
  await page.fill('#nd-find-q', 'plent');
  await sleep(500);
  await page.fill('#nd-find-q', 'picnic');
  await page.waitForFunction(() => document.querySelector('#nd-find [data-find-results]').textContent.includes('picnic'));
  await sleep(500);
  const text = await page.textContent('#nd-find [data-find-results]');
  check('one request at a time, the newer words win', asked.length === 2 && !text.includes('Plentiful'), `${asked.length} ${text}`);
  await page.unroute('**/api/admin/find?q=plent');
  await page.fill('#nd-find-q', 'picnic');
  await page.press('#nd-find-q', 'Enter');
  await page.waitForURL(new RegExp(`/admin/drafts/${D.mine}$`));
  check('Enter opens the first result', true);

  // Reopened with other words than the results were found for, it asks again and never opens an old result.
  await page.goto(`${BASE}/admin/content`);
  await page.click('.adm-top [data-find]');
  await page.fill('#nd-find-q', 'zephyr');
  await page.waitForSelector('#nd-find [data-find-results] a');
  await page.fill('#nd-find-q', 'calendar');
  await page.keyboard.press('Escape');
  await page.click('.adm-top [data-find]');
  check('old results never stand under new words', !(await page.textContent('#nd-find [data-find-results]')).includes('Zephyr'));
  await page.waitForSelector('#nd-find a[href="/admin/calendar"]');
  const box = await page.locator('#nd-find').boundingBox();
  await page.mouse.click(box.x + 5, box.y + 5);
  check('its own edge does not close it', await page.isVisible('#nd-find-q'));
  const field = await page.locator('#nd-find-q').boundingBox();
  await page.mouse.move(field.x + 40, field.y + 20); await page.mouse.down(); await page.mouse.move(5, 5); await page.mouse.up();
  check('letting go outside after marking text does not close it', await page.isVisible('#nd-find-q'));
  await page.mouse.click(5, 5);
  check('a press beside it closes it', !(await page.isVisible('#nd-find')));
  await page.click('.adm-top [data-find]');
  await page.fill('#nd-find-q', '');
  await page.keyboard.press('Enter');
  check('Enter in an empty box stays', page.url().endsWith('/admin/content') && (await page.isVisible('#nd-find-q')));
  await page.keyboard.press('Escape');
  // Ending the tour leaves focus where the person has it.
  await page.goto(`${BASE}/admin/help`);
  await page.click('main [data-tour]');
  await page.focus('main #help-q');
  await page.keyboard.press('Escape');
  check('ending the tour leaves focus in the box', !(await page.$('.nd-tour')) && (await page.evaluate(() => document.activeElement.id)) === 'help-q', await focused(page));
  // A draft's own headings can't stand in for the dialogs.
  const other = await open('editor', 1280);
  await other.goto(`${BASE}/admin/review?draft=${q("SELECT id FROM drafts WHERE title = 'Heading sample'")[0].id}`);
  check('the draft with those headings is shown', (await other.$$('h2#nd-find, h3#nd-find')).length === 1);
  await other.click('.adm-top [data-find]');
  check('search opens beside a heading of the same id', await other.isVisible('dialog#nd-find'));
  await other.context().close();
  await page.goto(`${BASE}/admin/drafts/${D.mine}`);

  // In the editor, Ctrl+K in the words is not ours; elsewhere it is, and leaving warns about unsaved text.
  await page.waitForSelector('#f-title');
  await page.focus('#f-title');
  await page.keyboard.press('Control+k');
  check('Ctrl+K never fires in the editor’s words', !(await page.isVisible('#nd-find-q')));
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('Control+k');
  check('outside the words it searches', await page.isVisible('#nd-find-q'));
  await page.keyboard.press('Escape');
  // The new editor's page is a frame of its own: Ctrl+K in its words stays the editor's (add a link).
  await page.locator('[data-canvas-toggle]').click();
  const line = page.frameLocator('iframe.cv-frame').locator('[contenteditable] p').first();
  await line.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+k');
  await sleep(300);
  check('Ctrl+K in the new editor’s words is not search', !(await page.isVisible('#nd-find-q')));
  await page.keyboard.press('Escape');
  await page.locator('[data-canvas-toggle]').click();
  await page.route('**/api/admin/drafts/*/save', (route) => route.abort());
  await page.fill('#f-title', 'Zephyr unsaved words');
  await page.click('.adm-top [data-find]');
  await page.fill('#nd-find-q', 'calendar');
  await page.waitForSelector('#nd-find a[href="/admin/calendar"]');
  let warned = false;
  page.once('dialog', (d) => { warned = d.type() === 'beforeunload'; void d.dismiss(); });
  await page.click('#nd-find a[href="/admin/calendar"]');
  await sleep(600);
  check('leaving from search warns about unsaved text, which stays', warned && page.url().includes('/admin/drafts/') && (await page.inputValue('#f-title')) === 'Zephyr unsaved words');
  problems.length = 0;
  await page.context().close({ runBeforeUnload: false });

  // The phone's "More".
  const phone = await open('writer', 390);
  await phone.goto(`${BASE}/admin/content`);
  await phone.click('.nd-bar-more summary');
  check('More holds Search and Help', (await phone.isVisible('.nd-more-tools [data-find]')) && (await phone.isVisible('.nd-more-tools [data-help]')) && (await small(phone, '.nd-more-tools a')).length === 0);
  await phone.click('.nd-more-tools [data-find]');
  await phone.keyboard.press('Escape');
  await sleep(200);
  check('focus returns to More’s link or button', await phone.evaluate(() => !!document.activeElement.closest('.nd-bar-more')), await focused(phone));
  await phone.context().close();

  const none = await open('writer', 390, { javaScriptEnabled: false });
  await none.goto(`${BASE}/admin/content`);
  await none.click('.adm-top [data-find]');
  await none.fill('#find-q', 'zephyr');
  await none.click('main .nd-find button');
  check('without JavaScript: the search page', none.url().includes('/admin/find?q=zephyr') && (await none.textContent('main')).includes('Zephyr writer picnic') && (await wide(none)) <= 0);
  await none.click('.adm-top [data-help]');
  check('without JavaScript: the Help page, no tour', (await none.textContent('main')).includes('What do you want to do?') && !(await none.isVisible('[data-tour]')));
  await none.context().close();
  check('no script errors', problems.length === 0, problems.join('; '));
  await b.close();
}

try {
  await run_();
} catch (e) {
  fails++;
  console.log('FAIL  the run stopped:', e.stack ?? e.message);
  console.log(logs.join('').slice(-2000));
} finally {
  server?.kill();
  db?.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
