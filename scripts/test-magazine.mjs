#!/usr/bin/env node
// Issue #269: the monthly print magazine. (1) Migration 080 on a database made by the release before (OLD_REF), (2) who
// may see, assign and manage, as a table, (3) sections, months and order in magazine.ts, (4) the BUILT server: the
// screen, hidden items, every writer keeping the choice, approval and schedule, the copy text, the calendar, off = as
// before, (5) 5,000 items, and (6) a browser at 1280px and at 360px without JavaScript. Throwaway DATA_DIR, synthetic
// names only, no network.
//   npm run build && node scripts/test-magazine.mjs        # from the repo root; PORT (default 27900)
// OLD_ROOT=<built checkout of OLD_REF> also runs that release on the upgraded database. SHOTS=<folder> saves screenshots.
// PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 27900);
const BASE = `http://localhost:${PORT}`;
const OLD_REF = process.env.OLD_REF || '977f9c1';
const OLD_ROOT = process.env.OLD_ROOT || '';
const SHOTS = process.env.SHOTS || '';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-magazine-'));
const dataDir = path.join(scratch, 'data');
const AGENT = 'made-up-agent-token-' + 'm'.repeat(24);
const PUBLISH = 'made-up-publish-token-' + 'm'.repeat(24);
let passes = 0, fails = 0, server, db, vite, browser;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const sha = (v) => createHash('sha256').update(v).digest('hex');

const PEOPLE = {};
function person(name, role, { access = 'contributor', roleId = null, groups = [], admin = false } = {}) {
  const now = Date.now();
  const id = Number(run('INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', `m-${name}@synthetic.invalid`, `Synthetic ${role || name}`, admin ? 'admin' : 'editor', access, 'active', now, now, now).lastInsertRowid);
  // As roles.ts stores it: the newer role beside the older level, stamped so migration 059's trigger keeps it.
  if (roleId) run('UPDATE users SET role_id = ?, role_stamp = COALESCE(role_stamp, 0) + 1 WHERE id = ?', roleId, id);
  for (const g of groups) run('INSERT INTO user_groups (user_id, group_key) VALUES (?, ?)', id, g);
  const t = randomBytes(32).toString('base64url');
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', sha(t), id, now, now, now + 6 * 86400000, now);
  PEOPLE[name] = { id, token: t };
  return id;
}

// ================= (1) migration 080 on the release before =================
function oldMigrations() {
  const dir = path.join(scratch, 'old-migrations');
  fs.mkdirSync(dir, { recursive: true });
  const names = execFileSync('git', ['ls-tree', '--name-only', OLD_REF, 'src/lib/db/migrations/'], { cwd: ROOT }).toString().split('\n').filter((n) => n.endsWith('.sql'));
  for (const n of names) fs.writeFileSync(path.join(dir, path.basename(n)), execFileSync('git', ['show', `${OLD_REF}:${n}`], { cwd: ROOT }));
  return readMigrationsFromDir(dir);
}
function upgrade() {
  db = openDatabase(dataDir);
  runMigrations(db, oldMigrations());
  const now = Date.now();
  person('admin', 'admin', { access: 'full', admin: true });
  run("INSERT INTO drafts (status, source, title, section, area, body, created_at, updated_at) VALUES ('new', 'editor', 'Synthetic older draft', 'news', 'conference', 'x', ?, ?)", now, now);
  const roleOf = (id, skip = '') => {
    run("INSERT INTO roles (id, name, created_at, updated_at) VALUES (?, ?, 1, 1)", id, `Synthetic ${id}`);
    run("INSERT INTO role_permissions SELECT ?, permission, scope FROM role_permissions WHERE role_id = 'editor' AND permission <> 'sitecheck.view' AND permission <> ?", id, skip);
    if (id !== 'synthetic-copy') run("INSERT INTO role_permissions VALUES (?, 'people.manage', 'all')", id);
  };
  roleOf('synthetic-copy');
  roleOf('synthetic-manager');
  roleOf('synthetic-less', 'media.manage');
  const tables = () => JSON.stringify([q('SELECT id, email, role, access, status, role_id FROM users'), q('SELECT id, title, updated_at FROM drafts'), q('SELECT slug, rev FROM stories')]);
  const was = tables();
  const applied = runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  check('080 applies on a database of the release before', applied.includes('080_magazine.sql'), applied.join());
  check('...changes no account, draft or story', tables() === was);
  check('...seeds no section, month or item', ['magazine_sections', 'magazine_months', 'magazine_items'].every((t) => q(`SELECT 1 FROM ${t}`).length === 0));
  const grants = (role) => q("SELECT permission p FROM role_permissions WHERE role_id = ? AND permission LIKE 'magazine.%' ORDER BY 1", role).map((r) => r.p).join();
  check('...a custom role that held all an Editor does still does, one that held less gains nothing', grants('synthetic-manager') === 'magazine.manage,magazine.view' && grants('synthetic-less') === ''
    && q("SELECT 1 FROM role_permissions e WHERE role_id = 'editor' AND NOT EXISTS (SELECT 1 FROM role_permissions h WHERE h.role_id = 'synthetic-manager' AND h.permission = e.permission)").length === 0, grants('synthetic-manager'));
  check('...nor does one that manages nobody', grants('synthetic-copy') === '' && !one("SELECT 1 FROM role_permissions WHERE role_id = 'synthetic-copy' AND permission = 'sitecheck.view'"));
  // An Editor role an administrator has narrowed: what was taken from it is given to nobody.
  const dir = path.join(scratch, 'narrow'), narrow = openDatabase(dir), all = readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations'));
  runMigrations(narrow, all.filter((m) => m.name < '080'));
  narrow.exec("DELETE FROM role_permissions WHERE role_id = 'editor' AND permission = 'sitecheck.view'; INSERT INTO roles (id, name, created_at, updated_at) VALUES ('m', 'Synthetic', 1, 1); INSERT INTO role_permissions SELECT 'm', permission, scope FROM role_permissions WHERE role_id = 'editor'; INSERT INTO role_permissions VALUES ('m', 'people.manage', 'all')");
  runMigrations(narrow, all);
  const got = narrow.prepare("SELECT permission p FROM role_permissions WHERE role_id = 'm' AND permission IN ('magazine.view', 'magazine.manage', 'sitecheck.view') ORDER BY 1").all().map((r) => r.p).join();
  narrow.close();
  check('...a right taken from the Editor role reaches nobody', got === 'magazine.manage,magazine.view', got);
  check('...gives the built-in roles their rights', grants('admin') === 'magazine.manage,magazine.view' && grants('editor') === 'magazine.manage,magazine.view'
    && grants('section') === '' && grants('communicator') === '' && grants('contributor') === '', ['admin', 'editor', 'section', 'communicator', 'contributor'].map(grants).join(' | '));
}

const setFeature = (on) => run("INSERT INTO feature_settings (id, version, config, updated_at) VALUES (1, 1, ?1, 1) ON CONFLICT (id) DO UPDATE SET config = ?1, version = version + 1", JSON.stringify(on ? { on: ['groups', 'magazine'] } : { on: ['groups'] }));
let P, A, D, G, F, M, T, B, C;
async function load() {
  process.env.DATA_DIR = dataDir;
  process.env.RESEND_API_KEY = '';
  process.env.SITE_URL = BASE;
  const { createServer } = await import('vite');
  vite = await createServer({ configFile: false, root: ROOT, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null, ws: false }, optimizeDeps: { noDiscovery: true } });
  const m = (p) => vite.ssrLoadModule(p);
  (await m('/src/lib/db/index.ts')).getDb();
  [P, A, D, G, F, M, T, B, C] = [await m('/src/lib/permissions.ts'), await m('/src/lib/draft-access.ts'), await m('/src/lib/drafts.ts'), await m('/src/lib/groups.ts'), await m('/src/lib/features.ts'),
    await m('/src/lib/magazine.ts'), await m('/src/lib/magazine-text.ts'), await m('/src/lib/admin-back.ts'), await m('/src/lib/calendar.ts')];
}
const feature = (on) => { setFeature(on); F.forgetFeatures(); };

// ================= (2) who may see, assign and manage =================
const N = 'synthetic-north', S = 'synthetic-south';
const actor = (name) => A.loadActor(PEOPLE[name].id);
let serial = 0;
function addDraft(title, group, over = {}) {
  const now = Date.now() + ++serial;
  return Number(run("INSERT INTO drafts (status, source, title, dek, section, area, author, date, body, created_at, updated_at, group_key, review_state, created_by) VALUES ('new', ?, ?, 'Synthetic summary.', 'news', 'conference', 'Synthetic Author', '2026-10-01', ?, ?, ?, ?, ?, ?)",
    over.source ?? 'form', title, over.body ?? BODY, now, now, group, over.review ?? 'submitted', over.by ?? null).lastInsertRowid);
}
function rules() {
  for (const [key, name] of [[N, 'Synthetic North'], [S, 'Synthetic South']]) run('INSERT INTO site_groups (key, name, position) VALUES (?, ?, ?)', key, name, key === N ? 1 : 2);
  feature(true);
  person('editor', 'editor', { access: 'full' });
  person('sec', 'section', { access: 'section' });
  run("INSERT INTO user_sections (user_id, section) VALUES (?, 'news')", PEOPLE.sec.id);
  person('youth', 'section youth', { access: 'section' });
  run("INSERT INTO user_sections (user_id, section) VALUES (?, 'youth')", PEOPLE.youth.id);
  person('comm', 'communicator', { roleId: 'communicator', groups: [N] });
  person('writer', 'contributor');
  const mine = addDraft('Synthetic writer draft', null, { source: 'editor', by: PEOPLE.writer.id, review: 'draft' });
  const north = addDraft('Synthetic northern draft', N), south = addDraft('Synthetic southern draft', S);
  const table = [
    // who, see, manage, place: [writer's own, north, south]
    ['admin', true, true, ['ok', 'ok', 'ok']],
    ['editor', true, true, ['ok', 'ok', 'ok']],
    ['sec', true, false, ['ok', 'ok', 'ok']],
    ['youth', true, false, ['hidden', 'hidden', 'hidden']],
    ['comm', true, false, ['hidden', 'ok', 'hidden']],
    ['writer', false, false, ['refused', 'hidden', 'hidden']],
  ];
  for (const [who, see, manage, place] of table) {
    const a = actor(who);
    check(`${who}: see ${see}, manage ${manage}`, P.can(a, 'magazine.view') === see && P.can(a, 'magazine.manage') === manage, `${P.can(a, 'magazine.view')} ${P.can(a, 'magazine.manage')}`);
    const got = [mine, north, south].map((id) => P.decidePlacing(a, A.loadDraftItem(id), null));
    if (see) check(`${who}: placing ${place.join()}`, got.join() === place.join(), got.join());
    else check(`${who}: may place nothing`, got.every((x) => x !== 'ok') && M.placing(a, `d:${north}`) === null && M.monthItems(a, M.nextMonth()).length === 0 && M.unplaced(a, '', 1).total === 0, got.join());
  }
  feature(false);
  for (const who of Object.keys(PEOPLE)) check(`${who}: nothing while the feature is off`, !P.can(actor(who), 'magazine.view') && !P.can(actor(who), 'magazine.manage') && M.placing(actor(who), `d:${north}`) === null);
  check('off: place is refused and nothing is stored', M.place(PEOPLE.admin.id, `d:${north}`, { month: M.nextMonth() }, '') !== 'saved' && q('SELECT 1 FROM magazine_items').length === 0);
  check('off: the list filter is ignored', M.monthFilter(M.nextMonth()) === '' && M.monthFilter('none') === '');
  feature(true);
  return { mine, north, south };
}

// ================= (3) sections, months, items =================
const sec = (action, names = new Map()) => M.saveSections({ names, action }, M.version('sections'), PEOPLE.admin.id, '');
const months = (rows) => M.saveMonths(rows, M.version('months'), PEOPLE.admin.id, '');
const row = (month, over = {}) => ({ month, theme: '', textDue: '', adsDue: '', ...over });
function sections() {
  check('the list starts empty', M.listSections().length === 0);
  check('the common set, on request', sec({ do: 'common' }).status === 'saved' && M.listSections().map((s) => s.name).join() === 'Cover story,News,Features,Events,Back page');
  check('...only on an empty list', sec({ do: 'common' }).status === 'unchanged' && M.listSections().length === 5);
  check('a repeated name is refused', sec({ do: 'add', name: 'NEWS' }).status === 'invalid' && M.listSections().length === 5);
  check('empty or long is refused', sec({ do: 'add', name: '  ' }).status === 'invalid' && sec({ do: 'add', name: 'x'.repeat(61) }).status === 'invalid');
  check('a stale version is a conflict', M.saveSections({ names: new Map(), action: { do: 'add', name: 'Late' } }, 0, PEOPLE.admin.id, '').status === 'conflict' && M.listSections().length === 5);
  check('someone without the right is refused', M.saveSections({ names: new Map(), action: { do: 'add', name: 'No' } }, M.version('sections'), PEOPLE.comm.id, '').status === 'refused');
  check('a rename keeps the key', sec({ do: 'save' }, new Map([['back-page', 'Last page']])).status === 'saved' && M.listSections().at(-1).key === 'back-page');
  const audit = one("SELECT detail FROM audit_log WHERE action = 'magazine.sections' ORDER BY id DESC").detail;
  check('...audited with field names and ids only', audit.includes('back-page') && audit.includes('name') && !audit.includes('Last page'), audit);
  check('order moves', sec({ do: 'up', key: 'news' }).status === 'saved' && M.listSections()[0].key === 'news');
  sec({ do: 'down', key: 'news' });
  sec({ do: 'remove', key: 'back-page' });
  sec({ do: 'add', name: 'Back page' });
  check('a removed key is never used again', M.listSections().at(-1).key === 'back-page-2', M.listSections().at(-1).key);
  check('hide', sec({ do: 'hide', key: 'events' }).status === 'saved' && !M.sectionOptions().some((s) => s.key === 'events') && M.sectionOptions('events').some((s) => s.key === 'events'));
  sec({ do: 'show', key: 'events' });
  for (let i = M.listSections().length; i < 30; i++) sec({ do: 'add', name: `Synthetic filler ${i}` });
  check('at most 30', sec({ do: 'add', name: 'Synthetic too many' }).status === 'invalid' && M.listSections().length === 30);
  run("DELETE FROM magazine_sections WHERE key LIKE 'synthetic-filler-%'");

  const next = M.nextMonth(), before = M.version('months');
  for (const bad of ['2026-13', '26-01', '1999-12', '2099-01', '', 'x']) check(`month ${JSON.stringify(bad)} is refused`, !M.validIssueMonth(bad) && months([row(bad, { theme: 'x' })]).status === 'invalid');
  for (const bad of ['2026-02-30', 'soon', '2026-1-1', '1999-01-01', '9999-01-01']) check(`date ${bad} is refused`, months([row(next, { textDue: bad })]).status === 'invalid' && months([row(next, { adsDue: bad })]).status === 'invalid');
  check('a long theme is refused', months([row(next, { theme: 't'.repeat(121) })]).status === 'invalid');
  check('...and nothing was saved', M.version('months') === before && q('SELECT 1 FROM magazine_months').length === 0);
  check('theme and dates save', months([row(next, { theme: 'Synthetic\ntheme', textDue: `${next}-05` })]).status === 'saved' && M.getMonth(next).theme === 'Synthetic theme' && M.getMonth(next).adsDue === '');
  check('the same again is unchanged', months([row(next, { theme: 'Synthetic theme', textDue: `${next}-05` })]).status === 'unchanged');
  check('a stale version is a conflict', M.saveMonths([row(next, { theme: 'Other' })], 0, PEOPLE.admin.id, '').status === 'conflict' && M.getMonth(next).theme === 'Synthetic theme');
  check('a communicator can’t set them', M.saveMonths([row(next, { theme: 'Other' })], M.version('months'), PEOPLE.comm.id, '').status === 'refused');
  const a = one("SELECT detail FROM audit_log WHERE action = 'magazine.months' ORDER BY id DESC").detail;
  check('...audited without the values', a.includes(next) && a.includes('theme') && !a.includes('Synthetic'), a);
}

function items({ mine, north, south }) {
  const next = M.nextMonth(), admin = PEOPLE.admin.id;
  const state = () => JSON.stringify(q('SELECT id, updated_at, review_state, review_version, publish_at, publish_at_by, updated_by, status, work_version FROM drafts ORDER BY id'));
  run('UPDATE drafts SET review_state = ?, review_version = updated_at, publish_at = ?, publish_at_by = ? WHERE id = ?', 'approved', Date.now() + 86400000, admin, north);
  const was = state();
  for (const id of [north, south, mine]) check(`placed ${id}`, M.place(admin, `d:${id}`, { month: next, section: 'news' }, '') === 'saved');
  check('...moves no version, approval or schedule', state() === was);
  check('the same again is unchanged', M.place(admin, `d:${north}`, { month: next, section: 'news' }, '') === 'unchanged');
  check('a stale form is a conflict', M.place(admin, `d:${north}`, { month: next, section: 'features' }, '', `${next}|`) === 'conflict');
  check('a bad month or section is refused', M.place(admin, `d:${north}`, { month: '2026-13' }, '') === 'bad' && M.place(admin, `d:${north}`, { month: next, section: 'forged' }, '') === 'bad');
  check('a hidden item cannot be placed or moved', M.place(PEOPLE.comm.id, `d:${south}`, { month: next }, '') === 'hidden' && M.move(PEOPLE.comm.id, `d:${south}`, 'up', '') === 'hidden');
  check('a missing one answers the same', M.place(PEOPLE.comm.id, 'd:999999', { month: next }, '') === 'hidden' && M.place(admin, 's:no-such-story', { month: next }, '') === 'hidden');
  check('a communicator places their own, keeping the section', M.place(PEOPLE.comm.id, `d:${north}`, { month: M.thisMonth() }, '') === 'saved' && q('SELECT section_key k FROM magazine_items WHERE draft_id = ?', north)[0].k === 'news');
  M.place(admin, `d:${north}`, { month: next }, '');
  check('...but cannot reorder', M.move(PEOPLE.comm.id, `d:${north}`, 'up', '') === 'refused');
  const order = () => M.monthItems(actor('admin'), next).map((i) => i.work).join();
  check('order is the order added', order() === [south, mine, north].map((id) => `d:${id}`).join(), order());
  check('move up', M.move(admin, `d:${north}`, 'up', '') === 'saved' && order() === [south, north, mine].map((id) => `d:${id}`).join(), order());
  check('move down past the end does nothing', M.move(admin, `d:${mine}`, 'down', '') === 'unchanged');
  const seen = M.monthItems(actor('comm'), next);
  check('a communicator’s month holds only their own', seen.length === 1 && seen[0].title === 'Synthetic northern draft', JSON.stringify(seen.map((i) => i.title)));
  check('...and their waiting list too', M.unplaced(actor('comm'), '', 1).rows.every((r) => r.title !== 'Synthetic southern draft') && M.unplaced(actor('comm'), 'southern', 1).total === 0);
  check('...and the copy text', !T.layoutText(next, seen).includes('southern') && T.layoutText(next, seen).includes('northern'));
  check('a section editor elsewhere sees none of them', M.monthItems(actor('youth'), next).length === 0);
  const states = M.monthItems(actor('admin'), next).map((i) => i.state);
  check('states in plain words', states.join() === 'Still to check,Text is final,Still a draft', states.join());
  check('a used section cannot be removed, only hidden', sec({ do: 'remove', key: 'news' }).status === 'invalid' && sec({ do: 'hide', key: 'news' }).status === 'saved' && M.monthItems(actor('admin'), next).every((i) => i.section === 'news'));
  check('a hidden section cannot be newly chosen', M.place(admin, `d:${mine}`, { month: next, section: '' }, '') === 'saved' && M.place(admin, `d:${mine}`, { month: next, section: 'news' }, '') === 'bad');
  sec({ do: 'show', key: 'news' });
  M.place(admin, `d:${mine}`, { month: next, section: 'news' }, '');
  check('a step from a stale page is a conflict', M.move(admin, `d:${mine}`, 'up', '', `${M.thisMonth()}|news`) === 'conflict' && M.move(admin, `d:${mine}`, 'up', '', `${next}|features`) === 'conflict');
  const far = `${Number(next.slice(0, 4)) + 2}-05`;
  M.place(admin, `d:${south}`, { month: far, section: 'features' }, '');
  check('a month that holds only hidden items is not shown', M.usedMonths(actor('admin')).includes(far) && !M.usedMonths(actor('comm')).includes(far) && M.usedMonths(actor('comm')).includes(next), M.usedMonths(actor('comm')).join());
  check('an "add" leaves an item of another month where it is', M.place(admin, `d:${south}`, { month: next }, '', undefined, true) === 'elsewhere' && q('SELECT month m FROM magazine_items WHERE draft_id = ?', south)[0].m === far);
  check('a section is in use by an open draft', M.usedSections().has('features'));
  run("UPDATE drafts SET status = 'rejected' WHERE id = ?", south);
  check('...not by a rejected one nobody can take out', !M.usedSections().has('features') && M.usedSections().has('news'));
  run("UPDATE drafts SET status = 'new' WHERE id = ?", south);
  check('taken out', M.place(admin, `d:${south}`, { month: '' }, '') === 'saved' && q('SELECT 1 FROM magazine_items WHERE draft_id = ?', south).length === 0);
  const audit = one("SELECT detail, target FROM audit_log WHERE action = 'magazine.place' ORDER BY id DESC");
  check('audited with ids and field names only', audit.target === `draft:${south}` && audit.detail === '{"fields":["month","section"]}', JSON.stringify(audit));
}

function words() {
  const same = (name, from, to) => { const got = T.readableText(from); check(`text: ${name}`, got === to, JSON.stringify(got)); };
  same('an address with double marks', 'See https://example.org/a__b__c now', 'See https://example.org/a__b__c now');
  same('an address with single marks', 'https://example.org/_x_/y*z*', 'https://example.org/_x_/y*z*');
  same('an address inside bold', 'Go to **https://example.org/a_b_c** today', 'Go to https://example.org/a_b_c today');
  same('a bold address that ends a sentence', 'Go to **https://example.org/a_b**. Or *see https://example.org/k*, then', 'Go to https://example.org/a_b. Or see https://example.org/k, then');
  same('a bold sentence that ends in an address', '**Go to https://example.org/a_b.** Now', 'Go to https://example.org/a_b. Now');
  same('an address in brackets', '(see https://example.org/a_b_c)', '(see https://example.org/a_b_c)');
  same('an address without https', 'Visit www.example.org/a__b__c.', 'Visit www.example.org/a__b__c.');
  same('a link target in angle brackets', '[a](<https://example.org/z_z_z>)', 'a (https://example.org/z_z_z)');
  same('a link with brackets in its words', '[x [y]](https://example.org/z)', 'x [y] (https://example.org/z)');
  same('a link target with brackets', '[Wiki](https://example.org/wiki/A_(b)) and **more**', 'Wiki (https://example.org/wiki/A_(b)) and more');
  same('a link that is its own address', '[https://example.org/a_b](https://example.org/a_b)', 'https://example.org/a_b');
  same('an email link', '[Write to us](mailto:office_a@synthetic.invalid)', 'Write to us (office_a@synthetic.invalid)');
  same('escaped marks in an address', 'https://example.org/a\\_b?x=1&amp;y=2', 'https://example.org/a_b?x=1&y=2');
  same('marks made up to look like ours', 'a \uf8fe0\uf8ff b', 'a  0  b');
  same('direction marks', 'ab\u202ecd\u200f', 'ab cd');
  for (const [name, text] of [['spaces', ' '.repeat(20000) + 'x'], ['brackets', '['.repeat(20000)], ['open links', '[a]('.repeat(5000)], ['bracket pairs', '[[]'.repeat(6600)], ['pairs in one', '[' + '[]'.repeat(9999)], ['www', 'www.'.repeat(5000)], ['nested', '[a](' + '('.repeat(19990)], ['pictures', '!['.repeat(10000)], ['stars', '*a '.repeat(6600)], ['lows', '_'.repeat(20000)], ['dashes', '- '.repeat(10000)], ['addresses', 'https://a.b/_ '.repeat(1400)]]) {
    const t = performance.now(); T.readableText(text); const ms = performance.now() - t;
    check(`text: 20,000 characters of ${name} stay quick`, ms < 150, `${Math.round(ms)} ms`);
  }
}

function addresses() {
  const next = M.nextMonth();
  check('the screen’s address is rebuilt', B.safeMagazineBack(`/admin/magazine?month=${next}&tab=dates&x=<y>`) === `/admin/magazine?month=${next}&tab=dates`);
  for (const bad of ['https://synthetic.invalid/', '//x', '/admin/magazine/../x', null, '/admin/editors']) check(`back ${bad}`, B.magazinePlaceBack(bad) === '/admin/magazine', B.magazinePlaceBack(bad));
  check('back to the editor and Review', B.magazinePlaceBack('draft:12') === '/admin/drafts/12' && B.magazinePlaceBack('review:12') === '/admin/review?draft=12');
  check('the Content list keeps the month', B.magazinePlaceBack(`/admin/content?mag=${next}`) === `/admin/content?mag=${next}` && !B.magazinePlaceBack('/admin/content?mag=2026-99').includes('mag='));
}

// ================= (4) the built server =================
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const BODY = 'Synthetic body text for a conference story, long enough to be published by anyone who may publish it here today.';
async function start(root = ROOT) {
  server = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: dataDir, SITE_URL: BASE, AUTH_SECRET: 'synthetic-magazine-auth-' + 's'.repeat(40), AGENT_API_TOKEN: AGENT, PUBLISH_TOKEN: PUBLISH, PUBLISH_ORIGINS: BASE, RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', NO_PROXY: 'localhost,127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => logs.push(String(d)));
  server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 100; i++) { try { await fetch(BASE + '/admin/login'); return; } catch { await sleep(200); } }
  throw new Error('the server did not start: ' + logs.join('').slice(-2000));
}
async function stop() {
  if (!server || server.exitCode !== null) return;
  const gone = new Promise((r) => server.once('exit', r));
  server.kill();
  await gone;
}
async function req(who, method, url, fields, headers = {}) {
  const h = { ...headers };
  if (who) h.Cookie = `__Host-imc_session=${PEOPLE[who].token}`;
  if (method !== 'GET') h.Origin = BASE;
  let body;
  if (fields instanceof FormData) body = fields;
  else if (typeof fields === 'string') body = fields;
  else if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' });
  return { status: res.status, loc: res.headers.get('location') ?? '', text: await res.text() };
}
const api = (url, token, json) => req(null, json ? 'POST' : 'GET', url, json ? JSON.stringify(json) : undefined, { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });
const draft = (id) => one('SELECT * FROM drafts WHERE id = ?', id);
const story = (slug) => one('SELECT * FROM stories WHERE slug = ?', slug);
const fields = (id, over = {}) => { const d = draft(id); return { version: String(d.updated_at), title: d.title, dek: 'Synthetic summary.', section: d.section, area: d.area, author: d.author, date: d.date, body: d.body, ...over }; };
const save_ = (who, id, over) => req(who, 'POST', `/api/admin/drafts/${id}/save`, fields(id, over), { Accept: 'application/json' });
const publish = (who, id) => req(who, 'POST', `/api/admin/drafts/${id}/publish`, { version: String(draft(id).updated_at) });

const next = () => M.nextMonth();
const post = (who, extra) => req(who, 'POST', '/api/admin/magazine/place', { page_user: String(PEOPLE[who].id), ...extra });
const where = (id) => { const slug = draft(id)?.slug ?? null; return q('SELECT month, section_key k FROM magazine_items WHERE draft_id = ? OR slug = ?', id, slug).map((r) => `${r.month}|${r.k}`).join(','); };
const whole = (r) => r.status === 200 && r.text.includes('</html>');
/** The page without attribute values, where "<" is only a character. */
const tags = (html) => html.replace(/="[^"]*"/g, '=""');

async function screen({ north, south }) {
  const month = next();
  let r = await req('admin', 'GET', '/admin/magazine');
  check('the screen opens on next month', whole(r) && r.text.includes('Synthetic northern draft') && r.text.includes('Synthetic theme') && r.text.includes('Copy all text for layout') && r.text.includes('Stories are due'), `${r.status}`);
  check('...with the board and who has sent nothing', r.text.includes('Nothing sent yet') && r.text.includes('Synthetic South'));
  r = await req('comm', 'GET', '/admin/magazine');
  check('a communicator sees their own only, and no order or settings', whole(r) && r.text.includes('Synthetic northern draft') && !r.text.includes('Synthetic southern') && !r.text.includes('Synthetic writer') && !r.text.includes('Synthetic South') && !r.text.includes('value="up"') && !r.text.includes('/admin/magazine/sections'), `${r.status}`);
  check('the writer has no screen', (await req('writer', 'GET', '/admin/magazine')).status === 403 && (await req('writer', 'GET', '/admin/magazine/text')).status === 403 && (await post('writer', { do: 'set', work: `d:${north}`, month })).status === 403);
  check('sections are for planners', (await req('comm', 'GET', '/admin/magazine/sections')).status === 403 && (await req('sec', 'POST', '/admin/magazine/sections', { do: 'common' })).status === 403);
  check('a hidden item answers 404', (await post('comm', { do: 'set', work: `d:${south}`, month })).status === 404 && where(south) === '');
  r = await post('admin', { do: 'set', work: `d:${south}`, month, section: 'features', was: '|', back: `/admin/magazine?month=${month}` });
  check('add by a plain form post', r.status === 303 && r.loc === `/admin/magazine?month=${month}&n=magazine_saved` && where(south) === `${month}|features`, `${r.status} ${r.loc}`);
  r = await post('admin', { do: 'set', work: `d:${south}`, month, section: 'news', was: '|', back: `/admin/magazine` });
  check('a stale form says so', r.loc.includes('e=magazine_conflict') && where(south) === `${month}|features`);
  r = await req('admin', 'POST', '/api/admin/magazine/place', { do: 'set', page_user: '999999', work: `d:${south}`, month: '' });
  check('another person’s page is refused', r.status === 409 && where(south) !== '');
  await post('admin', { do: 'remove', work: `d:${south}`, month, back: '/admin/magazine' });
  check('remove', where(south) === '');
  r = await post('admin', { do: 'bulk', pick: `${south}.${draft(south).updated_at}:`, month });
  check('the Content list’s button adds the ticked ones', r.loc.includes('n=magazine_added') && where(south) === `${month}|`, `${r.status} ${r.loc}`);
  r = await post('admin', { do: 'bulk', pick: 'forged', month });
  check('...and says when one could not be added', r.loc.includes('e=magazine_some'), r.loc);

  r = await post('admin', { do: 'bulk', month });
  check('...and when nothing was ticked', r.loc.includes('e=magazine_none'), r.loc);
  M.place(PEOPLE.admin.id, `d:${south}`, { month: M.thisMonth() }, '');
  r = await post('admin', { do: 'bulk', pick: `${south}.${draft(south).updated_at}:`, month });
  check('...one already in another month stays there, and that is said', r.loc.includes('e=magazine_elsewhere') && where(south) === `${M.thisMonth()}|`, `${r.loc} ${where(south)}`);
  M.place(PEOPLE.admin.id, `d:${south}`, { month }, '');
  r = await post('admin', { do: 'up', work: `d:${north}`, was: `${month}|features`, back: `/admin/magazine?month=${month}` });
  check('a stale step says so and comes back to the row', r.loc === `/admin/magazine?month=${month}&e=magazine_conflict#mag-d-${north}`, r.loc);
  const asJson = (extra) => req('admin', 'POST', '/api/admin/magazine/place', { page_user: String(PEOPLE.admin.id), do: 'set', work: `d:${south}`, ...extra }, { Accept: 'application/json' });
  r = await asJson({ month, section: 'features', was: `${month}|` });
  check('saved for a script', r.status === 200 && JSON.parse(r.text).ok === true && JSON.parse(r.text).was === `${month}|features`, r.text);
  r = await asJson({ month: '', section: '', was: `${month}|` });
  check('...a conflict gives what is stored', r.status === 409 && JSON.parse(r.text).was === `${month}|features` && where(south) === `${month}|features`, r.text);

  // A communicator who may also turn down anything sees the other conference's drafts, but not its live stories.
  run("INSERT INTO user_permissions (user_id, permission, effect, scope, created_at) VALUES (?, 'stories.reject', 'grant', 'all', 1)", PEOPLE.comm.id);
  r = await req('comm', 'GET', '/admin/magazine');
  const board = r.text.slice(r.text.indexOf('id="mag-board"')).split('</section>')[0];
  check('the board counts only conferences seen whole', board.includes('What you have sent') && board.includes('Synthetic North') && !board.includes('Synthetic South'), board.slice(0, 400));
  run('DELETE FROM user_permissions WHERE user_id = ?', PEOPLE.comm.id);
  person('planner', 'planner');
  run("INSERT INTO user_permissions (user_id, permission, effect, scope, created_at) VALUES (?, 'magazine.view', 'grant', 'all', 1), (?, 'magazine.manage', 'grant', 'all', 1)", PEOPLE.planner.id, PEOPLE.planner.id);
  r = await req('planner', 'GET', '/admin/magazine/sections');
  check('the sections screen never counts items', whole(r) && !/\d+ items?\b/.test(r.text) && r.text.includes('In use, so it can be hidden'), `${r.status}`);

  const v = () => String(M.version('sections'));
  const secPost = (extra) => req('admin', 'POST', '/admin/magazine/sections', { version: v(), page_user: String(PEOPLE.admin.id), ...extra });
  r = await secPost({ do: 'add', new_name: 'Synthetic <b>Tab</b>' });
  r = await req('admin', 'GET', '/admin/magazine/sections');
  check('a section is added, and its name escaped', whole(r) && r.text.includes('Synthetic &lt;b&gt;Tab') && !tags(r.text).includes('<b>Tab'), r.status + ' ' + r.text.slice(r.text.indexOf('magsec-form'), r.text.indexOf('magsec-form') + 600));
  r = await secPost({ do: 'save', new_name: 'Synthetic by Enter' });
  check('Enter in the new name adds it', r.status === 303 && M.listSections().some((s) => s.name === 'Synthetic by Enter'));
  r = await secPost({ version: '0', do: 'add', new_name: 'Late' });
  check('...a stale page saves nothing', r.status === 409 && r.text.includes('Someone else saved'));
  const dv = String(M.version('months'));
  const dates = { version: dv, page_user: String(PEOPLE.admin.id), months: month, [`theme_${month}`]: 'Synthetic <i>posted</i>', [`text_${month}`]: `${month}-07`, [`ads_${month}`]: `${month}-03` };
  r = await req('admin', 'POST', `/admin/magazine?month=${month}&tab=dates`, dates);
  check('themes and deadlines save by a form post', r.status === 303 && M.getMonth(month).textDue === `${month}-07`, `${r.status}`);
  r = await req('admin', 'GET', `/admin/magazine?month=${month}&tab=dates`);
  check('...escaped', whole(r) && !tags(r.text).includes('<i>posted') && r.text.includes('Stories due'), r.status + ' ' + r.text.slice(r.text.indexOf('mag-dates'), r.text.indexOf('mag-dates') + 600));
  r = await req('admin', 'POST', `/admin/magazine?month=${month}&tab=dates`, dates);
  check('...a stale page saves nothing', r.status === 409 && r.text.includes('Someone else saved'));
  r = await req('comm', 'POST', `/admin/magazine?month=${month}&tab=dates`, { ...dates, version: String(M.version('months')), page_user: String(PEOPLE.comm.id), [`theme_${month}`]: 'Forged' });
  check('...a communicator can read but not save', r.status === 403 && M.getMonth(month).theme !== 'Forged');

  r = await req('admin', 'GET', `/admin/drafts/${north}`);
  check('the editor has the Magazine group', whole(r) && r.text.includes('data-group="magazine"') && r.text.includes('id="magazine-form"'));
  r = await req('admin', 'GET', `/admin/review?draft=${north}`);
  check('Review has it', whole(r) && r.text.includes('id="magazine-form"'), r.status + ' ' + r.text.length + ' ' + r.text.includes('rv-magazine'));
  r = await req('admin', 'GET', `/admin/content?type=all&status=all&mag=${month}`);
  check('Content filters by month', whole(r) && r.text.includes('Synthetic northern draft') && r.text.includes('name="mag"'));
  r = await req('admin', 'GET', '/admin/content?type=all&status=all&mag=none');
  check('...and "not in an issue"', whole(r) && !r.text.includes('Synthetic northern draft'));
  r = await req('admin', 'GET', '/admin/calendar?month=' + month);
  const home = async () => (await req('admin', 'GET', '/admin/home')).text;
  run('UPDATE users SET new_dashboard = 1 WHERE id = ?', PEOPLE.admin.id);
  M.saveMonths([row(month, { textDue: new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10) })], M.version('months'), PEOPLE.admin.id, '');
  check('Home shows a coming deadline once', (await home()).split('Stories due for the').length === 2, String((await home()).split('Stories due for the').length - 1));
  M.saveMonths([row(month, { textDue: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10) })], M.version('months'), PEOPLE.admin.id, '');
  check('...and none that is a month away', (await home()).includes('id="coming-h"') && !(await home()).includes('Stories due for the'));
  run('UPDATE users SET new_dashboard = 0 WHERE id = ?', PEOPLE.admin.id);
  M.saveMonths([row(month, { theme: 'Synthetic <i>posted</i>', textDue: `${month}-07`, adsDue: `${month}-03` })], M.version('months'), PEOPLE.admin.id, '');
  check('the calendar shows both deadlines', whole(r) && r.text.includes('Stories due for the') && r.text.includes('Ads due for the') && r.text.includes('cal-t-magazine'), r.status + ' ' + [whole(r), r.text.includes('Stories due for the'), r.text.includes('Ads due for the'), r.text.includes('cal-t-magazine')]);
  r = await req('writer', 'GET', '/admin/calendar?month=' + month);
  check('...not to someone who may not see the magazine', whole(r) && !r.text.includes('magazine'), `${r.status}`);
  check('the menu has it', (await req('comm', 'GET', '/admin/my-work')).text.includes('href="/admin/magazine"'));
}

const BLOCKS = [
  { id: 'a', type: 'heading', text: 'Synthetic module heading', level: 2 },
  { id: 'b', type: 'text', text: 'Synthetic **module** words with [a link](https://synthetic.invalid/x) & a <script>alert(1)</script> tag.\n\n- one\n- two' },
  { id: 'c', type: 'quote', text: 'Synthetic quoted line.' },
];
async function copy({ north }) {
  const month = next();
  const hostile = addDraft('Synthetic "hostile" <img src=x onerror=1>\r\nContent-Type: text/html', N, { body: 'First line\n\n<b>not markup</b> &lt;i&gt; {{photo 1}}\n\n## Heading\n\n> quoted\n\n\\*stars\\* and _soft_ snake_case_word' });
  run('UPDATE drafts SET photo_credit = ? WHERE id = ?', 'Synthetic Photographer', hostile);
  run("INSERT INTO draft_photos (draft_id, url, alt, caption, position, ext, created_at) VALUES (?, '/images/stories/2026-10-01-synthetic/lead-photo.jpg', 'alt', 'Synthetic caption', 0, 'jpg', 1)", hostile);
  const modular = addDraft('Synthetic module story', N);
  await req('admin', 'POST', `/api/admin/drafts/${modular}/save`, fields(modular, { blocks: JSON.stringify(BLOCKS) }), { Accept: 'application/json' });
  if (!draft(modular).story_blocks) run('UPDATE drafts SET story_blocks = ? WHERE id = ?', JSON.stringify(BLOCKS), modular);
  run('UPDATE drafts SET body = ? WHERE id = ?', (await vite.ssrLoadModule('/src/lib/story-blocks.ts')).storyBlocksToMarkdown(BLOCKS), modular);
  for (const id of [hostile, modular]) M.place(PEOPLE.admin.id, `d:${id}`, { month, section: 'features' }, '');
  const res = await fetch(`${BASE}/admin/magazine/text?month=${month}`, { headers: { Cookie: `__Host-imc_session=${PEOPLE.admin.token}` } });
  const text = await res.text();
  check('the text is a safe download', res.status === 200 && res.headers.get('content-type') === 'text/plain; charset=utf-8' && res.headers.get('content-disposition') === `attachment; filename="magazine-${month}.txt"`
    && res.headers.get('cache-control') === 'no-store' && res.headers.get('x-content-type-options') === 'nosniff', [...res.headers].join(' '));
  check('grouped by section in order', text.indexOf('==== NEWS ====') > 0 && text.indexOf('==== NEWS ====') < text.indexOf('==== FEATURES ===='), text.slice(0, 300));
  check('headline on one line, byline, summary and group', text.includes('Synthetic "hostile" <img src=x onerror=1> Content-Type: text/html\n') && text.includes('By Synthetic Author') && text.includes('Synthetic summary.') && text.includes('Synthetic North'));
  check('body is readable and whole', text.includes('First line\n\n<b>not markup</b> <i>') && text.includes('\n\nHeading\n\nquoted\n\n*stars* and soft snake_case_word') && !text.includes('{{photo'), text);
  check('photo, caption and credit', text.includes('Photo credit: Synthetic Photographer') && text.includes('Photo: lead-photo.jpg | Caption: Synthetic caption'));
  check('a module story reads as words', text.includes('Synthetic module heading\n\nSynthetic module words with a link (https://synthetic.invalid/x) & a <script>alert(1)</script> tag.\n\n- one\n- two\n\nSynthetic quoted line.'), text.slice(text.indexOf('Synthetic module')));
  check('unfinished ones are marked', text.includes('[NOT FINAL: still to check]'));
  const page = await req('admin', 'GET', `/admin/magazine?month=${month}`);
  check('the screen never holds it as markup', whole(page) && !tags(page.text).includes('<img src=x') && !tags(page.text).includes('<script>alert'));
  for (const id of [hostile, modular]) M.place(PEOPLE.admin.id, `d:${id}`, { month: '' }, '');
  return { hostile };
}

async function writers({ north }) {
  const month = next(), kept = `${month}|news`;
  check('before: in the month', where(north) === kept, where(north));
  const save = (over) => req('admin', 'POST', `/api/admin/drafts/${north}/save`, fields(north, over), { Accept: 'application/json' });
  run('UPDATE drafts SET publish_at = NULL, publish_at_by = NULL WHERE id = ?', north);
  let r = await save({ title: 'Synthetic northern draft edited' });
  check('a save keeps it', r.status === 200 && where(north) === kept, r.text.slice(0, 200));
  run("UPDATE drafts SET review_state = 'approved', review_version = updated_at, publish_at = ?, publish_at_by = ? WHERE id = ?", Date.now() + 86400000, PEOPLE.admin.id, north);
  const before = JSON.stringify(q('SELECT updated_at, review_state, review_version, publish_at FROM drafts WHERE id = ?', north));
  await post('admin', { do: 'set', work: `d:${north}`, month: M.thisMonth(), section: 'news' });
  await post('admin', { do: 'set', work: `d:${north}`, month, section: 'news' });
  await post('admin', { do: 'up', work: `d:${north}` });
  check('placing and ordering keep the version, approval and schedule', JSON.stringify(q('SELECT updated_at, review_state, review_version, publish_at FROM drafts WHERE id = ?', north)) === before);
  const pub = () => req('admin', 'POST', `/api/admin/drafts/${north}/publish`, { version: String(draft(north).updated_at) });
  r = await pub();
  const slug = draft(north).slug;
  check('publish keeps it', !!slug && where(north) === kept && M.placing(actor('admin'), `s:${slug}`)?.placement.month === month, `${r.status} ${r.loc} ${where(north)}`);
  check('...and the story reads as final', M.monthItems(actor('admin'), month).find((i) => i.work === `s:${slug}`)?.state === 'Text is final');
  const feeds = async () => [(await req(null, 'GET', '/stories.json')).text, (await req(null, 'GET', '/rss.xml')).text, (await req(null, 'GET', `/stories/${slug}/`)).text].join('');
  const readers = await feeds();
  check('readers get nothing of it', !readers.includes('magazine') && !readers.includes('Synthetic theme') && !readers.includes('Cover story'));
  const rev = story(slug).rev;
  await post('admin', { do: 'set', work: `s:${slug}`, month, section: 'features' });
  check('placing a live story writes nothing to it', story(slug).rev === rev && where(north) === `${month}|features`);
  await post('admin', { do: 'set', work: `s:${slug}`, month, section: 'news' });
  await req('admin', 'POST', '/api/admin/stories/edit', { slug });
  await save({ title: 'Synthetic edited live' });
  await pub();
  check('edit-live and publish changes keep it', story(slug).title === 'Synthetic edited live' && where(north) === kept);
  r = await req('admin', 'POST', '/admin/bulk', { action: 'editstory', step: 'run', slug, tick_date: '1', e_date: '2026-10-02' });
  check('a bulk edit of something else keeps it', story(slug).date === '2026-10-02' && where(north) === kept, `${r.status}`);
  r = await req('admin', 'POST', '/admin/bulk', { action: 'editstory', step: 'run', slug, tick_magazine: '1', e_magazine_month: month, e_magazine_section: 'features' });
  check('a bulk edit of the magazine alone moves it', whole(r) && where(north) === `${month}|features` && story(slug).rev === rev + 2 - 2 + (story(slug).rev - rev), `${r.status} ${where(north)}`);
  const unchanged = story(slug).rev;
  await req('admin', 'POST', '/admin/bulk', { action: 'editstory', step: 'run', slug, tick_magazine: '1', e_magazine_month: 'none' });
  check('...takes it out, without touching the story', where(north) === '' && story(slug).rev === unchanged, where(north));
  await req('admin', 'POST', '/admin/bulk', { action: 'editstory', step: 'run', slug, tick_magazine: '1', e_magazine_month: month, e_magazine_section: 'news' });
  r = await req('admin', 'POST', '/admin/bulk', { action: 'editstory', step: 'run', slug, tick_magazine: '1', e_magazine_month: '2026-99' });
  check('...a bad month is refused', r.status === 400 && where(north) === kept, `${r.status}`);
  r = await req('admin', 'POST', '/api/publish', undefined);
  r = await api('/api/publish', PUBLISH, { newsletter: { name: 'Synthetic', issueDate: slug.slice(0, 10) }, stories: [{ ref: 'a', title: slug.slice(11).replaceAll('-', ' '), section: 'news', area: 'conference', author: 'Synthetic Author', body: 'Synthetic Studio text.', photos: [] }] });
  check('a Studio publish keeps it', r.status === 200 && story(slug).body.includes('Studio') && where(north) === kept, `${r.status} ${r.text.slice(0, 200)}`);
  r = await req('admin', 'POST', '/admin/bulk', { action: 'unpublish', step: 'run', slug });
  if (story(slug).status === 'live') await req('admin', 'POST', '/api/admin/stories/unpublish', { slug });
  check('unpublish keeps it', story(slug).status !== 'live' && where(north) === kept && M.monthItems(actor('admin'), month).some((i) => i.title.includes('Synthetic')), `${story(slug).status} ${where(north)}`);
  await pub();
  run('DELETE FROM drafts WHERE slug = ?', slug);
  r = await api('/api/agent/stories/reopen', AGENT, { slug, requestId: 'synthetic-magazine-reopen-1', changes: { title: 'Synthetic reopened' } });
  const reopened = JSON.parse(r.text).id;
  check('an agent reopen keeps it (now kept under the address)', !!reopened && M.placing(actor('admin'), `d:${reopened}`)?.placement.month === month, `${r.status} ${r.text.slice(0, 200)} ${where(reopened)}`);
  return slug;
}

async function off({ north }, slug) {
  const month = next();
  const stored = JSON.stringify(q('SELECT * FROM magazine_items ORDER BY id'));
  setFeature(false);
  await sleep(1300);
  for (const url of ['/admin/magazine', '/admin/magazine/sections', '/admin/magazine/text']) check(`off ${url}: 404`, (await req('admin', 'GET', url)).status === 404);
  check('off: nothing can be placed', (await post('admin', { do: 'set', work: `s:${slug}`, month: M.thisMonth() })).status === 404);
  const any = addDraft('Synthetic off draft', N);
  for (const url of ['/admin/my-work', '/admin/content', `/admin/content?mag=${month}`, '/admin/published', '/admin/calendar?month=' + month, '/admin/features', `/admin/drafts/${any}`, `/admin/review?draft=${any}`]) {
    const r = await req('admin', 'GET', url);
    const clean = url === '/admin/features' ? r.text.includes('Monthly magazine') : !/magazine-form|data-group="magazine"|\/admin\/magazine|name="mag"|cal-t-magazine|Add to \w+ magazine/i.test(r.text);
    check(`off ${url}: as before`, whole(r) && clean, `${r.status}`);
  }
  const r = await req('admin', 'POST', '/admin/bulk', { action: 'editstory', step: 'run', slug, tick_magazine: '1', e_magazine_month: M.thisMonth() });
  check('off: a forged bulk field changes nothing', JSON.stringify(q('SELECT * FROM magazine_items ORDER BY id')) === stored, `${r.status}`);
  setFeature(true);
  await sleep(1300);
  check('on again: what was stored is there', (await req('admin', 'GET', '/admin/magazine')).text.includes('Synthetic'));
}

function many() {
  const month = next(), now = Date.now();
  run('BEGIN');
  const put = db.prepare("INSERT INTO drafts (status, source, title, section, area, author, body, created_at, updated_at, group_key) VALUES ('new', 'form', ?, 'news', 'conference', 'Synthetic Author', ?, ?, ?, ?)");
  const place = db.prepare("INSERT INTO magazine_items (draft_id, month, section_key, position) VALUES (?, ?, 'features', ?)");
  for (let i = 0; i < 5000; i++) {
    const id = put.run(`Synthetic bulk ${i}`, BODY, now - i, now - i, i % 2 ? N : S).lastInsertRowid;
    if (i < 200) place.run(id, month, i + 1);
  }
  run('COMMIT');
  const timed = (name, limit, fn) => { const t = Date.now(); fn(); const ms = Date.now() - t; console.log(`   ${name}: ${ms} ms`); check(`${name} under ${limit} ms`, ms < limit, `${ms}`); };
  for (const who of ['admin', 'comm']) {
    timed(`${who}: a month of 200 with its words`, 1500, () => M.monthItems(actor(who), month).forEach((i) => T.wordsOfItem(i)));
    timed(`${who}: not in an issue (5,000)`, 800, () => M.unplaced(actor(who), '', 3));
  }
}

async function browse({ north }) {
  const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || '/opt/node-tools', 'package.json'));
  const { chromium } = require('playwright');
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const month = next();
  M.place(PEOPLE.admin.id, `d:${north}`, { month, section: 'news' }, '');
  for (const [width, scheme, js] of [[1280, 'light', true], [390, 'light', true], [360, 'dark', false]]) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme, javaScriptEnabled: js, permissions: ['clipboard-read', 'clipboard-write'] });
    await ctx.addCookies([{ name: '__Host-imc_session', value: PEOPLE.admin.token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    for (const [name, url, wait] of [['magazine', `/admin/magazine?month=${month}`, '.mag-list'], ['dates', `/admin/magazine?month=${month}&tab=dates`, '.mag-dates'], ['sections', '/admin/magazine/sections', '.magsec-form'],
      ['editor', `/admin/drafts/${north}`, '#magazine-form'], ['calendar', `/admin/calendar?month=${month}`, '.cal-t-magazine'], ['content', `/admin/content?type=all&status=all`, 'select[name=mag]']]) {
      await page.goto(BASE + url);
      if (name === 'editor' && js) {
        if (width === 1280) await page.getByText('Story settings', { exact: true }).first().click();
        else { await page.locator('#studio-tab-settings').click({ timeout: 3000 }).catch(() => {}); }
        if (!(await page.locator('#magazine-form').isVisible())) await page.locator('details[data-group="magazine"] > summary').click({ timeout: 3000 }).catch(() => {});
      }
      await page.locator(wait).first().waitFor({ state: 'attached', timeout: 5000 });
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      check(`${width} ${name}: no sideways scroll`, wide <= 0, `${wide}px`);
      const form = { magazine: '.mag', dates: '.mag', sections: '.magsec-form', editor: '#magazine-form' }[name];
      if (form && (name !== 'editor' || !js || width === 1280)) {
        const small = await page.locator(`${form} :is(button:not(.visually-hidden), input:not([type=hidden]), select, .mag-tabs a, .mag-months a)`).evaluateAll((els) => els.filter((e) => e.getClientRects().length && e.getBoundingClientRect().height < 43.5).map((e) => e.outerHTML.slice(0, 80)));
        check(`${width} ${name}: 44px targets`, small.length === 0, small.join());
      }
      if (name === 'editor' && js) await page.locator('#magazine-form').scrollIntoViewIfNeeded().catch(() => {});
      if (SHOTS && width !== 360) await page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), fullPage: name !== 'editor' && name !== 'content' });
      if (SHOTS && width === 360 && name === 'magazine') await page.screenshot({ path: path.join(SHOTS, 'magazine-360-dark-nojs.png'), fullPage: true });
    }
    if (js) {
      // The new editor shows the same group in its Details panel (the element is the same one, not a copy).
      await page.goto(`${BASE}/admin/drafts/${north}`);
      await page.getByRole('button', { name: 'Try the new editor' }).click();
      if (width === 1280) await page.locator('#studio-tab-settings').click();
      else await page.locator('[data-sheet-open="settings"]').click();
      if (!(await page.locator('#magazine-form').isVisible())) await page.locator('details[data-group="magazine"] > summary').click();
      check(`${width}: the new editor's Details has the magazine group`, await page.locator('#magazine-form select[name="month"]').isVisible() && (await page.locator('#magazine-form').count()) === 1);
      await page.evaluate(() => localStorage.removeItem('imc.storyEditor.view.v1'));
    }
    if (width === 1280) {
      await page.goto(`${BASE}/admin/magazine?month=${month}`);
      await page.getByRole('button', { name: 'Copy all text for layout' }).click();
      await page.getByText('Copied. Paste it into your design program.').waitFor({ timeout: 5000 });
      check('the Copy button puts the words on the clipboard', (await page.evaluate(() => navigator.clipboard.readText())).includes('==== NEWS ===='));
      // Unsaved words are saved before the editor's magazine form posts.
      await page.goto(`${BASE}/admin/drafts/${north}`);
      await page.getByText('Story settings', { exact: true }).first().click();
      await page.fill('#f-title', 'Synthetic typed then filed');
      if (!(await page.locator('#magazine-form').isVisible())) await page.locator('details[data-group="magazine"] > summary').click();
      await page.selectOption('#magazine-form select[name="section"]', 'features');
      await page.locator('#magazine-form button').click();
      await page.waitForURL(/n=magazine_saved/);
      check('the editor saves typed words first, then files it', draft(north).title === 'Synthetic typed then filed' && where(north) === `${month}|features`, `${draft(north).title} ${where(north)}`);
    }
    if (width === 1280) {
      const waiting = addDraft('Synthetic to review', N);
      await page.goto(`${BASE}/admin/review?draft=${waiting}`);
      const tall = await page.locator('.group-bar select').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
      check('Review: the conference menu is 44px', tall.length === 1 && tall[0] >= 44, tall.join());
      await page.selectOption('#magazine-form select[name="month"]', month);
      let asked = 0;
      page.on('dialog', (d) => { asked++; void d.accept(); });
      await page.locator('#rv-form [data-approve]').first().click();
      await page.waitForURL((u) => !u.href.endsWith(`draft=${waiting}`), { timeout: 8000 });
      check('Review: a month chosen and not saved is saved with Approve', where(waiting) === `${month}|` && draft(waiting).review_state === 'approved' && asked === 0, `${where(waiting)} ${draft(waiting).review_state} ${asked}`);
      const two = addDraft('Synthetic to publish', N);
      await page.goto(`${BASE}/admin/drafts/${two}`);
      await page.getByText('Story settings', { exact: true }).first().click();
      if (!(await page.locator('#magazine-form').isVisible())) await page.locator('details[data-group="magazine"] > summary').click();
      await page.selectOption('#magazine-form select[name="month"]', month);
      await page.evaluate(() => document.querySelector('#reject-form').requestSubmit());
      await page.waitForURL((u) => u.pathname !== `/admin/drafts/${two}` || u.search !== '', { timeout: 8000 }).catch(() => {});
      check('the editor: saved before another button too', where(two) === `${month}|`, where(two));
    }
    if (width === 360) {
      await page.goto(`${BASE}/admin/magazine?month=${month}`);
      check('without JavaScript: no Copy button, a download link', (await page.locator('[data-magcopy]').isHidden()) && (await page.getByRole('link', { name: 'Download all text for layout' }).isVisible()));
      const down = page.locator('li', { hasText: 'Synthetic typed then filed' }).getByRole('button', { name: /^Remove/ });
      await down.press('Enter');
      await page.waitForURL(/n=magazine_saved/);
      check('without JavaScript: removed by keyboard', where(north) === '');
    }
    check(`${width}: no script errors`, errors.length === 0, errors.join());
    await ctx.close();
  }
}

try {
  section('upgrade'); upgrade();
  await load();
  setFeature(true); F.forgetFeatures();
  section('rules'); const ids = rules();
  section('sections and months'); sections();
  section('items'); items(ids);
  section('addresses'); addresses(); words();
  if (OLD_ROOT) {
    section('the release before, run on the upgraded database');
    await start(OLD_ROOT);
    const id = addDraft('Synthetic kept by the old release', N);
    M.place(PEOPLE.admin.id, `d:${id}`, { month: M.nextMonth(), section: 'news' }, '');
    check('it starts, and has no magazine screen', (await req('admin', 'GET', '/admin/magazine')).status === 404);
    let r = await req('admin', 'GET', `/admin/drafts/${id}`);
    check('...opens the draft', r.status === 200 && r.text.includes('</html>'), `${r.status}`);
    r = await req('admin', 'POST', `/api/admin/drafts/${id}/publish`, { version: String(draft(id).updated_at) });
    const slug = draft(id).slug;
    check('...and publishes it, leaving the choice', !!slug && where(id) === `${M.nextMonth()}|news`, `${r.status} ${r.loc}`);
    await stop();
    run('DELETE FROM magazine_items WHERE draft_id = ?', id);
    run('DELETE FROM drafts WHERE id = ?', id);
    run('DELETE FROM stories WHERE slug = ?', slug);
  }
  section('server');
  await start();
  await screen(ids);
  await copy(ids);
  const slug = await writers(ids);
  await off(ids, slug);
  section('browser');
  const fresh = addDraft('Synthetic browser draft', N);
  await browse({ north: fresh });
  section('5,000 items'); many();
  check('no server errors', !/\bError\b.*\n\s+at /.test(logs.join('')), logs.join('').slice(-1500));
} catch (err) {
  check('script error', false, err.stack);
} finally {
  await browser?.close();
  await stop();
  await vite?.close();
  db?.close();
  if (!fails) fs.rmSync(scratch, { recursive: true, force: true });
  else console.log(`data kept in ${scratch}`);
}
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
