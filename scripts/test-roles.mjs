#!/usr/bin/env node
// Roles as data (issue #244). (1) The four built-in roles decide exactly as the fixed levels did: every action and item,
// and every dashboard address, against scripts/fixtures/role-decisions.json, recorded from the code before this change.
// (2) Migration 059 on a database made by the previous release, and the same answers for actors read from it. (3) The
// catalogue and the new pure rules. (4) The store's fixed rules. (5) "Needs a new owner" in SQL agrees with
// canBeAssigned() for custom roles and extras. (6) Rollback: for many people, the previous release's own permissions.ts,
// reading only what it can see, never allows anything this release does not. (7) The BUILT server. Throwaway DATA_DIR,
// synthetic data only, no network.
//   npm run build
//   node scripts/test-roles.mjs            # from the repo root; PORT (default 7001), BASE_REF (the previous release)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import * as P from '../src/lib/permissions.ts';
import * as C from '../src/lib/permission-catalogue.ts';
import { NEEDS_OWNER_SQL } from '../src/lib/work-sql.ts';
import { ACTORS, ITEMS, SECTION_LIST, itemFor, decide } from './fixtures/role-matrix.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 7001);
const BASE = `http://localhost:${PORT}`;
const BASE_REF = process.env.BASE_REF || 'a5f1eaf';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-roles-'));
const dataDir = path.join(scratch, 'data');
let passes = 0, fails = 0, server, db, vite;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);

// ================= (1) built-in roles decide as before =================
const record = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/fixtures/role-decisions.json'), 'utf8'));
/** Flattened `a.b.c -> JSON`, so a difference can be named. */
const flat = (o, pre = '', out = {}) => { for (const [k, v] of Object.entries(o)) v && typeof v === 'object' && !Array.isArray(v) ? flat(v, `${pre}${k}.`, out) : (out[pre + k] = JSON.stringify(v)); return out; };
function compare(name, actor, was, label = name) {
  const now = flat(JSON.parse(JSON.stringify(decide(P, actor, record.paths, (a, p, m) => P.mayReachPath(a, p, m)))));
  // The record names the actor by the id it used; the only answer that carries it is the draft scope.
  const then = flat(was.draftScope?.own === undefined ? was : { ...was, draftScope: { ...was.draftScope, own: actor.id } });
  const differ = [...new Set([...Object.keys(then), ...Object.keys(now)])].filter((k) => then[k] !== now[k]);
  check(`${label}: every action, item and address answers as before`, differ.length === 0, differ.slice(0, 8).join(', '));
}
function recorded() {
  for (const [name, actor] of Object.entries(ACTORS)) compare(name, actor, record.actors[name]);
  check('the record is not trivial', ITEMS.length > 3000 && record.paths.length > 60 && Object.keys(record.actors).length === 11);
  // The dashboard files that exist now are all in the record's address list, or are new with this issue.
  const files = [];
  const walk = (dir) => { for (const e of fs.readdirSync(path.join(ROOT, 'src/pages', dir), { withFileTypes: true })) e.isDirectory() ? walk(`${dir}/${e.name}`) : files.push(`${dir}/${e.name}`); };
  walk('admin'); walk('api/admin');
  check('every dashboard file has a listed permission', files.every((f) => { const p = '/' + f.replace(/\.(astro|ts)$/, '').replace(/\/index$/, '').replace(/\[[a-z]+\]/g, '1'); return f.includes('[...') || record.paths.some((r) => r.replace(/a{64}|abc|google|2$/g, '1') === p) || record.paths.includes(p) || P.mayReachPath({ id: 1, role: 'admin' }, p); }));
}

// ================= (2) migration 059 on a database of the previous release =================
function previousMigrations() {
  const dir = path.join(scratch, 'base-migrations');
  fs.mkdirSync(dir, { recursive: true });
  const names = execFileSync('git', ['ls-tree', '--name-only', BASE_REF, 'src/lib/db/migrations/'], { cwd: ROOT }).toString().split('\n').filter((n) => n.endsWith('.sql'));
  for (const n of names) fs.writeFileSync(path.join(dir, path.basename(n)), execFileSync('git', ['show', `${BASE_REF}:${n}`], { cwd: ROOT }));
  return readMigrationsFromDir(dir);
}
const LEVELS = [['admin', 'admin', 'full', []], ['editor', 'editor', 'full', []], ['section', 'editor', 'section', ['youth']], ['contributor', 'editor', 'contributor', []], ['odd', 'editor', 'odd', []]];
function migration() {
  const d = openDatabase(dataDir);
  const before = previousMigrations();
  check('the previous release has 060 but not 059, so 059 is applied after it', before.some((m) => m.name.startsWith('060')) && !before.some((m) => m.name.startsWith('059')), before.at(-1)?.name);
  runMigrations(d, before);
  for (const [name, role, access, sections] of LEVELS) {
    const id = Number(d.prepare("INSERT INTO users (email, name, role, access, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', 1, 1)").run(`${name}@synthetic.invalid`, `Synthetic ${name}`, role, access).lastInsertRowid);
    for (const s of sections) d.prepare('INSERT INTO user_sections (user_id, section) VALUES (?, ?)').run(id, s);
  }
  const cols = 'id, email, name, role, access, status, updated_at';
  const rows = JSON.stringify(d.prepare(`SELECT ${cols} FROM users ORDER BY id`).all());
  const applied = runMigrations(d, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  check('migration 059 applies on a database with accounts', applied.includes('059_roles.sql'), applied.join());
  check('...changes no existing account', JSON.stringify(d.prepare(`SELECT ${cols} FROM users ORDER BY id`).all()) === rows && d.prepare('SELECT COUNT(*) n FROM users WHERE role_id IS NOT NULL').get().n === 0);
  check('...and gives nobody anything extra', d.prepare('SELECT COUNT(*) n FROM user_permissions').get().n === 0);
  const seeded = d.prepare('SELECT id, name, builtin FROM roles ORDER BY id').all();
  check('the five built-in roles are seeded', seeded.map((r) => r.id).join() === 'admin,communicator,contributor,editor,section' && seeded.every((r) => r.builtin === 1 && r.name === C.BUILTIN_ROLES[r.id].name));
  for (const id of C.BUILTIN_ROLE_IDS) {
    const stored = d.prepare('SELECT permission p, scope s FROM role_permissions WHERE role_id = ?').all(id).map((r) => `${r.p} ${r.s}`).sort();
    check(`the seeded rows of ${id} are the ones the code holds`, stored.join() === C.BUILTIN_ROLES[id].grants.map(([p, s]) => `${p} ${s}`).sort().join(), stored.join());
  }
  d.close();
}

// ================= (3) the catalogue and the pure rules =================
function catalogue() {
  const keys = C.PERMISSIONS.map((p) => p.key);
  check('permission keys are unique', new Set(keys).size === keys.length);
  for (const g of ['Stories', 'Content', 'Newsletter and social', 'Audience', 'Site', 'People', 'Private and sensitive']) check(`group ${g} is defined`, C.PERMISSION_GROUPS.includes(g));
  // Each menu area of the issue has its own permission.
  const AREAS = { calendar: 'calendar.view', 'photo library': 'media.use', authors: 'author.manage', churches: 'church.manage', topics: 'topic.manage', pages: 'page.manage', 'newsletter issues': 'issue.manage', menu: 'navigation.manage', sections: 'sections.manage', 'home page': 'homepage.manage', 'header and footer': 'chrome.manage', appearance: 'appearance.manage', backups: 'backups.manage', people: 'people.manage', roles: 'roles.manage', activity: 'activity.view' };
  check('each menu area has its own permission', Object.values(AREAS).every((k) => C.permission(k)) && new Set(Object.values(AREAS)).size === 16);
  check('the administrator holds every permission', C.BUILTIN_ROLES.admin.grants.length === keys.length);
  check('only writing your own drafts is fixed; a Contributor also has the calendar, the photo library and Studio', C.FLOOR.join() === 'stories.write' && C.BUILTIN_ROLES.contributor.grants.map(([k]) => k).join() === 'stories.write,calendar.view,media.use,design.use');
  check('the older levels match what the previous release granted', C.olderAccessFor(C.BUILTIN_ROLES.admin.grants) === 'full' && C.olderAccessFor(C.BUILTIN_ROLES.editor.grants) === 'full' && C.olderAccessFor(C.BUILTIN_ROLES.section.grants) === 'section' && C.olderAccessFor(C.BUILTIN_ROLES.contributor.grants) === 'contributor' && C.olderAccessFor([]) === 'contributor');
  check('an older release reads a Communicator as a Contributor, nothing more', C.olderAccessFor(C.BUILTIN_ROLES.communicator.grants) === 'contributor');
  check('a role short of one editor permission is not stored as full', C.OLDER_IMAGE_GRANTS.full.every(([k]) => C.FLOOR.includes(k) || C.olderAccessFor(C.BUILTIN_ROLES.editor.grants.filter(([p]) => p !== k)) !== 'full'));
  check('unknown permissions and scopes are not valid', !C.permission('nope') && !C.permission('__proto__') && !C.permission('toString') && !C.validScope('stories.edit', 'planet') && !C.validScope('page.manage', 'sections') && C.validScope('page.manage', 'all'));

  const custom = (grants, more = {}) => ({ id: 9, role: 'editor', access: 'contributor', roleId: 'r_x', roleName: 'Synthetic role', rolePermissions: grants, sections: ['youth'], ...more });
  const draft = (over = {}) => ({ createdBy: 1, source: 'form', status: 'new', everLive: false, scheduled: false, section: 'youth', reviewState: 'submitted', ...over });
  const none = custom(null);
  check('a role that is not known grants nothing', P.ACTIONS.every((a) => !P.can(none, a, draft())) && P.draftScope(none) === 'none' && P.storyScope(none) === 'none' && !P.mayReachPath(none, '/admin/media'));
  const bogus = custom([['stories.destroy', 'all'], ['stories.publish', 'everywhere'], ['page.manage', 'own'], ['stories.publish', 'planet']]);
  check('unknown permissions and scopes grant nothing', !P.can(bogus, 'draft.publish', draft()) && !P.can(bogus, 'page.manage') && !P.can(bogus, 'stories.destroy'));
  const sneaky = custom([['stories.edit', 'all']], { roleId: 'admin' });
  check('a role that claims to be the administrator without being one grants nothing', P.ACTIONS.every((a) => !P.can(sneaky, a, draft())));
  check('a role with no rows still writes its own drafts, without the calendar or the library', P.can(custom([]), 'draft.create') && !P.can(custom([]), 'calendar.view') && !P.can(custom([]), 'media.use') && !P.mayReachPath(custom([]), '/admin/calendar') && !P.mayReachPath(custom([]), '/admin/media/pick') && !P.can(custom([]), 'story.list'));

  const sec = custom([['stories.edit', 'sections'], ['stories.publish', 'sections']]);
  check('a section scope reaches the person’s primary section only', P.can(sec, 'draft.publish', draft()) && P.can(sec, 'draft.edit', draft()) && !P.can(sec, 'draft.publish', draft({ section: 'news' })) && !P.can(sec, 'draft.view', draft({ section: 'news' })));
  check('...and is nothing without a section', !P.can({ ...sec, sections: [] }, 'draft.publish', draft()) && P.storyScope({ ...sec, sections: [] }) === 'none' && !P.mayReview({ ...sec, sections: [] }));
  const own = custom([['stories.edit', 'own'], ['stories.publish', 'own']]);
  check('an own scope reaches what the person started, and nobody else’s', P.can(own, 'draft.publish', draft({ createdBy: 9, source: 'editor' })) && !P.can(own, 'draft.publish', draft({ createdBy: 1, source: 'editor' })) && !P.can(own, 'draft.view', draft()) && !P.can(own, 'draft.publish', draft({ createdBy: 9, source: 'form' })));
  check('...live stories too, only when the creator is known', P.can(own, 'story.edit', { section: 'news', createdBy: 9 }) && !P.can(own, 'story.edit', { section: 'news', createdBy: 1 }) && !P.can(own, 'story.edit', { section: 'news' }));
  check('editing without publishing keeps the review state machine', P.can(custom([['stories.edit', 'all']]), 'draft.edit', draft({ reviewState: 'draft' })) && !P.can(custom([['stories.edit', 'all']]), 'draft.edit', draft()) && !P.can(custom([['stories.edit', 'all']]), 'story.edit', { section: 'news' }));
  check('featuring and contact details are granted on their own', P.can(custom([['stories.feature', 'all']]), 'draft.feature', draft()) && !P.can(custom([['stories.feature', 'all']]), 'draft.private', draft()) && P.can(custom([['contact.view', 'all']]), 'draft.private', draft()) && !P.can(custom([['contact.view', 'all']]), 'draft.feature', draft()));

  const now = Date.now();
  const extra = (rows) => ({ id: 9, role: 'editor', access: 'contributor', extras: rows });
  check('a given permission lasts until its end date', P.can(extra([['activity.view', 'grant', 'all', now + 60000]]), 'activity.view') && !P.can(extra([['activity.view', 'grant', 'all', now - 1]]), 'activity.view') && P.can(extra([['activity.view', 'grant', 'all', null]]), 'activity.view'));
  check('...and so does a removed one', !P.can({ id: 9, role: 'editor', access: 'full', extras: [['page.manage', 'remove', 'all', now + 60000]] }, 'page.manage') && P.can({ id: 9, role: 'editor', access: 'full', extras: [['page.manage', 'remove', 'all', now - 1]] }, 'page.manage'));
  check('the floor cannot be removed, unknown extras grant nothing, administrators keep everything', P.can(extra([['stories.write', 'remove', 'all', null]]), 'draft.create') && !P.can(extra([['media.use', 'remove', 'all', null]]), 'media.use') && !P.can(extra([['nope', 'grant', 'all', null]]), 'nope') && P.can({ id: 9, role: 'admin', extras: [['activity.view', 'remove', 'all', null]] }, 'activity.view'));
  check('a disabled person with every grant can do nothing', !P.can({ ...extra([['activity.view', 'grant', 'all', null]]), status: 'disabled' }, 'activity.view'));
}

// ================= (4) the store =================
const PEOPLE = {};
function person(name, role, access, sections = [], { session = false, status = 'active' } = {}) {
  const now = Date.now();
  const id = Number(run("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", `p-${name}@synthetic.invalid`, `Synthetic ${name}`, role, access, status, now, now, now).lastInsertRowid);
  for (const s of sections) run('INSERT INTO user_sections (user_id, section) VALUES (?, ?)', id, s);
  PEOPLE[name] = { id };
  if (session) {
    const t = randomBytes(32).toString('base64url');
    run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', createHash('sha256').update(t).digest('hex'), id, now, now, now + 86400000, now);
    PEOPLE[name].token = t;
  }
  return id;
}
const stored = (id) => one('SELECT role, access, role_id FROM users WHERE id = ?', id);
const lastAudit = () => one('SELECT action, target, detail FROM audit_log ORDER BY id DESC LIMIT 1');
let R, E, A, D, S;

async function load() {
  process.env.DATA_DIR = dataDir;
  process.env.RESEND_API_KEY = '';
  process.env.SITE_URL = BASE;
  const { createServer } = await import('vite');
  vite = await createServer({ configFile: false, root: ROOT, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null, ws: false }, optimizeDeps: { noDiscovery: true } });
  (await vite.ssrLoadModule('/src/lib/db/index.ts')).getDb();
  R = await vite.ssrLoadModule('/src/lib/roles.ts');
  E = await vite.ssrLoadModule('/src/lib/editors.ts');
  A = await vite.ssrLoadModule('/src/lib/draft-access.ts');
  D = await vite.ssrLoadModule('/src/lib/drafts.ts');
  S = await vite.ssrLoadModule('/src/lib/story-store.ts');
}

function storeActors() {
  const ids = Object.fromEntries(['admin', 'editor', 'section', 'contributor', 'odd'].map((n) => [n, one('SELECT id FROM users WHERE email = ?', `${n}@synthetic.invalid`).id]));
  const map = { admin: 'admin', editor: 'editor', section: 'sectionOne', contributor: 'contributor', odd: 'contributor' };
  for (const [name, as] of Object.entries(map)) {
    const actor = A.loadActor(ids[name]);
    // The record used fixed ids; decisions that depend on who made a draft follow the id of the person loaded.
    compare(as, actor, record.actors[as], `${name}, read from the migrated database`);
    check(`${name}: the role is loaded with its name`, actor.roleName === C.BUILTIN_ROLES[actor.roleId].name && Array.isArray(actor.rolePermissions));
  }
}

async function store() {
  const admin = person('boss', 'admin', 'full');
  const second = person('boss2', 'admin', 'full');
  const editor = person('ed', 'editor', 'full');
  const writer = person('wren', 'editor', 'contributor');
  const sec = person('sec', 'editor', 'section', ['youth']);
  const manager = person('mgr', 'editor', 'contributor');
  const NONE = 'x'.repeat(0);

  // --- creating, copying, renaming
  check('only people with roles.manage make roles', R.createRole(editor, { name: 'Nope' }, NONE).status === 403);
  const conf = R.createRole(admin, { name: 'Area communicator', copyOf: 'section', grants: [['stories.edit', 'all'], ['stories.publish', 'all'], ['page.manage', 'all'], ['navigation.manage', 'all']] }, NONE);
  check('an administrator makes a role', conf.ok, JSON.stringify(conf));
  check('...with writing added, and the calendar and library left off as asked', ['stories.write', 'calendar.view', 'media.use'].map((k) => R.getRole(conf.id).grants.some(([p]) => p === k)).join() === 'true,false,false');
  check('...audited with permission keys and ids only', lastAudit().action === 'role.create' && !lastAudit().detail.includes('communicator'), lastAudit().detail);
  const fresh = R.createRole(admin, { name: 'Fresh role' }, NONE);
  check('a new role starts as a Contributor', fresh.ok && R.getRole(fresh.id).grants.map(([k]) => k).sort().join() === 'calendar.view,design.use,media.use,stories.write');
  R.deleteRole(admin, fresh.id, R.getRole(fresh.id).version, NONE);
  const copy = R.createRole(admin, { name: 'Copy of editor', copyOf: 'editor' }, NONE);
  check('a copy has the same rows', copy.ok && R.getRole(copy.id).grants.length === R.getRole('editor').grants.length);
  check('the administrator role cannot be copied', R.createRole(admin, { name: 'Shadow', copyOf: 'admin' }, NONE).ok === false);
  check('names are unique, whatever the case', R.createRole(admin, { name: 'area COMMUNICATOR' }, NONE).ok === false && R.createRole(admin, { name: '  ' }, NONE).ok === false);
  check('unknown permissions and scopes are refused', ['nope', 'stories.edit'].every((k) => R.createRole(admin, { name: `bad ${k}`, grants: [[k, k === 'nope' ? 'all' : 'planet']] }, NONE).ok === false));
  check('the administrator role cannot be changed, renamed or removed', R.setRolePermissions(admin, 'admin', 1, [], NONE).status === 403 && R.renameRole(admin, 'admin', 1, 'x', NONE).status === 403 && R.deleteRole(admin, 'admin', 1, NONE).status === 403);
  check('built-in roles cannot be renamed or deleted', R.renameRole(admin, 'editor', 1, 'x', NONE).status === 403 && R.deleteRole(admin, 'section', 1, NONE).status === 403);
  check('a stale version is refused', R.renameRole(admin, conf.id, 99, 'Later', NONE).status === 409);
  check('a custom role is renamed', R.renameRole(admin, conf.id, 1, 'Communicator', NONE).ok && R.getRole(conf.id).name === 'Communicator' && R.getRole(conf.id).version === 2);

  // --- giving a role
  check('an administrator gives it', E.changeRole({ id: admin }, writer, conf.id, NONE).ok);
  check('the previous release reads a custom role that holds less than an editor as contributor', stored(writer).role === 'editor' && stored(writer).access === 'contributor' && stored(writer).role_id === conf.id, JSON.stringify(stored(writer)));
  check('...and this release reads the role', A.loadActor(writer).roleName === 'Communicator' && P.can(A.loadActor(writer), 'navigation.manage'));
  const big = R.createRole(admin, { name: 'Big editor', copyOf: 'editor', grants: [...C.BUILTIN_ROLES.editor.grants, ['activity.view', 'all']] }, NONE);
  E.changeRole({ id: admin }, writer, big.id, NONE);
  check('a role that holds everything an Editor does is stored as full', stored(writer).access === 'full' && stored(writer).role_id === big.id);
  E.changeRole({ id: admin }, writer, 'editor', NONE);
  check('a built-in role is stored without a role id, as before', stored(writer).access === 'full' && stored(writer).role_id === null);
  E.changeRole({ id: admin }, writer, 'contributor', NONE);
  check('...and back to contributor', stored(writer).access === 'contributor' && stored(writer).role_id === null);
  check('a section-scoped custom role needs sections', E.changeRole({ id: admin }, writer, 'section', NONE).status === 400);

  // --- an older image changing a level wins
  E.changeRole({ id: admin }, writer, conf.id, NONE);
  R.setExtra(admin, writer, 'activity.view', { effect: 'grant' }, NONE);
  run("UPDATE users SET access = 'full', updated_at = 2 WHERE id = ?", writer); // as the previous release does it
  check('a level changed by an older image drops the stored role and the given extras', stored(writer).role_id === null && one('SELECT COUNT(*) n FROM user_permissions WHERE user_id = ?', writer).n === 0 && !P.can(A.loadActor(writer), 'navigation.manage'));
  E.changeRole({ id: admin }, writer, 'contributor', NONE);

  // --- editing a role in use
  E.changeRole({ id: admin }, writer, big.id, NONE);
  check('changing a role rewrites what an older image reads for its people', R.setRolePermissions(admin, big.id, R.getRole(big.id).version, [['stories.edit', 'all']], NONE).ok && stored(writer).access === 'contributor' && stored(writer).role_id === big.id);
  check('...audited with the permission keys that changed', lastAudit().action === 'role.update' && JSON.parse(lastAudit().detail).changed.includes('page.manage'), lastAudit().detail);
  const edRows = R.getRole('editor').grants.filter(([k]) => k !== 'page.manage');
  check('a built-in role can be adjusted', R.setRolePermissions(admin, 'editor', R.getRole('editor').version, edRows, NONE).ok && !P.can(A.loadActor(editor), 'page.manage'));
  check('...and its people are then not stored as full for an older image', stored(editor).access !== 'full' && stored(editor).role_id === 'editor', JSON.stringify(stored(editor)));
  R.setRolePermissions(admin, 'editor', R.getRole('editor').version, C.BUILTIN_ROLES.editor.grants, NONE);
  check('...and back', stored(editor).access === 'full' && stored(editor).role_id === null);

  // --- deleting
  check('deleting a role makes its people Contributors', R.deleteRole(admin, big.id, R.getRole(big.id).version, NONE).ok && stored(writer).role_id === null && stored(writer).access === 'contributor' && !R.getRole(big.id));
  check('...audited with ids', lastAudit().action === 'role.delete' && JSON.parse(lastAudit().detail).movedToContributor.includes(writer));

  // --- nobody gives what they do not hold, or changes their own rights
  const people = R.createRole(admin, { name: 'People manager', grants: [['calendar.view', 'all'], ['media.use', 'all'], ['design.use', 'all'], ['people.manage', 'all'], ['roles.manage', 'all'], ['editors.view', 'all'], ['activity.view', 'all']] }, NONE);
  E.changeRole({ id: admin }, manager, people.id, NONE);
  const m = () => A.loadActor(manager);
  check('the manager manages people', P.can(m(), 'people.manage') && P.mayReachPath(m(), '/admin/editors', 'POST'));
  check('...cannot give Editor, which holds more', E.changeRole({ id: manager }, writer, 'editor', NONE).status === 403 && stored(writer).access === 'contributor');
  check('...cannot make an administrator', E.changeRole({ id: manager }, writer, 'admin', NONE).status === 403 && stored(writer).role === 'editor');
  check('...cannot touch an administrator', E.disableUser({ id: manager }, second, NONE).status === 403 && E.resetUserTwoFactor({ id: manager }, second, NONE).status === 403 && E.changeRole({ id: manager }, second, 'contributor', NONE).status === 403);
  check('...cannot touch someone who holds more', E.disableUser({ id: manager }, editor, NONE).status === 403 && E.revokeInvite({ id: manager }, editor, NONE).ok === false && E.unlinkOauth({ id: manager }, editor, 'google', NONE).status === 403);
  check('...cannot change their own role or extras', E.changeRole({ id: manager }, manager, 'contributor', NONE).status === 403 && R.setExtra(manager, manager, 'activity.view', { effect: 'remove' }, NONE).status === 403);
  const invite = await E.inviteEditor({ id: manager, name: 'm' }, { email: 'synthetic-invite@synthetic.invalid', name: 'Synthetic Invitee', role: 'editor' }, NONE);
  check('...cannot invite above themselves', !invite.ok);
  const fine = await E.inviteEditor({ id: manager, name: 'm' }, { email: 'synthetic-invite@synthetic.invalid', name: 'Synthetic Invitee', role: 'contributor' }, NONE);
  check('...but can invite a Contributor', fine.ok, JSON.stringify(fine.error));
  check('...cannot edit a role holding what they lack', R.setRolePermissions(manager, 'editor', R.getRole('editor').version, [], NONE).status === 403);
  check('...cannot add to a role what they lack', R.createRole(manager, { name: 'Sneaky', grants: [['backups.manage', 'all']] }, NONE).status === 403);
  check('...cannot edit or delete their own role', R.setRolePermissions(manager, people.id, R.getRole(people.id).version, [], NONE).status === 403 && R.deleteRole(manager, people.id, R.getRole(people.id).version, NONE).status === 403);
  check('...gives an extra only for what they hold', R.setExtra(manager, writer, 'activity.view', { effect: 'grant' }, NONE).ok && R.setExtra(manager, writer, 'backups.manage', { effect: 'grant' }, NONE).status === 403);
  R.setExtra(admin, writer, 'activity.view', null, NONE);

  // --- extras
  check('an extra needs a known permission, scope and a future end', R.setExtra(admin, writer, 'nope', { effect: 'grant' }, NONE).ok === false && R.setExtra(admin, writer, 'stories.edit', { effect: 'grant', scope: 'group' }, NONE).ok === false && R.setExtra(admin, writer, 'activity.view', { effect: 'grant', endsAt: 5 }, NONE).ok === false && R.setExtra(admin, writer, 'activity.view', { effect: 'maybe' }, NONE).ok === false);
  check('the floor cannot be removed', R.setExtra(admin, writer, 'stories.write', { effect: 'remove' }, NONE).ok === false);
  check('the calendar can be taken from one person', R.setExtra(admin, writer, 'calendar.view', { effect: 'remove' }, NONE).ok && !P.can(A.loadActor(writer), 'calendar.view') && R.setExtra(admin, writer, 'calendar.view', null, NONE).ok);
  check('administrators take no extras', R.setExtra(admin, second, 'activity.view', { effect: 'remove' }, NONE).status === 403);
  check('nothing to clear is refused', R.setExtra(admin, writer, 'activity.view', null, NONE).status === 404);
  E.changeRole({ id: admin }, writer, 'editor', NONE);
  R.setExtra(admin, writer, 'page.manage', { effect: 'remove', endsAt: Date.now() + 86400000 }, NONE);
  check('a removed permission lowers what an older image reads', stored(writer).access !== 'full' && !P.can(A.loadActor(writer), 'page.manage'), JSON.stringify(stored(writer)));
  R.setExtra(admin, writer, 'page.manage', null, NONE);
  check('...and clearing it restores it', stored(writer).access === 'full' && stored(writer).role_id === null);
  E.changeRole({ id: admin }, writer, 'contributor', NONE);
  R.setExtra(admin, writer, 'stories.publish', { effect: 'grant', scope: 'all' }, NONE);
  check('a given permission does not raise what an older image reads', stored(writer).access === 'contributor' && P.can(A.loadActor(writer), 'story.list'));
  R.setExtra(admin, writer, 'stories.publish', null, NONE);

  // --- the last administrator
  E.changeRole({ id: admin }, second, 'contributor', NONE);
  const others = q("SELECT id FROM users WHERE role = 'admin' AND status = 'active' AND id <> ?", admin);
  for (const o of others) E.changeRole({ id: admin }, o.id, 'contributor', NONE);
  check('the last active administrator can never lose it', E.changeRole({ id: admin }, admin, 'contributor', NONE).status === 409 && E.changeRole({ id: admin }, admin, people.id, NONE).status === 409 && E.disableUser({ id: admin }, admin, NONE).status === 409 && stored(admin).role === 'admin');
  return { admin, editor, writer, sec, manager };
}

// ================= (4b) nobody passes on more than they hold =================
async function delegation({ admin }) {
  const NONE = '', MANAGE = [['people.manage', 'all'], ['roles.manage', 'all'], ['editors.view', 'all'], ['calendar.view', 'all'], ['media.use', 'all'], ['design.use', 'all']];
  const role = (name, grants) => R.createRole(admin, { name, grants }, NONE).id;
  const give = (id, roleId, sections = []) => { const x = E.changeRole({ id: admin }, id, roleId, NONE, sections); if (!x.ok) throw new Error(x.error); };
  const actor = (id) => A.loadActor(id);
  const contact = (id, section) => P.can(actor(id), 'draft.private', { createdBy: 1, source: 'form', status: 'new', everLive: false, scheduled: false, section, reviewState: 'submitted' });
  const EDITING = ['stories.edit', 'stories.publish', 'stories.reject', 'stories.issue', 'contact.view'];

  const newsBoss = person('d-news-boss', 'editor', 'contributor');
  give(newsBoss, role('News people manager', [...MANAGE, ...[...EDITING, 'audience.view', 'audience.links'].map((k) => [k, 'sections'])]), ['news']);
  const newsEd = person('d-news-ed', 'editor', 'section', ['news']);
  check('sections: a manager cannot give a section they do not hold, the role unchanged', E.changeRole({ id: newsBoss }, newsEd, 'section', NONE, ['news', 'kids']).status === 403 && actor(newsEd).sections === 'news');
  const invite = (sections, role = 'section', name = 'Synthetic Invited') => E.inviteEditor({ id: newsBoss, name: 'm' }, { email: 'd-invited@synthetic.invalid', name, role, sections }, NONE);
  const invited = () => one("SELECT id, name FROM users WHERE email = 'd-invited@synthetic.invalid'");
  check('...nor invite someone with one: no account is left behind', !(await invite(['news', 'kids'])).ok && !invited());
  check('...but may invite within their own', (await invite(['news'])).ok && actor(invited().id).sections === 'news');
  R.setExtra(admin, invited().id, 'contact.view', { effect: 'grant', scope: 'sections' }, NONE);
  check('...and inviting again cannot widen what an extra reaches: name and sections stay', !(await invite(['news', 'kids'], 'section', 'Changed Name')).ok && invited().name === 'Synthetic Invited' && actor(invited().id).sections === 'news');
  const kidsEd = person('d-kids-ed', 'editor', 'contributor');
  const shared = role('Shared role', [['stories.edit', 'sections'], ['calendar.view', 'all'], ['media.use', 'all'], ['design.use', 'all']]);
  give(kidsEd, shared, ['kids']);
  check('roles: a permission cannot be added to a role held in other sections', R.setRolePermissions(newsBoss, shared, R.getRole(shared).version, [['stories.edit', 'sections'], ['contact.view', 'sections']], NONE).status === 403 && !contact(kidsEd, 'kids'));
  check('...nor that role be deleted', R.deleteRole(newsBoss, shared, R.getRole(shared).version, NONE).status === 403 && actor(kidsEd).roleId === shared);

  const target = person('d-target', 'editor', 'full');
  R.setExtra(admin, target, 'contact.view', { effect: 'remove' }, NONE);
  const mixed = person('d-mixed', 'editor', 'contributor');
  give(mixed, role('Everything but contacts elsewhere', [...MANAGE, ...C.BUILTIN_ROLES.editor.grants.filter(([k]) => !['contact.view', 'calendar.view', 'media.use', 'editors.view'].includes(k)), ['contact.view', 'sections']]), ['news']);
  check('(this manager may act on them while the removal has no end)', E.disableUser({ id: mixed }, target, NONE).ok && E.enableUser({ id: mixed }, target, NONE).ok);
  check('removals: one with no end cannot be replaced by one that ends', R.setExtra(mixed, target, 'contact.view', { effect: 'remove', endsAt: Date.now() + 1000 }, NONE).status === 403 && R.setExtra(mixed, target, 'contact.view', null, NONE).status === 403);
  R.setExtra(admin, target, 'contact.view', { effect: 'remove', endsAt: Date.now() + 86400000 }, NONE);
  check('...and someone whose right is only taken away for a while still holds it for this', E.disableUser({ id: mixed }, target, NONE).status === 403 && E.resetUserTwoFactor({ id: mixed }, target, NONE).status === 403);

  const lender = person('d-lender', 'editor', 'contributor');
  give(lender, role('Plain manager', MANAGE));
  R.setExtra(admin, lender, 'contact.view', { effect: 'grant', scope: 'all', endsAt: Date.now() + 86400000 }, NONE);
  const friend = person('d-friend', 'editor', 'contributor');
  check('temporary: what someone holds until a date they cannot pass on', contact(lender, 'news') && R.setExtra(lender, friend, 'contact.view', { effect: 'grant', scope: 'all' }, NONE).status === 403 && R.setExtra(lender, friend, 'contact.view', { effect: 'grant', scope: 'all', endsAt: Date.now() + 1000 }, NONE).status === 403 && R.createRole(lender, { name: 'Lent', grants: [['contact.view', 'all']] }, NONE).status === 403);

  const stories = person('d-stories', 'editor', 'contributor');
  give(stories, role('Stories everywhere, contacts in News', [...MANAGE, ...EDITING.filter((k) => k !== 'contact.view').map((k) => [k, 'all']), ['contact.view', 'sections']]), ['news']);
  const extraed = person('d-extraed', 'editor', 'section', ['news']);
  R.setExtra(admin, extraed, 'contact.view', { effect: 'grant', scope: 'sections' }, NONE);
  const bySection = role('Writes in sections', [['stories.edit', 'sections'], ['calendar.view', 'all'], ['media.use', 'all'], ['design.use', 'all']]);
  check('extras: a new role with new sections counts the extras the person already has', E.changeRole({ id: stories }, extraed, bySection, NONE, ['news', 'kids']).status === 403 && !contact(extraed, 'kids'));

  check('service keys can be put in no role and given to no person', R.createRole(admin, { name: 'Keys', grants: [['services.manage', 'all']] }, NONE).ok === false && R.setExtra(admin, friend, 'services.manage', { effect: 'grant' }, NONE).status === 403 && !P.can({ id: 9, role: 'editor', access: 'full', extras: [['services.manage', 'grant', 'all', null]] }, 'services.manage'));

  // Featured needs the right in both sections of a move.
  const feat = person('d-feat', 'editor', 'contributor');
  give(feat, role('Features News', [['stories.edit', 'all'], ['stories.publish', 'all'], ['stories.feature', 'sections']]), ['news']);
  const draft = (section, more = {}) => Number(run(`INSERT INTO drafts (status, source, title, section, area, body, submitter_church, created_at, updated_at) VALUES ('new', 'form', ?, ?, 'conference', 'x', ?, 7, 7)`, more.title ?? 'Synthetic form draft', section, more.church ?? '').lastInsertRowid);
  const moving = draft('news');
  const cur = D.getDraft(moving);
  const saved = D.saveDraft(moving, 7, { ...cur, section: 'kids', area: '', featured: true }, new Map(), feat);
  check('featuring needs the right in the section a draft moves to', saved.ok && D.getDraft(moving).section === 'kids' && D.getDraft(moving).featured === false, JSON.stringify(saved));
  const staying = draft('news');
  const kept = D.saveDraft(staying, 7, { ...D.getDraft(staying), featured: true }, new Map(), feat);
  check('...and works where they have it', kept.ok && D.getDraft(staying).featured === true, JSON.stringify(kept));

  // The same in bulk edit, a publish and an edit of a live story.
  const B = await vite.ssrLoadModule('/src/lib/bulk-edit.ts');
  const Pub = await vite.ssrLoadModule('/src/lib/story-publish.ts');
  const both = { section: { section: 'kids', area: '' }, featured: true };
  const bulk = draft('news');
  check('bulk edit cannot feature in the section it moves a draft to', B.editDraftItem(bulk, 7, both, feat, NONE).ok === false && D.getDraft(bulk).section === 'news');
  const story = (slug, section) => S.writeStory({ slug, title: 'Synthetic live story', section, date: '2026-12-01', body: 'x', author: 'Synthetic Author', photos: [], photoAlts: [], photoRows: [], publishedAt: 5, source: 'editor', status: 'live', featured: false, draft: false }, Date.now());
  story('d-live', 'news');
  check('...nor a live story', B.editStoryItem('d-live', both, feat, NONE).ok === false && S.getStoryBySlug('d-live').section === 'news' && !S.getStoryBySlug('d-live').featured);
  let threw = '';
  try { Pub.editLiveStory('d-live', feat, () => ({ section: 'kids', area: undefined, featured: true })); } catch (err) { threw = err.code ?? err.message; }
  check('...and the story writer itself refuses it', threw !== '' && S.getStoryBySlug('d-live').section === 'news', threw);

  // The submitter's church is one of their details.
  draft('news', { title: 'Synthetic church draft', church: 'Synthetic Hidden Church' });
  draft('kids', { title: 'Synthetic church draft', church: 'Synthetic Hidden Church' });
  const list = (id, query) => D.listDraftsPage({ q: query, kind: 'all', status: 'open' }, P.draftScope(actor(id)), actor(id)).items;
  check('a submitter’s church is neither shown nor searched without contact.view', list(feat, 'Synthetic Hidden').length === 0 && list(feat, 'Synthetic church draft').length === 2 && list(feat, 'Synthetic church draft').every((d) => d.church === ''));
  check('...and only in the sections of someone who has it there', list(stories, 'Synthetic Hidden').length === 1 && list(stories, 'Synthetic church draft').map((d) => d.church).sort().join() === ',Synthetic Hidden Church');
  check('...and everywhere for an administrator', list(admin, 'Synthetic Hidden').length === 2);

  // Random managers and people, every operation there is. Judged by asking can(), not holdsAll(): after anything a manager
  // was allowed to do to someone, that person can do nothing (removals that end left out) the manager can't do for good.
  let seed = 11;
  const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const pick = (l) => l[rnd(l.length)];
  const SETS = [[], ['news'], ['kids'], ['news', 'kids'], ['youth'], ['news', 'youth', 'features', 'kids']];
  const HELD = C.PERMISSIONS.filter((p) => !p.adminOnly);
  // Conferences and groups are off here (they start off): passing the group scope on is in scripts/test-groups.mjs.
  const SCOPES = C.SCOPES.filter((s) => s !== 'group');
  const some = (chance) => HELD.filter(() => rnd(10) < chance).map((p) => [p.key, p.scoped ? pick((p.scopes ?? SCOPES).filter((s) => s !== 'group')) : 'all']);
  const items = SECTION_LIST.flatMap((section) => ['form', 'editor'].map((source) => ({ createdBy: 99999, source, status: 'new', everLive: false, scheduled: false, section, reviewState: 'draft' })));
  const roles = Array.from({ length: 14 }, (_, i) => role(`Random pass-on ${i}`, some(i % 3 ? 2 : 6)));
  const people = Array.from({ length: 12 }, (_, i) => person(`d-r${i}`, 'editor', 'contributor'));
  const managers = Array.from({ length: 6 }, (_, i) => { const id = person(`d-m${i}`, 'editor', 'contributor'); give(id, role(`Random manager ${i}`, [...new Map([...(i % 2 ? some(9) : HELD.map((p) => [p.key, p.scoped ? pick(['sections', 'all'].filter((s) => !p.scopes || p.scopes.includes(s))) : 'all'])), ...MANAGE])]), pick(SETS.slice(1))); return id; });
  for (const id of managers) if (rnd(2)) R.setExtra(admin, id, pick(HELD).key, { effect: 'grant', scope: 'all', endsAt: Date.now() + 86400000 }, NONE);
  const strip = (a, effect) => ({ ...a, extras: a.extras.filter(([, e, , ends]) => !(e === effect && ends !== null)) });
  const over = (m, t) => {
    const boss = strip(actor(m), 'grant'), who = strip(actor(t), 'remove');
    return [...P.GLOBAL_ACTIONS.filter((a) => P.can(who, a) && !P.can(boss, a)), ...items.flatMap((i) => P.DRAFT_ACTIONS.filter((a) => P.can(who, a, i) && !P.can(boss, a, i))), ...SECTION_LIST.flatMap((section) => P.STORY_ACTIONS.filter((a) => P.can(who, a, { section, createdBy: 99999 }) && !P.can(boss, a, { section, createdBy: 99999 })))];
  };
  let done = 0, refused = 0;
  const tables = () => JSON.stringify(['users', 'user_sections', 'user_permissions', 'roles', 'role_permissions'].map((t) => q(`SELECT * FROM ${t} ORDER BY rowid`)));
  const changed = [];
  const bad = [];
  for (let i = 0; i < 4000; i++) {
    const by = rnd(4) ? pick(managers) : admin, t = pick(people), p = pick(HELD);
    const ends = rnd(2) ? Date.now() + 86400000 : null;
    const before = tables();
    const [what, out, touched] = pick([
      () => ['role', E.changeRole({ id: by }, t, pick([...roles, 'editor', 'section', 'contributor']), NONE, pick(SETS)), [t]],
      () => ['extra', R.setExtra(by, t, p.key, pick([{ effect: 'grant', scope: p.scoped ? pick(p.scopes ? SCOPES.filter((s) => p.scopes.includes(s)) : SCOPES) : 'all', endsAt: ends }, { effect: 'remove', endsAt: ends }, null]), NONE), [t]],
      () => { const id = pick(roles), had = people.filter((x) => actor(x).roleId === id); return ['edit role', R.setRolePermissions(by, id, R.getRole(id).version, some(4), NONE), had]; },
    ])();
    if (!out.ok && tables() !== before) changed.push(what);
    if (by === admin) continue;
    if (!out.ok) { refused++; continue; }
    done++;
    for (const x of touched) { const more = over(by, x); if (more.length) bad.push(`${what}: ${more.slice(0, 3)}`); }
  }
  check('...and a refused change leaves every row as it was', changed.length === 0, changed.slice(0, 5).join());
  check(`4,000 random changes by administrators and managers: nobody passes on more than they hold (${done} allowed, ${refused} refused)`, bad.length === 0 && done > 120 && refused > 2000, `${bad.length} ${bad.slice(0, 4).join(' | ')} done ${done} refused ${refused}`);
}

// ================= (5) "Needs a new owner" in SQL =================
function parity() {
  const spare = person('spare', 'editor', 'contributor');
  const now = Date.now();
  const roleRows = [
    ['r_all', [['stories.edit', 'all'], ['stories.publish', 'all']]], ['r_edit', [['stories.edit', 'all']]], ['r_sec', [['stories.edit', 'sections'], ['stories.publish', 'sections']]], ['r_own', [['stories.edit', 'own'], ['stories.publish', 'own']]], ['r_floor', []], ['r_mix', [['stories.edit', 'sections'], ['stories.publish', 'all']]],
  ];
  for (const [id, rows] of roleRows) {
    run('INSERT INTO roles (id, name, builtin, created_at, updated_at) VALUES (?, ?, 0, 1, 1)', id, id);
    for (const [p, s] of rows) run('INSERT INTO role_permissions (role_id, permission, scope) VALUES (?, ?, ?)', id, p, s);
  }
  const shapes = [
    { roleId: null, access: 'full' }, { roleId: null, access: 'section', sections: ['youth'] }, { roleId: null, access: 'contributor' }, { role: 'admin', roleId: null, access: 'full' },
    ...roleRows.map(([id]) => ({ roleId: id, access: 'contributor', sections: ['youth'] })), { roleId: 'r_sec', access: 'section', sections: ['columns'] }, { roleId: 'r_sec', access: 'section' }, { roleId: 'r_missing', access: 'contributor' }, { roleId: 'admin', access: 'contributor' },
    { roleId: null, access: 'contributor', extras: [['stories.edit', 'grant', 'all', null], ['stories.publish', 'grant', 'all', null]] },
    { roleId: null, access: 'contributor', extras: [['stories.edit', 'grant', 'sections', now + 3600000], ['stories.publish', 'grant', 'sections', now + 3600000]], sections: ['youth'] },
    { roleId: null, access: 'contributor', extras: [['stories.edit', 'grant', 'all', now - 3600000]] },
    { roleId: null, access: 'full', extras: [['stories.edit', 'remove', 'all', null]] },
    { roleId: null, access: 'full', extras: [['stories.publish', 'remove', 'all', now + 3600000]] },
    { roleId: null, access: 'full', extras: [['stories.publish', 'remove', 'all', now - 3600000]] },
    { roleId: 'r_all', access: 'full', status: 'disabled' },
  ];
  const variants = [{}, { by: spare }, { by: spare, review: 'submitted' }, { by: spare, publishAt: 9e15 }, { publishAt: 9e15 }, { section: 'youth' }, { section: 'features' }, { by: spare, section: 'youth', source: 'form' }, { by: spare, live: true }, { by: spare, stopped: true }, { by: spare, status: 'published' }, { status: 'rejected' }];
  let wrong = 0, total = 0, yes = 0, listed = 0, scopeWrong = 0;
  for (const variant of variants) {
    const v = { by: null, source: 'editor', section: 'news', status: 'in_review', review: 'draft', ...variant };
    const id = Number(run("INSERT INTO drafts (status, source, title, section, created_at, created_by, updated_at, review_state, publish_at, assignee_id) VALUES (?, ?, 'Synthetic parity', ?, 1, ?, 1, ?, ?, ?)", v.status, v.source, v.section, v.by, v.review, v.publishAt ?? null, spare).lastInsertRowid);
    if (v.live) {
      run('UPDATE drafts SET slug = ?, published_at = 1 WHERE id = ?', `synthetic-parity-${id}`, id);
      run("INSERT INTO stories (slug, title, section, author, date, body, status, published_at, updated_at, source) VALUES (?, 'Synthetic live', ?, 'Synthetic Author', '2026-10-01', 'Synthetic', 'live', 1, 1, 'editor')", `synthetic-parity-${id}`, v.section);
    }
    if (v.stopped) run('UPDATE drafts SET publish_at = 1, publish_fail_count = 3 WHERE id = ?', id);
    for (const shape of shapes) {
      run('UPDATE users SET role = ?, access = ?, status = ?, role_stamp = role_stamp + 1, role_id = NULL WHERE id = ?', shape.role ?? 'editor', shape.access, shape.status ?? 'active', spare);
      if (shape.roleId) { db.exec('PRAGMA foreign_keys = OFF'); run('UPDATE users SET role_id = ? WHERE id = ?', shape.roleId, spare); db.exec('PRAGMA foreign_keys = ON'); }
      run('DELETE FROM user_sections WHERE user_id = ?', spare);
      for (const s of shape.sections ?? []) run('INSERT INTO user_sections (user_id, section) VALUES (?, ?)', spare, s);
      run('DELETE FROM user_permissions WHERE user_id = ?', spare);
      for (const [p, effect, scope, ends] of shape.extras ?? []) run('INSERT INTO user_permissions (user_id, permission, effect, scope, ends_at, created_at) VALUES (?, ?, ?, ?, ?, 1)', spare, p, effect, scope, ends);
      const r = one('SELECT * FROM drafts WHERE id = ?', id);
      const item = { createdBy: r.created_by, source: r.source, status: r.status, everLive: r.slug !== null, scheduled: r.publish_at !== null && r.publish_fail_count < 3, section: r.section, reviewState: r.review_state };
      const fits = P.canBeAssigned(A.loadActor(spare), item);
      const needs = !!one(`SELECT 1 x FROM drafts d WHERE d.id = ? AND ${NEEDS_OWNER_SQL}`, id);
      total++;
      if (needs) yes++;
      if (needs !== (['new', 'in_review'].includes(r.status) && !fits)) { wrong++; if (wrong < 6) console.log('mismatch', JSON.stringify(variant), JSON.stringify(shape), fits); }
      // The drafts a list shows are the ones can() lets them open; the same for the live list and its story.
      const who = A.loadActor(spare);
      const scope = D.scopeSql(P.draftScope(who));
      const shown = !!db.prepare(`SELECT 1 x FROM drafts d WHERE d.id = ?${scope.sql ? ` AND (${scope.sql})` : ''}`).get(id, ...scope.args);
      listed++;
      if (shown !== P.can(who, 'draft.view', item)) { scopeWrong++; if (scopeWrong < 6) console.log('scope', JSON.stringify(variant), JSON.stringify(shape), shown); }
      if (v.live) {
        const slug = `synthetic-parity-${id}`;
        const liveScope = P.storyScope(who);
        const inList = liveScope !== 'none' && S.listStoriesPage(S.parsePublishedFilter(new URLSearchParams()), liveScope).items.some((x) => x.slug === slug);
        // Listed where edit or publish reaches it: what draft.submit asks of a draft that has been live.
        const may = P.can(who, 'draft.submit', { createdBy: A.storyCreator(slug), source: A.storyCreator(slug) ? 'editor' : 'form', status: 'published', everLive: true, scheduled: false, section: v.section, reviewState: 'draft' });
        listed++;
        if (inList !== may) { scopeWrong++; if (scopeWrong < 6) console.log('live scope', JSON.stringify(shape), inList); }
      }
    }
    run('DELETE FROM drafts WHERE id = ?', id);
    run('DELETE FROM stories WHERE slug = ?', `synthetic-parity-${id}`);
  }
  check(`the list scopes agree with can() (${listed} drafts and live stories)`, scopeWrong === 0 && listed > 100, `${scopeWrong} wrong`);
  check(`"Needs a new owner" agrees with canBeAssigned() for roles and extras, ${total} cases`, wrong === 0 && yes > 50 && yes < total - 50, `${wrong} wrong, ${yes} need one`);
  run('DELETE FROM user_permissions WHERE user_id = ?', spare);
  run('DELETE FROM users WHERE id = ?', spare);
  run("DELETE FROM roles WHERE id LIKE 'r\\_%' ESCAPE '\\' AND builtin = 0 AND name LIKE 'r\\_%' ESCAPE '\\'");
}

// ================= (6) rollback: the previous release reads only users.role, access and sections =================
async function rollback({ admin }) {
  const oldDir = path.join(scratch, 'previous');
  fs.mkdirSync(oldDir, { recursive: true });
  execFileSync('tar', ['-x', '-C', oldDir], { input: execFileSync('git', ['archive', BASE_REF, 'src/lib'], { cwd: ROOT, maxBuffer: 1 << 26 }) });
  const Old = await import(pathToFileURL(path.join(oldDir, 'src/lib/permissions.ts')).href);
  check('the previous release has fixed levels', !('rightsOf' in Old));

  // Deterministic pseudo-random roles, extras and sections, all through the store.
  let seed = 7;
  const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const pick = (list) => list[rnd(list.length)];
  const roles = ['editor', 'section', 'contributor'];
  for (let i = 0; i < 40; i++) {
    const grants = C.PERMISSIONS.filter((p) => !p.adminOnly).filter(() => rnd(10) < (i % 3 === 0 ? 9 : 4)).map((p) => [p.key, C.FLOOR.includes(p.key) ? 'all' : p.scoped ? pick(p.scopes ?? C.SCOPES) : 'all']);
    // Some roles hold exactly what an Editor or a Section editor does, plus or minus one.
    const near = i % 4 === 0 ? [...C.BUILTIN_ROLES[pick(['editor', 'section'])].grants] : null;
    if (near && rnd(2)) near.splice(rnd(near.length), 1);
    const made = R.createRole(admin, { name: `Synthetic random ${i}`, grants: near ?? grants }, '');
    check(`random role ${i} is made`, made.ok, made.error);
    roles.push(made.id);
  }
  const sectionSets = [[], ['youth'], ['news', 'youth'], ['features', 'kids', 'news', 'youth']];
  const cases = [];
  for (let i = 0; i < 260; i++) {
    const id = person(`roll${i}`, 'editor', 'contributor', pick(sectionSets));
    const role = roles[i < roles.length ? i : rnd(roles.length)];
    const given = E.changeRole({ id: admin }, id, role, '', q('SELECT section FROM user_sections WHERE user_id = ?', id).map((r) => r.section));
    if (!given.ok && !/already has that role/.test(given.error)) {
      // A section-scoped role for someone with no section: give them one.
      E.changeRole({ id: admin }, id, role, '', ['youth']);
    }
    for (let j = rnd(4); j > 0; j--) {
      const p = pick(C.PERMISSIONS.filter((p) => !p.adminOnly));
      R.setExtra(admin, id, p.key, rnd(2) ? { effect: 'grant', scope: p.scoped ? pick(p.scopes ?? C.SCOPES) : 'all', endsAt: rnd(2) ? Date.now() + 3600000 : null } : { effect: 'remove', endsAt: rnd(2) ? Date.now() + 3600000 : null }, '');
    }
    cases.push(id);
  }
  const probe = (actorId) => [...SECTION_LIST].flatMap((s) => ['editor', 'form'].flatMap((source) => [true, false].flatMap((mine) => ['new', 'published'].flatMap((status) => [false, true].flatMap((everLive) => [false, true].flatMap((scheduled) => ['draft', 'submitted'].map((reviewState) => ({ createdBy: mine ? actorId : 99999, source, status, everLive, scheduled, section: s, reviewState }))))))));
  // The addresses the previous release's middleware kept for administrators.
  const previousAdminOnly = (p, m) => /^\/admin\/(navigation|sections(\/.*)?|appearance(\/preview)?|homepage(\/preview)?|header-footer|issues|audit|backups|services|corrections\/.*)$/.test(p)
    || /^\/api\/admin\/(audit|backups(\/.*)?|editors(\/.*)?)$/.test(p) || (p === '/admin/editors' && m !== 'GET' && m !== 'HEAD');
  // An older image has no switch for these two, so it shows them to everyone again (docs/STORAGE.md). They reveal no draft.
  const ALWAYS_BEFORE = (what) => what === 'media.use' || /^(\/api)?\/admin\/(calendar$|media(\/|$))/.test(what);
  let gained = [], asked = 0, full = 0, sectionLevel = 0;
  for (const id of cases) {
    const row = one('SELECT role, access FROM users WHERE id = ?', id);
    const before = { id, role: row.role, access: row.access, status: 'active', sections: q('SELECT section FROM user_sections WHERE user_id = ?', id).map((r) => r.section) };
    const now = A.loadActor(id);
    if (row.access === 'full') full++;
    if (row.access === 'section') sectionLevel++;
    for (const action of Old.GLOBAL_ACTIONS) { asked++; if (Old.can(before, action) && !P.can(now, action) && !ALWAYS_BEFORE(action)) gained.push(`${id} ${now.roleName} ${action}`); }
    const items = probe(id);
    for (const action of Old.DRAFT_ACTIONS) for (const item of items) { asked++; if (Old.can(before, action, item) && !P.can(now, action, item)) gained.push(`${id} ${now.roleName} ${action} ${JSON.stringify(item)}`); }
    for (const action of Old.STORY_ACTIONS) for (const s of SECTION_LIST) for (const createdBy of [id, 99999]) { asked++; if (Old.can(before, action, { section: s }) && !P.can(now, action, { section: s, createdBy })) gained.push(`${id} ${now.roleName} ${action} ${s}`); }
    // The previous release's middleware also turned non-administrators away from the administrator screens.
    for (const p of record.paths) for (const m of ['GET', 'POST']) {
      asked++;
      const was = Old.mayReachPath(before, p) && !(before.role !== 'admin' && previousAdminOnly(p, m));
      if (was && !P.mayReachPath(now, p, m) && !ALWAYS_BEFORE(p)) gained.push(`${id} ${now.roleName} ${m} ${p}`);
    }
  }
  check(`rolling back never gives anyone more: ${cases.length} people, ${asked} questions`, gained.length === 0 && asked > 300_000, `${gained.length}: ${gained.slice(0, 5).join(' | ')}`);
  check('the people tried include older Editors and Section editors', full > 3 && sectionLevel > 3, `${full} full, ${sectionLevel} section`);
}

// ================= (7) the built server =================
async function startServer() {
  server = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: ROOT,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: dataDir, SITE_URL: BASE, AUTH_SECRET: 'synthetic-roles-auth-' + 's'.repeat(40), RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', NO_PROXY: 'localhost,127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => logs.push(String(d)));
  server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 100; i++) { try { await fetch(BASE + '/admin/login'); return true; } catch { await sleep(200); } }
  return false;
}
async function req(who, method, url, fields) {
  const h = { Cookie: `__Host-imc_session=${PEOPLE[who].token}` };
  if (method !== 'GET') h.Origin = BASE;
  let body;
  if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' });
  return { status: res.status, text: await res.text(), loc: res.headers.get('location') ?? '' };
}
const SCREENS = { '/admin/navigation': 'navigation.manage', '/admin/issues': 'issue.manage', '/admin/sections': 'sections.manage', '/admin/homepage': 'homepage.manage', '/admin/header-footer': 'chrome.manage', '/admin/appearance': 'appearance.manage', '/admin/backups': 'backups.manage', '/admin/audit': 'activity.view', '/admin/authors': 'author.manage', '/admin/churches': 'church.manage', '/admin/topics': 'topic.manage', '/admin/pages': 'page.manage', '/admin/calendar': 'calendar.view', '/admin/media': 'media.use', '/admin/editors': 'editors.view' };
const link = (html, href) => new RegExp(`<a[^>]*href="${href}"`).test(html);

async function served() {
  const admin = person('web-admin', 'admin', 'full', [], { session: true });
  person('web-person', 'editor', 'contributor', [], { session: true });
  const id = PEOPLE['web-person'].id;
  check('the server starts', await startServer(), logs.join(''));
  for (const [href, perm] of Object.entries(SCREENS)) {
    const role = R.createRole(admin, { name: `Web ${perm}`, grants: [[perm, 'all']] }, '');
    E.changeRole({ id: admin }, id, role.id, '');
    const page = await req('web-person', 'GET', href);
    check(`${perm} alone opens ${href}`, page.status === 200, `${page.status}`);
    const home = await req('web-person', 'GET', '/admin/my-work');
    for (const [other, p] of Object.entries(SCREENS)) {
      const allowed = p === perm || C.FLOOR.includes(p);
      check(`${perm}: the menu ${allowed ? 'shows' : 'hides'} ${other}`, link(home.text, other) === allowed);
      if (!allowed) {
        const r = await req('web-person', 'GET', other);
        check(`${perm}: ${other} answers 403`, r.status === 403, `${r.status}`);
      }
    }
    E.changeRole({ id: admin }, id, 'contributor', '');
    R.deleteRole(admin, role.id, R.getRole(role.id).version, '');
  }
  // Service keys stay with administrators, whatever a role or an extra says.
  run("INSERT INTO user_permissions (user_id, permission, effect, scope, created_at) VALUES (?, 'services.manage', 'grant', 'all', 1)", id);
  check('a stored grant of service keys opens nothing', (await req('web-person', 'GET', '/admin/services')).status === 403);
  run('DELETE FROM user_permissions WHERE user_id = ?', id);
  // Without the calendar and the library: neither opens, the menu hides both, and the editor offers no library button.
  const plain = R.createRole(admin, { name: 'Web writer', grants: [] }, '');
  E.changeRole({ id: admin }, id, plain.id, '');
  const mineDraft = Number(run("INSERT INTO drafts (status, source, title, section, area, body, review_state, created_at, created_by, updated_at) VALUES ('new', 'editor', 'Synthetic own draft', 'news', 'conference', 'x', 'draft', 5, ?, 5)", id).lastInsertRowid);
  const editorPage = await req('web-person', 'GET', `/admin/drafts/${mineDraft}`);
  check('a writer without the photo library gets the editor without its button', editorPage.status === 200 && editorPage.text.includes('Synthetic own draft') && !editorPage.text.includes('choose-library'), `${editorPage.status} ${editorPage.loc} ${editorPage.text.slice(0,200)}`);
  check('...and pressing it anyway is refused', /[?&]e=not_allowed/.test((await req('web-person', 'POST', `/api/admin/drafts/${mineDraft}/library`, { version: '5' })).loc));
  check('...the calendar and the library answer 403', (await req('web-person', 'GET', '/admin/calendar')).status === 403 && (await req('web-person', 'GET', `/admin/media/pick?draft=${mineDraft}`)).status === 403);
  // Retiring a section moves everything in it, so sections.manage alone is not enough.
  const keeper = R.createRole(admin, { name: 'Web sections', grants: [['sections.manage', 'all']] }, '');
  E.changeRole({ id: admin }, id, keeper.id, '');
  check('sections.manage opens Sections but not retiring one', (await req('web-person', 'GET', '/admin/sections')).status === 200 && (await req('web-person', 'GET', '/admin/sections/retire?key=news')).status === 403 && (await req('web-admin', 'GET', '/admin/sections/retire?key=news')).status === 200);
  E.changeRole({ id: admin }, id, 'contributor', '');
  // Saving needs the permission too, not just opening.
  const viewer = R.createRole(admin, { name: 'Web viewer', grants: [['editors.view', 'all']] }, '');
  E.changeRole({ id: admin }, id, viewer.id, '');
  check('seeing who edits does not allow changing it', (await req('web-person', 'POST', '/admin/editors', { action: 'role', id: String(admin), role: 'contributor' })).status === 403);
  E.changeRole({ id: admin }, id, 'contributor', '');
  // A custom role's name is shown, and offered again, on the existing Editors page.
  E.changeRole({ id: admin }, id, viewer.id, '');
  const editors = await req('web-admin', 'GET', '/admin/editors');
  check('the Editors page names the custom role and keeps it selected', editors.status === 200 && editors.text.includes('Web viewer') && new RegExp(`<option value="${viewer.id}" selected`).test(editors.text));
  E.changeRole({ id: admin }, id, 'contributor', '');
  // An extra with an end date is checked at the time of the request, with the session left as it is.
  R.setExtra(admin, id, 'activity.view', { effect: 'grant', endsAt: Date.now() + 3600000 }, '');
  check('a given permission works at once', (await req('web-person', 'GET', '/admin/audit')).status === 200);
  run("UPDATE user_permissions SET ends_at = ? WHERE user_id = ?", Date.now() - 1000, id);
  const after = await req('web-person', 'GET', '/admin/audit');
  check('...and stops at its end date, with no sign-out', after.status === 403, `${after.status}`);
  check('the server log holds no email address', !/@synthetic\.invalid/.test(logs.join('')), logs.join('').slice(0, 400));
}

try {
  section('the record'); recorded();
  section('migration'); migration();
  section('catalogue'); catalogue();
  db = openDatabase(dataDir);
  await load();
  section('actors from the database'); storeActors();
  section('store'); const made = await store();
  section('needs a new owner'); parity();
  section('passing rights on'); await delegation(made);
  section('rollback'); await rollback(made);
  section('server'); await served();
} catch (err) {
  check('script error', false, err.stack);
} finally {
  server?.kill();
  await vite?.close();
  db?.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
