#!/usr/bin/env node
// The Roles and People screens (issue #245), against the BUILT server: every switch changes the menu and the server's
// answer; "See the dashboard as this role" writes nothing and shows nothing extra; nobody can raise themselves or others
// through any form; several people at once; extras; everything by plain form posts. Throwaway DATA_DIR, synthetic data
// only, no network.
//   npm run build
//   node scripts/test-people-roles.mjs      # from the repo root; PORT (default 7101)
// Browser checks (360px, targets, keyboard, the live lists) need Playwright: PLAYWRIGHT_ROOT (default /opt/node-tools),
// CHROMIUM_PATH. SHOTS=<folder> saves screenshots at 390 and 1280px.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { PERMISSIONS } from '../src/lib/permission-catalogue.ts';
import { signToken } from '../src/lib/auth/secret.ts';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 7101);
const BASE = `http://localhost:${PORT}`;
const AUTH_SECRET = 'synthetic-people-roles-' + 's'.repeat(40);
process.env.AUTH_SECRET = AUTH_SECRET; // to forge an expired view cookie, as only this server could
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-people-'));
const dataDir = path.join(scratch, 'data');
let passes = 0, fails = 0, server, db;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const add = (sql, ...a) => Number(run(sql, ...a).lastInsertRowid);
const sha = (v) => createHash('sha256').update(v).digest('hex');
const unescape = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16))).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// ---------- data ----------
const P = {};
function person(key, { role = 'editor', access = 'contributor', sections = [], status = 'active', name } = {}) {
  const now = Date.now();
  const id = add('INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', `${key}@synthetic.invalid`, name ?? `Synthetic ${key}`, role, access, status, now, now, now);
  for (const s of sections) run('INSERT INTO user_sections (user_id, section) VALUES (?, ?)', id, s);
  const token = randomBytes(32).toString('base64url');
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', sha(token), id, now, now, now + 86400000, now);
  P[key] = { id, token };
  return id;
}
const sessionFor = (key) => { const token = randomBytes(32).toString('base64url'); const now = Date.now(); run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', sha(token), P[key].id, now, now, now + 86400000, now); P[`${key}-2`] = { id: P[key].id, token }; return `${key}-2`; };
const draft = (title, { by = null, section: s = 'news', source = 'editor', email = null } = {}) =>
  add("INSERT INTO drafts (status, source, title, section, area, body, review_state, created_at, created_by, updated_at, submitter_name, submitter_email) VALUES ('new', ?, ?, ?, ?, 'A made-up sample body.', 'draft', 5, ?, 5, ?, ?)", source, title, s, s === 'news' ? 'conference' : s === 'youth' ? 'youth' : '', by, email ? 'Sam Sample' : null, email);

// ---------- requests ----------
/** `who` is a key of P or null; `jar` keeps extra cookies (the view). Fields may be an array of pairs. */
async function req(who, method, url, fields, { jar, headers = {}, origin = BASE } = {}) {
  const cookies = [who ? `__Host-imc_session=${P[who].token}` : '', ...Object.entries(jar ?? {}).map(([k, v]) => `${k}=${v}`)].filter(Boolean).join('; ');
  const h = { ...(cookies ? { Cookie: cookies } : {}), ...headers };
  if (method !== 'GET') h.Origin = origin;
  let body;
  if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' });
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(';'); const i = pair.indexOf('=');
    if (jar) { if (/max-age=0/i.test(c) || i === pair.length - 1) delete jar[pair.slice(0, i)]; else jar[pair.slice(0, i)] = pair.slice(i + 1); }
  }
  return { status: res.status, text: await res.text(), loc: res.headers.get('location') ?? '', cookies: res.headers.getSetCookie() };
}
const alertOf = (r) => unescape(/class="admin-error" role="alert"[^>]*>([\s\S]*?)<\/p>/.exec(r.text)?.[1] ?? '').trim();
/** Everything the server holds that a person could change (sessions aside: reading slides them). */
const snapshot = () => sha(JSON.stringify(q("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('sessions', 'app_state', 'sqlite_sequence') AND name NOT LIKE 'stories_fts%' ORDER BY name").map((t) => [t.name, q(`SELECT * FROM "${t.name}"`)])));
const count = (sql, ...a) => Number(one(sql, ...a).n);
const roleByName = (name) => one('SELECT id, version FROM roles WHERE name = ?', name);
const roleOf = (id) => one('SELECT role, access, role_id FROM users WHERE id = ?', id);
const roleIdNow = (id) => { const r = roleOf(id); return r.role_id ?? (r.role === 'admin' ? 'admin' : r.access === 'full' ? 'editor' : r.access); };
const grantsOf = (id) => q('SELECT permission, scope FROM role_permissions WHERE role_id = ?', id);
const sectionsOf = (id) => q('SELECT section FROM user_sections WHERE user_id = ? ORDER BY section', id).map((r) => r.section).join();
const grantFields = (grants) => Object.entries(grants).map(([k, s]) => [`perm_${k}`, s]);
const saveRole = (who, id, grants, extra = {}) => req(who, 'POST', `/admin/roles?role=${id}`, [...Object.entries({ action: 'save', role: id, page_user: String(P[who].id), version: String(one('SELECT version FROM roles WHERE id = ?', id)?.version ?? 1), ...extra }), ...grantFields(grants)]);
const preview = async (who, grants) => JSON.parse((await req(who, 'POST', '/admin/roles', [['preview', '1'], ['role', 'x'], ['page_user', String(P[who].id)], ...grantFields(grants)], { headers: { Accept: 'application/json' } })).text);
const people = (who, fields, url = '/admin/editors') => req(who, 'POST', url, [['page_user', String(P[who].id)], ...fields]);
/** The labels in the person's own sidebar. */
const menuOf = async (who, opts) => [...((await req(who, 'GET', '/admin/my-work', undefined, opts)).text.split('aria-label="Editor navigation"')[1]?.split('</nav>')[0] ?? '').matchAll(/<span class="adm-label">([^<]*)<\/span>/g)].map((m) => unescape(m[1]));

async function startServer() {
  server = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: ROOT,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: dataDir, SITE_URL: BASE, AUTH_SECRET, RESEND_API_KEY: '', MAILCHIMP_API_KEY: `${'0'.repeat(32)}-us21`, // made up; no service is asked
       GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', NO_PROXY: 'localhost,127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => logs.push(String(d)));
  server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 100; i++) { try { await fetch(BASE + '/admin/login'); return true; } catch { await sleep(200); } }
  return false;
}

// ================= main =================
const D = {};
const LIB_BYTES = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const LIB = sha(LIB_BYTES);

function seed() {
  db = openDatabase(dataDir);
  runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  run('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, 1)', 'git_adopted_at', '1');
  person('admin', { role: 'admin', access: 'full' });
  person('probe');
  person('editor', { access: 'full' });
  person('other');
  D.foreign = draft('Synthetic foreign draft', { by: P.other.id });
  D.own = draft('Synthetic own draft', { by: P.probe.id, email: 'sam.sample@synthetic.invalid' });
  D.youth = draft('Synthetic youth draft', { by: P.other.id, section: 'youth' });
  D.machine = draft('Synthetic machine translation', { by: P.probe.id });
  run("UPDATE drafts SET machine_translated = 1, language = 'es' WHERE id = ?", D.machine);
  D.secret = draft('Synthetic hidden news draft', { by: P.other.id });
  run('INSERT INTO draft_notes (draft_id, author_id, body, created_at) VALUES (?, ?, ?, 1)', D.own, P.other.id, 'Synthetic note from someone else.');
  D.story = add("INSERT INTO stories (slug, title, dek, section, area, author, church, date, body, featured, draft, status, source, published_at, updated_at) VALUES ('synthetic-live', 'Synthetic live story', 'x', 'news', 'conference', 'Synthetic Author', 'Synthetic Church', '2026-01-02', 'Made up.', 0, 0, 'live', 'editor', 1, 1)");
  run("INSERT INTO story_corrections (story_id, date, text, created_at) VALUES (?, '2026-01-03', 'A made-up correction.', 1)", D.story);
  D.author = add("INSERT INTO authors (slug, name, created_at, updated_at) VALUES ('synthetic-author', 'Synthetic Author', 1, 1)");
  D.church = add("INSERT INTO churches (slug, name, created_at, updated_at) VALUES ('synthetic-church', 'Synthetic Church', 1, 1)");
  fs.mkdirSync(path.join(dataDir, 'uploads', 'library'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'uploads', 'library', `${LIB}.png`), LIB_BYTES);
  run("INSERT INTO library_photos (sha256, uploaded, ext, bytes, alt, created_at, updated_at) VALUES (?, 1, 'png', ?, 'Synthetic library photo', 1, 1)", LIB, LIB_BYTES.length);
  D.edition = add("INSERT INTO newsletter_editions (name, data, created_at, updated_at) VALUES ('Synthetic edition', '{\"v\":1,\"next\":1,\"blocks\":[],\"settings\":{}}', 1, 1)");
  D.social = add("INSERT INTO social_posts (title, source_kind, source_ref, set_kind, data, created_at, updated_at) VALUES ('Synthetic post', 'story', 'synthetic-live', 'news', '{\"v\":1,\"slides\":[],\"words\":{}}', 1, 1)");
  run("INSERT INTO newsletter_targets (group_key, service, audience_id, audience_name, sender_id, sender_name, version, updated_at) VALUES ('', 'mailchimp', 'list-a', 'Synthetic readers', 'news@example.invalid', 'news@example.invalid', 1, 1)");
}

// ---------- every switch ----------
/** For each permission: what else the role needs for the switch to mean anything, and a question only the server answers. */
const page = (url, marker) => async () => { const r = await req('probe', 'GET', url()); return r.status === 200 && (!marker || r.text.includes(marker)); };
const own = (marker) => page(() => `/admin/drafts/${D.own}`, marker);
const CASES = {
  'stories.edit': [[], page(() => `/admin/drafts/${D.foreign}`)],
  'stories.publish': [[], own('id="publish-form"')],
  'stories.reject': [[], async () => {
    const id = draft('Synthetic draft to reject', { by: P.probe.id });
    await req('probe', 'POST', `/api/admin/drafts/${id}/reject`, { version: '5' });
    return one('SELECT status FROM drafts WHERE id = ?', id).status === 'rejected';
  }],
  'stories.feature': [[], own('name="featured"')],
  'stories.issue': [[], own('name="newsletterIssue"')],
  'contact.view': [[], own('sam.sample@synthetic.invalid')],
  'correction.remove': [[], page(() => `/admin/corrections/${D.story}`)],
  'notes.moderate': [[], page(() => `/admin/drafts/${D.own}/notes`, 'name="note_id"')],
  'calendar.view': [[], page(() => '/admin/calendar')],
  'media.use': [[], page(() => '/admin/media')],
  'media.manage': [[], page(() => `/admin/media/${LIB}`, '?confirm=hide')],
  // Studio (issue #273).
  'design.use': [[], page(() => `/admin/designs?draft=${D.own}`, 'Start a new design')],
  'design.manage': [[], page(() => '/admin/designs/templates', 'class="ds-tpl"')],
  'newsletter.edit': [[], page(() => '/admin/newsletters', 'New edition')],
  'audience.view': [[], page(() => '/admin/audience', 'page views, not people')],
  'audience.links': [['audience.view'], page(() => '/admin/audience/links', 'New link')],
  'searchconsole.view': [['audience.view'], page(() => '/admin/audience/search', 'What people typed into Google')],
  // Issue #276: the draft button on an edition, with a made-up key saved and chosen. Connecting is administrators only.
  'newsletter.draft': [['newsletter.edit'], page(() => `/admin/newsletters/${D.edition}`, 'value="draft-ask"')],
  'social.edit': [[], page(() => '/admin/social', 'New post')],
  // Issue #284: the connected accounts link and posting. Connecting is administrators only.
  'social.post': [['social.edit'], page(() => `/admin/social/${D.social}/post?to=fb`)],
  'author.manage': [[], page(() => '/admin/authors')],
  'author.link': [['author.manage'], page(() => `/admin/authors/${D.author}/link`)],
  'church.manage': [[], page(() => '/admin/churches')],
  'church.link': [['church.manage'], page(() => `/admin/churches/${D.church}/link`)],
  'topic.manage': [[], page(() => '/admin/topics')],
  'issue.manage': [[], page(() => '/admin/issues')],
  'page.manage': [[], page(() => '/admin/pages')],
  'navigation.manage': [[], page(() => '/admin/navigation')],
  'sections.manage': [[], page(() => '/admin/sections')],
  'groups.manage': [[], page(() => '/admin/groups')],
  'language.manage': [[], page(() => '/admin/languages')],
  'translation.check': [[], page(() => `/admin/drafts/${D.machine}`, 'value="check"')],
  'redirects.manage': [[], page(() => '/admin/redirects')],
  'search.manage': [[], page(() => '/admin/search')],
  'google.manage': [[], page(() => '/admin/google')],
  'sitecheck.view': [[], page(() => '/admin/site-check')],
  'magazine.view': [[], page(() => '/admin/magazine')],
  'magazine.manage': [[], page(() => '/admin/magazine/sections')],
  'family.manage': [[], page(() => '/admin/family-notices')],
  'homepage.manage': [[], page(() => '/admin/homepage')],
  'chrome.manage': [[], page(() => '/admin/header-footer')],
  'appearance.manage': [[], page(() => '/admin/appearance')],
  'backups.manage': [[], page(() => '/admin/backups')],
  'editors.view': [[], page(() => '/admin/editors')],
  'people.manage': [[], page(() => '/admin/editors', 'Invite someone')],
  'roles.manage': [[], page(() => '/admin/roles')],
  'activity.view': [[], page(() => '/admin/audit')],
};
const BASE_GRANTS = { 'calendar.view': 'all', 'media.use': 'all', 'design.use': 'all' };

async function switches() {
  // Conferences and the magazine start off, and their screens with them (issues #267, #269).
  run("INSERT INTO feature_settings (id, version, config, updated_at) VALUES (1, 1, ?1, 1) ON CONFLICT (id) DO UPDATE SET config = ?1, version = version + 1", JSON.stringify({ on: ['groups', 'magazine', 'familynotices', 'languages', 'designs', 'newsletters', 'social', 'visitors'] }));
  await new Promise((done) => setTimeout(done, 1300)); // the server reads the switches once a second
  run("INSERT INTO design_templates (name, version, data, created_at, updated_at) VALUES ('Synthetic template', 1, '{\"v\":1,\"idea\":\"\",\"bg\":{\"color\":\"#ffffff\",\"photo\":false,\"key\":\"\",\"z\":1,\"px\":50,\"py\":50,\"dim\":0,\"dimColor\":\"#000000\"},\"layers\":[]}', 1, 1)");
  check('every permission a role can hold has a case (writing your own drafts is always on; Connections is never offered)', PERMISSIONS.filter((p) => !p.floor && !p.adminOnly).every((p) => CASES[p.key]) && Object.keys(CASES).length === PERMISSIONS.filter((p) => !p.floor && !p.adminOnly).length);
  const created = await req('admin', 'POST', '/admin/roles', { action: 'create', name: 'Probe role', role: 'editor', page_user: String(P.admin.id) });
  const role = roleByName('Probe role');
  check('a new role is created by a plain form post and starts as a Contributor', created.status === 303 && role && grantsOf(role.id).map((g) => g.permission).sort().join() === 'calendar.view,design.use,media.use,stories.write', `${created.status} ${alertOf(created)}`);
  const moved = await people('admin', [['action', 'role'], ['id', String(P.probe.id)], ['role', role.id]]);
  check('...and a person is given it on the People screen', moved.status === 200 && roleIdNow(P.probe.id) === role.id, alertOf(moved));
  for (const [key, [needs, ask]] of Object.entries(CASES)) {
    const off = { ...BASE_GRANTS, ...Object.fromEntries(needs.map((n) => [n, 'all'])) };
    delete off[key];
    const on = { ...off, [key]: 'all' };
    const seen = [];
    for (const grants of [off, on]) {
      const saved = await saveRole('admin', role.id, grants);
      check(`${key}: the switch saves`, saved.status === 303, `${saved.status} ${alertOf(saved)}`);
      const said = await preview('admin', grants);
      const menu = await menuOf('probe');
      check(`${key}: "what their menu shows" is the menu they get`, menu.join() === said.menu.join(), `${menu} / ${said.menu}`);
      seen.push({ said: JSON.stringify([said.menu, said.can]), allowed: await ask() });
    }
    check(`${key}: the switch changes what the screen says they get`, seen[0].said !== seen[1].said);
    check(`${key}: the server says no without it and yes with it`, !seen[0].allowed && seen[1].allowed, `${seen[0].allowed} ${seen[1].allowed}`);
  }
  // The reach of a scoped right.
  for (const [scope, youth, news] of [['sections', 200, 404], ['all', 200, 200], ['own', 404, 404]]) {
    run("INSERT OR IGNORE INTO user_sections (user_id, section) VALUES (?, 'youth')", P.probe.id);
    await saveRole('admin', role.id, { ...BASE_GRANTS, 'stories.edit': scope });
    if (scope === 'sections') {
      check('sections left over from earlier don’t come back to life when a role starts to use them', sectionsOf(P.probe.id) === '');
      run("INSERT INTO user_sections (user_id, section) VALUES (?, 'youth')", P.probe.id);
    }
    const a = (await req('probe', 'GET', `/admin/drafts/${D.youth}`)).status, b = (await req('probe', 'GET', `/admin/drafts/${D.foreign}`)).status;
    check(`reach "${scope}": youth ${youth}, news ${news}`, a === youth && b === news, `${a} ${b}`);
    check(`...and the screen says it`, (await preview('admin', { 'stories.edit': scope })).can.some((c) => c.startsWith('Edit other people') && (scope === 'all' ? !c.includes('(') : c.includes(scope === 'own' ? 'only their own' : 'their sections'))));
  }
  run('DELETE FROM user_sections WHERE user_id = ?', P.probe.id);
  const roles = await req('admin', 'GET', '/admin/roles?role=admin');
  check('Administrator is shown and can’t be edited', roles.text.includes('Always has every permission') && !roles.text.includes('name="perm_') && !roles.text.includes('value="save"') && !roles.text.includes('See the dashboard as this role'));
  check('...a forged save is refused', (await saveRole('admin', 'admin', {})).status === 403);
  const conn = await req('admin', 'GET', '/admin/roles?role=editor');
  check('Connections is never offered: "Administrators only"', !conn.text.includes('name="perm_services.manage"') && conn.text.includes('Administrators only'));
  check('...and a forged switch for it is refused', (await saveRole('admin', role.id, { 'services.manage': 'all' })).status === 400 && !grantsOf(role.id).some((g) => g.permission === 'services.manage'));
  // A stale page, another person's page, and no fresh second step change nothing.
  const before = snapshot();
  const stale = await req('admin', 'POST', `/admin/roles?role=${role.id}`, { action: 'save', role: role.id, version: '1', 'perm_backups.manage': 'all' });
  check('an old version of a role is refused (409) and keeps the ticks', stale.status === 409 && /name="perm_backups.manage" value="all" checked/.test(stale.text) && /name="version" value="1"/.test(stale.text), `${stale.status}`);
  check('a page opened by someone else changes nothing (409)', (await saveRole('admin', role.id, {}, { page_user: String(P.editor.id) })).status === 409);
  run('UPDATE sessions SET fresh_at = 0 WHERE user_id = ?', P.admin.id);
  for (const [name, fields] of [['save', { action: 'save', version: String(roleByName('Probe role').version) }], ['create', { action: 'create', name: 'Stale' }], ['delete', { action: 'delete', version: String(roleByName('Probe role').version) }], ['copy', { action: 'copy', name: 'Stale copy' }]]) {
    const r = await req('admin', 'POST', `/admin/roles?role=${role.id}`, { role: role.id, ...fields });
    check(`${name} without a fresh second step is 401`, r.status === 401, `${r.status}`);
  }
  run('UPDATE sessions SET fresh_at = ? WHERE user_id = ?', Date.now(), P.admin.id);
  check('none of those changed anything', snapshot() === before);
  // No JavaScript: "Preview" shows the lists and saves nothing.
  const shown = await req('admin', 'POST', `/admin/roles?role=${role.id}`, { action: 'save', preview: '1', role: role.id, version: String(roleByName('Probe role').version), 'perm_backups.manage': 'all' });
  check('Preview without JavaScript shows the menu and changes nothing', shown.status === 200 && /data-preview-menu>[^<]*Backups/.test(shown.text) && shown.text.includes('This is a preview') && snapshot() === before, `${shown.status} ${alertOf(shown)}`);
  // A permission this version doesn't know, and one the form didn't show, stay.
  run("INSERT INTO role_permissions (role_id, permission, scope) VALUES (?, 'later.permission', 'odd')", role.id);
  run("INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES (?, 'backups.manage', 'all')", role.id);
  const told = await req('admin', 'GET', `/admin/roles?role=${role.id}`);
  const switches = /name="shown" value="([^"]*)"/.exec(told.text)?.[1] ?? '';
  check('the form says which switches it shows, and that something unknown is kept', switches.split(',').length > 15 && switches.includes('backups.manage') && !switches.includes('services.manage') && told.text.includes('data-unknown'));
  const has = (key) => grantsOf(role.id).some((g) => g.permission === key);
  await saveRole('admin', role.id, { ...BASE_GRANTS }, { shown: switches.split(',').filter((k) => k !== 'backups.manage').join(',') });
  check('a permission the form never showed is kept, and so is an unknown one', has('later.permission') && has('backups.manage'));
  const reshown = await req('admin', 'POST', `/admin/roles?role=${role.id}`, { action: 'save', preview: '1', role: role.id, version: String(roleByName('Probe role').version), shown: switches.split(',').filter((k) => k !== 'backups.manage').join(',') });
  check('...and is shown as stored when that form comes back', /name="perm_backups.manage" value="all" checked/.test(reshown.text));
  await saveRole('admin', role.id, { ...BASE_GRANTS }, { shown: switches });
  check('...one it showed and left off goes', has('later.permission') && !has('backups.manage'));
  const copied = await req('admin', 'POST', '/admin/roles', { action: 'copy', role: role.id, name: 'Copy with unknown' });
  check('a role with an unknown permission can be copied, without it', copied.status === 303 && roleByName('Copy with unknown') && !grantsOf(roleByName('Copy with unknown').id).some((g) => g.permission === 'later.permission'), alertOf(copied));
  // A role someone else deleted: its form never turns into the Editor role's.
  const lost = roleByName('Copy with unknown').id;
  await req('admin', 'POST', '/admin/roles', { action: 'delete', role: lost, version: '1' });
  const editorBefore = JSON.stringify(grantsOf('editor'));
  for (const extra of [{}, { preview: '1' }]) {
    const dead = await req('admin', 'POST', `/admin/roles?role=${lost}`, { action: 'save', role: lost, version: '1', shown: switches, 'perm_backups.manage': 'all', ...extra });
    const fresh = await req('admin', 'GET', '/admin/roles?role=editor');
    const form = (t) => /<form[^>]*id="rl-form"[\s\S]*?<\/form>/.exec(t)?.[0];
    check(`a deleted role is not found${extra.preview ? ' (preview)' : ''}, and what is shown instead is as stored`, dead.status === 404 && alertOf(dead).includes('not found') && form(dead.text) === form(fresh.text) && JSON.stringify(grantsOf('editor')) === editorBefore, `${dead.status} ${alertOf(dead)}`);
  }
  // Copy, rename, delete with its confirmation.
  await req('admin', 'POST', '/admin/roles', { action: 'copy', role: 'section', name: 'Copied section role' });
  const copy = roleByName('Copied section role');
  check('copy takes the same rights', copy && grantsOf(copy.id).length === grantsOf('section').length);
  await req('admin', 'POST', '/admin/roles', { action: 'rename', role: copy.id, version: String(copy.version), name: 'Renamed <b>role</b>' });
  const renamed = await req('admin', 'GET', `/admin/roles?role=${copy.id}`);
  check('rename works and the name is escaped', renamed.text.includes('Renamed &lt;b&gt;role&lt;/b&gt;') && !renamed.text.replace(/="[^"]*"/g, '').includes('<b>role</b>'));
  const taken = await req('admin', 'POST', '/admin/roles', { action: 'create', name: 'Probe role' });
  check('a taken name is refused and what was typed is kept', taken.status === 400 && taken.text.includes('value="Probe role"') && /id="rl-new"[^>]*aria-describedby="rl-error"/.test(taken.text), `${taken.status}`);
  const confirm = await req('admin', 'GET', `/admin/roles?role=${role.id}&delete=1`);
  check('delete has a confirmation page naming who becomes a Contributor', confirm.text.includes('Delete Probe role?') && confirm.text.includes('1 person will become a Contributor') && confirm.text.includes('<li>Synthetic probe</li>') && !confirm.text.includes('probe@synthetic.invalid') && !!roleByName('Probe role'));
  const late = await req('admin', 'POST', '/admin/roles', { action: 'delete', role: role.id, listed: '', version: String(roleByName('Probe role').version) });
  check('someone given the role after the confirmation opened stops the delete', late.status === 409 && !!roleByName('Probe role') && late.text.includes(`name="listed" value="${P.probe.id}"`), `${late.status} ${alertOf(late)}`);
  const gone = await req('admin', 'POST', '/admin/roles', { action: 'delete', listed: String(P.probe.id), role: role.id, version: String(roleByName('Probe role').version) });
  check('...and deleting makes them a Contributor', gone.status === 303 && !roleByName('Probe role') && roleIdNow(P.probe.id) === 'contributor', `${gone.status} ${alertOf(gone)}`);
}

// ---------- see the dashboard as a role ----------
const files = () => { const out = []; const walk = (dir) => { for (const e of fs.readdirSync(path.join(ROOT, 'src/pages', dir), { withFileTypes: true })) e.isDirectory() ? walk(`${dir}/${e.name}`) : out.push(`${dir}/${e.name}`); }; walk('admin'); walk('api/admin'); return out; };
const addressOf = (file, id) => '/' + file.replace(/\.(astro|ts)$/, '').replace(/\/index$/, '').replace('[sha]', LIB).replace('[provider]', 'google').replace('[action]', 'save').replace('[token]', 'made-up-token').replace('[...path]', 'nothing').replace(/\[[a-z]+\]/g, String(id));
const BANNER = 'You’re seeing the dashboard as';
const view = async (who, role, sections = [], jar = {}) => ({ jar, r: await req(who, 'POST', '/admin/roles', [['action', 'view'], ['role', role], ['page_user', String(P[who].id)], ...sections.map((s) => ['sections', s])], { jar }) });

async function seeAs() {
  const before = snapshot();
  const { jar, r } = await view('admin', 'editor');
  check('viewing starts with a plain form post and sets a secure cookie', r.status === 303 && jar['__Host-imc_view'] && r.cookies.some((c) => /__Host-imc_view=.*HttpOnly.*Secure|__Host-imc_view=.*Secure.*HttpOnly/i.test(c)), `${r.status} ${r.cookies}`);
  const home = await req('admin', 'GET', '/admin', undefined, { jar });
  check('every page is marked, with a way out', home.status === 200 && unescape(home.text).includes(BANNER) && home.text.includes('action="/api/admin/view-as/stop"'));
  check('the menu is the role’s', (await menuOf('admin', { jar })).join() === (await menuOf('editor')).join(), (await menuOf('admin', { jar })).join());
  const publicWith = await req('admin', 'GET', '/stories/synthetic-live/', undefined, { jar }), publicWithout = await req(null, 'GET', '/stories/synthetic-live/');
  check('public pages are not touched', publicWith.status === 200 && publicWith.text === publicWithout.text);
  // Every file of the dashboard: each write is refused, whatever it is, and no read changes anything.
  let posts = 0, opened = 0;
  const wrong = [];
  for (const file of files()) {
    if (file === 'api/admin/logout.ts' || file === 'api/admin/view-as/stop.ts') continue;
    const id = file.includes('authors') ? D.author : file.includes('churches') ? D.church : D.own;
    const url = addressOf(file, id);
    const urls = file === 'api/admin/drafts/[id]/[action].ts' ? ['save', 'preview', 'publish', 'reject', 'restore', 'photos', 'library', 'schedule', 'unschedule', 'submit', 'withdraw', 'approve', 'changes'].map((a) => url.replace(/save$/, a)) : [url];
    for (const u of urls) {
      for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
        const res = await req('admin', method, u, { version: '5', action: 'save', page_user: String(P.admin.id) }, { jar: { ...jar } });
        posts++;
        if (res.status !== 403) wrong.push(`${method} ${u} ${res.status}`);
      }
      const got = await req('admin', 'GET', u, undefined, { jar: { ...jar } });
      if (got.status === 200) { opened++; if (got.text.includes('<html') && got.text.includes('adm-shell') && !unescape(got.text).includes(BANNER)) wrong.push(`unmarked ${u}`); }
    }
  }
  check(`every write is refused (${posts} requests over every dashboard file)`, wrong.length === 0, wrong.join(' | '));
  check('reading changes nothing', snapshot() === before && opened > 15, `${opened} opened`);
  for (const u of ['/admin/bulk', '/admin/media/pick?draft=' + D.own, `/admin/drafts/${D.own}/canvas`, `/admin/drafts/${D.own}/publish`, '/admin/oauth/google', `/api/admin/drafts/${D.own}/revisions`, '/api/admin/audit', '/api/admin/editors', '/api/admin/backups', '/api/admin/layouts', '/admin/invite/made-up-token', '/admin/login', '/admin/2fa/setup']) {
    const res = await req('admin', 'GET', u, undefined, { jar: { ...jar } });
    check(`not open in the view: ${u}`, res.status === 403, `${res.status}`);
  }
  const editorPage = await req('admin', 'GET', `/admin/drafts/${D.own}`, undefined, { jar });
  check('the story editor is read only there and sends no heartbeat', editorPage.status === 200 && /<fieldset disabled[^>]*class="ed ed-canvas-fields"|<fieldset[^>]*disabled/.test(editorPage.text) && !editorPage.text.includes('data-presence="'), `${editorPage.status}`);
  // Every form that changes something, on every page that opens, leads nowhere, whatever happens to the cookie later.
  const live = [];
  let dead = 0;
  for (const u of ['/admin', '/admin/published', '/admin/announcements', '/admin/account', '/admin/profile', '/admin/calendar', '/admin/media', `/admin/media/${LIB}`, '/admin/issues', '/admin/navigation', '/admin/sections', '/admin/homepage', '/admin/appearance', '/admin/header-footer', '/admin/pages', '/admin/authors', `/admin/authors/${D.author}`, `/admin/churches/${D.church}`, '/admin/topics', '/admin/editors', '/admin/roles', '/admin/services', '/admin/backups', `/admin/drafts/${D.own}`, `/admin/drafts/${D.own}/notes`]) {
    const { text } = await req('admin', 'GET', u, undefined, { jar });
    for (const [tag] of text.matchAll(/<(?:form|button|input)\b[^>]*>/g)) {
      const to = /^<form/.test(tag) ? (/method="post"/i.test(tag) ? /\saction="([^"]*)"/.exec(tag)?.[1] ?? '(none)' : null) : /formaction="([^"]*)"/.exec(tag)?.[1] ?? null;
      if (to === '/admin/view-as/closed') dead++;
      else if (to !== null && to !== '/api/admin/view-as/stop' && to !== '/api/admin/logout') live.push(`${u} ${to}`);
      if (/data-save="(?!\/admin\/view-as\/closed)/.test(tag)) live.push(`${u} ${tag}`);
    }
  }
  check(`no form in the view can change anything (${dead} forms)`, !live.length && dead > 25, live.slice(0, 5).join(' | '));
  const { createServer } = await import('vite');
  const vite = await createServer({ configFile: false, root: ROOT, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null, ws: false }, optimizeDeps: { noDiscovery: true } });
  const { deadForms } = await vite.ssrLoadModule('/src/lib/view-as.ts');
  await vite.close();
  const X = '/admin/view-as/closed';
  for (const [from, to] of [
    ['<form method="post" action="/a">', `<form method="post" action="${X}">`],
    ['<FORM action=/a METHOD=POST>', `<FORM action="${X}" METHOD=POST>`],
    ['<form method="post">', `<form action="${X}" method="post">`],
    ['<form method="post" action>', `<form method="post" action="${X}">`],
    ['<form action="/a"><button formaction="/b" name="x">', `<form action="/a"><button formaction="${X}" name="x">`],
    ['<form method="post" action="/api/admin/logout">', '<form method="post" action="/api/admin/logout">'],
    ['<form data-c="x action=/api/admin/logout " method="post" action="/a">', `<form data-c="x action=/api/admin/logout " method="post" action="${X}">`],
    ['<input value="Picnic formaction=y onfocus=z">', '<input value="Picnic formaction=y onfocus=z">'],
    [`<img alt="An <input ' x"><form method="post" action="/a">'`, `<img alt="An <input ' x"><form method="post" action="${X}">'`],
    ['<script>"<form method=post action=/a>"</script><!-- <form method="post"> -->', '<script>"<form method=post action=/a>"</script><!-- <form method="post"> -->'],
  ]) check(`forms switched off: ${from.slice(0, 60)}`, deadForms(from) === to, deadForms(from));
  const started = performance.now();
  deadForms('<p>' + '<input '.repeat(40000)); deadForms('<!--'.repeat(70000)); deadForms(`<img alt="${'<input '.repeat(40000)}">`);
  check('...and hostile text takes no time', performance.now() - started < 1000);
  // What people typed never becomes markup or hides a form: it is read as a browser reads it.
  const nasty = ['Picnic formaction=y onfocus=window.hit=1 autofocus z', 'A <input \' x', 'x action=/api/admin/logout y', 'data-save=1 <form method=post action=z>', '<!-- open'];
  const nastyIds = nasty.map((t) => draft(t));
  const attributes = (tag) => [...tag.replace(/^<[a-z]+/i, '').matchAll(/([^\s=>"'\/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>"']+))?/g)].map((m) => m[1]);
  const tagsOf = (html) => html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '').match(/<(?:form|button|input)\b(?:[^>"']|"[^"]*"|'[^']*')*>/g) ?? [];
  for (const u of ['/admin?perPage=100', ...nasty.map((t) => `/admin?q=${encodeURIComponent(t)}`), ...nasty.map((t) => `/admin/published?q=${encodeURIComponent(t)}`)]) {
    const { text } = await req('admin', 'GET', u, undefined, { jar });
    const names = tagsOf(text).flatMap(attributes);
    check(`typed text stays text in the view: ${decodeURIComponent(u).slice(0, 60)}`, text.includes('adm-viewas"') && !names.some((n) => /^on|window/.test(n)) && tagsOf(text).filter((t) => /^<form/.test(t) && /method="post"/.test(t)).every((t) => /action="\/(admin\/view-as\/closed|api\/admin\/view-as\/stop|api\/admin\/logout)"/.test(t)), names.filter((n) => /^on|window/.test(n)).join());
  }
  for (const id of nastyIds) run('DELETE FROM drafts WHERE id = ?', id);
  check('the page editor, which saves by itself, is closed in the view', (await req('admin', 'GET', '/admin/pages/1', undefined, { jar })).status === 403);
  const inView = await req('admin', 'POST', '/admin/view-as/closed', { version: '5' }, { jar });
  check('...such a form says it is read only', inView.status === 403 && inView.text.includes('Stop seeing as'));
  const stop = await req('admin', 'POST', '/api/admin/view-as/stop', {}, { jar });
  check('Stop ends it', stop.status === 303 && stop.loc === '/admin/roles' && !jar['__Host-imc_view']);
  check('...and the viewer has their own rights again', !(await req('admin', 'GET', '/admin', undefined, { jar })).text.includes('adm-viewas"'));

  const left = await req('admin', 'POST', '/admin/view-as/closed', { version: '5' }, { jar });
  check('a tab left open from the view is still refused after Stop, and says why', left.status === 403 && left.text.includes('read-only view') && snapshot() === before);
  // Nothing the viewer could not open: a viewer who holds less than the role.
  await req('admin', 'POST', '/admin/roles', { action: 'create', name: 'Role keeper' });
  const keeper = roleByName('Role keeper');
  await saveRole('admin', keeper.id, { ...BASE_GRANTS, 'roles.manage': 'all' });
  person('keeper');
  run('UPDATE users SET role_id = ? WHERE id = ?', keeper.id, P.keeper.id);
  const k = await view('keeper', 'editor');
  check('someone with less can look at Editor', k.r.status === 303, `${k.r.status} ${alertOf(k.r)}`);
  const kMenu = await menuOf('keeper', { jar: k.jar }), mine = await menuOf('keeper');
  check('...and sees only what both hold', kMenu.every((m) => mine.includes(m)) && !kMenu.includes('Authors') && !kMenu.includes('Published') && !kMenu.includes('Roles'), `${kMenu}`);
  check('...no draft they could not open', (await req('keeper', 'GET', `/admin/drafts/${D.foreign}`, undefined, { jar: k.jar })).status === 404);
  const kList = await req('keeper', 'GET', '/admin', undefined, { jar: k.jar });
  check('...nor in a list', kList.status === 200 && !kList.text.includes('Synthetic hidden news draft') && !kList.text.includes('Synthetic foreign draft'));
  for (const u of ['/admin/audit', '/admin/authors', '/admin/services', `/admin/media/${LIB}`]) {
    const res = await req('keeper', 'GET', u, undefined, { jar: k.jar });
    check(`...${u} stays shut or bare`, res.status === 403 || !res.text.includes('?confirm=hide'), `${res.status}`);
  }
  check('a role without roles.manage can’t start a view', (await view('editor', 'contributor')).r.status === 403);
  check('nobody views as Administrator', !(await view('admin', 'admin')).jar['__Host-imc_view']);

  // Sections are picked.
  const s = await view('admin', 'section', ['youth']);
  const inside = await req('admin', 'GET', `/admin/drafts/${D.youth}`, undefined, { jar: s.jar }), outside = await req('admin', 'GET', `/admin/drafts/${D.foreign}`, undefined, { jar: s.jar });
  check('a section role is seen with the picked sections', inside.status === 200 && outside.status === 404 && unescape(inside.text).includes('for Youth & Pathfinders'), `${inside.status} ${outside.status}`);

  // It ends: by time, with the session, and at sign-out. A forged or another session's cookie is nothing.
  const binding = (token) => createHash('sha256').update(`see-as ${sha(token)}`).digest('base64url');
  const forged = (over) => ({ '__Host-imc_view': signToken('see-as-role v1', { u: P.admin.id, s: binding(P.admin.token), r: 'contributor', x: [], e: Date.now() + 60000, ...over }) });
  check('(the test’s own cookie is read as the server’s)', (await req('admin', 'GET', '/admin', undefined, { jar: forged({}) })).text.includes('adm-viewas"'));
  const late = forged({ e: Date.now() - 1 });
  const snap = snapshot();
  const first = await req('admin', 'POST', `/api/admin/drafts/${D.own}/reject`, { version: '5' }, { jar: late });
  check('after it expires, a button left on the screen is refused once and changes nothing', first.status === 403 && snapshot() === snap && !late['__Host-imc_view'], `${first.status} ${first.cookies}`);
  check('...then the person is themselves again', !(await req('admin', 'GET', '/admin', undefined, { jar: late })).text.includes('adm-viewas"'));
  const elsewhere = sessionFor('admin');
  check('another session of the same person is not in the view', !(await req(elsewhere, 'GET', '/admin', undefined, { jar: forged({}) })).text.includes('adm-viewas"'));
  const tampered = forged({}); tampered['__Host-imc_view'] = tampered['__Host-imc_view'].slice(0, -2) + 'AA';
  check('a tampered cookie is ignored', !(await req('admin', 'GET', '/admin', undefined, { jar: tampered })).text.includes('adm-viewas"'));
  const bye = sessionFor('admin');
  const byeJar = (await view(bye.replace(/$/, ''), 'contributor')).jar;
  const out = await req(bye, 'POST', '/api/admin/logout', {}, { jar: byeJar });
  check('signing out works in the view and ends it', out.status < 400 && !byeJar['__Host-imc_view'] && !one('SELECT 1 x FROM sessions WHERE id = ?', sha(P[bye].token)), `${out.status}`);
}

// ---------- nobody raises themselves or anyone ----------
async function escalation() {
  await req('admin', 'POST', '/admin/roles', { action: 'create', name: 'Small manager' });
  const small = roleByName('Small manager');
  await saveRole('admin', small.id, { ...BASE_GRANTS, 'roles.manage': 'all', 'people.manage': 'all', 'editors.view': 'all' });
  person('manager');
  run('UPDATE users SET role_id = ? WHERE id = ?', small.id, P.manager.id);
  person('writer');
  await req('admin', 'POST', '/admin/roles', { action: 'create', name: 'Plain extra' });
  const plain = roleByName('Plain extra');
  const before = snapshot();
  const ver = (id) => String(one('SELECT version FROM roles WHERE id = ?', id).version);
  const refused = async (name, promise, words) => {
    const r = await promise;
    const said = alertOf(r) || unescape(r.text);
    check(`refused: ${name}`, r.status >= 400 && snapshot() === before && (!words || words.every((w) => said.includes(w))), `${r.status} ${alertOf(r)}`);
  };
  const roles = (fields, url = '/admin/roles') => req('manager', 'POST', url, fields);
  await refused('copying Editor', roles({ action: 'copy', role: 'editor', name: 'Mine now' }), ['You don’t hold:', 'Reject drafts']);
  await refused('copying Administrator', roles({ action: 'copy', role: 'admin', name: 'Mine now' }));
  await refused('adding a right to another role', saveRole('manager', plain.id, { ...BASE_GRANTS, 'stories.publish': 'all' }), ['Publish, schedule and take down']);
  await refused('changing their own role', saveRole('manager', small.id, { ...BASE_GRANTS, 'backups.manage': 'all' }), ['your own']);
  await refused('changing Editor, which holds more', saveRole('manager', 'editor', {}), ['You don’t hold:']);
  await refused('changing Administrator', saveRole('manager', 'admin', {}));
  await refused('Connections through a role', saveRole('manager', plain.id, { 'services.manage': 'all' }));
  await refused('renaming a built-in role', roles({ action: 'rename', role: 'editor', version: ver('editor'), name: 'Mine' }));
  await refused('deleting a built-in role', roles({ action: 'delete', role: 'editor', version: ver('editor') }));
  const kept = await roles({ action: 'copy', role: 'editor', name: 'Typed name kept' });
  check('...and what was typed stays in the box', kept.text.includes('value="Typed name kept"'));
  const me = String(P.manager.id), w = String(P.writer.id);
  await refused('making themselves administrator', people('manager', [['action', 'role'], ['id', me], ['role', 'admin']]));
  await refused('making someone an Editor', people('manager', [['action', 'role'], ['id', w], ['role', 'editor']]), ['You don’t hold:', 'Reject drafts']);
  await refused('inviting an administrator', people('manager', [['action', 'invite'], ['name', 'Synthetic Invitee'], ['email', 'invitee@synthetic.invalid'], ['role', 'admin']]));
  await refused('managing someone who holds more', people('manager', [['action', 'disable'], ['id', String(P.editor.id)]]), ['You don’t hold:']);
  await refused('an extra they don’t hold', people('manager', [['action', 'extra'], ['id', w], ['permission', 'stories.publish'], ['effect', 'grant'], ['scope', 'all']]), ['Publish, schedule and take down']);
  await refused('Connections as an extra', people('manager', [['action', 'extra'], ['id', w], ['permission', 'services.manage'], ['effect', 'grant'], ['scope', 'all']]), ['administrators']);
  await refused('Connections as an extra, even by an administrator', people('admin', [['action', 'extra'], ['id', w], ['permission', 'services.manage'], ['effect', 'grant'], ['scope', 'all']]));
  await refused('an extra for themselves', people('manager', [['action', 'extra'], ['id', me], ['permission', 'roles.manage'], ['effect', 'grant']]));
  const list = await req('manager', 'GET', '/admin/editors');
  check('the screen says up front who they can’t manage, and what is missing', unescape(list.text).includes('You can manage only people who hold nothing you don’t hold yourself') && unescape(list.text).includes('You can’t manage Synthetic editor. You don’t hold:') && !new RegExp(`data-person="${P.editor.id}"[\\s\\S]{0,200}name="pick"`).test(list.text));
  const own = await req('manager', 'GET', '/admin/roles?role=editor');
  check('...and the Roles screen too, with no Save button', unescape(own.text).includes('You can’t change this role') && !own.text.includes('>Save changes<'));
  const bulk = await people('manager', [['action', 'bulk_apply'], ['role', 'admin'], ['pick', w]]);
  check('a bulk change is judged person by person', bulk.status === 200 && /data-result="refused"/.test(bulk.text) && snapshot() === before, `${bulk.status} ${alertOf(bulk)}`);
  for (const [who, url] of [['editor', '/admin/roles'], ['writer', '/admin/roles']]) {
    check(`${who} can’t open Roles`, (await req(who, 'GET', url)).status === 403 && (await req(who, 'POST', url, { action: 'create', name: 'x' })).status === 403);
  }
  const shut = await req('editor', 'GET', '/admin/roles');
  check('...and is told they lack permission, not that it is for administrators', unescape(shut.text).includes('You don’t have permission to open this page') && !shut.text.includes('Administrators only'));
  check('a cross-origin post is blocked', (await req('admin', 'POST', '/admin/roles', { action: 'create', name: 'Evil' }, { origin: 'https://evil.invalid' })).status === 403 && snapshot() === before);
}

// ---------- People: the list, several at once, extras ----------
async function peopleScreen() {
  person('bulk1', { name: 'Bulk One' });
  person('bulk2', { name: 'Bulk Two' });
  person('lonely', { name: 'Disabled Person', status: 'disabled' });
  const names = async (query, who = 'admin') => [...(await req(who, 'GET', `/admin/editors${query}`)).text.matchAll(/data-person="\d+"[\s\S]*?<strong class="title">([^<]*)</g)].map((m) => m[1]);
  check('search by name', (await names('?q=bulk')).sort().join() === 'Bulk One,Bulk Two');
  check('filter by role', (await names('?role=editor')).join() === 'Synthetic editor');
  check('filter by account state', (await names('?status=disabled')).join() === 'Disabled Person');
  check('filter by two-step', (await names('?twoStep=on')).length === 0 && (await names('?twoStep=off')).length > 5);
  run("INSERT INTO user_sections (user_id, section) VALUES (?, 'kids')", P.bulk1.id);
  check('filter by section', (await names('?section=kids')).join() === 'Bulk One');
  run('DELETE FROM user_sections WHERE user_id = ?', P.bulk1.id);
  const all = (await names('')).length;
  check('unknown and hostile values are ignored', (await names("?role=' OR 1=1 --&status=x&section=zz&twoStep=maybe")).length === all && (await names("?q=%25")).length === 0);
  const byEmail = await req('admin', 'GET', '/admin/editors?q=bulk1%40synthetic.invalid');
  check('an email address is not searched or put back into the page’s links', !byEmail.text.includes('q=bulk1'));
  run("INSERT INTO passkeys (id, user_id, public_key, counter, device_name, created_at) VALUES ('synthetic-cred', ?, 'AA', 0, 'Synthetic key', 1)", P.bulk1.id);
  const listed = await req('admin', 'GET', '/admin/editors?q=Bulk+One');
  check('the list shows role, sign-in methods, two-step and last sign-in', ['Contributor', 'Sign-in: Passkey', 'Two-step: 1 passkey', 'Never signed in'].every((t) => listed.text.includes(t)), listed.text.match(/cms-meta[\s\S]{0,400}/)?.[0]);
  run('DELETE FROM passkeys');
  // Several at once.
  const b1 = String(P.bulk1.id), b2 = String(P.bulk2.id);
  let before = snapshot();
  const confirm = await people('admin', [['action', 'bulk_confirm'], ['role', 'section'], ['sections', 'youth'], ['pick', b1], ['pick', b2]]);
  check('several at once asks first and changes nothing', confirm.status === 200 && confirm.text.includes('Change 2 people?') && confirm.text.includes('Bulk One') && snapshot() === before, `${confirm.status} ${alertOf(confirm)}`);
  check('a section role needs its sections ticked', (await people('admin', [['action', 'bulk_confirm'], ['role', 'section'], ['pick', b1]])).status === 400 && snapshot() === before);
  check('nobody ticked, their own row, or more than 50 are refused', (await people('admin', [['action', 'bulk_apply'], ['role', 'editor']])).status === 400 && (await people('admin', [['action', 'bulk_apply'], ['role', 'editor'], ['pick', String(P.admin.id)]])).status === 400 && (await people('admin', [['action', 'bulk_apply'], ['role', 'editor'], ...Array.from({ length: 51 }, (_, i) => ['pick', String(1000 + i)])])).status === 400 && snapshot() === before);
  run('UPDATE sessions SET fresh_at = 0 WHERE user_id = ?', P.admin.id);
  check('applying needs a fresh second step', (await people('admin', [['action', 'bulk_apply'], ['role', 'editor'], ['pick', b1]])).status === 401 && snapshot() === before);
  run('UPDATE sessions SET fresh_at = ? WHERE user_id = ?', Date.now(), P.admin.id);
  const audits = count('SELECT COUNT(*) n FROM audit_log');
  const done = await people('admin', [['action', 'bulk_apply'], ['role', 'section'], ['sections', 'youth'], ['pick', b1], ['pick', b2]]);
  check('both are changed, listed one by one', done.status === 200 && (done.text.match(/data-result="ok"/g) ?? []).length === 2 && [P.bulk1.id, P.bulk2.id].every((id) => roleIdNow(id) === 'section' && sectionsOf(id) === 'youth'), `${done.status} ${alertOf(done)}`);
  check('...and audited one by one, ids only', count('SELECT COUNT(*) n FROM audit_log') === audits + 2 && !JSON.stringify(q('SELECT detail, target FROM audit_log')).includes('@'));
  const again = await people('admin', [['action', 'bulk_apply'], ['role', 'section'], ['sections', 'youth'], ['pick', b1]]);
  check('a repeat says so for that person', again.text.includes('already has that role'));
  await people('admin', [['action', 'bulk_apply'], ['role', ''], ['sections', 'kids'], ['pick', b1], ['pick', b2]]);
  check('sections only, keeping each role', [P.bulk1.id, P.bulk2.id].every((id) => roleIdNow(id) === 'section' && sectionsOf(id) === 'kids'));

  // Extras.
  person('helper', { name: 'Extra Helper' });
  const h = String(P.helper.id);
  const extra = (fields) => people('admin', [['action', 'extra'], ['id', h], ...fields]);
  const day = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  let r = await extra([['permission', 'backups.manage'], ['effect', 'grant'], ['ends', day]]);
  check('an extra with a last day is added', r.status === 200 && one('SELECT ends_at e FROM user_permissions WHERE user_id = ?', P.helper.id)?.e > Date.now() && /Given: Backups, until /.test(r.text) && (await req('helper', 'GET', '/admin/backups')).status === 200, `${r.status} ${alertOf(r)}`);
  r = await extra([['permission', 'backups.manage'], ['effect', 'grant'], ['ends', '']]);
  check('...changed (no end now)', r.status === 200 && one('SELECT ends_at e FROM user_permissions WHERE user_id = ?', P.helper.id).e === null && !/Given: Backups, until /.test(r.text));
  r = await extra([['permission', 'backups.manage'], ['effect', 'grant'], ['ends', '2000-01-01']]);
  check('a day in the past is refused and the choices are kept', r.status === 400 && /value="2000-01-01"/.test(r.text), `${r.status} ${alertOf(r)}`);
  r = await people('admin', [['action', 'extra_remove'], ['id', h], ['permission', 'backups.manage']]);
  check('...and removed', r.status === 200 && !count('SELECT COUNT(*) n FROM user_permissions WHERE user_id = ?', P.helper.id) && (await req('helper', 'GET', '/admin/backups')).status === 403);
  // A section-limited extra on a role that doesn't use sections (left over from #244).
  r = await extra([['permission', 'stories.edit'], ['effect', 'grant'], ['scope', 'sections']]);
  check('a section-limited extra can be given to a Contributor', r.status === 200, alertOf(r));
  const card = (await req('admin', 'GET', '/admin/editors?q=Extra+Helper')).text;
  check('...and the screen says what their sections are for', card.includes('for their extras: Edit other people’s drafts') || unescape(card).includes('for their extras: Edit other people’s drafts'));
  r = await people('admin', [['action', 'role'], ['id', h], ['role', 'contributor'], ['sections', 'youth']]);
  check('...they can be given sections', r.status === 200 && sectionsOf(P.helper.id) === 'youth' && (await req('helper', 'GET', `/admin/drafts/${D.youth}`)).status === 200, `${r.status} ${alertOf(r)}`);
  await people('admin', [['action', 'role'], ['id', h], ['role', 'editor'], ['sections', 'youth']]);
  check('...which stay through a change of role', roleIdNow(P.helper.id) === 'editor' && sectionsOf(P.helper.id) === 'youth');
  await people('admin', [['action', 'bulk_apply'], ['role', 'contributor'], ['pick', h]]);
  check('...and through a change for several people', roleIdNow(P.helper.id) === 'contributor' && sectionsOf(P.helper.id) === 'youth');
  await people('admin', [['action', 'extra_remove'], ['id', h], ['permission', 'stories.edit']]);
  check('...and go with the last thing that used them', sectionsOf(P.helper.id) === '');

  // Sections an extra used until it ran out don't come back with the next one.
  await extra([['permission', 'stories.edit'], ['effect', 'grant'], ['scope', 'sections']]);
  await people('admin', [['action', 'role'], ['id', h], ['role', 'contributor'], ['sections', 'youth']]);
  run('UPDATE user_permissions SET ends_at = 1 WHERE user_id = ?', P.helper.id);
  await extra([['permission', 'contact.view'], ['effect', 'grant'], ['scope', 'sections']]);
  check('a new extra starts with no sections when an old one ran out', sectionsOf(P.helper.id) === '');
  r = await extra([['permission', 'stories.edit'], ['effect', 'grant'], ['scope', '']]);
  check('how far a story right reaches has to be chosen', r.status === 400 && one("SELECT ends_at e FROM user_permissions WHERE user_id = ? AND permission = 'stories.edit'", P.helper.id).e === 1, `${r.status} ${alertOf(r)}`);
  for (const p of ['contact.view', 'stories.edit']) await people('admin', [['action', 'extra_remove'], ['id', h], ['permission', p]]);

  // An extra of a later release keeps the sections it needs.
  run("INSERT INTO user_permissions (user_id, permission, effect, scope, created_at) VALUES (?, 'later.permission', 'grant', 'sections', 1)", P.helper.id);
  run("INSERT INTO user_sections (user_id, section) VALUES (?, 'youth')", P.helper.id);
  await extra([['permission', 'backups.manage'], ['effect', 'grant']]);
  await people('admin', [['action', 'role'], ['id', h], ['role', 'editor']]);
  check('sections of an extra this version doesn’t know stay, also through a change of role', sectionsOf(P.helper.id) === 'youth' && roleIdNow(P.helper.id) === 'editor', sectionsOf(P.helper.id));
  await people('admin', [['action', 'role'], ['id', h], ['role', 'contributor']]);
  run('DELETE FROM user_permissions WHERE user_id = ?', P.helper.id); run('DELETE FROM user_sections WHERE user_id = ?', P.helper.id);

  // Someone else changed the person meanwhile.
  const markOf = (text, name) => new RegExp(`name="${name}" value="([^"]+)"`).exec(text)?.[1];
  const asked = await people('admin', [['action', 'bulk_confirm'], ['role', 'editor'], ['pick', b1], ['pick', b2]]);
  const m1 = markOf(asked.text, `seen_${b1}`), m2 = markOf(asked.text, `seen_${b2}`);
  run("INSERT INTO user_sections (user_id, section) VALUES (?, 'news')", P.bulk1.id);
  const part = await people('admin', [['action', 'bulk_apply'], ['role', 'editor'], ['pick', b1], [`seen_${b1}`, m1], ['pick', b2], [`seen_${b2}`, m2]]);
  check('several at once: only the person changed meanwhile is left alone, and named', !!m1 && !!m2 && roleIdNow(P.bulk1.id) === 'section' && roleIdNow(P.bulk2.id) === 'editor' && /data-result="refused"[^>]*><strong>Bulk One/.test(part.text), part.text.match(/ec-results[\s\S]{0,500}/)?.[0]);
  for (const [name, fields] of [['role', [['action', 'role'], ['role', 'contributor']]], ['extra', [['action', 'extra'], ['permission', 'backups.manage'], ['effect', 'grant']]]]) {
    const snap = snapshot();
    const old = await people('admin', [...fields, ['id', b1], ['seen', m1]]);
    const now = markOf(old.text.slice(old.text.indexOf(`data-person="${b1}"`)), 'seen');
    check(`${name}: a change made from an older view is refused (409)`, old.status === 409 && snapshot() === snap && !!now && now !== m1, `${old.status} ${alertOf(old)}`);
  }
  const slip = await people('admin', [['action', 'role'], ['role', 'section'], ['id', b1], ['seen', m1]]);
  check('a form refused for a missing choice keeps what it was made from', slip.status === 400 && markOf(slip.text.slice(slip.text.indexOf(`data-person="${b1}"`)), 'seen') === m1);
  run('UPDATE sessions SET fresh_at = 0 WHERE user_id = ?', P.admin.id);
  const held = await people('admin', [['action', 'bulk_apply'], ['role', 'editor'], ['pick', b1], [`seen_${b1}`, m1]]);
  run('UPDATE sessions SET fresh_at = ? WHERE user_id = ?', Date.now(), P.admin.id);
  check('asking for the second step again doesn’t hide that change', held.status === 401 && markOf(held.text, `seen_${b1}`) === m1);
  r = await people('admin', [['action', 'bulk_confirm'], ['role', ''], ['pick', b1]]);
  check('keeping roles with no section ticked is refused, and the ticks stay', r.status === 400 && new RegExp(`name="pick" value="${b1}"[^>]*checked`).test(r.text) && sectionsOf(P.bulk1.id).includes('news'), `${r.status} ${alertOf(r)}`);

  // Someone who may only look sees what they always did.
  const looks = await req('editor', 'GET', '/admin/editors?status=disabled');
  check('view only: names of active people, no addresses, filters, extras or forms', looks.status === 200 && looks.text.includes('Bulk One') && !looks.text.includes('Disabled Person') && !looks.text.includes('@synthetic.invalid') && !/name="(q|pick|action)"/.test(looks.text) && !looks.text.includes('Two-step'));
  check('the screen is called People', looks.text.includes('<h1>People</h1>') && /<span class="adm-label">People<\/span>/.test(looks.text));
}

// ---------- in a browser ----------
async function browser() {
  let chromium;
  try { ({ chromium } = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || '/opt/node-tools', 'package.json'))('playwright')); } catch { console.log('SKIP  browser checks (no Playwright)'); return; }
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
  const open = async (width, { js = true, viewing = false } = {}) => {
    const ctx = await b.newContext({ viewport: { width, height: 900 }, javaScriptEnabled: js, reducedMotion: 'reduce' });
    const jar = {};
    if (viewing) await view('admin', 'section', ['youth'], jar);
    await ctx.addCookies([['__Host-imc_session', P.admin.token], ...Object.entries(jar)].map(([name, value]) => ({ name, value, domain: 'localhost', path: '/', secure: true })));
    return { ctx, page: await ctx.newPage() };
  };
  const shots = process.env.SHOTS;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  for (const width of [360, 390, 1280]) {
    const { ctx, page } = await open(width);
    for (const [name, url] of [['roles', '/admin/roles?role=section'], ['roles-custom', `/admin/roles?role=${roleByName('Small manager').id}`], ['people', '/admin/editors']]) {
      await page.goto(BASE + url);
      if (name === 'people') await page.locator('[data-person] summary').nth(1).click();
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      check(`${name} at ${width}px: no sideways scrolling`, wide <= 0, `${wide}px`);
      const small = await page.evaluate(() => [...document.querySelectorAll('main :is(button, input:not([type=hidden]), select, summary, .cms-btn, .rl-chips a)')].filter((e) => e.getClientRects().length && e.getBoundingClientRect().height < 44).map((e) => `${e.tagName}.${e.className}[${e.getAttribute('name') ?? ''}] ${Math.round(e.getBoundingClientRect().height)}`));
      check(`${name} at ${width}px: targets are 44px tall`, small.length === 0, small.slice(0, 6).join(', '));
      const unnamed = await page.evaluate(() => [...document.querySelectorAll('main :is(input:not([type=hidden]), select)')].filter((e) => !e.labels?.length).map((e) => e.outerHTML.slice(0, 80)));
      check(`${name} at ${width}px: every field has a label`, unnamed.length === 0, unnamed.slice(0, 3).join());
      if (shots && width !== 360) {
        if (name === 'people') await page.locator('[data-person] summary').nth(1).click();
        await page.screenshot({ path: path.join(shots, `${name}-${width}.png`), fullPage: true });
      }
    }
    await ctx.close();
    const seen = await open(width, { viewing: true });
    await seen.page.goto(BASE + '/admin');
    check(`see-as banner at ${width}px: shown, no sideways scrolling, a 44px way out`, await seen.page.locator('.adm-viewas button').isVisible() && (await seen.page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0 && (await seen.page.locator('.adm-viewas button').boundingBox()).height >= 44);
    if (shots && width !== 360) await seen.page.screenshot({ path: path.join(shots, `see-as-${width}.png`) });
    await seen.ctx.close();
  }
  // The lists follow a switch at once; by keyboard.
  const { ctx, page } = await open(390);
  await page.goto(`${BASE}/admin/roles?role=${roleByName('Plain extra').id}`);
  const before = snapshot();
  await page.locator('input[name="perm_backups.manage"]').focus();
  await page.keyboard.press('Space');
  await page.waitForFunction(() => document.querySelector('[data-preview-menu]').textContent.includes('Backups'), null, { timeout: 5000 }).catch(() => {});
  check('a switch updates "What their menu shows" without saving', (await page.textContent('[data-preview-menu]')).includes('Backups') && (await page.textContent('[data-preview-can]')).includes('Backups') && snapshot() === before);
  await page.selectOption('select[name="perm_stories.edit"]', 'own');
  await page.waitForFunction(() => document.querySelector('[data-preview-can]').textContent.includes('only their own'), null, { timeout: 5000 }).catch(() => {});
  check('...and so does a reach menu', (await page.textContent('[data-preview-can]')).includes('only their own'));
  await ctx.close();
  const plain = await open(390, { js: false });
  await plain.page.goto(`${BASE}/admin/roles?role=${roleByName('Plain extra').id}`);
  await plain.page.check('input[name="perm_backups.manage"]');
  await plain.page.click('button:has-text("Save changes")');
  check('saving works without JavaScript', plain.page.url().includes('n=saved') && grantsOf(roleByName('Plain extra').id).some((g) => g.permission === 'backups.manage'), plain.page.url());
  await plain.ctx.close();
  await b.close();
}

try {
  seed();
  check('the server starts', await startServer(), logs.join(''));
  section('setup');
  await switches(); section('every switch');
  await seeAs(); section('see as a role');
  await escalation(); section('escalation');
  await peopleScreen(); section('people');
  await browser(); section('browser');
  check('nothing about a person’s address or number is logged', !logs.join('').includes('@synthetic.invalid'));
} catch (err) {
  fails++;
  console.log('FAIL  the run stopped', err);
} finally {
  server?.kill();
  db?.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`${passes} passed, ${fails} failed`);
if (fails) { console.log(logs.join('').slice(-3000)); process.exit(1); }
