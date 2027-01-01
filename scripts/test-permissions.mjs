#!/usr/bin/env node
// Roles and permissions (issues #177 and #178): the pure rules, the migrations (042, 043) on a database with accounts,
// and an end-to-end matrix over every admin page, API route and action as signed out, Contributor, Section editor
// (inside and outside their sections), Editor and Administrator against the BUILT server, asserting that the database is unchanged whenever something is refused.
// Throwaway DATA_DIR, synthetic data only, a local mock of the email endpoint; no network.
//   npm run build
//   node scripts/test-permissions.mjs          # from the repo root; PORT (default 4621), MAIL_PORT (default PORT+1)
// Optional: SHOTS=<folder> saves screenshots and runs axe (PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1, AXE_JS).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import * as P from '../src/lib/permissions.ts';
import { findPlaywright } from './test-browser.mjs';

// The background matching of older photos writes app_state a few seconds after a start; this suite compares whole tables.
process.env.PHOTO_TWINS_DELAY_MS ||= '3600000';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 4621);
const MAIL_PORT = Number(process.env.MAIL_PORT || PORT + 1);
const BASE = `http://localhost:${PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-permissions-'));
// A run that must include the browser checks takes the screenshots too, into a throwaway folder.
const SHOTS = process.env.SHOTS || (process.env.REQUIRE_BROWSER === '1' ? path.join(process.env.SCRATCH || os.tmpdir(), 'permission-shots') : '');
let fails = 0, passes = 0, server, mail, db, browser;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(100); } return false; }

// ================= (a) the pure rules =================
function unit() {
  const admin = { id: 1, role: 'admin', access: 'contributor' }, editor = { id: 2, role: 'editor', access: 'full' }, writer = { id: 3, role: 'editor', access: 'contributor' };
  const own = { createdBy: 3, source: 'editor', status: 'in_review', everLive: false, scheduled: false, section: 'news', reviewState: 'draft' };
  check('levels: admin, full editor, contributor', P.effectiveLevel(admin) === 'admin' && P.effectiveLevel(editor) === 'editor' && P.effectiveLevel(writer) === 'contributor');
  for (const access of ['', 'FULL', 'Full', 'owner', null, undefined]) check(`an editor with access ${JSON.stringify(access)} is a Contributor`, P.effectiveLevel({ id: 3, role: 'editor', access }) === 'contributor');
  for (const actor of [null, undefined, {}, { id: 3, role: 'owner', access: 'full' }, { id: 3, role: '', access: 'full' }, { id: 0, role: 'admin' }, { id: '1', role: 'admin' }, { id: 1, role: 'admin', status: 'disabled' }, { id: 1, role: 'admin', status: 'invited' }]) {
    check(`nobody recognised (${JSON.stringify(actor)}) may do nothing`, P.ACTIONS.every((a) => !P.can(actor, a, own)) && P.draftScope(actor) === 'none' && !P.mayReachPath(actor, '/admin'));
  }
  for (const actor of [admin, editor, writer]) for (const action of ['draft.destroy', 'admin', '', 'toString', 'constructor', '__proto__']) check(`unknown action ${JSON.stringify(action)} is refused (${actor.id})`, !P.can(actor, action, own));
  for (const actor of [admin, editor, writer]) for (const action of [...P.DRAFT_ACTIONS, ...P.STORY_ACTIONS]) check(`${action} without an item is refused (${actor.id})`, !P.can(actor, action) && !P.can(actor, action, null));
  const OFF_AT_FIRST = ['groups.manage', 'magazine.view', 'magazine.manage', 'family.manage', 'family.settings', 'language.manage', 'design.use', 'design.manage', 'newsletter.edit', 'audience.view', 'audience.manage', 'audience.links', 'newsletter.connect', 'newsletter.draft', 'searchconsole.view', 'searchconsole.connect', 'social.edit', 'social.post', 'social.connect'];
  check('administrators may do every action (the groups, languages and magazine screens only while those features are on; they start off)', P.ACTIONS.every((a) => P.can(admin, a, own) === !OFF_AT_FIRST.includes(a)));
  // Issue #244 named each administrator area; an Editor holds none of them (only the calendar, which everyone has).
  const ADMINS_ONLY = ['admin.manage', 'author.link', 'church.link', 'correction.remove', 'notes.moderate', 'issue.manage', 'navigation.manage', 'sections.manage', 'groups.manage', 'language.manage', 'homepage.manage', 'chrome.manage', 'appearance.manage', 'backups.manage', 'people.manage', 'roles.manage', 'activity.view', 'services.manage', 'security.manage', 'notices.manage', 'organization.manage', 'features.manage', 'publishing.manage', 'storage.view', 'guide.manage', 'redirects.manage', 'search.manage', 'google.manage', 'podcast.manage', 'family.settings', 'audience.manage', 'newsletter.connect', 'social.connect', 'searchconsole.connect'];
  check('editors may do everything but what only administrators may', P.ACTIONS.every((a) => P.can(editor, a, own) === !(ADMINS_ONLY.includes(a) || OFF_AT_FIRST.includes(a))), P.ACTIONS.filter((a) => !P.can(editor, a, own)).join());
  // Issue #244: roles are data. A role's screens open only with that screen's permission; the built-in proof and the
  // store's rules are in test-roles.mjs.
  const roleWith = (...keys) => ({ id: 12, role: 'editor', access: 'contributor', roleId: 'r_synthetic', roleName: 'Synthetic role', rolePermissions: keys.map((k) => [k, 'all']) });
  const SCREENS = { '/admin/navigation': 'navigation.manage', '/admin/issues': 'issue.manage', '/admin/sections': 'sections.manage', '/admin/sections/new': 'sections.manage', '/admin/homepage/preview': 'homepage.manage', '/admin/header-footer': 'chrome.manage', '/admin/appearance': 'appearance.manage', '/admin/backups': 'backups.manage', '/api/admin/backups': 'backups.manage', '/admin/redirects': 'redirects.manage', '/admin/site-check': 'sitecheck.view', '/admin/audit': 'activity.view', '/api/admin/audit': 'activity.view', '/admin/corrections/1': 'correction.remove', '/admin/authors': 'author.manage', '/admin/churches': 'church.manage', '/admin/topics': 'topic.manage', '/admin/pages': 'page.manage', '/admin/editors': 'editors.view', '/api/admin/editors': 'people.manage' };
  for (const key of new Set(Object.values(SCREENS))) for (const [route, needs] of Object.entries(SCREENS)) {
    const who = roleWith(key);
    const wanted = needs === key || (route === '/admin/editors' && key === 'people.manage');
    check(`a role with only ${key}: ${route} is ${wanted ? 'reachable' : 'closed'}`, P.mayReachPath(who, route) === wanted);
  }
  check('changing people needs people.manage, not just seeing them', !P.mayReachPath(roleWith('editors.view'), '/admin/editors', 'POST') && P.mayReachPath(roleWith('people.manage'), '/admin/editors', 'POST'));
  check('a role without any of them reaches no settings screen and no unlisted address', !Object.keys(SCREENS).some((r) => P.mayReachPath(roleWith(), r)) && !P.mayReachPath(roleWith(), '/admin/nothing-here'));
  check('topics and series (issue #190) are managed by editors and administrators only', P.can(admin, 'topic.manage') && P.can(editor, 'topic.manage') && !P.can(writer, 'topic.manage') && !P.can({ id: 4, role: 'editor', access: 'section', sections: ['news'] }, 'topic.manage'));
  check('a contributor may only view and edit their own open draft, create, and manage their account', P.ACTIONS.filter((a) => P.can(writer, a, own)).sort().join() === 'account.manage,calendar.view,draft.create,draft.edit,draft.note,draft.submit,draft.view,draft.withdraw,media.use,profile.edit', P.ACTIONS.filter((a) => P.can(writer, a, own)).join());
  for (const [name, over] of [['another person', { createdBy: 2 }], ['nobody', { createdBy: null }], ['a form submission', { source: 'form' }], ['an agent draft', { source: 'agent' }], ['a studio record', { source: 'studio' }], ['an unknown source', { source: 'x' }], ['ever live', { everLive: true }], ['ever-live unknown', { everLive: undefined }]]) {
    const item = { ...own, ...over };
    check(`a contributor cannot open a draft of ${name}`, !P.can(writer, 'draft.view', item) && !P.can(writer, 'draft.edit', item) && P.decideDraft(writer, 'draft.edit', item) === 'hidden');
  }
  check('a scheduled or closed own draft is read only', !P.can(writer, 'draft.edit', { ...own, scheduled: true }) && !P.can(writer, 'draft.edit', { ...own, status: 'rejected' }) && !P.can(writer, 'draft.edit', { ...own, status: 'published' }) && !P.can(writer, 'draft.edit', { ...own, status: 'odd' }) && P.can(writer, 'draft.view', { ...own, status: 'rejected' }));
  check('decideDraft: forbidden for something they may open', P.decideDraft(writer, 'draft.publish', own) === 'forbidden' && P.decideDraft(writer, 'draft.edit', own) === 'ok' && P.decideDraft(writer, 'draft.view', null) === 'hidden');
  check('storedLevel: only the three roles', P.storedLevel('owner') === null && P.storedLevel('') === null && P.storedLevel('contributor').access === 'contributor' && P.storedLevel('editor').access === 'full');
  check('list scope', P.draftScope(admin) === 'all' && P.draftScope(editor) === 'all' && P.draftScope(writer).own === 3);
  unitSections(writer);
  for (const p of ['/admin/editors', '/admin/authors', '/admin/authors/1', '/admin/authors/1/link', '/admin/authors/1/photo', '/admin/churches', '/admin/churches/1', '/admin/churches/1/link', '/admin/pages', '/admin/pages/1', '/admin/pages/1/publish', '/api/admin/pages/1/publish', '/api/admin/pages/1/photos', '/admin/topics', '/admin/topics/1', '/admin/topics/1/merge', '/admin/topics/series/1', '/admin/published', '/admin/bulk', '/admin/audit', '/admin/new-page', '/api/admin/stories/edit', '/api/admin/new', '/api/admin', '/admin/drafts/1/x', '/admin/%65ditors']) check(`a contributor cannot reach ${p}`, !P.mayReachPath(writer, p));
}

// ---- section editors (issue #178), pure ----
function unitSections(writer) {
  const one = { id: 4, role: 'editor', access: 'section', sections: ['youth'] };
  const two = { id: 5, role: 'editor', access: 'section', sections: 'youth,columns,bogus' }; // as group_concat gives it: retired key mapped, unknown dropped
  const none = { id: 3, role: 'editor', access: 'section', sections: 'bogus,' };
  const at = (section, over = {}) => ({ createdBy: 2, source: 'editor', status: 'in_review', everLive: false, scheduled: false, section, reviewState: 'draft', ...over });
  check('section: the level, and its keys', P.effectiveLevel(one) === 'section' && P.sectionsOf(one).join() === 'youth' && P.sectionsOf(two).join() === 'features,youth' && P.sectionsOf(none).length === 0 && P.sectionsOf(writer).length === 0);
  check('section: sections never matter for another level', P.sectionsOf({ id: 2, role: 'editor', access: 'contributor', sections: ['news'] }).length === 0 && !P.can({ id: 9, role: 'editor', access: 'contributor', sections: ['news'] }, 'draft.view', at('news')));
  for (const [name, actor] of [['one', one], ['two', two]]) {
    const mine = P.sectionsOf(actor), other = 'news';
    for (const source of ['editor', 'form', 'agent']) for (const action of P.DRAFT_ACTIONS) {
      check(`section ${name}: ${action} on a ${source} draft inside is ${action !== 'draft.feature'}`, P.can(actor, action, at(mine[0], { source })) === (action !== 'draft.feature'));
      check(`section ${name}: ${action} on a ${source} draft outside is refused`, !P.can(actor, action, at(other, { source })));
      // Additional sections are not part of the item at all: listing it in theirs grants nothing.
      check(`section ${name}: ${action} through additionalSections only is refused`, !P.can(actor, action, at(other, { source, additionalSections: mine })));
    }
    const own = at(other, { createdBy: actor.id });
    check(`section ${name}: their own draft outside has Contributor rights only`, P.ACTIONS.filter((a) => P.DRAFT_ACTIONS.includes(a) && P.can(actor, a, own)).sort().join() === 'draft.edit,draft.note,draft.submit,draft.view,draft.withdraw' && !P.can(actor, 'draft.edit', { ...own, scheduled: true }) && !P.can(actor, 'draft.view', { ...own, everLive: true }));
    check(`section ${name}: stories inside, not outside, never Featured`, P.can(actor, 'story.edit', { section: mine[0] }) && P.can(actor, 'story.unpublish', { section: mine[0] }) && !P.can(actor, 'story.feature', { section: mine[0] }) && !P.can(actor, 'story.edit', { section: other }) && !P.can(actor, 'story.unpublish', { section: other }));
    check(`section ${name}: global actions`, P.GLOBAL_ACTIONS.filter((a) => P.can(actor, a)).sort().join() === 'account.manage,bulk.use,calendar.view,draft.create,media.use,profile.edit,story.list,submission.notify', P.GLOBAL_ACTIONS.filter((a) => P.can(actor, a)).join());
    check(`section ${name}: paths`, P.mayReachPath(actor, '/admin/published') && P.mayReachPath(actor, '/admin/bulk') && P.mayReachPath(actor, '/api/admin/stories/edit') && !['/admin/editors', '/admin/authors', '/admin/authors/1/link', '/admin/churches', '/admin/churches/1/link', '/admin/pages', '/admin/pages/1/delete', '/api/admin/pages/1/unpublish', '/admin/topics', '/admin/topics/1', '/admin/topics/1/merge', '/admin/topics/series/1', '/admin/audit', '/admin/homepage', '/admin/sections', '/admin/appearance', '/admin/appearance/preview', '/admin/services', '/admin/services/email', '/admin/security', '/admin/notices', '/admin/organization', '/admin/groups', '/admin/languages', '/admin/podcast', '/admin/style-guide', '/admin/new-page', '/api/admin/new'].some((p) => P.mayReachPath(actor, p)));
    check(`section ${name}: scopes`, P.draftScope(actor).own === actor.id && P.draftScope(actor).sections.join() === mine.join() && P.storyScope(actor).sections.join() === mine.join());
  }
  check('section two: moving between their two is allowed, out and in are not', P.mayMoveDraft(two, at('youth'), 'features') && !P.mayMoveDraft(two, at('youth'), 'news') && !P.mayMoveDraft(two, at('news'), 'youth') && P.mayMoveStory(two, 'youth', 'features') && !P.mayMoveStory(two, 'youth', 'news') && !P.mayMoveStory(two, 'news', 'youth'));
  check('section: their own draft moves anywhere, someone else’s never into theirs', P.mayMoveDraft(one, at('news', { createdBy: one.id }), 'youth') && P.mayMoveDraft(one, at('youth', { createdBy: one.id }), 'news') && !P.mayMoveDraft(one, at('news'), 'youth') && !P.mayMoveDraft(one, at('news', { createdBy: one.id, everLive: true }), 'youth'));
  check('section: only their own additional sections change; the others stay; forged ones are ignored', P.mergeAdditional(one, ['news', 'youth'], ['kids']).join() === 'news' && P.mergeAdditional(one, ['news'], ['youth', 'features']).join() === 'news,youth' && P.mergeAdditional(writer, ['news'], ['kids']).join() === 'kids');
  check('section: a scheduled own draft needs both sections, and the menu says so', !P.mayMoveDraft(one, at('youth', { createdBy: one.id, scheduled: true }), 'news') && !P.mayMoveDraft(one, at('news', { createdBy: one.id, scheduled: true }), 'youth') && P.mayMoveDraft(two, at('youth', { createdBy: two.id, scheduled: true }), 'features') && P.sectionChoices(one, at('youth', { createdBy: one.id, scheduled: true })).join() === 'youth' && !P.mayMoveDraft(writer, at('youth', { createdBy: writer.id, scheduled: true }), 'news'));
  check('section: an editor offers only theirs', P.sectionChoices(one, at('youth')).join() === 'youth' && P.sectionChoices(one, at('news', { createdBy: one.id })) === null && P.sectionChoices(writer, at('news')) === null && P.extraChoices(writer) === null);
  const items = [at('news'), at('youth'), at('news', { createdBy: 3 }), at('youth', { createdBy: 3, scheduled: true })];
  check('section with no valid section is exactly a Contributor', P.ACTIONS.every((a) => items.every((i) => P.can(none, a, i) === P.can(writer, a, i))) && P.draftScope(none).own === 3 && !P.draftScope(none).sections && P.storyScope(none) === 'none' && !P.mayReachPath(none, '/admin/published'));
  check('section: storedLevel', P.storedLevel('section').access === 'section' && P.storedLevel('section').role === 'editor');
  check('story scope', P.storyScope(writer) === 'none' && P.storyScope(null) === 'none' && P.storyScope({ id: 2, role: 'editor', access: 'full' }) === 'all');
}

// ================= (d) the migration =================
const sha = (v) => createHash('sha256').update(v).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const PEOPLE = {};
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
function addSession(userId) {
  const t = token(), now = Date.now();
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', sha(t), userId, now, now, now + 6 * 86400000, now);
  return t;
}
function migrate() {
  db = openDatabase(scratch);
  const all = readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations'));
  runMigrations(db, all.filter((m) => m.name < '042'));
  const now = Date.now();
  for (const [key, role, status] of [['admin', 'admin', 'active'], ['editor', 'editor', 'active'], ['editor2', 'editor', 'active'], ['invitee', 'editor', 'invited'], ['gone', 'editor', 'disabled']]) {
    const id = Number(run('INSERT INTO users (email, name, role, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', `${key}@synthetic.invalid`, `Synthetic ${key}`, role, status, now, now, status === 'invited' ? null : now).lastInsertRowid);
    PEOPLE[key] = { id };
    run('INSERT INTO password_credentials (user_id, hash, updated_at) VALUES (?, ?, ?)', id, 'synthetic-hash-' + key, now);
    run('INSERT INTO passkeys (id, user_id, public_key, counter, transports, device_name, created_at) VALUES (?, ?, ?, 0, ?, ?, ?)', 'pk-' + key, id, 'c3ludGhldGlj', '[]', 'Synthetic key', now);
    if (status === 'active') PEOPLE[key].token = addSession(id);
  }
  const snap = () => JSON.stringify({
    users: q('SELECT id, email, name, role, status, created_at, updated_at, activated_at FROM users ORDER BY id'),
    sessions: q('SELECT * FROM sessions ORDER BY id'), passkeys: q('SELECT id, user_id, counter FROM passkeys ORDER BY id'), passwords: q('SELECT * FROM password_credentials ORDER BY user_id'),
  });
  const before = snap();
  const applied = runMigrations(db, all);
  check('migration 042 applies on a database with accounts, sessions and passkeys', applied.includes('042_contributor_access.sql'), applied.join());
  check('...and loses or changes nothing that existed', snap() === before);
  check('migration 043 applies with it: an empty user_sections table', applied.includes('043_section_editors.sql') && q('SELECT * FROM user_sections').length === 0, applied.join());
  migration043();
  check('...every existing account has full access (nobody gains or loses anything)', q("SELECT COUNT(*) n FROM users WHERE access = 'full'")[0].n === 5);
  run("INSERT INTO users (email, name, role, status, created_at, updated_at) VALUES ('default@synthetic.invalid', 'Default', 'editor', 'disabled', ?, ?)", now, now);
  check('...and a row inserted without saying gets the least access', one("SELECT access FROM users WHERE email = 'default@synthetic.invalid'").access === 'contributor');
  run("DELETE FROM users WHERE email = 'default@synthetic.invalid'");
  // No adoption of the repository's archive stories in this throwaway database.
  run("INSERT OR IGNORE INTO app_state(key, value, updated_at) VALUES ('git_adopted_at', ?, ?)", String(now), now);
  // The bootstrap script still makes a working administrator.
  const boot = path.join(scratch, 'boot');
  execFileSync(process.execPath, ['scripts/create-admin.mjs', 'first@synthetic.invalid', 'First Admin'], { env: { ...process.env, DATA_DIR: boot }, stdio: 'ignore' });
  const b = openDatabase(boot);
  const row = b.prepare('SELECT role, access FROM users').get();
  b.close();
  check('scripts/create-admin.mjs creates an administrator with full access', row.role === 'admin' && row.access === 'full', JSON.stringify(row));
}

/** 043 alone, on a database that already has every role. */
function migration043() {
  const dir = path.join(scratch, 'm043');
  const d = openDatabase(dir);
  const all = readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations'));
  runMigrations(d, all.filter((m) => m.name < '043'));
  for (const [email, role, access] of [['a', 'admin', 'full'], ['e', 'editor', 'full'], ['c', 'editor', 'contributor']]) d.prepare('INSERT INTO users (email, name, role, access, status, created_at, updated_at) VALUES (?, ?, ?, ?, \'active\', 1, 1)').run(`${email}@synthetic.invalid`, email, role, access);
  const before = JSON.stringify(d.prepare('SELECT * FROM users ORDER BY id').all());
  const applied = runMigrations(d, all.filter((m) => m.name < '044')); // 043 alone: later ones add columns
  check('migration 043 on a populated database changes no account', applied[0] === '043_section_editors.sql' && JSON.stringify(d.prepare('SELECT * FROM users ORDER BY id').all()) === before, applied.join());
  d.prepare("INSERT INTO user_sections (user_id, section) VALUES (3, 'youth')").run();
  d.prepare('DELETE FROM users WHERE id = 3').run();
  check('...and a deleted account takes its sections with it', d.prepare('SELECT COUNT(*) n FROM user_sections').get().n === 0);
  d.close();
}

// ================= server, mail mock, clients =================
const SECRET = { email: 'private-submitter-7f3@contacts.invalid', phone: '555-0199-7f3', name: 'Privatename Sevenfthree', church: 'Privatechurch 7f3', note: 'agentnote-7f3 private', url: 'https://example.invalid/private-source-7f3', reject: 'rejectnote-7f3', otherTitle: 'SECRETTITLE-7f3' };
const contributorBodies = [];
// What a section editor must never see: values that exist only on items outside their sections.
const OUT = { email: 'outside-submitter-9c1@contacts.invalid', phone: '555-0199-9c1', name: 'Outsidename Nineonec', church: 'Outsidechurch 9c1', note: 'agentnote-9c1 outside', url: 'https://example.invalid/outside-source-9c1', reject: 'rejectnote-9c1', title: 'OUTSIDETITLE-9c1' };
const sectionBodies = [];
const SECTION_PEOPLE = new Set(['youth', 'two', 'none']);
const sentMail = [], mailText = [], mailBox = [];
async function start() {
  mail = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => { try { const j = JSON.parse(body); for (const m of Array.isArray(j) ? j : [j]) { sentMail.push(...m.to); mailText.push(m.text ?? ''); mailBox.push({ to: [].concat(m.to).join(), text: `${m.subject} ${m.text} ${m.html}` }); } } catch { /* not json */ } res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"data":[]}'); });
  });
  await new Promise((r) => mail.listen(MAIL_PORT, '127.0.0.1', r));
  server = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: ROOT,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: scratch, SITE_URL: BASE, AUTH_SECRET: 'synthetic-permissions-auth-' + 's'.repeat(40), SCHEDULE_CHECK_MS: '300', SCHEDULE_START_DELAY_MS: '0',
      AGENT_API_TOKEN: 'made-up-agent-token-' + 'p'.repeat(24), PUBLISH_TOKEN: '', RESEND_API_KEY: 'made-up', EMAIL_FROM: 'test@synthetic.invalid', EMAIL_API_URL: `http://127.0.0.1:${MAIL_PORT}/emails`,
      GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', NO_PROXY: 'localhost,127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => logs.push(String(d)));
  server.stderr.on('data', (d) => logs.push(String(d)));
  check('built server starts', await until(async () => { try { await fetch(BASE + '/admin/login'); return true; } catch { return false; } }));
  db.exec('PRAGMA busy_timeout = 5000');
}

async function req(who, method, url, fields, headers = {}) {
  const h = { ...headers };
  const person = who && PEOPLE[who];
  if (person) h.Cookie = `__Host-imc_session=${person.token}`;
  if (method !== 'GET') h.Origin = BASE;
  let body;
  if (fields instanceof FormData) body = fields;
  else if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' });
  const text = await res.text();
  if (who === 'writer') contributorBodies.push({ url, method, text: text + ' ' + (res.headers.get('location') ?? '') });
  if (SECTION_PEOPLE.has(who)) sectionBodies.push({ who, url, method, sent: fields instanceof FormData ? '' : JSON.stringify(fields ?? ''), text: text + ' ' + (res.headers.get('location') ?? '') });
  return { status: res.status, loc: res.headers.get('location') ?? '', text };
}

// Everything a refusal must leave untouched (sessions slide their own timestamps, so they are not here).
// Every table is compared except: sessions and users (compared by column below), the audit log and sign-in attempts (a refusal may be
// recorded), one-time challenges, migrations, and the search index's own shadow tables (stories is compared). The list of sent emails and the hour's send
// counter are left out too: queued emails of earlier actions write them at any moment.
const SKIP_TABLES = /^(sqlite_.*|sessions|users|audit_log|email_log|email_hour|login_attempts|webauthn_challenges|schema_migrations|migrations|stories_fts.*)$/;
function snapshot(except) {
  const out = q("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((r) => r.name).filter((t) => t !== except && !SKIP_TABLES.test(t)).map((t) => JSON.stringify(q(`SELECT * FROM ${t}`)));
  out.push(JSON.stringify(q('SELECT id, email, name, role, access, status, notify_submissions FROM users ORDER BY id')));
  const files = [];
  const walk = (d) => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(path.join(d, e.name)) : files.push(path.join(d, e.name)); };
  walk(path.join(scratch, 'uploads')); walk(path.join(scratch, 'media'));
  out.push(files.sort().map((f) => `${f}:${sha(fs.readFileSync(f))}`).join());
  return out.join('\n');
}

function PNG_HEAD() { return Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]); }
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
let serial = 0;
const BODY = 'Synthetic body text for a permissions test story, long enough to be published.';
/** A fresh draft: kind own (the contributor's), other (an editor's), form, agent, or live (the contributor's, published). */
const AREA = { news: 'conference', youth: 'youth', features: '', kids: '' };
async function fixture(kind, { photos = 2, status, title, section = 'news', extras = [], owner = 'writer', secret = SECRET, featured = 0 } = {}) {
  serial++;
  const now = Date.now();
  const by = kind === 'own' || kind === 'live' ? PEOPLE[owner].id : kind === 'other' ? PEOPLE.editor.id : null;
  const source = kind === 'form' || kind === 'agent' ? kind : 'editor';
  const name = title ?? (secret === OUT && kind !== 'own' ? `${OUT.title} ${serial}` : kind === 'own' || kind === 'live' ? `Synthetic mine ${serial}` : `${SECRET.otherTitle} ${serial}`);
  const id = Number(run(
    `INSERT INTO drafts (status, source, title, section, area, author, date, body, submitter_name, submitter_email, submitter_phone, submitter_church, agent_note, source_url, reject_note, created_at, created_by, updated_at)
     VALUES (?, ?, ?, ?, ?, 'Synthetic Author', '2026-10-01', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    status ?? (source === 'editor' ? 'in_review' : 'new'), source, name, section, AREA[section], BODY,
    ...(kind === 'form' ? [secret.name, secret.email, secret.phone, secret.church] : [null, null, null, null]),
    kind === 'agent' ? secret.note : null, kind === 'agent' ? secret.url + serial : null, status === 'rejected' ? secret.reject : null, now, by, now,
  ).lastInsertRowid);
  // Issue #179: a dashboard draft starts as its writer's to work on (createDraft stores the same).
  run('UPDATE drafts SET additional_sections = ?, featured = ?, review_state = ? WHERE id = ?', JSON.stringify(extras), featured, source === 'editor' ? 'draft' : 'submitted', id);
  fs.mkdirSync(path.join(scratch, 'uploads', String(id)), { recursive: true });
  const photoIds = [];
  for (let i = 0; i < photos; i++) {
    const rel = `${id}/p${i}.png`;
    fs.writeFileSync(path.join(scratch, 'uploads', rel), PNG);
    photoIds.push(Number(run('INSERT INTO draft_photos (draft_id, path, ext, alt, position, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, rel, 'png', 'Synthetic photo', i, now).lastInsertRowid));
  }
  const d = { id, photoIds, title: name };
  if (kind === 'live') {
    const r = await req('admin', 'POST', `/api/admin/drafts/${id}/publish`, { version: ver(id) });
    check('fixture: the live story is published', r.loc.includes('n=published'), `${r.status} ${r.loc}`);
    d.slug = one('SELECT slug FROM drafts WHERE id = ?', id).slug;
  }
  return d;
}
const ver = (id) => String(one('SELECT updated_at u FROM drafts WHERE id = ?', id)?.u ?? 0);
const draftRow = (id) => one('SELECT * FROM drafts WHERE id = ?', id);

function editorFields(id, over = {}) {
  const d = draftRow(id);
  return { version: ver(id), title: `${d.title} edited`, dek: '', section: d.section, area: d.area, author: d.author, date: d.date, body: d.body, ...over };
}

/** A synthetic library upload (issue #183), put there directly. */
// A picture that parses (copying one removes hidden information) and differs from the drafts' PNG.
const LIB_BYTES = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5XcAAAAASUVORK5CYII=', 'base64');
const LIB = sha(LIB_BYTES);
function libraryPhoto() {
  fs.mkdirSync(path.join(scratch, 'uploads', 'library'), { recursive: true });
  fs.writeFileSync(path.join(scratch, 'uploads', 'library', `${LIB}.png`), LIB_BYTES);
  run("INSERT OR IGNORE INTO library_photos (sha256, uploaded, ext, bytes, alt, created_at, updated_at) VALUES (?, 1, 'png', ?, 'Synthetic library photo', 1, 1)", LIB, LIB_BYTES.length);
}

// The editor's preview is a page (issue #347); everything else is an action of the draft API.
const draftUrl = (id, action) => (action === 'preview' ? `/admin/drafts/${id}/preview` : `/api/admin/drafts/${id}/${action}`);

// ---- the matrix ----
const WHO = ['out', 'writer', 'editor', 'admin'];
const KINDS = ['own', 'other', 'form', 'agent', 'live'];

// Every action of /api/admin/drafts/<id>/<action>: how to send it, and the fixture it needs to really change something.
const ACTION_CASES = {
  save: [{ name: 'save', fields: (d) => editorFields(d.id) }],
  preview: [{ name: 'preview', fields: (d) => editorFields(d.id), readOnly: true }],
  publish: [{ name: 'publish', fields: (d) => ({ version: ver(d.id) }) }],
  reject: [{ name: 'reject', fields: (d) => ({ version: ver(d.id), note: 'Synthetic' }) }],
  restore: [{ name: 'restore', fields: (d) => ({ version: ver(d.id) }), prepare: (d) => run("UPDATE drafts SET status = 'rejected' WHERE id = ? AND status <> 'published'", d.id) }],
  schedule: [{ name: 'schedule', fields: (d) => ({ version: ver(d.id), publish_at: '2027-05-01T09:00' }) }],
  unschedule: [{ name: 'unschedule', fields: (d) => ({ version: ver(d.id) }), prepare: (d) => run("UPDATE drafts SET publish_at = ?, publish_at_by = ? WHERE id = ? AND status <> 'published'", Date.now() + 86400000 * 30, PEOPLE.editor.id, d.id) }],
  photos: [
    { name: 'upload', fields: (d) => { const f = new FormData(); f.set('version', ver(d.id)); f.set('op', 'upload'); f.set('photos', new Blob([PNG], { type: 'image/png' }), 'x.png'); return f; } },
    ...['up', 'down', 'lead', 'delete'].map((op) => ({ name: op, fields: (d) => ({ version: ver(d.id), op: `${op}:${d.photoIds[op === 'down' || op === 'delete' ? 0 : 1] ?? 999999}` }) })),
    { name: 'move', fields: (d) => ({ version: ver(d.id), op: `move:${d.photoIds[0] ?? 999999}`, to: '2' }) },
    // Issue #183: copy a library photo into the draft.
    { name: 'library', fields: (d) => ({ version: ver(d.id), op: `library:${LIB}` }), prepare: () => libraryPhoto() },
    { name: 'replace', fields: (d) => { const f = new FormData(); f.set('version', ver(d.id)); f.set('op', `replace:${d.photoIds[0] ?? 999999}`); f.set(`replacement_${d.photoIds[0] ?? 999999}`, new Blob([PNG], { type: 'image/png' }), 'y.png'); return f; } },
  ],
  // Versions in other languages (issue #271): the suite turns the feature on for these (actionMatrix).
  translation: [
    // A published draft may have a version made of it, so there is no "closed draft" case here.
    { name: 'make', fields: (d) => ({ version: ver(d.id), op: 'make', new_language: 'es' }), kinds: (k) => k !== 'live' },
    { name: 'check', fields: (d) => ({ version: ver(d.id), op: 'check' }), prepare: (d) => run('UPDATE drafts SET machine_translated = 1 WHERE id = ?', d.id) },
    { name: 'unlink', fields: (d) => ({ version: ver(d.id), op: 'unlink' }), prepare: (d) => anotherVersion(d) },
  ],
  // Review (issue #179): each from a step it is allowed from. `writerOnly`: someone who may publish is refused by the step rules.
  // "Choose from library" (issue #183): without the editor's fields it only opens the picker.
  library: [{ name: 'library', fields: (d) => ({ version: ver(d.id) }), readOnly: true }],
  submit: [{ name: 'submit', fields: (d) => ({ version: ver(d.id) }), prepare: (d) => atStep(d, 'draft') }],
  withdraw: [{ name: 'withdraw', fields: (d) => ({ version: ver(d.id) }), prepare: (d) => atStep(d, 'submitted'), writerOnly: true }],
  approve: [{ name: 'approve', fields: (d) => ({ version: ver(d.id) }), prepare: (d) => atStep(d, 'submitted') }],
  changes: [{ name: 'changes', fields: (d) => ({ version: ver(d.id), review_note: 'Synthetic note' }), prepare: (d) => atStep(d, 'submitted') }],
};
const atStep = (d, state) => run("UPDATE drafts SET review_state = ? WHERE id = ? AND status <> 'published'", state, d.id);
/** A second version in the same set, owned by whoever owns the first. */
const anotherVersion = (d) => {
  const set = `t:synthetic-${d.id}`;
  run("INSERT INTO drafts (status, source, title, section, area, author, date, body, created_at, created_by, updated_at, language) SELECT status, source, title, section, area, author, date, body, created_at, created_by, updated_at, 'es' FROM drafts WHERE id = ?", d.id);
  run('UPDATE drafts SET translation_set = ? WHERE id IN (?, (SELECT max(id) FROM drafts))', set, d.id);
};
const WRITER_ALLOWED = new Set(['make', 'unlink', 'save', 'preview', 'upload', 'up', 'down', 'lead', 'delete', 'move', 'replace', 'library', 'submit', 'withdraw']);

async function actionMatrix() {
  for (const [action, cases] of Object.entries(ACTION_CASES)) {
    const languages = action === 'translation';
    if (languages) {
      run(`INSERT INTO feature_settings (id, version, config, updated_at) VALUES (1, 1, '{"on":["languages"]}', 1)`);
      run(`INSERT INTO language_settings (id, version, main, offered, updated_at) VALUES (1, 1, 'en', '["es"]', 1)`);
      await new Promise((r) => setTimeout(r, 1500));
    }
    for (const c of cases) for (const who of WHO) for (const kind of KINDS.filter(c.kinds ?? (() => true))) {
      const d = await fixture(kind);
      c.prepare?.(d);
      const fields = c.fields(d);
      const before = snapshot();
      const r = await req(who === 'out' ? null : who, 'POST', draftUrl(d.id, action), fields, { Accept: 'application/json' });
      const changed = snapshot() !== before;
      const label = `${who} ${c.name} on ${kind}: ${r.status} ${r.loc} ${r.text.slice(0, 120)}`;
      const refused = (status) => check(`refused ${status} and unchanged: ${who} ${c.name} on ${kind}`, r.status === status && !changed, label + (changed ? ' CHANGED' : ''));
      if (who === 'out' && action === 'preview') check(`refused to sign-in and unchanged: ${c.name} on ${kind}`, r.status >= 300 && r.status < 400 && r.loc.includes('/admin/login') && !changed, label);
      else if (who === 'out') refused(401);
      else if (who === 'writer') {
        if (kind !== 'own') refused(404);
        else if (!WRITER_ALLOWED.has(c.name)) refused(403);
        else check(`allowed: writer ${c.name} on own`, (r.status === 200 || r.status === 303) && changed === !c.readOnly && !r.loc.includes('e='), label);
      } else if (kind === 'live') {
        check(`closed draft: ${who} ${c.name} on live is not a permission refusal and publishes nothing new`, ![401, 403, 404].includes(r.status) && (action === 'preview' ? r.status === 200 : !changed), label);
      } else if (c.writerOnly) {
        check(`refused by step and unchanged: ${who} ${c.name} on ${kind}`, r.loc.endsWith('e=review_role') && !changed, label);
      } else {
        check(`allowed: ${who} ${c.name} on ${kind}`, (r.status === 200 || r.status === 303) && !r.loc.includes('e=') && changed === !c.readOnly, label);
      }
    }
    if (languages) {
      run('DELETE FROM feature_settings');
      run('DELETE FROM language_settings');
      await new Promise((r) => setTimeout(r, 1500));
    }
    section(`action ${action}`);
  }
  // Unknown action, and a missing draft, look the same as a hidden one.
  const hidden = await fixture('form');
  const a = await req('writer', 'POST', `/api/admin/drafts/${hidden.id}/publish`, { version: ver(hidden.id) });
  const b = await req('writer', 'POST', '/api/admin/drafts/99999999/publish', { version: '1' });
  check('a hidden draft answers exactly like a missing one (action)', a.status === 404 && b.status === 404 && a.text === b.text, `${a.status} ${a.text} / ${b.status} ${b.text}`);
  const own = await fixture('own');
  const before = snapshot();
  check('an unknown action is 404 for the owner', (await req('writer', 'POST', `/api/admin/drafts/${own.id}/destroy`, { version: ver(own.id) })).status === 404 && snapshot() === before);
}

// ---- every other route: [file, method, url, fields, expected status per role, whether an allowed call changes data] ----
async function routeMatrix() {
  libraryPhoto();
  const own = await fixture('own'), other = await fixture('other'), live = await fixture('live');
  const layout = JSON.stringify([{ id: 'a', type: 'divider' }]);
  const editorsLayout = Number(run('INSERT INTO editor_layouts(user_id, name, blocks, created_at) VALUES (?, ?, ?, ?)', PEOPLE.editor.id, SECRET.otherTitle, layout, Date.now()).lastInsertRowid);
  const s = (out, writer, editor, admin) => ({ out, writer, editor, admin });
  const all = (out, x) => s(out, x, x, x);
  const adminOnly = s('login', 403, 403, 200);
  // Author profiles (issue #184): one synthetic profile for the pages that need an id.
  const author = Number(run("INSERT INTO authors (slug, name, created_at, updated_at) VALUES ('synthetic-matrix-author', 'Synthetic Matrix Author', 1, 1)").lastInsertRowid);
  // Church and school entries (issue #185): one synthetic entry for the pages that need an id.
  const church = Number(run("INSERT INTO churches (slug, name, created_at, updated_at) VALUES ('synthetic-matrix-church', 'Synthetic Matrix Church', 1, 1)").lastInsertRowid);
  // Topics and series (issue #190): one synthetic of each.
  const topic = Number(run("INSERT INTO topics (slug, name, name_key, created_at, updated_at) VALUES ('synthetic-matrix-topic', 'Synthetic Matrix Topic', 'syntheticmatrixtopic', 1, 1)").lastInsertRowid);
  const series = Number(run("INSERT INTO series (slug, name, name_key, created_at, updated_at) VALUES ('synthetic-matrix-series', 'Synthetic Matrix Series', 'syntheticmatrixseries', 1, 1)").lastInsertRowid);
  // Pages (issue #189): one synthetic page with a photo, for the screens that need an id.
  const pageSha = sha('synthetic-matrix-page-photo');
  const sitePage = Number(run('INSERT INTO pages (slug, content, created_at, updated_at) VALUES (?, ?, 1, 1)', 'synthetic-matrix-page', JSON.stringify({ title: 'Synthetic Matrix Page', description: '', body: 'A made-up line.', blocks: [], photos: [{ id: 1, sha: pageSha, ext: 'png', alt: 'Made-up', caption: '' }] })).lastInsertRowid);
  fs.mkdirSync(path.join(scratch, 'uploads', 'pages', String(sitePage)), { recursive: true });
  fs.writeFileSync(path.join(scratch, 'uploads', 'pages', String(sitePage), `${pageSha}.png`), 'synthetic');
  const PAGES = {
    'admin/topics/index.astro': ['/admin/topics', s('login', 403, 200, 200)],
    'admin/topics/[id]/index.astro': [`/admin/topics/${topic}`, s('login', 403, 200, 200)],
    'admin/topics/[id]/merge.astro': [`/admin/topics/${topic}/merge`, s('login', 403, 200, 200)],
    'admin/topics/series/[id].astro': [`/admin/topics/series/${series}`, s('login', 403, 200, 200)],
    'admin/pages/index.astro': ['/admin/pages', s('login', 403, 200, 200)],
    'admin/pages/[id]/index.astro': [`/admin/pages/${sitePage}`, s('login', 403, 200, 200)],
    'admin/pages/[id]/publish.astro': [`/admin/pages/${sitePage}/publish`, s('login', 403, 200, 200)],
    'admin/pages/[id]/unpublish.astro': [`/admin/pages/${sitePage}/unpublish`, s('login', 403, 200, 200)],
    'admin/pages/[id]/delete.astro': [`/admin/pages/${sitePage}/delete`, s('login', 403, 200, 200)],
    'admin/pages/[id]/library.astro': [`/admin/pages/${sitePage}/library`, s('login', 403, 200, 200)],
    'admin/churches/index.astro': ['/admin/churches', s('login', 403, 200, 200)],
    'admin/churches/[id]/index.astro': [`/admin/churches/${church}`, s('login', 403, 200, 200)],
    'admin/churches/[id]/link.astro': [`/admin/churches/${church}/link`, s('login', 403, 403, 200)],
    'admin/authors/index.astro': ['/admin/authors', s('login', 403, 200, 200)],
    'admin/authors/[id]/index.astro': [`/admin/authors/${author}`, s('login', 403, 200, 200)],
    'admin/authors/[id]/link.astro': [`/admin/authors/${author}/link`, s('login', 403, 403, 200)],
    'admin/authors/[id]/photo.ts': [`/admin/authors/${author}/photo`, s('login', 403, 404, 404)],
    // My profile (issue #219): everyone has their own; reviewing a change is for those who manage profiles.
    'admin/profile/index.astro': ['/admin/profile', all('login', 200)],
    'admin/profile/photo.ts': ['/admin/profile/photo?which=waiting', all('login', 404)],
    'admin/authors/changes/[user]/index.astro': ['/admin/authors/changes/99999999', s('login', 403, 404, 404)],
    'admin/authors/changes/[user]/photo.ts': ['/admin/authors/changes/99999999/photo', s('login', 403, 404, 404)],
    'admin/index.astro': ['/admin', all('login', 200)],
    'admin/content.astro': ['/admin/content', all('login', 200)],
    // The Review screen (issue #252): only for those who can publish somewhere.
    'admin/review.astro': ['/admin/review', s('login', 403, 200, 200)],
    'admin/announcements.astro': ['/admin/announcements', all('login', 200)],
    'admin/events.astro': ['/admin/events', all('login', 200)],
    'admin/drafts/index.astro': ['/admin/drafts', all('login', 302)],
    'admin/drafts/[id].astro': [`/admin/drafts/${own.id}`, all('login', 200)],
    'admin/account.astro': ['/admin/account', all('login', 200)],
    'admin/my-work.astro': ['/admin/my-work', all('login', 200)],
    // The new dashboard (issue #250): these send someone who has not switched to their usual start. The rest of the
    // behaviour is in test-new-dashboard.mjs.
    'admin/home.astro': ['/admin/home', all('login', 302)],
    'admin/settings.astro': ['/admin/settings', all('login', 302)],
    // Quick search and Help (issue #253): the rest is in test-search-help.mjs.
    'admin/find.astro': ['/admin/find', all('login', 302)],
    'admin/help.astro': ['/admin/help', all('login', 302)],
    'admin/calendar.astro': ['/admin/calendar', all('login', 200)],
    'admin/drafts/[id]/notes.astro': [`/admin/drafts/${own.id}/notes`, all('login', 200)],
    // The new editor's canvas (issue #221): a GET goes back to the editor; what it renders is tested in test-canvas-editor.mjs.
    'admin/drafts/[id]/canvas.astro': [`/admin/drafts/${own.id}/canvas`, s('login', 303, 303, 303)],
    // The editor's preview (issue #347): the same.
    'admin/drafts/[id]/preview.astro': [`/admin/drafts/${own.id}/preview`, s('login', 303, 303, 303)],
    'admin/2fa/index.astro': ['/admin/2fa', all('login', 302)],
    // Existing behaviour, not a role: someone with no second factor may enroll, someone who has one may not.
    'admin/2fa/setup.astro': ['/admin/2fa/setup', s('login', 200, 403, 403)],
    'admin/login.astro': ['/admin/login', s(200, 302, 302, 302)],
    'admin/invite/[token].astro': ['/admin/invite/not-a-real-token', all(404, 404)],
    'admin/oauth/[provider]/index.ts': ['/admin/oauth/google', null],
    'admin/oauth/[provider]/callback.ts': ['/admin/oauth/google/callback', null],
    'admin/published.astro': ['/admin/published', s('login', 403, 200, 200)],
    'admin/editors.astro': ['/admin/editors', s('login', 403, 200, 200)],
    // Roles (issue #245): the built-in roles leave them to administrators.
    'admin/roles.astro': ['/admin/roles', s('login', 403, 403, 200)],
    'admin/media/index.astro': ['/admin/media', all('login', 200)],
    'admin/media/pick.astro': [`/admin/media/pick?draft=${own.id}`, all('login', 200)],
    'admin/media/[sha].astro': [`/admin/media/${LIB}`, all('login', 200)],
    'admin/bulk.astro': ['/admin/bulk', s('login', 403, 302, 302)],
    'admin/audit.astro': ['/admin/audit', adminOnly],
    'admin/backups.astro': ['/admin/backups', adminOnly],
    'admin/security.astro': ['/admin/security', adminOnly],
    'admin/organization.astro': ['/admin/organization', adminOnly],
    'admin/groups.astro': ['/admin/groups', s('login', 404, 404, 404)], // conferences and groups start off (issue #267)
    'admin/languages.astro': ['/admin/languages', s('login', 404, 404, 404)], // languages start off (issue #271)
    // The print magazine starts off too (issue #269); the rest is in test-magazine.mjs.
    'admin/magazine/index.astro': ['/admin/magazine', s('login', 404, 404, 404)],
    'admin/magazine/sections.astro': ['/admin/magazine/sections', s('login', 404, 404, 404)],
    'admin/magazine/text.ts': ['/admin/magazine/text', s('login', 404, 404, 404)],
    // Studio (issue #273) starts off too; the rest is in test-designs.mjs.
    'admin/designs/index.astro': ['/admin/designs', s('login', 404, 404, 404)],
    'admin/designs/[id].astro': ['/admin/designs/1', s('login', 404, 404, 404)],
    'admin/designs/templates.astro': ['/admin/designs/templates', s('login', 404, 404, 404)],
    // Email editions (issue #275): the switch starts off, so they answer as if not there.
    'admin/newsletters/index.astro': ['/admin/newsletters', s('login', 404, 404, 404)],
    'admin/newsletters/add.astro': ['/admin/newsletters/add', s('login', 404, 404, 404)],
    'admin/newsletters/[id].astro': ['/admin/newsletters/1', s('login', 404, 404, 404)],
    // Newsletter services (issue #276): part of the same switch.
    'admin/newsletter-services/index.astro': ['/admin/newsletter-services', s('login', 404, 404, 404)],
    'admin/newsletter-services/constant-contact/callback.astro': ['/admin/newsletter-services/constant-contact/callback', s('login', 404, 404, 404)],
    // Social posts (issue #277) start off too; the rest is in test-social.mjs.
    'admin/social/index.astro': ['/admin/social', s('login', 404, 404, 404)],
    'admin/social/[id].astro': ['/admin/social/1', s('login', 404, 404, 404)],
    // Posting to connected accounts (issue #284): the same switch; the rest is in test-social-posting.mjs.
    'admin/social/[id]/post.astro': ['/admin/social/1/post?to=fb', s('login', 404, 404, 404)],
    'admin/social/connect/index.astro': ['/admin/social/connect', s('login', 404, 404, 404)],
    'admin/social/connect/callback.astro': ['/admin/social/connect/callback', s('login', 404, 404, 404)],
    // Family notices start off (issue #270); the rest is in test-family-notices.mjs.
    'admin/family-notices/index.astro': ['/admin/family-notices', s('login', 404, 404, 404)],
    'admin/family-notices/new.astro': ['/admin/family-notices/new', s('login', 404, 404, 404)],
    'admin/family-notices/[id].astro': ['/admin/family-notices/1', s('login', 404, 404, 404)],
    'admin/family-notices/settings.astro': ['/admin/family-notices/settings', s('login', 404, 404, 404)],
    'admin/magazine/notices.astro': ['/admin/magazine/notices', s('login', 404, 404, 404)],
    'api/admin/family-notices/[id]/photo.ts': ['/api/admin/family-notices/1/photo', s(401, 404, 404, 404)],
    'admin/podcast.astro': ['/admin/podcast', adminOnly],
    'admin/features.astro': ['/admin/features', adminOnly], 'admin/publishing-rules.astro': ['/admin/publishing-rules', adminOnly],
    'admin/storage.astro': ['/admin/storage', adminOnly],
    // Visitor numbers (issue #279) start off, so the address is not there for anyone.
    'admin/audience/index.astro': ['/admin/audience', s('login', 404, 404, 404)],
    'admin/audience/settings.astro': ['/admin/audience/settings', s('login', 404, 404, 404)],
    'admin/audience/links/index.astro': ['/admin/audience/links', s('login', 404, 404, 404)],
    'admin/audience/search/index.astro': ['/admin/audience/search', s('login', 404, 404, 404)],
    'admin/audience/search/connect.astro': ['/admin/audience/search/connect', s('login', 404, 404, 404)],
    'admin/audience/search/callback.astro': ['/admin/audience/search/callback', s('login', 404, 404, 404)],
    'admin/audience/links/[id]/index.astro': ['/admin/audience/links/1', s('login', 404, 404, 404)],
    'admin/audience/links/[id]/print.astro': ['/admin/audience/links/1/print', s('login', 404, 404, 404)],
    'admin/audience/links/[id]/qr.svg.ts': ['/admin/audience/links/1/qr.svg', s('login', 404, 404, 404)],
    'admin/search.astro': ['/admin/search', adminOnly], 'admin/google.astro': ['/admin/google', adminOnly],
    'admin/redirects.astro': ['/admin/redirects', adminOnly],
    'admin/site-check.astro': ['/admin/site-check', s('login', 403, 200, 200)],
    'admin/services.astro': ['/admin/services', adminOnly],
    // Style guide (issue #260): off here, so the reading page and the copy are there only for those who manage it.
    'admin/style-guide/index.astro': ['/admin/style-guide', adminOnly],
    'admin/style-guide/read.astro': ['/admin/style-guide/read', s('login', 404, 404, 200)],
    'admin/style-guide/copy.ts': ['/admin/style-guide/copy', all('login', 404)],
    'admin/services/email.astro': ['/admin/services/email', adminOnly],
    'admin/notices.astro': ['/admin/notices', adminOnly],
    'admin/homepage.astro': ['/admin/homepage', adminOnly],
    'admin/website.astro': ['/admin/website', adminOnly],
    'admin/website/menu.astro': ['/admin/website/menu', adminOnly],
    'admin/website/colors.astro': ['/admin/website/colors', adminOnly],
    'admin/website/menu-preview.astro': ['/admin/website/menu-preview', s('login', 403, 403, 303)], // a GET goes back to the screen
    'admin/homepage/preview.astro': ['/admin/homepage/preview', s('login', 403, 403, 303)], // a GET goes back to the editor
    'admin/navigation.astro': ['/admin/navigation', adminOnly],
    'admin/sections.astro': ['/admin/sections', adminOnly],
    'admin/sections/new.astro': ['/admin/sections/new', adminOnly],
    'admin/sections/retire.astro': ['/admin/sections/retire', adminOnly],
    'admin/header-footer.astro': ['/admin/header-footer', adminOnly],
    'admin/appearance.astro': ['/admin/appearance', adminOnly],
    'admin/appearance/preview.astro': ['/admin/appearance/preview', s('login', 403, 403, 303)], // a GET goes back to the settings
    'admin/issues.astro': ['/admin/issues', adminOnly],
    // Public notes (issue #191): a GET of the publish screen goes back to the editor; only administrators see corrections.
    'admin/drafts/[id]/publish.astro': [`/admin/drafts/${own.id}/publish`, s('login', 403, 303, 303)],
    'admin/corrections/[id].astro': ['/admin/corrections/99999999', s('login', 403, 403, 404)],
    'admin/[...path].astro': ['/admin/nothing-here', s('login', 403, 404, 404)],
  };
  for (const [file, [url, expect]] of Object.entries(PAGES)) {
    for (const who of WHO) {
      const enrolling = file === 'admin/2fa/setup.astro' && who === 'writer';
      const before = snapshot(enrolling ? 'totp_credentials' : undefined);
      const r = await req(who === 'out' ? null : who, 'GET', url);
      if (expect === null) check(`${who} GET ${file} is not blocked by role`, r.status !== 403, `${r.status}`);
      else if (expect[who] === 'login') check(`${who} GET ${file} goes to sign-in`, r.status === 302 && r.loc === '/admin/login', `${r.status} ${r.loc}`);
      else check(`${who} GET ${file} -> ${expect[who]}`, r.status === expect[who], `${r.status}`);
      // Existing behavior: someone with no second factor yet gets a pending authenticator secret of their own when they open the setup page.
      if (enrolling) check(`${who} GET ${file} changes nothing but their own pending 2FA setup`, snapshot('totp_credentials') === before && !one('SELECT 1 x FROM totp_credentials WHERE user_id <> ?', PEOPLE.writer.id));
      else check(`${who} GET ${file} changes nothing`, snapshot() === before);
    }
  }
  section('pages');

  // The draft page per target.
  const form = await fixture('form'), agent = await fixture('agent');
  const missing = await req('writer', 'GET', '/admin/drafts/99999999');
  for (const [kind, d] of [['other', other], ['form', form], ['agent', agent], ['live', live]]) {
    const r = await req('writer', 'GET', `/admin/drafts/${d.id}`);
    check(`writer GET draft page (${kind}) is 404 and identical to a missing draft`, r.status === 404 && missing.status === 404 && r.text === missing.text, `${r.status}`);
    for (const who of ['editor', 'admin']) check(`${who} GET draft page (${kind}) is 200`, (await req(who, 'GET', `/admin/drafts/${d.id}`)).status === 200);
  }

  const emptyForm = () => { const f = new FormData(); f.set('a', '1'); return f; };
  const API = {
    'api/admin/audience/search.ts': [['GET', '/api/admin/audience/search?period=28d', null, s(401, 404, 404, 404)]], // starts off (issue #281)
    'api/admin/magazine/place.ts': [['POST', '/api/admin/magazine/place', { do: 'set' }, s(401, 404, 404, 404)]], // starts off (issue #269)
    'api/admin/[...path].ts': [['GET', '/api/admin/nothing', null, s(401, 403, 404, 404)], ['POST', '/api/admin/nothing', { a: '1' }, s(401, 403, 404, 404)]],
    'api/admin/drafts/new.ts': [['POST', '/api/admin/drafts/new', { kind: 'event' }, s(401, 303, 303, 303), true]],
    // Quick search (issue #253): nothing for the current dashboard.
    'api/admin/find.ts': [['GET', '/api/admin/find?q=a', null, all(401, 404)], ['POST', '/api/admin/find', { q: 'a' }, all(401, 405)]],
    'api/admin/drafts/[id]/[action].ts': [], // the action matrix above
    // Issue #182: the heartbeat is only for someone who may open the draft, and writes nothing.
    'api/admin/drafts/[id]/presence.ts': [
      ['POST', `/api/admin/drafts/${own.id}/presence`, { tab: 'matrixtab0001', n: '1' }, all(401, 200)],
      ['POST', `/api/admin/drafts/${other.id}/presence`, { tab: 'matrixtab0001', n: '1' }, s(401, 404, 200, 200)],
      ['POST', `/api/admin/drafts/${form.id}/presence`, { tab: 'matrixtab0001', n: '1' }, s(401, 404, 200, 200)],
      ['POST', `/api/admin/drafts/${live.id}/presence`, { tab: 'matrixtab0001', n: '1' }, s(401, 404, 200, 200)],
      ['POST', '/api/admin/drafts/99999999/presence', { tab: 'matrixtab0001', n: '1' }, s(401, 404, 404, 404)],
    ],
    // Issue #257: a draft's recordings. A form with no file: someone who may is sent back to the draft and nothing changes;
    // a hidden or missing draft is 404.
    'api/admin/drafts/[id]/audio.ts': [
      ['GET', `/api/admin/drafts/${own.id}/audio?file=${'a'.repeat(64)}.mp3`, null, all(401, 404)],
      ['HEAD', `/api/admin/drafts/${own.id}/audio?file=${'a'.repeat(64)}.mp3`, null, all(401, 404)],
      ['POST', `/api/admin/drafts/${own.id}/audio`, emptyForm(), all(401, 303)],
      ['POST', `/api/admin/drafts/${other.id}/audio`, emptyForm(), s(401, 404, 303, 303)],
      ['POST', `/api/admin/drafts/${form.id}/audio`, emptyForm(), s(401, 404, 303, 303)],
      ['POST', `/api/admin/drafts/${live.id}/audio`, emptyForm(), s(401, 404, 303, 303)],
      ['POST', '/api/admin/drafts/99999999/audio', emptyForm(), s(401, 404, 404, 404)],
    ],
    // Issue #310: a document item's PDF, by the same rules.
    'api/admin/drafts/[id]/document.ts': [
      ['GET', `/api/admin/drafts/${own.id}/document?file=${'a'.repeat(64)}.pdf`, null, all(401, 404)],
      ['HEAD', `/api/admin/drafts/${own.id}/document?file=${'a'.repeat(64)}.pdf`, null, all(401, 404)],
      ['POST', `/api/admin/drafts/${own.id}/document`, emptyForm(), all(401, 303)],
      ['POST', `/api/admin/drafts/${other.id}/document`, emptyForm(), s(401, 404, 303, 303)],
      ['POST', `/api/admin/drafts/${form.id}/document`, emptyForm(), s(401, 404, 303, 303)],
      ['POST', `/api/admin/drafts/${live.id}/document`, emptyForm(), s(401, 404, 303, 303)],
      ['POST', '/api/admin/drafts/99999999/document', emptyForm(), s(401, 404, 404, 404)],
    ],
    // Issue #258: a draft's clips and captions files, by the same rules.
    'api/admin/drafts/[id]/video.ts': [
      ['GET', `/api/admin/drafts/${own.id}/video?file=${'a'.repeat(64)}.mp4`, null, all(401, 404)],
      ['HEAD', `/api/admin/drafts/${own.id}/video?file=${'a'.repeat(64)}.mp4`, null, all(401, 404)],
      ['POST', `/api/admin/drafts/${own.id}/video`, emptyForm(), all(401, 303)],
      ['POST', `/api/admin/drafts/${other.id}/video`, emptyForm(), s(401, 404, 303, 303)],
      ['POST', `/api/admin/drafts/${form.id}/video`, emptyForm(), s(401, 404, 303, 303)],
      ['POST', `/api/admin/drafts/${live.id}/video`, emptyForm(), s(401, 404, 303, 303)],
      ['POST', '/api/admin/drafts/99999999/video', emptyForm(), s(401, 404, 404, 404)],
    ],
    'api/admin/drafts/[id]/revisions.ts': [
      ['GET', `/api/admin/drafts/${own.id}/revisions`, null, all(401, 200)],
      ['GET', `/api/admin/drafts/${other.id}/revisions`, null, s(401, 404, 200, 200)],
      ['GET', `/api/admin/drafts/${form.id}/revisions`, null, s(401, 404, 200, 200)],
      ['GET', `/api/admin/drafts/${live.id}/revisions`, null, s(401, 404, 423, 423)],
    ],
    'api/admin/photos/[id].ts': [
      ['GET', `/api/admin/photos/${own.photoIds[0]}`, null, all(401, 200)],
      ['GET', `/api/admin/photos/${other.photoIds[0]}`, null, s(401, 404, 200, 200)],
      ['GET', `/api/admin/photos/${form.photoIds[0]}`, null, s(401, 404, 200, 200)],
      ['GET', `/api/admin/photos/${agent.photoIds[0]}`, null, s(401, 404, 200, 200)],
      ['GET', '/api/admin/photos/99999999', null, s(401, 404, 404, 404)],
    ],
    'api/admin/newsletters/[id]/save.ts': [['POST', '/api/admin/newsletters/1/save', null, s(401, 404, 404, 404)]],
    'api/admin/newsletters/[id]/export.ts': [['GET', '/api/admin/newsletters/1/export', null, s(401, 404, 404, 404)]],
    'api/admin/newsletters/stories.ts': [['GET', '/api/admin/newsletters/stories', null, s(401, 404, 404, 404)]],
    'api/admin/newsletters/pictures.ts': [['POST', '/api/admin/newsletters/pictures', null, s(401, 404, 404, 404)]],
    'api/admin/newsletters/picture/[file].ts': [['GET', `/api/admin/newsletters/picture/${'0'.repeat(64)}.png`, null, s(401, 404, 404, 404)]],
    'api/admin/social/[id]/photo/[key].ts': [['GET', '/api/admin/social/1/photo/p1', null, s(401, 404, 404, 404)]],
    'api/admin/social/[id]/pictures/index.ts': [['POST', '/api/admin/social/1/pictures', null, s(401, 404, 404, 404)]],
    'api/admin/social/[id]/pictures/[batch]/[n].ts': [['GET', `/api/admin/social/1/pictures/${'a'.repeat(32)}/0`, null, s(401, 404, 404, 404)]],
    'api/admin/media/[sha].ts': [
      ['GET', `/api/admin/media/${LIB}`, null, all(401, 200)],
      ['GET', `/api/admin/media/${'0'.repeat(64)}`, null, s(401, 404, 404, 404)],
      ['HEAD', `/api/admin/media/${LIB}`, null, all(401, 200)],
      ['HEAD', `/api/admin/media/${'0'.repeat(64)}`, null, s(401, 404, 404, 404)],
    ],
    // My profile's question before a send (issue #219): 204 for the person themselves, writes nothing.
    'api/admin/profile/check.ts': [['POST', '/api/admin/profile/check', { a: '1' }, all(401, 204)]],
    'api/admin/layouts.ts': [
      ['GET', '/api/admin/layouts', null, all(401, 200)],
      ['POST', '/api/admin/layouts', { op: 'save', name: 'Synthetic layout', blocks: layout }, s(401, 201, 201, 201), true],
      ['POST', '/api/admin/layouts', { op: 'delete', id: String(editorsLayout) }, s(401, 404, 'owner', 404)],
    ],
    'api/admin/stories/edit.ts': [['POST', '/api/admin/stories/edit', { slug: live.slug }, s(401, 403, 303, 303), true]],
    'api/admin/stories/unpublish.ts': [['POST', '/api/admin/stories/unpublish', { slug: live.slug }, s(401, 403, 303, 303), true]],
    // Pages (issue #189): every route and method; an old version number makes each allowed write a refusal that changes nothing.
    'api/admin/pages/[id]/[action].ts': [
      ['GET', `/api/admin/pages/${sitePage}/revisions`, null, s(401, 403, 200, 200)],
      ['GET', `/api/admin/pages/${sitePage}/publish`, null, s(401, 403, 404, 404)],
      ['POST', `/api/admin/pages/${sitePage}/preview`, { title: 'Synthetic' }, s(401, 403, 200, 200)],
      ...['photos', 'publish', 'unpublish', 'delete', 'revisions'].map((action) => ['POST', `/api/admin/pages/${sitePage}/${action}`, { version: '999', confirm: 'yes', op: 'delete:1', revisionId: '1' }, s(401, 403, action === 'revisions' ? 409 : action === 'photos' || action === 'publish' || action === 'unpublish' || action === 'delete' ? 303 : 404, action === 'revisions' ? 409 : 303)]),
    ],
    'api/admin/pages/[id]/presence.ts': [['POST', `/api/admin/pages/${sitePage}/presence`, { tab: 'matrixtab0001', n: '1' }, s(401, 403, 200, 200)]],
    'api/admin/pages/[id]/photos/[sha].ts': [
      ['GET', `/api/admin/pages/${sitePage}/photos/${pageSha}`, null, s(401, 403, 200, 200)],
      ['GET', `/api/admin/pages/${sitePage}/photos/${'0'.repeat(64)}`, null, s(401, 403, 404, 404)],
    ],
    // My profile (issue #219): a made-up `seen` value makes every allowed send a refusal that changes nothing.
    'admin/profile/index.astro': [['POST', '/admin/profile', { action: 'save', name: 'Synthetic refused', seen: 'made-up', mode: 'approval' }, s(302, 409, 409, 409)], ['POST', '/admin/profile', { action: 'withdraw', seen: 'made-up' }, s(302, 409, 409, 409)]],
    'admin/authors/changes/[user]/index.astro': [
      ['POST', '/admin/authors/changes/99999999', { action: 'approve', token: 'made-up', version: '1' }, s(302, 403, 409, 409)],
      ['POST', '/admin/authors/changes/99999999', { action: 'send_back', token: 'made-up', note: 'Synthetic' }, s(302, 403, 409, 409)],
    ],
    'admin/authors/[id]/index.astro': ['connect', 'disconnect'].map((action) => ['POST', `/admin/authors/${author}`, { action, login: '99999999' }, s(302, 403, action === 'connect' ? 404 : 409, action === 'connect' ? 404 : 409)]),
    'admin/pages/index.astro': [['POST', '/admin/pages', { title: '' }, s(302, 403, 400, 400)]],
    'admin/pages/[id]/index.astro': [['POST', `/admin/pages/${sitePage}`, { version: '999', title: 'Synthetic refused change' }, s(302, 403, 409, 409)]],
    'api/admin/passkeys/options.ts': [['POST', '/api/admin/passkeys/options', {}, null]],
    'api/admin/passkeys/login/options.ts': [['POST', '/api/admin/passkeys/login/options', {}, null]],
    'api/admin/passkeys/register/options.ts': [['POST', '/api/admin/passkeys/register/options', {}, null]],
    // Leaving "See the dashboard as this role" (issue #245): anyone signed in, and it writes nothing.
    'api/admin/view-as/stop.ts': [['POST', '/api/admin/view-as/stop', {}, s(401, 303, 303, 303)]],
    'api/admin/dashboard.ts': [['POST', '/api/admin/dashboard', { to: 'current' }, s(401, 303, 303, 303)]],
    'api/admin/logout.ts': [],
  };
  for (const [file, cases] of Object.entries(API)) {
    for (const [method, url, fields, expect, changes] of cases) {
      for (const who of WHO) {
        // A live story for each allowed publish-side call, so one role's success does not change the next one's answer.
        let body = fields;
        if (fields?.slug && (who === 'editor' || who === 'admin')) body = { slug: (await fixture('live')).slug };
        const before = snapshot();
        const r = await req(who === 'out' ? null : who, method, url, body);
        const changed = snapshot() !== before;
        const want = expect?.[who];
        const label = `${r.status} ${r.loc} ${r.text.slice(0, 100)}${changed ? ' CHANGED' : ''}`;
        if (expect === null) check(`${who} ${method} ${file} is not blocked by role`, r.status !== 403 && (who !== 'writer' || r.status !== 401), label);
        else if (want === 'owner') check(`${who} ${method} ${url} (their own layout)`, r.status === 200 && changed, label);
        else {
          check(`${who} ${method} ${url} -> ${want}`, r.status === want, label);
          const shouldChange = changes && want >= 200 && want < 400;
          check(`${who} ${method} ${url} ${shouldChange ? 'changes data' : 'changes nothing'}`, changed === !!shouldChange, label);
        }
      }
    }
  }
  // Revision restore.
  for (const [who, kind, status] of [['out', 'own', 401], ['writer', 'other', 404], ['writer', 'form', 404], ['writer', 'live', 404], ['writer', 'own', 200], ['editor', 'other', 200], ['admin', 'form', 200]]) {
    const d = await fixture(kind);
    if (kind !== 'live') await req('admin', 'POST', `/api/admin/drafts/${d.id}/save`, editorFields(d.id), { Accept: 'application/json' });
    const rev = one('SELECT id FROM draft_revisions WHERE draft_id = ? ORDER BY id DESC', d.id)?.id ?? 1;
    const before = snapshot();
    const r = await req(who === 'out' ? null : who, 'POST', `/api/admin/drafts/${d.id}/revisions`, { version: ver(d.id), revisionId: String(rev) });
    check(`${who} restores a revision of ${kind} -> ${status}`, r.status === status && (snapshot() !== before) === (status === 200), `${r.status} ${r.text.slice(0, 100)}`);
  }
  // Bulk actions.
  for (const who of ['out', 'writer', 'editor', 'admin']) for (const action of ['publish', 'reject', 'edit', 'unpublish', 'editstory']) {
    const d = await fixture(action === 'unpublish' || action === 'editstory' ? 'live' : 'own');
    const fields = { action, step: 'run', tick_featured: '1', e_featured: 'on', ...(d.slug ? { slug: d.slug } : { id: String(d.id), [`v_${d.id}`]: ver(d.id) }) };
    const before = snapshot();
    const r = await req(who === 'out' ? null : who, 'POST', '/admin/bulk', fields);
    const changed = snapshot() !== before;
    if (who === 'out') check(`out bulk ${action} goes to sign-in, unchanged`, r.status === 302 && !changed, `${r.status}`);
    else if (who === 'writer') check(`writer bulk ${action} is 403 and unchanged`, r.status === 403 && !changed, `${r.status}${changed ? ' CHANGED' : ''}`);
    else check(`${who} bulk ${action} works`, r.status === 200 && changed, `${r.status}${changed ? '' : ' unchanged'} ${/bulk-reason">([^<]*)/.exec(r.text)?.[1] ?? ''}`);
  }
  // Administrator-only form posts.
  for (const url of ['/admin/navigation', '/admin/homepage', '/admin/homepage/preview', '/admin/header-footer', '/admin/appearance', '/admin/appearance/preview', '/admin/issues', '/admin/audit', '/admin/backups', '/admin/editors', '/admin/roles']) {
    for (const who of ['writer', 'editor']) {
      const before = snapshot();
      const r = await req(who, 'POST', url, { action: 'role', id: String(PEOPLE.writer.id), role: 'admin', version: '0' });
      check(`${who} POST ${url} is 403 and unchanged`, r.status === 403 && snapshot() === before, `${r.status}`);
    }
  }
  // The library's details and delete forms (issue #183): Editors and administrators only.
  for (const [who, status] of [['out', 302], ['writer', 403], ['editor', 303], ['admin', 303]]) for (const action of ['save', 'delete', 'hide', 'offer']) {
    run('DELETE FROM library_photos');
    run('DELETE FROM draft_photos WHERE library_sha IS NOT NULL');
    libraryPhoto();
    if (action === 'offer') run('UPDATE library_photos SET hidden = 1 WHERE sha256 = ?', LIB);
    const before = snapshot();
    const r = await req(who === 'out' ? null : who, 'POST', `/admin/media/${LIB}`, { action, version: '1', alt: 'Synthetic changed words', credit: '', caption: '' });
    check(`${who} POST library ${action} -> ${status}`, r.status === status && (snapshot() !== before) === (status === 303), `${r.status}`);
  }
  run('DELETE FROM library_photos');
  // The newsletter cover form (issue #194): administrators only, as a multipart post with a file or a removal.
  run('INSERT INTO newsletter_issues(number, date, title, created_at, updated_at) VALUES (77, ?, ?, 1, 1)', '2026-09-01', 'Synthetic cover issue');
  const coverForm = (remove) => {
    const f = new FormData();
    for (const [k, v] of Object.entries({ number: '77', version: String(one('SELECT updated_at u FROM newsletter_issues WHERE number = 77').u), action: 'save', date: '2026-09-01', title: 'Synthetic cover issue', headline: 'Synthetic headline', note: '', coverAlt: 'Synthetic cover', coverCredit: '', coverStory: '' })) f.set(k, v);
    if (remove) f.set('removeCover', '1');
    else f.set('cover', new Blob([PNG], { type: 'image/png' }), 'cover.png');
    return f;
  };
  for (const [action, remove] of [['save', false], ['remove', true]]) {
    for (const who of ['out', 'writer', 'editor']) {
      const before = snapshot();
      const r = await req(who === 'out' ? null : who, 'POST', '/admin/issues?issue=77', coverForm(remove));
      check(`${who} POST cover form (${action}) is refused and unchanged`, r.status === (who === 'out' ? 302 : 403) && snapshot() === before, `${r.status}`);
    }
    const before = snapshot();
    const r = await req('admin', 'POST', '/admin/issues?issue=77', coverForm(remove));
    check(`admin POST cover form (${action}) works`, r.status === 200 && snapshot() !== before, `${r.status}`);
  }
  run('DELETE FROM newsletter_issues WHERE number = 77');
  fs.rmSync(path.join(scratch, 'media', 'issues'), { recursive: true, force: true });
  // My account: the notification setting is not theirs to change.
  const before = snapshot();
  const n = await req('writer', 'POST', '/admin/account', { action: 'notify', notify: '1' });
  check('writer cannot change the new-submission email setting', n.status === 403 && snapshot() === before, `${n.status}`);
  const acct = await req('writer', 'GET', '/admin/account');
  check('...and My account hides it (and says Contributor)', !acct.text.includes('name="notify"') && acct.text.includes('Contributor') && (await req('editor', 'GET', '/admin/account')).text.includes('name="notify"'));
  // A forged cross-origin request is still refused for every role.
  for (const who of ['writer', 'editor', 'admin']) {
    const d = await fixture('own');
    const snap = snapshot();
    const res = await fetch(`${BASE}/api/admin/drafts/${d.id}/save`, { method: 'POST', headers: { Cookie: `__Host-imc_session=${PEOPLE[who].token}`, Origin: 'https://evil.invalid', 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(editorFields(d.id)) });
    check(`${who} cross-origin save is 403 and unchanged`, res.status === 403 && snapshot() === snap);
  }
  // Logout last: it really ends the session.
  for (const who of WHO) {
    let person = null;
    if (who !== 'out') { person = `bye-${who}`; PEOPLE[person] = { id: PEOPLE[who].id, token: addSession(PEOPLE[who].id) }; }
    const r = await req(person, 'POST', '/api/admin/logout');
    check(`${who} can sign out`, r.status < 400 && (!person || !one('SELECT 1 x FROM sessions WHERE id = ?', sha(PEOPLE[person].token))), `${r.status}`);
  }
  return { pages: Object.keys(PAGES), api: Object.keys(API), PAGES };
}

// ================= (c) nothing is left out of the matrix =================
function guard(covered) {
  const files = [];
  const walk = (dir) => { for (const e of fs.readdirSync(path.join(ROOT, 'src/pages', dir), { withFileTypes: true })) e.isDirectory() ? walk(`${dir}/${e.name}`) : files.push(`${dir}/${e.name}`); };
  walk('admin'); walk('api/admin');
  const listed = new Set([...covered.pages, ...covered.api]);
  const missing = files.filter((f) => !listed.has(f)), stale = [...listed].filter((f) => !files.includes(f));
  check('every file under src/pages/admin and src/pages/api/admin is in the test matrix', missing.length === 0 && stale.length === 0, `missing: ${missing.join()} stale: ${stale.join()}`);
  // A new HTTP method in a listed file must be added here with its cases. ALL is only allowed as a fixed refusal.
  const METHODS = {
    'api/admin/[...path].ts': 'ALL', 'api/admin/drafts/new.ts': 'POST', 'api/admin/drafts/[id]/[action].ts': 'POST', 'api/admin/drafts/[id]/revisions.ts': 'ALL,GET,POST', 'api/admin/drafts/[id]/presence.ts': 'POST', 'api/admin/drafts/[id]/audio.ts': 'GET,HEAD,POST', 'api/admin/drafts/[id]/video.ts': 'GET,HEAD,POST', 'api/admin/drafts/[id]/document.ts': 'GET,HEAD,POST',
    'api/admin/photos/[id].ts': 'GET', 'admin/authors/[id]/photo.ts': 'GET', 'admin/profile/photo.ts': 'GET', 'admin/style-guide/copy.ts': 'GET', 'api/admin/profile/check.ts': 'POST', 'admin/authors/changes/[user]/photo.ts': 'GET', 'api/admin/media/[sha].ts': 'GET,HEAD', 'api/admin/layouts.ts': 'ALL,GET,POST', 'api/admin/stories/edit.ts': 'POST', 'api/admin/stories/unpublish.ts': 'POST', 'api/admin/logout.ts': 'POST', 'api/admin/dashboard.ts': 'ALL,POST', 'api/admin/find.ts': 'ALL,GET', 'api/admin/view-as/stop.ts': 'POST', 'api/admin/pages/[id]/[action].ts': 'GET,POST', 'api/admin/pages/[id]/presence.ts': 'POST', 'api/admin/pages/[id]/photos/[sha].ts': 'GET',
    'api/admin/passkeys/options.ts': 'POST', 'api/admin/passkeys/login/options.ts': 'POST', 'api/admin/passkeys/register/options.ts': 'POST',
    'admin/oauth/[provider]/index.ts': 'GET', 'admin/oauth/[provider]/callback.ts': 'GET',
    'admin/magazine/text.ts': 'GET', 'api/admin/magazine/place.ts': 'POST', 'api/admin/family-notices/[id]/photo.ts': 'GET',
    'api/admin/newsletters/[id]/save.ts': 'POST', 'api/admin/newsletters/[id]/export.ts': 'GET', 'api/admin/newsletters/pictures.ts': 'POST', 'api/admin/newsletters/stories.ts': 'GET', 'api/admin/newsletters/picture/[file].ts': 'GET',
    'api/admin/social/[id]/photo/[key].ts': 'GET,HEAD', 'api/admin/social/[id]/pictures/index.ts': 'POST', 'api/admin/social/[id]/pictures/[batch]/[n].ts': 'GET',
    'api/admin/audience/search.ts': 'GET', 'admin/audience/links/[id]/qr.svg.ts': 'GET',
  };
  const wrong = files.filter((f) => f.endsWith('.ts')).filter((f) => {
    const text = fs.readFileSync(path.join(ROOT, 'src/pages', f), 'utf8');
    const found = [...text.matchAll(/export\s+(?:const|let|var|async\s+function|function)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ALL)\b/g)].map((m) => m[1]).sort().join();
    return found !== METHODS[f] || /export\s*(\*|\{)/.test(text);
  });
  check('every admin route exports only the HTTP methods the matrix covers', wrong.length === 0, wrong.join());
  const src = fs.readFileSync(path.join(ROOT, 'src/pages/api/admin/drafts/[id]/[action].ts'), 'utf8');
  const actions = [.../const ACTIONS[^=]*= \{([^}]*)\}/.exec(src)[1].matchAll(/(\w+): '/g)].map((m) => m[1]);
  actions.push('preview'); // a page now (issue #347), still in the matrix
  check('every draft action is in the test matrix', actions.length >= 8 && actions.every((a) => ACTION_CASES[a]) && Object.keys(ACTION_CASES).every((a) => actions.includes(a)), actions.join());
  const ops = /\^\(([a-z|]+)\):/.exec(src)[1].split('|');
  check('every photo operation is in the test matrix', ops.every((op) => ACTION_CASES.photos.some((c) => c.name === op)), ops.join());
}

// ================= Contributor behaviour =================
async function contributor() {
  run('INSERT OR IGNORE INTO newsletter_issues(number, date, title, created_at, updated_at) VALUES (5, ?, ?, ?, ?)', '2026-09-01', 'Synthetic issue', Date.now(), Date.now());
  run('INSERT OR IGNORE INTO newsletter_issues(number, date, title, created_at, updated_at) VALUES (6, ?, ?, ?, ?)', '2026-10-01', 'Synthetic issue', Date.now(), Date.now());

  // Posted fields they may not set are ignored, whatever the stored value is.
  const d = await fixture('own');
  let r = await req('writer', 'POST', `/api/admin/drafts/${d.id}/save`, editorFields(d.id, { featured: '1', newsletterIssuePresent: '1', newsletterIssue: '5', newsletterPosition: '2', slug: 'forged-slug', publish_at: '2027-01-01T09:00', submitter_email: 'x@forged.invalid', agentNote: 'forged', title: 'Synthetic mine first' }), { Accept: 'application/json' });
  let row = draftRow(d.id);
  check('a contributor save keeps the title but ignores Featured, issue, slug, schedule, submitter and note', r.status === 200 && row.title === 'Synthetic mine first' && row.featured === 0 && row.newsletter_issue === null && row.slug === null && row.publish_at === null && row.submitter_email === null && row.agent_note === null, JSON.stringify(row));
  r = await req('writer', 'POST', `/api/admin/drafts/${d.id}/save`, editorFields(d.id, { newsletterIssuePresent: '1', newsletterIssue: 'not-a-number' }), { Accept: 'application/json' });
  check('...even a nonsense issue value is simply ignored', r.status === 200, `${r.status} ${r.text}`);
  const firstRevisionState = one('SELECT id FROM draft_revisions WHERE draft_id = ? ORDER BY id DESC', d.id).id; // featured off, no issue
  r = await req('editor', 'POST', `/api/admin/drafts/${d.id}/save`, editorFields(d.id, { featured: '1', newsletterIssuePresent: '1', newsletterIssue: '6', newsletterPosition: '3', title: 'Synthetic mine by editor' }), { Accept: 'application/json' });
  check('an editor sets Featured and the issue', r.status === 200 && draftRow(d.id).featured === 1 && draftRow(d.id).newsletter_issue === 6);
  r = await req('writer', 'POST', `/api/admin/drafts/${d.id}/save`, editorFields(d.id, { newsletterIssuePresent: '1', newsletterIssue: '', title: 'Synthetic mine again' }), { Accept: 'application/json' });
  row = draftRow(d.id);
  check('...which a contributor save keeps (no checkbox, no issue picker)', r.status === 200 && row.featured === 1 && row.newsletter_issue === 6 && row.newsletter_position === 3, JSON.stringify([row.featured, row.newsletter_issue]));
  r = await req('writer', 'POST', `/api/admin/drafts/${d.id}/revisions`, { version: ver(d.id), revisionId: String(firstRevisionState) });
  row = draftRow(d.id);
  check('restoring an older revision never changes Featured or the issue for a contributor', r.status === 200 && row.featured === 1 && row.newsletter_issue === 6 && row.newsletter_position === 3 && row.title !== 'Synthetic mine again', `${r.status} ${r.text} ${row.title} ${row.featured} ${row.newsletter_issue}`);
  let page = await req('writer', 'GET', `/admin/drafts/${d.id}`);
  check('the editor page has no Featured, newsletter, publish, schedule, reject or private controls', page.status === 200 && !/name="featured"|name="newsletterIssue"|publish-form|schedule-form|reject-form|studio-submitter-notes|id="studio-panel-review"|data-open-panel="review"/.test(page.text) && page.text.includes('draft-form'));
  check('...and an editor still sees them', /name="featured"/.test((await req('editor', 'GET', `/admin/drafts/${d.id}`)).text));

  // Own draft scheduled by an editor: read only.
  r = await req('editor', 'POST', `/api/admin/drafts/${d.id}/schedule`, { version: ver(d.id), publish_at: '2027-05-01T09:00' });
  check('an editor schedules the contributor draft', r.loc.includes('n=scheduled'), r.loc);
  for (const [name, url, fields] of [['save', 'save', editorFields(d.id)], ['photo delete', 'photos', { version: ver(d.id), op: `delete:${d.photoIds[0]}` }], ['unschedule', 'unschedule', { version: ver(d.id) }], ['publish', 'publish', { version: ver(d.id) }]]) {
    const before = snapshot();
    r = await req('writer', 'POST', `/api/admin/drafts/${d.id}/${url}`, fields, { Accept: 'application/json' });
    check(`a scheduled own draft: ${name} is 403 and unchanged`, r.status === 403 && snapshot() === before, `${r.status}`);
  }
  let before = snapshot();
  r = await req('writer', 'POST', `/api/admin/drafts/${d.id}/revisions`, { version: ver(d.id), revisionId: String(firstRevisionState) });
  check('...and restoring a revision too', r.status === 403 && snapshot() === before, `${r.status}`);
  page = await req('writer', 'GET', `/admin/drafts/${d.id}`);
  check('...the page says it is read only', page.status === 200 && page.text.includes('id="draft-read-only"'));
  await req('editor', 'POST', `/api/admin/drafts/${d.id}/unschedule`, { version: ver(d.id) });

  // Rejected own draft: readable, note hidden, no restore button.
  const rej = await fixture('own', { status: 'rejected' });
  page = await req('writer', 'GET', `/admin/drafts/${rej.id}`);
  check('a rejected own draft can be read, without the internal note or a restore button', page.status === 200 && !page.text.includes(SECRET.reject) && !page.text.includes('id="restore-form"'));

  // Lists, counts, search, badges.
  const ownWhere = "created_by = ? AND source = 'editor' AND slug IS NULL AND published_at IS NULL";
  const openOwn = one(`SELECT COUNT(*) n FROM drafts WHERE ${ownWhere} AND status IN ('new','in_review') AND announcement IS NULL`, PEOPLE.writer.id).n;
  for (const url of ['/admin', '/admin?status=all&kind=all&perPage=100', '/admin?status=published&kind=all', `/admin?q=${encodeURIComponent(SECRET.otherTitle)}&status=all&kind=all`, '/admin/announcements?status=all', '/admin/events?status=all', '/admin?kind=all&issue=6&status=all']) {
    page = await req('writer', 'GET', url);
    const ids = [...page.text.matchAll(/href="\/admin\/drafts\/(\d+)"/g)].map((m) => Number(m[1]));
    const theirs = ids.filter((id) => !one(`SELECT 1 x FROM drafts WHERE id = ? AND ${ownWhere}`, id, PEOPLE.writer.id));
    check(`writer list ${url} holds only their own drafts`, page.status === 200 && theirs.length === 0, theirs.join());
    check(`...with no published panel, live section, bulk bar or issue filter (${url})`, !/home-pub|id="live"|bulk-form|name="issue"|Live on the site|href="\/admin\/published|href="\/admin\/editors/.test(page.text));
  }
  page = await req('writer', 'GET', '/admin');
  const count = Number(/Needs a person<\/span>\s*<strong>(\d+)<\/strong>/.exec(page.text)?.[1]);
  const badge = Number(/title="Stories"[\s\S]*?class="nav-count"><span aria-hidden="true">(\d+)/.exec(page.text)?.[1]);
  check('the status card and the sidebar badge count only their own drafts', openOwn > 0 && count === openOwn && badge === openOwn, `${count} ${badge} ${openOwn}`);
  check('an editor still sees everyone’s drafts', (await req('editor', 'GET', '/admin?kind=all&status=all&perPage=100')).text.includes(SECRET.otherTitle));
  page = await req('writer', 'GET', '/admin/drafts/99999999');
  const layouts = await req('writer', 'GET', '/api/admin/layouts');
  check('saved layouts show only their own', !layouts.text.includes(SECRET.otherTitle));
  // A contributor creates each kind through the dashboard and may open it.
  for (const kind of ['story', 'announcement', 'event']) {
    r = await req('writer', 'POST', '/api/admin/drafts/new', { kind });
    const id = Number(r.loc.split('/').pop());
    check(`writer creates a ${kind} draft and can open it`, r.status === 303 && draftRow(id).created_by === PEOPLE.writer.id && (await req('writer', 'GET', r.loc)).status === 200);
  }

  // New-submission email: never to a contributor, even one whose setting is on.
  run('UPDATE users SET notify_submissions = 1');
  sentMail.length = 0;
  const agent = await fetch(BASE + '/api/agent/stories', { method: 'POST', headers: { Authorization: 'Bearer made-up-agent-token-' + 'p'.repeat(24), 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Synthetic agent story for notice', section: 'news', author: 'Synthetic Agent', body: BODY }) });
  check('the AI agent API works as before', agent.status === 201, `${agent.status} ${await agent.clone().text()}`);
  check('the submission notice reaches editors and administrators only', await until(() => sentMail.length >= 3, 5000) && sentMail.includes('editor@synthetic.invalid') && sentMail.includes('admin@synthetic.invalid') && !sentMail.includes('writer@synthetic.invalid'), sentMail.join());
  sentMail.length = 0;
  const batch = await fetch(BASE + '/api/agent/stories/batch', { method: 'POST', headers: { Authorization: 'Bearer made-up-agent-token-' + 'p'.repeat(24), 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId: 'synthetic-batch-0001', stories: [{ title: 'Synthetic batch notice', section: 'news', author: 'Synthetic Agent', body: BODY, sourceUrl: 'https://example.invalid/batch-1' }] }) });
  check('...and so does the batch summary', batch.status === 200 && await until(() => sentMail.length >= 3, 5000) && !sentMail.includes('writer@synthetic.invalid'), `${batch.status} ${sentMail.join()}`);
}

// ================= accounts page and (e) demotion =================
async function accounts() {
  const audits = () => q("SELECT action, detail, target FROM audit_log WHERE action LIKE 'admin.%' ORDER BY id");
  let r = await req('admin', 'POST', '/admin/editors', { action: 'invite', name: 'Synthetic New Writer', email: 'new.writer@synthetic.invalid', role: 'contributor' });
  let row = one("SELECT * FROM users WHERE email = 'new.writer@synthetic.invalid'");
  check('an administrator invites a Contributor', r.status === 200 && row?.role === 'editor' && row.access === 'contributor' && row.status === 'invited', `${r.status}`);
  check('...audited with the role', audits().some((a) => a.action === 'admin.invite' && a.detail.includes('contributor')));
  const link = mailText.join('\n').match(/http:\/\/localhost:\d+\/admin\/invite\/[A-Za-z0-9_-]+/)?.[0];
  check('...and the invite email carries the link', !!link);
  const res = await fetch(link, { method: 'POST', redirect: 'manual', headers: { Origin: BASE, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ name: 'Synthetic New Writer', password: 'synthetic-long-password-1', confirm: 'synthetic-long-password-1' }) });
  row = one("SELECT * FROM users WHERE email = 'new.writer@synthetic.invalid'");
  check('accepting the invite keeps them a Contributor', res.status < 400 && row.status === 'active' && row.access === 'contributor', `${res.status} ${row.status}`);
  r = await req('admin', 'POST', '/admin/editors', { action: 'invite', name: 'X', email: 'x@synthetic.invalid', role: 'owner' });
  check('an unknown role cannot be invited', r.status === 400 && !one("SELECT 1 x FROM users WHERE email = 'x@synthetic.invalid'"));
  for (const role of ['owner', '', 'full']) {
    const before = snapshot();
    r = await req('admin', 'POST', '/admin/editors', { action: 'role', id: String(PEOPLE.editor2.id), role });
    check(`an unknown role ${JSON.stringify(role)} is refused`, r.status === 400 && snapshot() === before, `${r.status}`);
  }
  // A role change applies on the person's next request.
  check('editor2 can open Published', (await req('editor2', 'GET', '/admin/published')).status === 200);
  r = await req('admin', 'POST', '/admin/editors', { action: 'role', id: String(PEOPLE.editor2.id), role: 'contributor' });
  check('editor2 is made a Contributor', r.status === 200 && one('SELECT access FROM users WHERE id = ?', PEOPLE.editor2.id).access === 'contributor');
  check('...and loses access on their next request, same session', (await req('editor2', 'GET', '/admin/published')).status === 403);
  check('...audited from editor to contributor', audits().some((a) => a.action === 'admin.role_changed' && a.target === `user:${PEOPLE.editor2.id}` && a.detail === '{"from":"editor","to":"contributor"}'), JSON.stringify(audits().at(-1)));
  r = await req('admin', 'POST', '/admin/editors', { action: 'role', id: String(PEOPLE.editor2.id), role: 'editor' });
  check('...and back to Editor on the next request', r.status === 200 && (await req('editor2', 'GET', '/admin/published')).status === 200);
  let before = snapshot();
  r = await req('admin', 'POST', '/admin/editors', { action: 'role', id: String(PEOPLE.admin.id), role: 'contributor' });
  check('the last administrator cannot become a Contributor', r.status === 409 && snapshot() === before, `${r.status}`);
  const pg = await req('editor', 'GET', '/admin/editors');
  check('a non-administrator Editors page shows names only', pg.status === 200 && !pg.text.includes('admin@synthetic.invalid'));

  // (e) demoting an editor who has a scheduled draft.
  const due = await fixture('other'), control = await fixture('other');
  await req('editor2', 'POST', `/api/admin/drafts/${due.id}/schedule`, { version: ver(due.id), publish_at: '2027-05-01T09:00' });
  await req('editor', 'POST', `/api/admin/drafts/${control.id}/schedule`, { version: ver(control.id), publish_at: '2027-05-01T09:00' });
  check('both drafts are scheduled', draftRow(due.id).publish_at_by === PEOPLE.editor2.id && draftRow(control.id).publish_at_by === PEOPLE.editor.id);
  await req('admin', 'POST', '/admin/editors', { action: 'role', id: String(PEOPLE.editor2.id), role: 'contributor' });
  run('UPDATE drafts SET publish_at = ? WHERE id IN (?, ?)', Date.now() - 1000, due.id, control.id);
  check('the other editor’s schedule publishes', await until(() => draftRow(control.id).status === 'published'));
  check('the demoted editor’s schedule stops with schedule_owner_not_allowed', await until(() => draftRow(due.id).publish_error === 'schedule_owner_not_allowed'), JSON.stringify([draftRow(due.id).status, draftRow(due.id).publish_error]));
  const stopped = await req('admin', 'GET', `/admin/drafts/${due.id}`);
  check('a stopped schedule is not labelled as scheduled', /data-editor-chip[^>]*>Schedule stopped</.test(stopped.text), /data-editor-chip[^>]*>([^<]*)/.exec(stopped.text)?.[1]);
  await sleep(1200);
  row = draftRow(due.id);
  check('...it is not published, is not retried, and is audited', row.status === 'in_review' && row.slug === null && row.publish_fail_count === 3 && !one('SELECT 1 x FROM stories WHERE title = ?', due.title) && q("SELECT COUNT(*) n FROM audit_log WHERE action = 'draft.schedule_failed' AND target = ?", `draft:${due.id}`)[0].n === 1, JSON.stringify([row.status, row.publish_fail_count]));
  const page = await req('editor', 'GET', `/admin/drafts/${due.id}`);
  check('...and the editor page says why', page.text.includes('may no longer publish it'));

  // The shared functions refuse on their own: a demoted person's in-flight publish is refused inside the transaction.
  check('the demoted editor can no longer publish directly', (await req('editor2', 'POST', `/api/admin/drafts/${due.id}/publish`, { version: ver(due.id) })).status === 404);
}

// ================= section editors (issue #178) =================
const secondMfa = (userId) => addSession(userId);
function person(name, sections, access = 'section') {
  const now = Date.now();
  const id = Number(run('INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', `${name}@synthetic.invalid`, `Synthetic ${name}`, 'editor', access, 'active', now, now, now).lastInsertRowid);
  for (const k of sections) run('INSERT INTO user_sections (user_id, section) VALUES (?, ?)', id, k);
  PEOPLE[name] = { id, token: secondMfa(id) };
}
const setSections = (name, sections) => { run('DELETE FROM user_sections WHERE user_id = ?', PEOPLE[name].id); for (const k of sections) run('INSERT INTO user_sections (user_id, section) VALUES (?, ?)', PEOPLE[name].id, k); };
const post = (who, url, fields, headers = { Accept: 'application/json' }) => req(who, 'POST', url, fields, headers);
const act = (who, id, action, fields) => post(who, draftUrl(id, action), fields);
const listed = (fields, name, values) => { const p = new URLSearchParams(fields); for (const v of values) p.append(name, v); return p; };
const extrasOf = (id) => JSON.parse(draftRow(id).additional_sections).sort().join();

/** Every draft action, for one person, on every kind of draft, inside, outside and listed there through additionalSections only. */
async function sectionMatrix(who, mine, away) {
  const PLACES = { inside: {}, outside: { secret: OUT }, extraOnly: { secret: OUT, extras: ['youth'] } };
  // Versions in other languages are off here; the main matrix covers them.
  for (const [action, cases] of Object.entries(ACTION_CASES).filter(([a]) => a !== 'translation')) {
    for (const c of cases) for (const [place, opts] of Object.entries(PLACES)) for (const kind of KINDS) {
      const section = place === 'inside' ? mine : away;
      const d = await fixture(kind, { ...opts, section, owner: who });
      c.prepare?.(d);
      const fields = c.fields(d);
      const before = snapshot();
      const r = await act(who, d.id, action, fields);
      const changed = snapshot() !== before;
      const label = `${r.status} ${r.loc} ${r.text.slice(0, 140)}${changed ? ' CHANGED' : ''}`;
      const name = `${who} ${c.name} on ${kind} (${place})`;
      if (place !== 'inside' && kind !== 'own') check(`${name}: 404 and unchanged`, r.status === 404 && !changed, label);
      else if (place !== 'inside') {
        if (!WRITER_ALLOWED.has(c.name)) check(`${name}: 403 and unchanged`, r.status === 403 && !changed, label);
        else check(`${name}: allowed as a Contributor`, (r.status === 200 || r.status === 303) && changed === !c.readOnly && !r.loc.includes('e='), label);
      } else if (kind === 'live') check(`${name}: closed draft, nothing new`, ![401, 403, 404].includes(r.status) && (action === 'preview' ? r.status === 200 : !changed), label);
      else if (c.writerOnly) check(`${name}: refused by step`, r.loc.endsWith('e=review_role') && !changed, label);
      else check(`${name}: allowed`, (r.status === 200 || r.status === 303) && !r.loc.includes('e=') && changed === !c.readOnly, label);
    }
    section(`section matrix ${who} ${action}`);
  }
}

/**
 * Issue #180: every action of the notes and assignment page, as every role on every kind of draft, with the database
 * unchanged whenever it is refused. Also who is shown names.
 */
async function workMatrix() {
  const cast = ['out', 'writer', 'editor', 'admin', 'youth', 'none'];
  const notesUrl = (id) => `/admin/drafts/${id}/notes`;
  const noteOf = (draftId, who) => Number(run('INSERT INTO draft_notes (draft_id, author_id, body, created_at) VALUES (?, ?, ?, ?)', draftId, PEOPLE[who].id, 'Synthetic note', Date.now()).lastInsertRowid);
  const workVersion = (id) => String(draftRow(id).work_version);
  const OPS = {
    assign: (d) => ({ op: 'assign', work_version: workVersion(d.id), assignee: String(PEOPLE.editor.id), due: '2027-03-01' }),
    due: (d) => ({ op: 'assign', work_version: workVersion(d.id), assignee: '', due: '2027-03-02' }),
    hand_back: (d, who) => { run('UPDATE drafts SET assignee_id = ? WHERE id = ?', PEOPLE[who]?.id ?? PEOPLE.editor.id, d.id); return { op: 'hand_back', work_version: workVersion(d.id) }; },
    hand_back_other: (d, who) => { run('UPDATE drafts SET assignee_id = ? WHERE id = ?', who === 'editor' ? PEOPLE.admin.id : PEOPLE.editor.id, d.id); return { op: 'hand_back', work_version: workVersion(d.id) }; },
    note: () => ({ op: 'note', note: 'Synthetic new note' }),
    delete_own: (d, who) => ({ op: 'delete_note', note_id: String(noteOf(d.id, PEOPLE[who] ? who : 'editor')) }),
    delete_other: (d, who) => ({ op: 'delete_note', note_id: String(noteOf(d.id, who === 'editor' ? 'admin' : 'editor')) }),
  };
  const PLACES = [['own', 'own', 'news'], ['other in youth', 'other', 'youth'], ['other in news', 'other', 'news'], ['form in news', 'form', 'news']];
  for (const who of cast) for (const [place, kind, section] of PLACES) for (const [name, fields] of Object.entries(OPS)) {
    if (who === 'out' && kind !== 'own') continue;
    const d = await fixture(kind, { section, owner: who === 'out' ? 'writer' : who, photos: 0, secret: kind === 'own' || section === 'youth' ? SECRET : OUT });
    const body = fields(d, who);
    const was = draftRow(d.id);
    const before = snapshot();
    const r = await req(who === 'out' ? null : who, 'POST', notesUrl(d.id), body);
    const changed = snapshot() !== before;
    const level = who === 'admin' || who === 'editor' ? 'full' : who === 'youth' && section === 'youth' ? 'full' : kind === 'own' ? 'own' : 'none';
    const want = who === 'out' ? 401
      : level === 'none' ? 404
      : name === 'note' || name === 'delete_own' ? 303
      : name === 'delete_other' ? (who === 'admin' ? 303 : 403)
      : name === 'hand_back' ? 303
      : level === 'full' ? 303 : 403;
    const got = who === 'out' && r.status === 302 ? 401 : r.status;
    check(`work: ${who} ${name} on ${place} -> ${want}`, got === want && changed === (want === 303), `${r.status} ${r.loc}${changed ? ' CHANGED' : ''}`);
    check(`work: ${who} ${name} on ${place} leaves the version, last changer, review and status alone`, ['updated_at', 'updated_by', 'review_state', 'review_version', 'status'].every((col) => draftRow(d.id)[col] === was[col]));
  }
  // A draft a person may not open answers exactly like a missing one, for reading and for posting.
  const hidden = await fixture('form', { photos: 0 });
  const [a, b] = [await req('writer', 'GET', notesUrl(hidden.id)), await req('writer', 'GET', notesUrl(99999999))];
  check('work: a hidden draft’s notes page is the missing draft’s page', a.status === 404 && b.status === 404 && a.text === b.text);
  const [c, e] = [await post('writer', notesUrl(hidden.id), { op: 'note', note: 'x' }, {}), await post('writer', notesUrl(99999999), { op: 'note', note: 'x' }, {})];
  check('work: ...also when posting to it', c.status === 404 && e.status === 404 && c.text === e.text);
  // Names of other people are only for someone who may assign the draft.
  const mine = await fixture('own', { photos: 0 });
  run('UPDATE drafts SET assignee_id = ?, due_date = ? WHERE id = ?', PEOPLE.youth.id, '2027-01-02', mine.id);
  for (const url of [notesUrl(mine.id), `/admin/drafts/${mine.id}`, '/admin?kind=all', `/admin?kind=all&assigned=${PEOPLE.youth.id}`, '/admin/my-work']) {
    const r = await req('writer', 'GET', url);
    check(`work: a Contributor is shown no other person’s name on ${url}`, r.status === 200 && !/Synthetic youth|Synthetic editor/.test(r.text), String(r.status));
  }
  const page = await req('admin', 'GET', notesUrl(mine.id));
  check('work: someone who may assign sees the name, and no address', page.text.includes('Synthetic youth') && !/@synthetic\.invalid/.test(page.text.split('<main')[1]));
  section('work actions');
}

async function sectionEditors(covered) {
  person('youth', ['youth']);
  person('two', ['youth', 'news']);
  person('none', ['retired-section']);

  // With no valid section left: exactly a Contributor, on every draft action and route.
  for (const [action, cases] of Object.entries(ACTION_CASES).filter(([a]) => a !== 'translation')) for (const kind of ['own', 'other', 'form']) {
    const c = cases[0];
    const d = await fixture(kind, { owner: 'none', secret: kind === 'own' ? SECRET : OUT });
    c.prepare?.(d);
    const fields = c.fields(d);
    const before = snapshot();
    const r = await act('none', d.id, action, fields);
    const changed = snapshot() !== before;
    if (kind !== 'own') check(`no sections: ${action} on ${kind} is 404`, r.status === 404 && !changed, `${r.status}`);
    else if (!WRITER_ALLOWED.has(c.name)) check(`no sections: ${action} on own is 403`, r.status === 403 && !changed, `${r.status}`);
    else check(`no sections: ${action} on own is allowed`, [200, 303].includes(r.status), `${r.status}`);
  }
  for (const url of ['/admin/published', '/admin/bulk']) check(`no sections: ${url} is 403`, (await req('none', 'GET', url)).status === 403);
  check('no sections: the dashboard explains it', (await req('none', 'GET', '/admin')).text.includes('section editor with no section assigned'));

  await sectionMatrix('youth', 'youth', 'news');
  await sectionMatrix('two', 'youth', 'kids');

  // Every page of the dashboard.
  for (const [file, [url]] of Object.entries(covered.PAGES)) {
    const own = await fixture('own', { owner: 'youth', section: 'youth' });
    const target = file === 'admin/drafts/[id].astro' ? `/admin/drafts/${own.id}` : url;
    const status = { ...Object.fromEntries(Object.keys(covered.PAGES).filter((f) => f.startsWith('admin/pages/')).map((f) => [f, 403])), 'admin/churches/index.astro': 403, 'admin/churches/[id]/index.astro': 403, 'admin/churches/[id]/link.astro': 403, 'admin/authors/index.astro': 403, 'admin/authors/[id]/index.astro': 403, 'admin/authors/[id]/link.astro': 403, 'admin/authors/[id]/photo.ts': 403, 'admin/profile/index.astro': 200, 'admin/profile/photo.ts': 404, 'admin/authors/changes/[user]/index.astro': 403, 'admin/authors/changes/[user]/photo.ts': 403, 'admin/published.astro': 200, 'admin/bulk.astro': 302, 'admin/editors.astro': 403, 'admin/roles.astro': 403, 'admin/[...path].astro': 403, 'admin/audit.astro': 403, 'admin/backups.astro': 403, 'admin/homepage.astro': 403, 'admin/homepage/preview.astro': 403, 'admin/navigation.astro': 403, 'admin/sections/new.astro': 403, 'admin/sections/retire.astro': 403, 'admin/header-footer.astro': 403, 'admin/appearance.astro': 403, 'admin/appearance/preview.astro': 403, 'admin/issues.astro': 403, 'admin/drafts/index.astro': 302, 'admin/index.astro': 200, 'admin/content.astro': 200, 'admin/review.astro': 200, 'admin/announcements.astro': 200, 'admin/events.astro': 200, 'admin/drafts/[id].astro': 200, 'admin/account.astro': 200, 'admin/calendar.astro': 200 }[file];
    const r = await req('youth', 'GET', target);
    if (status) check(`section editor GET ${file} -> ${status}`, r.status === status, `${r.status}`);
  }
  for (const url of ['/admin/navigation', '/admin/homepage', '/admin/header-footer', '/admin/appearance', '/admin/appearance/preview', '/admin/issues', '/admin/audit', '/admin/backups', '/admin/editors', '/admin/roles']) {
    const before = snapshot();
    const r = await post('youth', url, { action: 'role', id: String(PEOPLE.youth.id), role: 'admin' });
    check(`section editor POST ${url} is 403 and unchanged`, r.status === 403 && snapshot() === before, `${r.status}`);
  }
  // Photos, revisions.
  const inside = await fixture('form', { section: 'youth' }), outside = await fixture('form', { secret: OUT }), extraOnly = await fixture('form', { secret: OUT, extras: ['youth'] });
  for (const [d, status] of [[inside, 200], [outside, 404], [extraOnly, 404]]) {
    check(`section editor photo -> ${status}`, (await req('youth', 'GET', `/api/admin/photos/${d.photoIds[0]}`)).status === status);
    check(`section editor revisions -> ${status}`, (await req('youth', 'GET', `/api/admin/drafts/${d.id}/revisions`)).status === status);
    check(`section editor draft page -> ${status}`, (await req('youth', 'GET', `/admin/drafts/${d.id}`)).status === status);
  }
  let page = await req('youth', 'GET', `/admin/drafts/${inside.id}`);
  check('inside: contacts, publish and issue controls, no Featured, only their section in the menu, other additional sections locked', page.text.includes(SECRET.email) && page.text.includes('publish-form') && page.text.includes('name="newsletterIssue"') && !page.text.includes('name="featured"') && /<select[^>]*id="f-section"[^>]*>\s*<option value="youth"[^>]*>[^<]*<\/option>\s*<\/select>/.test(page.text) && /value="news"[^>]*disabled[^>]*data-locked/.test(page.text), page.text.match(/<select[^>]*id="f-section"[\s\S]{0,300}/)?.[0]);
  check('...and their name carries the sections', page.text.includes('title="Section editor: Youth &amp; Pathfinders"') || page.text.includes('title="Section editor: Youth &#38; Pathfinders"'));

  // ---- forged section moves ----
  const moves = async (who, d, to, fields = {}) => act(who, d.id, 'save', editorFields(d.id, { section: to, area: AREA[to], ...fields }));
  let d = await fixture('other', { section: 'youth' });
  let before = snapshot();
  let r = await moves('youth', d, 'news');
  check('save: moving a draft out of their section is 403 and unchanged', r.status === 403 && snapshot() === before && r.text.includes('sections you look after'), `${r.status} ${r.text}`);
  r = await req('youth', 'POST', `/api/admin/drafts/${d.id}/save`, editorFields(d.id, { section: 'news', area: 'conference' }), { Accept: 'text/html' });
  check('...the same without JavaScript: redirected with the error, unchanged', r.status === 303 && r.loc.endsWith('e=section_not_yours') && snapshot() === before, r.loc);
  check('...two sections: between their own is fine', (await moves('two', d, 'news')).status === 200 && draftRow(d.id).section === 'news');
  r = await moves('two', d, 'features');
  check('...but not to a third', r.status === 403 && draftRow(d.id).section === 'news');
  d = await fixture('form', { secret: OUT });
  before = snapshot();
  r = await moves('youth', d, 'youth');
  check('save: someone else’s draft can never be moved into their section', r.status === 404 && snapshot() === before, `${r.status}`);
  // Their own draft outside: a Contributor's choice, and publishable once it is in their section.
  d = await fixture('own', { owner: 'youth' });
  before = snapshot();
  r = await act('youth', d.id, 'publish', { version: ver(d.id) });
  check('own draft outside their sections cannot be published', r.status === 403 && snapshot() === before, `${r.status}`);
  r = await act('youth', d.id, 'schedule', { version: ver(d.id), publish_at: '2027-05-01T09:00' });
  check('...or scheduled', r.status === 403 && snapshot() === before, `${r.status}`);
  check('...but may move to any section', (await moves('youth', d, 'features')).status === 200);
  check('...including into theirs', (await moves('youth', d, 'youth')).status === 200);
  r = await act('youth', d.id, 'publish', { version: ver(d.id) });
  check('...and then published', r.loc.includes('n=published') && one('SELECT section FROM stories WHERE slug = ?', draftRow(d.id).slug)?.section === 'youth', r.loc);
  d = await fixture('own', { owner: 'youth', section: 'youth' });
  check('own draft inside may be moved out', (await moves('youth', d, 'news')).status === 200);
  check('...and is then not publishable by them', (await act('youth', d.id, 'publish', { version: ver(d.id) })).status === 403);
  // Ever-live: a story they loaded for editing is not "own"; both sections are needed.
  const live = await fixture('live', { owner: 'youth', section: 'youth' });
  r = await req('youth', 'POST', '/api/admin/stories/edit', { slug: live.slug });
  const reopened = Number(r.loc.split('/').pop());
  check('reopen: a live story in their section loads into a draft', r.status === 303 && reopened > 0, `${r.status} ${r.loc}`);
  before = snapshot();
  r = await moves('youth', { id: reopened }, 'news');
  check('...which cannot be moved out', r.status === 403 && snapshot() === before, `${r.status}`);

  // Revision restore that would move the draft.
  d = await fixture('other');
  await moves('editor', d, 'youth');
  const oldRevision = one('SELECT id FROM draft_revisions WHERE draft_id = ? ORDER BY id DESC', d.id).id; // section news
  before = snapshot();
  r = await post('youth', `/api/admin/drafts/${d.id}/revisions`, { version: ver(d.id), revisionId: String(oldRevision) });
  check('revision restore: one that moves the draft out is 403 and unchanged', r.status === 403 && snapshot() === before, `${r.status} ${r.text}`);
  r = await post('two', `/api/admin/drafts/${d.id}/revisions`, { version: ver(d.id), revisionId: String(oldRevision) });
  check('...allowed for someone with both', r.status === 200 && draftRow(d.id).section === 'news', `${r.status} ${r.text}`);

  // Stale role: the page was loaded, then the section was taken away.
  d = await fixture('form', { section: 'youth' });
  const loaded = editorFields(d.id);
  setSections('youth', ['kids']);
  before = snapshot();
  r = await act('youth', d.id, 'save', loaded);
  check('a section taken away between load and save: 404, unchanged, same session', r.status === 404 && snapshot() === before, `${r.status}`);
  setSections('youth', ['youth']);

  // Reopen (stories/edit) and Unpublish outside.
  const far = await fixture('live', { secret: OUT, extras: ['youth'], owner: 'editor' });
  run('UPDATE drafts SET title = ? WHERE id = ?', `${OUT.title} live`, far.id);
  run('UPDATE stories SET title = ?, additional_sections = ?, rev = rev + 1 WHERE slug = ?', `${OUT.title} live`, JSON.stringify(['youth']), far.slug);
  for (const url of ['/api/admin/stories/edit', '/api/admin/stories/unpublish']) {
    before = snapshot();
    r = await post('youth', url, { slug: far.slug });
    check(`${url} on a story only listed in their section is 403 and unchanged`, r.status === 403 && snapshot() === before, `${r.status}`);
  }
  const near = await fixture('live', { section: 'youth' });
  check('unpublish inside works', (await req('youth', 'POST', '/api/admin/stories/unpublish', { slug: near.slug })).loc.includes('n=unpublished'));

  // Edit-live: a draft in their section over a story stored elsewhere.
  const moved = await fixture('live', { owner: 'writer' });
  await req('editor', 'POST', '/api/admin/stories/edit', { slug: moved.slug });
  await moves('editor', moved, 'youth');
  before = snapshot();
  r = await act('youth', moved.id, 'publish', { version: ver(moved.id) });
  check('publish changes: the live story’s stored section must be theirs too', r.loc.includes('e=not_allowed') && snapshot() === before, r.loc);
  // ...and the scheduler reports the same.
  r = await act('youth', moved.id, 'schedule', { version: ver(moved.id), publish_at: '2027-05-01T09:00' });
  check('(it can be scheduled: the draft is in their section)', r.loc.includes('n=scheduled'), r.loc);
  run('UPDATE drafts SET publish_at = ? WHERE id = ?', Date.now() - 1000, moved.id);
  check('...but the scheduled publish stops at once', await until(() => draftRow(moved.id).publish_error === 'schedule_owner_not_allowed') && draftRow(moved.id).publish_fail_count === 3 && one('SELECT section FROM stories WHERE slug = ?', moved.slug).section === 'news', draftRow(moved.id).publish_error);

  await additionalAndFeatured(moves);
  await scheduledMoves(moves);
  await featuredDecisions(moves);
  await featuredSequences();
  await lastChanger();
  await bulk();
  await lists();
  await scheduling(moves);
  await emails();
  await accountsPage();
}

async function additionalAndFeatured(moves) {
  const posted = (d, keys, over = {}) => listed(editorFields(d.id, { additionalSectionsPresent: '1', ...over }), 'additionalSections', keys);
  let d = await fixture('other', { section: 'youth', extras: ['news', 'kids'] });
  let r = await act('youth', d.id, 'save', posted(d, ['features', 'youth']));
  check('additional sections: forged ones ignored, others’ kept', r.status === 200 && extrasOf(d.id) === 'kids,news', `${r.status} ${extrasOf(d.id)}`);
  r = await act('youth', d.id, 'save', posted(d, []));
  check('...unticking everything keeps them too', r.status === 200 && extrasOf(d.id) === 'kids,news', extrasOf(d.id));
  d = await fixture('other', { section: 'youth', extras: ['news', 'kids'] });
  await act('two', d.id, 'save', posted(d, []));
  check('...they remove their own and only their own', extrasOf(d.id) === 'kids', extrasOf(d.id));
  await act('two', d.id, 'save', posted(d, ['news', 'features']));
  check('...and add their own only', extrasOf(d.id) === 'kids,news', extrasOf(d.id));
  d = await fixture('own', { owner: 'youth' });
  await act('youth', d.id, 'save', posted(d, ['kids']));
  check('their own draft outside: still only their own extras', extrasOf(d.id) === '', extrasOf(d.id));
  d = await fixture('own');
  await act('writer', d.id, 'save', posted(d, ['kids']));
  check('a Contributor’s extras behave as before', extrasOf(d.id) === 'kids');

  // Featured: kept on save; a publish never changes it on an existing story.
  d = await fixture('other', { section: 'youth' });
  await act('youth', d.id, 'save', editorFields(d.id, { featured: '1' }));
  check('Featured is ignored on save', draftRow(d.id).featured === 0);
  d = await fixture('other', { section: 'youth', featured: 1 });
  await act('youth', d.id, 'save', editorFields(d.id));
  check('...and kept at its stored value', draftRow(d.id).featured === 1);
  r = await act('youth', d.id, 'publish', { version: ver(d.id) });
  check('a new draft an Editor featured publishes as it is', r.loc.includes('n=published') && one('SELECT featured FROM stories WHERE slug = ?', draftRow(d.id).slug).featured === 1, r.loc);
  for (const [liveValue, scheduled] of [[1, false], [0, false], [1, true]]) {
    d = await fixture('live', { section: 'youth', featured: liveValue });
    await req('youth', 'POST', '/api/admin/stories/edit', { slug: d.slug });
    run('UPDATE drafts SET featured = ? WHERE id = ?', 1 - liveValue, d.id);
    if (scheduled) {
      await act('youth', d.id, 'schedule', { version: ver(d.id), publish_at: '2027-05-01T09:00' });
      run('UPDATE drafts SET publish_at = ? WHERE id = ?', Date.now() - 1000, d.id);
      check('(scheduled publish ran)', await until(() => draftRow(d.id).status === 'published'), draftRow(d.id).publish_error);
    } else await act('youth', d.id, 'publish', { version: ver(d.id) });
    check(`publish changes${scheduled ? ' (scheduled)' : ''} keeps the live Featured value ${liveValue}`, draftRow(d.id).status === 'published' && one('SELECT featured FROM stories WHERE slug = ?', d.slug).featured === liveValue && draftRow(d.id).featured === 1 - liveValue);
  }
  // The newsletter issue: theirs inside, never on an own draft outside.
  d = await fixture('other', { section: 'youth' });
  await act('youth', d.id, 'save', editorFields(d.id, { newsletterIssuePresent: '1', newsletterIssue: '5' }));
  check('they set the newsletter issue in their section', draftRow(d.id).newsletter_issue === 5);
  d = await fixture('own', { owner: 'youth' });
  await act('youth', d.id, 'save', editorFields(d.id, { newsletterIssuePresent: '1', newsletterIssue: '5' }));
  check('...not outside', draftRow(d.id).newsletter_issue === null);
}

/** A schedule someone else set must not carry a section editor's change outside their sections. */
async function scheduledMoves(moves) {
  const due = (id) => run('UPDATE drafts SET publish_at = ? WHERE id = ?', Date.now() - 1000, id);
  const inNews = () => Number(one("SELECT COUNT(*) n FROM stories WHERE section = 'news'").n);
  const scheduledBy = async (who, d) => check('(scheduled)', (await act(who, d.id, 'schedule', { version: ver(d.id), publish_at: '2027-05-01T09:00' })).loc.includes('n=scheduled'));
  const paths = {
    'save (JSON)': async (d) => { const r = await moves('youth', d, 'news', { body: `${BODY} Forged new text.` }); return r.status === 403 && r.text.includes('sections you look after'); },
    'save (native)': async (d) => { const r = await req('youth', 'POST', `/api/admin/drafts/${d.id}/save`, editorFields(d.id, { section: 'news', area: 'conference' }), { Accept: 'text/html' }); return r.status === 303 && r.loc.endsWith('e=section_not_yours'); },
    'bulk edit': async (d) => { const r = await req('youth', 'POST', '/admin/bulk', { action: 'edit', step: 'run', id: String(d.id), [`v_${d.id}`]: ver(d.id), tick_section: '1', e_section: 'news|conference' }); return r.text.includes('sections you look after'); },
    'revision restore': async (d, revision) => { const r = await post('youth', `/api/admin/drafts/${d.id}/revisions`, { version: ver(d.id), revisionId: String(revision) }); return r.status === 403; },
  };
  for (const [name, attempt] of Object.entries(paths)) {
    const d = await fixture('own', { owner: 'youth', section: 'youth' });
    await moves('youth', d, 'news');
    await moves('youth', d, 'youth'); // leaves a revision that says News
    const revision = one('SELECT id FROM draft_revisions WHERE draft_id = ? ORDER BY id DESC', d.id).id;
    await scheduledBy('editor', d);
    const news = inNews(), before = snapshot();
    check(`scheduled own draft, ${name}: the move out is refused and nothing changes`, await attempt(d, revision) && snapshot() === before, JSON.stringify([draftRow(d.id).section]));
    due(d.id);
    await until(() => draftRow(d.id).status === 'published' || draftRow(d.id).publish_fail_count > 0);
    check(`...and the due schedule publishes nothing in News (${name})`, inNews() === news && one('SELECT section FROM stories WHERE slug = ?', draftRow(d.id).slug ?? '')?.section === 'youth', JSON.stringify([draftRow(d.id).status, draftRow(d.id).publish_error]));
  }
  // Allowed: between two of their own sections while scheduled.
  let d = await fixture('own', { owner: 'two', section: 'youth' });
  await scheduledBy('editor', d);
  check('a scheduled draft may move between two of their own sections', (await moves('two', d, 'news')).status === 200);
  due(d.id);
  check('...and then publishes there', await until(() => draftRow(d.id).status === 'published') && one('SELECT section FROM stories WHERE slug = ?', draftRow(d.id).slug).section === 'news', draftRow(d.id).publish_error);
  d = await fixture('own', { owner: 'youth', section: 'youth' });
  await scheduledBy('editor', d);
  const page = await req('youth', 'GET', `/admin/drafts/${d.id}`);
  check('the section menu of their scheduled draft offers only their sections', !/<select[^>]*id="f-section"[^>]*>(?:(?!<\/select>)[\s\S])*value="news"/.test(page.text));
  // The race: the schedule arrives between loading the editor and saving, with the old version and with the current one.
  d = await fixture('own', { owner: 'youth', section: 'youth' });
  const loaded = editorFields(d.id, { section: 'news', area: 'conference' });
  await scheduledBy('editor', d);
  for (const [name, fields] of [['the version it loaded', loaded], ['the current version', { ...loaded, version: ver(d.id) }]]) {
    const before = snapshot();
    const r = await act('youth', d.id, 'save', fields);
    check(`schedule set between load and save, ${name}: refused inside the transaction`, [403, 409].includes(r.status) && snapshot() === before, `${r.status}`);
  }

  // The scheduler's own guard: the last change was by someone who may not publish what the schedule would publish.
  const stops = async (id, label) => {
    due(id);
    check(label, await until(() => draftRow(id).publish_error !== null || draftRow(id).status === 'published') && draftRow(id).publish_error === 'schedule_changed_not_allowed' && draftRow(id).publish_fail_count === 3 && draftRow(id).status !== 'published', JSON.stringify([draftRow(id).status, draftRow(id).publish_error]));
  };
  const live = await fixture('live', { owner: 'writer' }); // live in News
  await req('editor', 'POST', '/api/admin/stories/edit', { slug: live.slug });
  await moves('editor', live, 'youth');
  await scheduledBy('editor', live);
  const newsStory = JSON.stringify(one('SELECT * FROM stories WHERE slug = ?', live.slug));
  check('(they may edit the draft, which is in their section)', (await act('youth', live.id, 'save', editorFields(live.id, { body: `${BODY} Changed after scheduling.` }))).status === 200);
  await stops(live.id, 'scheduler: a later change by someone who may not publish over the live News story stops the schedule');
  check('...which is untouched', JSON.stringify(one('SELECT * FROM stories WHERE slug = ?', live.slug)) === newsStory);
  check('...and the draft page says why', (await req('editor', 'GET', `/admin/drafts/${live.id}`)).text.includes('changed by someone who may not publish it'));
  // As if a write rule had let the move through: the guard still refuses.
  d = await fixture('own', { owner: 'youth', section: 'youth' });
  await scheduledBy('editor', d);
  run("UPDATE drafts SET section = 'news', area = 'conference', updated_by = ? WHERE id = ?", PEOPLE.youth.id, d.id);
  const news = inNews();
  await stops(d.id, 'scheduler: a draft moved out of their section by the last editor is not published');
  check('...nothing appears in News', inNews() === news);
  // Allowed changes keep publishing.
  for (const [name, by, later] of [['a section editor edits a schedule in their section', 'editor', 'youth'], ['an Editor edits a section editor’s schedule', 'youth', 'editor']]) {
    d = await fixture('other', { section: 'youth' });
    await scheduledBy(by, d);
    await act(later, d.id, 'save', editorFields(d.id));
    due(d.id);
    check(`scheduler: ${name} and it still publishes`, await until(() => draftRow(d.id).status === 'published'), draftRow(d.id).publish_error);
  }
}

/** Featured when a section editor publishes: an Editor's choice is applied off the site, and never silently dropped on it. */
async function featuredDecisions(moves) {
  const due = (id) => run('UPDATE drafts SET publish_at = ? WHERE id = ?', Date.now() - 1000, id);
  const liveFeatured = (d) => one('SELECT featured FROM stories WHERE slug = ?', d.slug).featured;
  const NOT_APPLIED = 'The Featured change on this draft was not applied';
  async function prepare(storyValue, draftValue, { unpublished = false } = {}) {
    const d = await fixture('live', { section: 'youth', featured: storyValue });
    if (unpublished) await req('editor', 'POST', '/api/admin/stories/unpublish', { slug: d.slug });
    else await req('editor', 'POST', '/api/admin/stories/edit', { slug: d.slug });
    await act('editor', d.id, 'save', editorFields(d.id, draftValue ? { featured: '1' } : {}));
    check('(the Editor’s choice is on the draft)', draftRow(d.id).featured === draftValue && draftRow(d.id).status === 'in_review', JSON.stringify([draftRow(d.id).featured, draftRow(d.id).status]));
    return d;
  }
  const single = (d) => act('youth', d.id, 'publish', { version: ver(d.id) });
  const bulkPublish = (d) => req('youth', 'POST', '/admin/bulk', { action: 'publish', step: 'run', id: String(d.id), [`v_${d.id}`]: ver(d.id) });
  const scheduled = async (d) => { await act('youth', d.id, 'schedule', { version: ver(d.id), publish_at: '2027-05-01T09:00' }); due(d.id); await until(() => draftRow(d.id).status === 'published'); };
  for (const [how, publish] of [['single', single], ['bulk', bulkPublish], ['scheduled', scheduled]]) {
    for (const [storyValue, draftValue] of [[1, 0], [0, 1]]) {
      // (a) off the site: the draft's value applies.
      let d = await prepare(storyValue, draftValue, { unpublished: true });
      await publish(d);
      check(`${how}: republishing an unpublished story uses the draft's Featured ${draftValue}`, draftRow(d.id).status === 'published' && liveFeatured(d) === draftValue, JSON.stringify([draftRow(d.id).status, liveFeatured(d)]));
      // (b) on the site: kept, said before and after, and the Editor's choice stays on the draft.
      d = await prepare(storyValue, draftValue);
      const tab = await req('youth', 'GET', `/admin/drafts/${d.id}`);
      check(`${how}: the Publish tab says a full Editor must publish the Featured change (${storyValue}->${draftValue})`, tab.text.includes('id="featured-not-applied"'));
      const r = await publish(d);
      check(`...the live value stays and the draft keeps the choice`, draftRow(d.id).status === 'published' && liveFeatured(d) === storyValue && draftRow(d.id).featured === draftValue, JSON.stringify([draftRow(d.id).status, liveFeatured(d), draftRow(d.id).featured]));
      const closed = await req('youth', 'GET', `/admin/drafts/${d.id}`);
      check('...the closed draft shows the difference', closed.text.includes('id="featured-differs"'));
      if (how === 'single') check('...the result notice says it was not applied', r.loc.endsWith('n=published_featured_kept') && (await req('youth', 'GET', r.loc)).text.includes(NOT_APPLIED), r.loc);
      if (how === 'bulk') check('...the bulk result notes it on the item', r.text.includes(NOT_APPLIED), `${r.status}`);
      check('...and it is audited', one("SELECT detail FROM audit_log WHERE action = 'draft.publish' AND target = ? ORDER BY id DESC", `draft:${d.id}`).detail.includes('"featuredKept":true'));
    }
  }
  const d = await prepare(0, 1);
  check('an Editor sees no such note', !(await req('editor', 'GET', `/admin/drafts/${d.id}`)).text.includes('id="featured-not-applied"'));
  const r = await act('editor', d.id, 'publish', { version: ver(d.id) });
  check('...and their publish applies it', r.loc.endsWith('n=published') && liveFeatured(d) === 1, r.loc);
  const same = await prepare(1, 1);
  check('no note when Featured does not change', !(await req('youth', 'GET', `/admin/drafts/${same.id}`)).text.includes('id="featured-not-applied"') && (await single(same)).loc.endsWith('n=published'));
}

/** The reported ways Featured came back against an Editor's later decision (the full table is scripts/test-featured-rule.mjs). */
async function featuredSequences() {
  const row = (d) => one('SELECT featured, status FROM stories WHERE slug = ?', d.slug);
  const y = (d, action) => act('youth', d.id, action, { version: ver(d.id) });
  const open = (d) => req('youth', 'POST', '/api/admin/stories/edit', { slug: d.slug });
  const unpublish = (d) => req('youth', 'POST', '/api/admin/stories/unpublish', { slug: d.slug });
  const editorBulk = (d, v) => req('editor', 'POST', '/admin/bulk', { action: 'editstory', step: 'run', slug: d.slug, tick_featured: '1', e_featured: v ? 'on' : 'off' });
  for (const [before, after] of [[1, 0], [0, 1]]) {
    const d = await fixture('live', { section: 'youth', featured: before });
    await open(d);
    await y(d, 'reject');
    await editorBulk(d, after);
    check(`(an Editor turns Featured ${after} on the live story)`, row(d).featured === after);
    await y(d, 'restore');
    await unpublish(d);
    check('(y unpublishes)', row(d).status === 'unpublished' && draftRow(d.id).status === 'in_review');
    const tab = await req('youth', 'GET', `/admin/drafts/${d.id}`);
    check('...the Publish tab compares the draft with the story although it is off the site', tab.text.includes('id="featured-not-applied"'));
    const r = await y(d, 'publish');
    check(`reject, Editor ${after}, restore, unpublish, publish: Featured stays ${after}`, row(d).status === 'live' && row(d).featured === after && r.loc.endsWith('n=published_featured_kept'), `${row(d).featured} ${r.loc}`);
    check('...and the draft keeps its own value', draftRow(d.id).featured === before);
  }
  // "Not applied" cannot be turned into "applied" by unpublishing and publishing again.
  for (const [liveValue, pending] of [[0, 1], [1, 0]]) {
    const d = await fixture('live', { section: 'youth', featured: liveValue });
    await req('editor', 'POST', '/api/admin/stories/edit', { slug: d.slug });
    await act('editor', d.id, 'save', editorFields(d.id, pending ? { featured: '1' } : {}));
    await y(d, 'publish');
    await unpublish(d);
    await y(d, 'publish');
    check(`not applied, then unpublish and publish by y: still ${liveValue}`, row(d).status === 'live' && row(d).featured === liveValue && draftRow(d.id).featured === pending, JSON.stringify([row(d), draftRow(d.id).featured]));
    // y's live bulk edit and reload leave the Editor's pending choice alone.
    await req('youth', 'POST', '/admin/bulk', { action: 'editstory', step: 'run', slug: d.slug, tick_date: '1', e_date: '2026-11-20' });
    check('y’s live bulk edit does not reset the pending choice', draftRow(d.id).featured === pending && one('SELECT date FROM stories WHERE slug = ?', d.slug).date === '2026-11-20');
    await open(d);
    check('...nor does loading the story for editing again', draftRow(d.id).status === 'in_review' && draftRow(d.id).featured === pending && row(d).featured === liveValue);
  }
  // Off the site, an Editor's change goes to the story too, touching nothing else but rev and edited_at.
  const d = await fixture('live', { section: 'youth' });
  await req('editor', 'POST', '/api/admin/stories/unpublish', { slug: d.slug });
  const was = one('SELECT * FROM stories WHERE slug = ?', d.slug);
  await act('editor', d.id, 'save', editorFields(d.id, { featured: '1' }));
  const is = one('SELECT * FROM stories WHERE slug = ?', d.slug);
  const moved = Object.keys(is).filter((k) => is[k] !== was[k]).sort().join();
  check('an Editor’s change off the site is written to the story: featured, rev, edited_at only', moved === 'edited_at,featured,rev' && is.featured === 1 && is.rev === was.rev + 1, moved);
}

/** The scheduler's last-change guard goes by role and sections, not by whether the account is still active. */
async function lastChanger() {
  const due = (id) => run('UPDATE drafts SET publish_at = ? WHERE id = ?', Date.now() - 1000, id);
  person('leaver', [], 'full');
  person('leaversection', ['youth']);
  const cases = [
    ['a disabled full Editor', 'leaver', () => run("UPDATE users SET status = 'disabled' WHERE id = ?", PEOPLE.leaver.id), true],
    ['a disabled section editor of that section', 'leaversection', () => run("UPDATE users SET status = 'disabled' WHERE id = ?", PEOPLE.leaversection.id), true],
    ['a disabled section editor of another section', 'leaversection', () => { run("UPDATE users SET status = 'disabled' WHERE id = ?", PEOPLE.leaversection.id); setSections('leaversection', ['kids']); }, false],
    ['a demoted Editor', 'leaver', () => run("UPDATE users SET access = 'contributor' WHERE id = ?", PEOPLE.leaver.id), false],
    ['nobody (null)', 'leaver', (id) => run('UPDATE drafts SET updated_by = NULL WHERE id = ?', id), true],
  ];
  for (const [name, who, then, publishes] of cases) {
    run("UPDATE users SET status = 'active', access = CASE WHEN id = ? THEN 'full' ELSE access END WHERE id IN (?, ?)", PEOPLE.leaver.id, PEOPLE.leaver.id, PEOPLE.leaversection.id);
    setSections('leaversection', ['youth']);
    PEOPLE[who].token = addSession(PEOPLE[who].id);
    const d = await fixture('other', { section: 'youth' });
    await act('admin', d.id, 'schedule', { version: ver(d.id), publish_at: '2027-05-01T09:00' });
    check(`(${name} edits the scheduled draft)`, (await act(who, d.id, 'save', editorFields(d.id))).status === 200 && draftRow(d.id).updated_by === PEOPLE[who].id);
    then(d.id);
    due(d.id);
    await until(() => draftRow(d.id).status === 'published' || draftRow(d.id).publish_error !== null);
    if (publishes) check(`last change by ${name}: publishes`, draftRow(d.id).status === 'published', draftRow(d.id).publish_error);
    else {
      check(`last change by ${name}: stops`, draftRow(d.id).status !== 'published' && draftRow(d.id).publish_error === 'schedule_changed_not_allowed', draftRow(d.id).publish_error);
      check('...and the draft says what to do', (await req('admin', 'GET', `/admin/drafts/${d.id}`)).text.includes('Review the draft and schedule it again.'));
    }
  }
}

async function bulk() {
  const run2 = (who, fields) => req(who, 'POST', '/admin/bulk', fields);
  const ids = (items, over = {}) => { const p = new URLSearchParams({ step: 'run', ...over }); for (const d of items) { p.append('id', String(d.id)); p.set(`v_${d.id}`, ver(d.id)); } return p; };
  const slugs = (items, over = {}) => { const p = new URLSearchParams({ step: 'run', ...over }); for (const d of items) p.append('slug', d.slug); return p; };
  const results = (r) => Number(/<h1 id="bulk-heading"[^>]*>(\d+) of/.exec(r.text)?.[1]);
  for (const action of ['publish', 'reject', 'edit']) {
    const mine = await fixture('other', { section: 'youth' }), theirs = await fixture('form', { secret: OUT }), listedOnly = await fixture('form', { secret: OUT, extras: ['youth'] });
    const others = JSON.stringify([draftRow(theirs.id), draftRow(listedOnly.id)]);
    const r = await run2('youth', ids([theirs, mine, listedOnly], { action, tick_date: '1', e_date: '2026-11-11' }));
    check(`bulk ${action}: each item on its own`, r.status === 200 && results(r) === 1 && JSON.stringify([draftRow(theirs.id), draftRow(listedOnly.id)]) === others && !r.text.includes(OUT.title) && (r.text.match(/An item you can’t open/g) ?? []).length === 2 && !r.text.includes(`/admin/drafts/${theirs.id}`), `${r.status} ${results(r)}`);
    check(`...the allowed one went through`, action === 'publish' ? draftRow(mine.id).status === 'published' : action === 'reject' ? draftRow(mine.id).status === 'rejected' : draftRow(mine.id).date === '2026-11-11');
    const confirm = await run2('youth', ids([theirs, listedOnly, { id: 99999999 }], { action, step: 'confirm', tick_date: '1', e_date: '2026-11-11' }));
    check(`bulk ${action} confirmation names nothing hidden, and a missing item looks the same`, !confirm.text.includes(OUT.title) && !confirm.text.includes('No longer exists') && (confirm.text.match(/An item you can’t open/g) ?? []).length === 3);
  }
  for (const action of ['unpublish', 'editstory']) {
    const mine = await fixture('live', { section: 'youth' }), theirs = await fixture('live', { secret: OUT, owner: 'editor' });
    const row = JSON.stringify(one('SELECT * FROM stories WHERE slug = ?', theirs.slug));
    const r = await run2('youth', slugs([theirs, mine], { action, tick_date: '1', e_date: '2026-11-12' }));
    check(`bulk ${action}: each story on its own`, results(r) === 1 && JSON.stringify(one('SELECT * FROM stories WHERE slug = ?', theirs.slug)) === row && !r.text.includes(OUT.title), `${r.status} ${results(r)}`);
  }
  // Forged section moves and Featured through bulk edit.
  let d = await fixture('other', { section: 'youth', extras: ['kids'] });
  const move = { action: 'edit', tick_section: '1', e_section: 'news|conference' };
  let before = snapshot();
  let r = await run2('youth', ids([d], move));
  check('bulk edit: a move out is refused with a reason, unchanged', r.text.includes('sections you look after') && snapshot() === before, `${r.status}`);
  r = await run2('youth', ids([d], { action: 'edit', tick_featured: '1', e_featured: 'on' }));
  check('bulk edit: Featured is refused per item with a reason', r.text.includes('can change Featured') && snapshot() === before, `${r.status}`);
  r = await run2('youth', listed(ids([d], { action: 'edit', tick_add: '1', tick_remove: '1' }), 'e_add', ['news']));
  r = await run2('youth', listed(listed(ids([d], { action: 'edit', tick_add: '1' }), 'e_add', ['news']), 'e_add', ['features']));
  check('bulk edit: forged additional sections are ignored', extrasOf(d.id) === 'kids', extrasOf(d.id));
  r = await run2('youth', listed(ids([d], { action: 'edit', tick_remove: '1' }), 'e_remove', ['kids']));
  check('...and others’ cannot be removed', extrasOf(d.id) === 'kids', extrasOf(d.id));
  d = await fixture('live', { section: 'youth' });
  before = snapshot();
  r = await run2('youth', slugs([d], { ...move, action: 'editstory' }));
  check('bulk edit live: a move out is refused, unchanged', r.text.includes('sections you look after') && snapshot() === before, `${r.status}`);
  r = await run2('youth', slugs([d], { action: 'editstory', tick_featured: '1', e_featured: 'on' }));
  check('bulk edit live: Featured refused', r.text.includes('can change Featured') && snapshot() === before);
  r = await run2('two', slugs([d], { ...move, action: 'editstory' }));
  check('bulk edit live: a move between two of theirs works', one('SELECT section FROM stories WHERE slug = ?', d.slug).section === 'news');
  const fields = await run2('youth', ids([await fixture('other', { section: 'youth' })], { action: 'edit', step: '' }));
  check('bulk chooser offers only their sections and no Featured', !/value="news\|/.test(fields.text) && !/name="e_add" value="news"/.test(fields.text) && !fields.text.includes('name="tick_featured"') && /name="e_add" value="youth"/.test(fields.text));
}

async function lists() {
  const mineWhere = `(section = 'youth' OR (created_by = ${PEOPLE.youth.id} AND source = 'editor' AND slug IS NULL AND published_at IS NULL AND unpublished_at IS NULL))`;
  run("UPDATE drafts SET newsletter_issue = 6 WHERE title LIKE 'OUTSIDETITLE%' AND newsletter_issue IS NULL");
  run("UPDATE stories SET newsletter_issue = 6, date = '2019-01-01', rev = rev + 1 WHERE section <> 'youth'");
  const urls = ['/admin', '/admin?status=all&kind=all&perPage=100', '/admin?status=published&kind=all&perPage=100', '/admin?status=all&kind=all&section=news', '/admin?status=all&kind=all&section=youth&perPage=100', `/admin?status=all&kind=all&q=${OUT.title}`, '/admin?status=scheduled&kind=all', '/admin/announcements?status=all', '/admin/events?status=all', '/admin?status=all&kind=all&issue=6&perPage=100'];
  for (const url of urls) {
    const page = await req('youth', 'GET', url);
    const found = [...page.text.matchAll(/href="\/admin\/drafts\/(\d+)"/g)].map((m) => Number(m[1]));
    const theirs = found.filter((id) => !one(`SELECT 1 x FROM drafts WHERE id = ? AND ${mineWhere}`, id));
    check(`section list ${url} holds only theirs`, page.status === 200 && theirs.length === 0, `${page.status} ${theirs.join()}`);
  }
  const count = (sql) => Number(one(sql).n);
  const page = await req('youth', 'GET', '/admin');
  const openStories = count(`SELECT COUNT(*) n FROM drafts WHERE ${mineWhere} AND status IN ('new','in_review') AND announcement IS NULL`);
  const liveStories = count("SELECT COUNT(*) n FROM stories WHERE status = 'live' AND draft = 0 AND section = 'youth'");
  check('status card, badge and Published card count only theirs', Number(/Needs a person<\/span>\s*<strong>(\d+)/.exec(page.text)?.[1]) === openStories && Number(/title="Stories"[\s\S]*?class="nav-count"><span aria-hidden="true">(\d+)/.exec(page.text)?.[1]) === openStories && page.text.includes(`Published, ${liveStories}, live on the site`), `${openStories} ${liveStories}`);
  check('the list says which section they hold', page.text.includes('You are a section editor for Youth'));
  for (const url of ['/admin/published', '/admin/published?section=news', '/admin/published?issue=6', `/admin/published?q=${OUT.title}`, '/admin/published?kind=all&perPage=100&sort=section', '/admin/published?featured=yes', '/admin/published?openDraft=yes', '/admin/published?year=2019']) {
    const p = await req('youth', 'GET', url);
    const found = [...p.text.matchAll(/class="bulk-item"[^>]*name="slug" value="([^"]+)"/g)].map((m) => m[1]);
    const theirs = found.filter((slug) => !one("SELECT 1 x FROM stories WHERE slug = ? AND section = 'youth'", slug));
    check(`published ${url} holds only theirs`, p.status === 200 && theirs.length === 0, `${p.status} ${theirs.join()}`);
    check(`...with no other section's numbers, years or menu entries (${url})`, Number(/All <span class="adm-kind-n">\((\d+)\)/.exec(p.text)?.[1]) === liveStories && !/<option value="news"/.test(p.text) && !/<option value="2019"(?![^>]*selected)/.test(p.text) && (url.includes('issue=6') || !/<option value="6"/.test(p.text)), /adm-kind-n">\((\d+)/.exec(p.text)?.[1]);
  }
  const events = await req('youth', 'GET', '/admin/announcements');
  check('the live section counts only theirs', events.text.includes(`Live announcements (${count("SELECT COUNT(*) n FROM stories WHERE status='live' AND section='youth' AND json_extract(announcement,'$.kind')='announcement'")})`));
  // A whitelisted `back` keeps working.
  const n = await fixture('live', { section: 'youth' });
  const r = await req('youth', 'POST', '/api/admin/stories/unpublish', { slug: n.slug, back: '/admin/published?kind=story&sort=title' });
  check('back round trip', r.loc.startsWith('/admin/published?') && r.loc.includes('sort=title') && r.loc.includes('n=unpublished'), r.loc);
  // A new draft starts in their section.
  const made = await req('youth', 'POST', '/api/admin/drafts/new', { kind: 'story' });
  check('a new draft starts in their first section', draftRow(Number(made.loc.split('/').pop())).section === 'youth' && draftRow(Number(made.loc.split('/').pop())).area === 'youth');
}

async function scheduling(moves) {
  const due = (id) => run('UPDATE drafts SET publish_at = ? WHERE id = ?', Date.now() - 1000, id);
  const stops = async (d) => {
    due(d.id);
    check('...stops at once with schedule_owner_not_allowed', await until(() => draftRow(d.id).publish_error === 'schedule_owner_not_allowed') && draftRow(d.id).publish_fail_count === 3 && draftRow(d.id).status !== 'published', JSON.stringify([draftRow(d.id).status, draftRow(d.id).publish_error]));
  };
  let d = await fixture('other', { section: 'youth' });
  check('a section editor schedules in their section', (await act('youth', d.id, 'schedule', { version: ver(d.id), publish_at: '2027-05-01T09:00' })).loc.includes('n=scheduled'));
  setSections('youth', ['kids']);
  await stops(d);
  setSections('youth', ['youth']);
  d = await fixture('other', { section: 'youth' });
  await act('youth', d.id, 'schedule', { version: ver(d.id), publish_at: '2027-05-01T09:00' });
  await moves('editor', d, 'news');
  await stops(d);
  d = await fixture('other', { section: 'youth' });
  await act('youth', d.id, 'schedule', { version: ver(d.id), publish_at: '2027-05-01T09:00' });
  due(d.id);
  check('...and one that is still theirs publishes', await until(() => draftRow(d.id).status === 'published'), draftRow(d.id).publish_error);
}

async function emails() {
  run('UPDATE users SET notify_submissions = 1');
  const agent = (path, body) => fetch(BASE + path, { method: 'POST', headers: { Authorization: 'Bearer made-up-agent-token-' + 'p'.repeat(24), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const got = (name) => mailBox.filter((m) => m.to === `${name}@synthetic.invalid`);
  for (const [section, who] of [['youth', ['youth', 'two']], ['news', ['two']]]) {
    mailBox.length = 0;
    await agent('/api/agent/stories', { title: `Synthetic notice ${section}`, section, area: AREA[section], author: 'Synthetic Agent', body: BODY });
    await until(() => got('admin').length >= 1 && who.every((w) => got(w).length >= 1), 5000);
    await sleep(300);
    check(`a ${section} submission reaches exactly the section editors who hold it`, ['youth', 'two', 'none', 'writer'].filter((w) => got(w).length).join() === who.join(), mailBox.map((m) => m.to).join());
  }
  mailBox.length = 0;
  await agent('/api/agent/stories/batch', { requestId: 'synthetic-batch-sections-1', stories: [['youth', 'Synthetic batch youth'], ['news', 'Synthetic batch news']].map(([section, title]) => ({ title, section, area: AREA[section], author: 'Synthetic Agent', body: BODY, sourceUrl: `https://example.invalid/${section}-batch` })) });
  await until(() => got('youth').length && got('two').length, 5000);
  await sleep(300);
  check('the batch summary lists only what each may open', got('youth')[0]?.text.includes('Synthetic batch youth') && !got('youth')[0].text.includes('Synthetic batch news') && got('two')[0]?.text.includes('Synthetic batch news') && got('two')[0].text.includes('Synthetic batch youth') && got('none').length === 0);
}

async function accountsPage() {
  const editors = (fields, keys = []) => post('admin', '/admin/editors', listed(fields, 'sections', keys), {});
  const rows = (email) => q('SELECT s.section FROM user_sections s JOIN users u ON u.id = s.user_id WHERE u.email = ? ORDER BY 1', email).map((x) => x.section).join();
  const lastAudit = () => one("SELECT action, detail FROM audit_log WHERE action LIKE 'admin.%' ORDER BY id DESC");
  const email = 'new.section@synthetic.invalid';
  const invite = { action: 'invite', name: 'Synthetic Section', email, role: 'section' };
  for (const [name, keys] of [['no section', []], ['an unknown section', ['youth', 'bogus']]]) {
    const before = snapshot();
    const r = await editors(invite, keys);
    check(`invite with ${name} is refused, unchanged`, r.status === 400 && snapshot() === before && !one('SELECT 1 x FROM users WHERE email = ?', email), `${r.status}`);
  }
  mailText.length = 0;
  let r = await editors(invite, ['youth', 'columns']);
  const u = () => one('SELECT * FROM users WHERE email = ?', email);
  check('invite a section editor with sections', r.status === 200 && u()?.access === 'section' && u().role === 'editor' && rows(email) === 'features,youth', `${r.status} ${rows(email)}`);
  check('...audited with section keys only', lastAudit().action === 'admin.invite' && lastAudit().detail.includes('"sections":["features","youth"]') && !lastAudit().detail.includes('@'), lastAudit().detail);
  const id = u().id;
  await editors({ action: 'resend', id: String(id) });
  check('resend keeps role and sections', u().access === 'section' && rows(email) === 'features,youth');
  const link = mailText.join('\n').match(/http:\/\/localhost:\d+\/admin\/invite\/[A-Za-z0-9_-]+/g)?.at(-1);
  await fetch(link, { method: 'POST', redirect: 'manual', headers: { Origin: BASE, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ name: 'Synthetic Section', password: 'synthetic-long-password-1', confirm: 'synthetic-long-password-1' }) });
  check('accepting the invite keeps them', u().status === 'active' && u().access === 'section' && rows(email) === 'features,youth', u().status);
  for (const [fields, keys] of [[{ role: 'section' }, []], [{ role: 'section' }, ['bogus']], [{ role: 'section' }, ['youth', 'features']]]) {
    const before = snapshot();
    r = await editors({ action: 'role', id: String(id), ...fields }, keys);
    check(`change to ${JSON.stringify(keys)} refused, unchanged`, r.status >= 400 && snapshot() === before, `${r.status}`);
  }
  r = await editors({ action: 'role', id: String(id), role: 'section' }, ['kids']);
  check('change sections only', r.status === 200 && rows(email) === 'kids' && lastAudit().action === 'admin.sections_changed' && lastAudit().detail === '{"sections":["kids"],"previous":["features","youth"]}', lastAudit().detail);
  for (const action of ['disable', 'enable', 'reset2fa']) {
    await editors({ action, id: String(id) });
    check(`${action} keeps role and sections`, u().access === 'section' && rows(email) === 'kids', `${u().status} ${rows(email)}`);
  }
  r = await editors({ action: 'role', id: String(id), role: 'editor' }, ['youth']);
  check('another role removes the sections', r.status === 200 && u().access === 'full' && rows(email) === '');
  r = await editors({ action: 'role', id: String(id), role: 'section' }, ['youth']);
  check('...and back, audited', rows(email) === 'youth' && lastAudit().detail === '{"from":"editor","to":"section","sections":["youth"]}', lastAudit().detail);
  let before = snapshot();
  r = await editors({ action: 'role', id: String(PEOPLE.admin.id), role: 'section' }, ['youth']);
  check('the last administrator cannot become a section editor', r.status === 409 && snapshot() === before, `${r.status}`);
  // A fresh second factor is needed.
  run('UPDATE sessions SET fresh_at = 0 WHERE user_id = ?', PEOPLE.admin.id);
  before = snapshot();
  r = await editors({ action: 'role', id: String(id), role: 'section' }, ['kids']);
  check('without a fresh factor nothing changes', r.status >= 400 && snapshot() === before, `${r.status}`);
  run('UPDATE sessions SET fresh_at = ? WHERE user_id = ?', Date.now(), PEOPLE.admin.id);
  // A failed submit keeps what was typed, ties the message to the field and moves focus there (no script involved).
  const hostile = 'Synthetic "><script>alert(1)</script>';
  let bad = await editors({ action: 'invite', name: hostile, email: 'kept@synthetic.invalid', role: 'section' });
  const tag = (html, idOrName) => html.match(new RegExp(`<(input|fieldset|select)[^>]*${idOrName}[^>]*>`))?.[0] ?? '';
  check('invite without a section keeps the name, email and role, escaped', bad.status === 400 && !bad.text.includes('"><script>alert') && /value="Synthetic &(quot|#34);/.test(bad.text) && tag(bad.text, 'id="inv-email"').includes('value="kept@synthetic.invalid"') && /<option value="section" selected/.test(bad.text), tag(bad.text, 'id="inv-name"'));
  const group = bad.text.match(/<fieldset class="ec-sections"[^>]*inv-sections-error[\s\S]*?<\/fieldset>/)?.[0] ?? '';
  check('...the Sections group is invalid, described by the message inside it, and focused', group.includes('aria-invalid="true"') && group.includes('id="inv-sections-error"') && group.includes('Tick at least one section') && /<input[^>]*autofocus/.test(group), group.slice(0, 300));
  bad = await editors({ action: 'invite', name: 'Kept Name', email: 'not-an-email', role: 'section' }, ['youth', 'kids']);
  check('another invite error keeps the ticks and marks its own field', bad.status === 400 && /value="youth" checked/.test(bad.text) && /value="kids" checked/.test(bad.text) && /aria-invalid="true"[^>]*aria-describedby="ec-error"[^>]*autofocus/.test(tag(bad.text, 'id="inv-email"')), tag(bad.text, 'id="inv-email"'));
  bad = await editors({ action: 'invite', name: 'Kept Name', email: 'admin@synthetic.invalid', role: 'section' }, ['youth']);
  check('...also for an address that already has an account', bad.status === 400 && tag(bad.text, 'id="inv-email"').includes('value="admin@synthetic.invalid"') && /value="youth" checked/.test(bad.text));
  const manage = (html) => [...html.matchAll(/<details class="ec-manage" open[\s\S]*?<\/details>/g)].map((m) => m[0]);
  bad = await editors({ action: 'role', id: String(id), role: 'section' });
  check('a role change without a section reopens that person’s Manage with their choice', bad.status === 400 && manage(bad.text).length === 1 && manage(bad.text)[0].includes(`id="role-${id}"`) && /<option value="section" selected/.test(manage(bad.text)[0]) && !/value="youth" checked/.test(manage(bad.text)[0]) && manage(bad.text)[0].includes('aria-invalid="true"') && /<input[^>]*autofocus/.test(manage(bad.text)[0]), manage(bad.text)[0]?.slice(0, 400));
  bad = await editors({ action: 'role', id: String(PEOPLE.admin.id), role: 'section' }, ['youth']);
  check('...a refused role change keeps the choice too', bad.status === 409 && manage(bad.text).length === 1 && /<option value="section" selected/.test(manage(bad.text)[0]) && /value="youth" checked/.test(manage(bad.text)[0]) && /<select[^>]*autofocus/.test(manage(bad.text)[0]), `${bad.status}`);
  const pg = await req('admin', 'GET', '/admin/editors');
  check('a normal visit has nothing open, invalid or autofocused', !/aria-invalid|autofocus|<details class="ec-manage" open/.test(pg.text));
  check('the page shows the role, its sections and the checkboxes', pg.text.includes('Sections: Youth &amp; Pathfinders') || pg.text.includes('Sections: Youth &#38; Pathfinders'));
  check('...checkboxes in the invite form without script', /id="inv-role"[\s\S]*?name="sections" value="youth"/.test(pg.text));
  // An invited, never-active section editor who is revoked is deleted with their sections.
  await editors({ ...invite, email: 'typo.section@synthetic.invalid' }, ['youth']);
  const typo = one("SELECT id FROM users WHERE email = 'typo.section@synthetic.invalid'").id;
  await editors({ action: 'revoke', id: String(typo) });
  check('revoke deletes the account and its sections', !one('SELECT 1 x FROM users WHERE id = ?', typo) && !one('SELECT 1 x FROM user_sections WHERE user_id = ?', typo));
}

/** Nothing about an item outside their sections ever reached a section editor. */
function sectionLeaks() {
  const outsideOnly = sectionBodies.filter((b) => b.who === 'youth');
  for (const [name, value] of Object.entries(OUT)) {
    // Their own search box and form echo what they typed.
    // The photo library (issue #183) names the live stories that use a photo, whatever their section: they are public pages.
    const live = new Set(q("SELECT title FROM stories WHERE status = 'live' AND draft = 0").map((r) => r.title));
    const publicOnly = (b) => b.url.startsWith('/admin/media') && [...b.text.matchAll(/OUTSIDETITLE-9c1 \d+/g)].every((m) => live.has(m[0]));
    const hit = outsideOnly.find((b) => b.text.includes(value) && !(name === 'title' && (b.url.includes(value) || b.sent.includes(value) || publicOnly(b))));
    check(`no section editor response holds the outside ${name}`, !hit, hit ? `${hit.method} ${hit.url}` : '');
  }
  check('checked a useful number of section editor responses', outsideOnly.length > 100, String(outsideOnly.length));
}

// (f) nothing private ever reached a Contributor.
function leaks() {
  for (const [name, value] of Object.entries(SECRET)) {
    // Their own search box echoes what they typed, so a search for the other title is not a leak.
    const hit = contributorBodies.find((b) => b.text.includes(value) && !(name === 'otherTitle' && b.url.includes(value)));
    check(`no Contributor response holds the ${name}`, !hit, hit ? `${hit.method} ${hit.url}` : '');
  }
  check('(f) checked a useful number of Contributor responses', contributorBodies.length > 100, String(contributorBodies.length));
}

// ================= screenshots and axe (optional) =================
/** The accounts error state in a real browser, with and without JavaScript. */
async function errorState() {
  for (const js of [true, false]) for (const width of [390, 1280]) {
    const mode = `${js ? 'js' : 'nojs'} ${width}`;
    run('UPDATE sessions SET fresh_at = ? WHERE user_id = ?', Date.now(), PEOPLE.admin.id);
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, bypassCSP: true, javaScriptEnabled: js });
    await ctx.addCookies([{ name: '__Host-imc_session', value: PEOPLE.admin.token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
    const page = await ctx.newPage();
    const submit = async (form) => { await Promise.all([page.waitForNavigation(), form.locator('button[type=submit]').click()]); await page.waitForLoadState('networkidle'); };
    const focused = () => page.evaluate(() => `${document.activeElement?.getAttribute('name')}:${document.activeElement?.closest('fieldset')?.getAttribute('aria-invalid')}`);
    const axe = async (name) => {
      await page.screenshot({ path: path.join(SHOTS, `${name}-${js ? 'js' : 'nojs'}-${width}.png`) });
      if (!js || !process.env.AXE_JS) return; // axe itself needs script; the markup is the same either way
      await page.addScriptTag({ path: process.env.AXE_JS });
      const found = await page.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`));
      check(`axe on ${name} at ${width}`, found.length === 0, found.join(' | '));
    };
    await page.goto(`${BASE}/admin/editors`, { waitUntil: 'networkidle' });
    await page.locator('#ec-invite > summary').click();
    const invite = page.locator('#ec-invite form');
    await invite.locator('[name=name]').fill('Synthetic Typed Name');
    await invite.locator('[name=email]').fill('typed@synthetic.invalid');
    await invite.locator('[name=role]').selectOption('section');
    await submit(invite);
    check(`${mode}: the invite keeps its values and focus lands in Sections`, await invite.locator('[name=name]').inputValue() === 'Synthetic Typed Name' && await invite.locator('[name=email]').inputValue() === 'typed@synthetic.invalid' && await invite.locator('[name=role]').inputValue() === 'section' && await focused() === 'sections:true', await focused());
    await axe('invite-error');
    await page.goto(`${BASE}/admin/editors`, { waitUntil: 'networkidle' });
    const person = page.locator('.cms-item', { hasText: 'shotyouth@synthetic.invalid' });
    await person.locator('summary').click();
    const role = person.locator('form', { has: page.locator('input[value=role]') });
    await role.locator('input[value=youth]').uncheck();
    await submit(role);
    check(`${mode}: the role form reopens with the submitted choice and focus on it`, await person.locator('details').getAttribute('open') !== null && await role.locator('input[value=youth]').isChecked() === false && await role.locator('[name=role]').inputValue() === 'section' && await focused() === 'sections:true', await focused());
    await axe('role-error');
    await ctx.close();
  }
}

async function shots() {
  fs.mkdirSync(SHOTS, { recursive: true });
  const playwright = findPlaywright();
  if (!playwright) return;
  const { chromium } = playwright;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
  const own = await fixture('own', { title: 'Synthetic church picnic recap', photos: 0 });
  const pages = [['contributor-dashboard', 'writer', '/admin'], ['contributor-editor', 'writer', `/admin/drafts/${own.id}`], ['contributor-account', 'writer', '/admin/account'], ['admin-editors', 'admin', '/admin/editors']];
  person('shotyouth', ['youth']);
  const inside = await fixture('form', { section: 'youth', title: 'Synthetic youth rally recap', photos: 0 });
  await fixture('live', { section: 'youth', title: 'Synthetic pathfinder campout', photos: 0 });
  pages.push(['section-dashboard', 'shotyouth', '/admin'], ['section-published', 'shotyouth', '/admin/published'], ['section-editor', 'shotyouth', `/admin/drafts/${inside.id}`], ['admin-editors-row', 'admin', '/admin/editors']);
  for (const [name, who, url] of pages) for (const width of [390, 1280]) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, bypassCSP: true });
    await ctx.addCookies([{ name: '__Host-imc_session', value: PEOPLE[who].token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    run('UPDATE drafts SET title = ? WHERE id = ?', 'Synthetic church picnic recap', own.id);
    await page.goto(BASE + url, { waitUntil: 'networkidle' });
    if (name === 'section-editor' && width === 1280) await page.click('a[data-editor-nav="settings"]');
    if (name === 'admin-editors-row') await page.locator('.cms-item', { hasText: 'shotyouth@synthetic.invalid' }).locator('summary').click();
    if (name === 'contributor-editor') {
      // Editing still works in the browser: the autosave must succeed without the Publish tab.
      await page.fill('#f-title', 'Synthetic church picnic recap, edited');
      check(`autosave works for a contributor at ${width}`, await until(() => draftRow(own.id).title.endsWith(', edited'), 30000));
    }
    await page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), fullPage: true });
    check(`no script errors on ${name} at ${width}`, errors.length === 0, errors.join(' | '));
    check(`no sideways scroll on ${name} at ${width}`, await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
    if (process.env.AXE_JS) {
      await page.addScriptTag({ path: process.env.AXE_JS });
      const found = await page.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`));
      console.log(`axe ${name} ${width}: ${found.length ? found.join(' | ') : 'no violations'}`);
    }
    await ctx.close();
  }
  await errorState();
}

try {
  unit();
  section('pure rules');
  migrate();
  await start();
  for (const who of ['admin', 'editor']) check(`the pre-migration ${who} session still opens the dashboard`, (await req(who, 'GET', '/admin')).status === 200);
  // The Contributor of the matrix.
  const now = Date.now();
  PEOPLE.writer = { id: Number(run("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES ('writer@synthetic.invalid', 'Synthetic Writer', 'editor', 'contributor', 'active', ?, ?, ?)", now, now, now).lastInsertRowid) };
  PEOPLE.writer.token = addSession(PEOPLE.writer.id);
  await actionMatrix();
  const covered = await routeMatrix();
  section('routes');
  guard(covered);
  await contributor();
  section('contributor');
  await accounts();
  section('accounts and demotion');
  await sectionEditors(covered);
  section('section editors');
  await workMatrix();
  leaks();
  sectionLeaks();
  if (SHOTS) await shots();
} catch (err) {
  fails++;
  console.log('FAIL  test crashed', err);
} finally {
  if (browser) await browser.close();
  server?.kill();
  mail?.close();
  db?.close();
  if (fails && process.env.VERBOSE) console.log(logs.join('').slice(-4000));
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
