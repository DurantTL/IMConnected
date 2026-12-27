#!/usr/bin/env node
// Issue #267: conferences or groups and the Communicator role. (1) Migration 077 on a database made by the release
// before (OLD_REF), (2) the rules as a table: every action, every scope, moves, a retired group, the feature off, and
// that the release before never allows a Communicator more, (3) the list in groups.ts and passing the role on, (4) the
// BUILT server: the screen, lists and hidden items, every writer keeping the tag, feeds and the agent, and (5) a browser
// at 360 and 1280px. Throwaway DATA_DIR, synthetic names only, no network.
//   npm run build && node scripts/test-groups.mjs        # from the repo root; PORT (default 29100)
// OLD_REF (the release before, default the pinned commit), OLD_ROOT=<its built checkout> also runs that release on the
// upgraded database. SHOTS=<folder> saves screenshots. PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 29100);
const BASE = `http://localhost:${PORT}`;
const OLD_REF = process.env.OLD_REF || '298bbee';
const OLD_ROOT = process.env.OLD_ROOT || '';
const SHOTS = process.env.SHOTS || '';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-groups-'));
const dataDir = path.join(scratch, 'data');
const AGENT = 'made-up-agent-token-' + 'g'.repeat(24);
const PUBLISH = 'made-up-publish-token-' + 'g'.repeat(24);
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
  const id = Number(run('INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', `g-${name}@synthetic.invalid`, `Synthetic ${role || name}`, admin ? 'admin' : 'editor', access, 'active', now, now, now).lastInsertRowid);
  // As roles.ts stores it: the newer role beside the older level, stamped so migration 059's trigger keeps it.
  if (roleId) run('UPDATE users SET role_id = ?, role_stamp = COALESCE(role_stamp, 0) + 1 WHERE id = ?', roleId, id);
  for (const g of groups) run('INSERT INTO user_groups (user_id, group_key) VALUES (?, ?)', id, g);
  const t = randomBytes(32).toString('base64url');
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', sha(t), id, now, now, now + 6 * 86400000, now);
  PEOPLE[name] = { id, token: t };
  return id;
}

// ================= (1) migration 077 on the release before =================
function oldMigrations() {
  const dir = path.join(scratch, 'old-migrations');
  fs.mkdirSync(dir, { recursive: true });
  const names = execFileSync('git', ['ls-tree', '--name-only', OLD_REF, 'src/lib/db/migrations/'], { cwd: ROOT }).toString().split('\n').filter((n) => n.endsWith('.sql'));
  for (const n of names) fs.writeFileSync(path.join(dir, path.basename(n)), execFileSync('git', ['show', `${OLD_REF}:${n}`], { cwd: ROOT }));
  return readMigrationsFromDir(dir);
}
function upgrade() {
  db = openDatabase(dataDir);
  const before = oldMigrations();
  runMigrations(db, before);
  const now = Date.now();
  person('admin', 'admin', { access: 'full', admin: true });
  run("INSERT INTO roles (id, name, builtin, created_at, updated_at) VALUES ('r_taken', 'Conference communicator', 0, 1, 1)");
  run("INSERT INTO drafts (status, source, title, section, area, body, created_at, updated_at) VALUES ('new', 'editor', 'Synthetic older draft', 'news', 'conference', 'x', ?, ?)", now, now);
  const tables = () => JSON.stringify([q('SELECT id, email, role, access, status, role_id FROM users'), q('SELECT id, title, updated_at FROM drafts'), q('SELECT slug, rev FROM stories')]);
  const was = tables();
  const applied = runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  check('077 applies on a database of the release before', applied.includes('077_groups.sql'), applied.join());
  check('...changes no account, draft or story', tables() === was);
  check('...tags nothing', q('SELECT 1 FROM drafts WHERE group_key IS NOT NULL').length === 0 && q("SELECT 1 FROM stories WHERE group_key <> ''").length === 0);
  check('...lists no group: nothing is invented', q('SELECT 1 FROM site_groups').length === 0);
  check('...and a custom role that has the name keeps it; the built-in one takes a longer one', one("SELECT name FROM roles WHERE id = 'communicator'").name === 'Conference communicator (built in)' && one("SELECT name FROM roles WHERE id = 'r_taken'").name === 'Conference communicator');
  check('...the built-in role gives group scope and nothing for all items', q("SELECT permission, scope FROM role_permissions WHERE role_id = 'communicator' AND scope = 'all' ORDER BY permission").map((r) => r.permission).join() === 'calendar.view,design.use,media.use,stories.write');
  run("UPDATE roles SET name = 'Synthetic other' WHERE id = 'r_taken'");
  run("UPDATE roles SET name = 'Conference communicator' WHERE id = 'communicator'");
}

const setFeature = (on) => run("INSERT INTO feature_settings (id, version, config, updated_at) VALUES (1, 1, ?1, 1) ON CONFLICT (id) DO UPDATE SET config = ?1, version = version + 1", JSON.stringify(on ? { on: ['groups'] } : { on: [] }));
let P, A, D, G, R, E, F;
async function load() {
  process.env.DATA_DIR = dataDir;
  process.env.RESEND_API_KEY = '';
  process.env.SITE_URL = BASE;
  const { createServer } = await import('vite');
  vite = await createServer({ configFile: false, root: ROOT, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null, ws: false }, optimizeDeps: { noDiscovery: true } });
  const m = (p) => vite.ssrLoadModule(p);
  (await m('/src/lib/db/index.ts')).getDb();
  [P, A, D, G, R, E, F] = [await m('/src/lib/permissions.ts'), await m('/src/lib/draft-access.ts'), await m('/src/lib/drafts.ts'), await m('/src/lib/groups.ts'), await m('/src/lib/roles.ts'), await m('/src/lib/editors.ts'), await m('/src/lib/features.ts')];
}
const feature = (on) => { setFeature(on); F.forgetFeatures(); };

// ================= (2) the list of groups =================
const change = (action, more = {}) => ({ word: 'Conference', plural: 'Conferences', names: new Map(), action, ...more });
const version = () => G.groupSettings().version;
const save = (action, more) => G.saveGroups(change(action, more), version(), PEOPLE.admin.id, '');
function list() {
  check('the list starts empty, with the default word', G.listGroups().length === 0 && G.groupWord() === 'Conference');
  for (const name of ['Synthetic North', 'Synthetic South', 'Synthetic East']) check(`add ${name}`, save({ do: 'add', name, shortName: '' }).status === 'saved');
  const keys = G.listGroups().map((g) => g.key);
  check('keys are made from the names', keys.join() === 'synthetic-north,synthetic-south,synthetic-east', keys.join());
  check('a repeated name is refused, whatever the case', save({ do: 'add', name: 'synthetic NORTH', shortName: '' }).error === 'You already have that one.' && G.listGroups().length === 3);
  check('an empty or long name is refused', save({ do: 'add', name: ' ', shortName: '' }).status === 'invalid' && save({ do: 'add', name: 'x'.repeat(200), shortName: '' }).status === 'invalid');
  check('a stale version is a conflict and changes nothing', G.saveGroups(change({ do: 'add', name: 'Synthetic Late', shortName: '' }), version() - 1, PEOPLE.admin.id, '').status === 'conflict' && G.listGroups().length === 3);
  check('renaming keeps the key', save({ do: 'save' }, { names: new Map([['synthetic-east', { name: 'Synthetic Central', shortName: 'SC' }]]) }).status === 'saved' && G.listGroups().at(-1).key === 'synthetic-east');
  check('...audited with ids and field names only', (() => { const a = one("SELECT detail FROM audit_log WHERE action = 'groups.update' ORDER BY id DESC"); return a.detail.includes('synthetic-east') && a.detail.includes('name') && !a.detail.includes('Central'); })());
  check('nothing to change says so', save({ do: 'save' }).status === 'unchanged');
  check('an unused one is removed and its key never used again', save({ do: 'remove', key: 'synthetic-east' }).status === 'saved' && save({ do: 'add', name: 'Synthetic East', shortName: '' }).status === 'saved' && G.listGroups().at(-1).key === 'synthetic-east-2');
  save({ do: 'remove', key: 'synthetic-east-2' });
  check('order moves', save({ do: 'up', key: 'synthetic-south' }).status === 'saved' && G.listGroups()[0].key === 'synthetic-south');
  save({ do: 'down', key: 'synthetic-south' });
  for (let i = G.listGroups().length; i < 60; i++) run('INSERT INTO site_groups (key, name, position) VALUES (?, ?, ?)', `filler-${i}`, `Synthetic filler ${i}`, 100 + i);
  check('at most 60', save({ do: 'add', name: 'Synthetic too many', shortName: '' }).status === 'invalid');
  run("DELETE FROM site_groups WHERE key LIKE 'filler-%'");
}

// ================= (3) the rules =================
const N = 'synthetic-north', S = 'synthetic-south';
const item = (over = {}) => ({ createdBy: 9999, source: 'form', status: 'new', everLive: false, scheduled: false, section: 'news', group: '', reviewState: 'submitted', ...over });
const items = (group, me) => ['form', 'editor', 'agent'].flatMap((source) => ['new', 'in_review', 'published', 'rejected'].flatMap((status) => [false, true].flatMap((own) => [false, true].map((scheduled) => item({ source, status, group, scheduled, createdBy: own ? me : 9999 })))));
const answers = (actor, group, sectionKey = 'news') => JSON.stringify([
  ...P.DRAFT_ACTIONS.map((a) => items(group, actor.id).map((i) => P.can(actor, a, { ...i, section: sectionKey }))),
  ...P.STORY_ACTIONS.map((a) => [null, actor.id].map((createdBy) => P.can(actor, a, { section: sectionKey, group, createdBy }))),
]);
function rules() {
  feature(true);
  const comm = A.loadActor(person('comm', 'communicator', { roleId: 'communicator', groups: [N] }));
  const two = A.loadActor(person('two', 'communicator two', { roleId: 'communicator', groups: [N, S] }));
  const none = A.loadActor(person('none', 'communicator none', { roleId: 'communicator' }));
  const writer = A.loadActor(person('writer', 'contributor'));
  const editor = A.loadActor(person('editor', 'editor', { access: 'full' }));
  const sec = { ...A.loadActor(person('sec', 'section', { access: 'section' })), sections: 'news' };
  run("INSERT INTO user_sections (user_id, section) VALUES (?, 'news')", sec.id);
  check('a person’s groups are read with them', comm.groups.join() === N && two.groups.join() === `${N},${S}`, JSON.stringify([comm.groups, two.groups]));
  // The table: in their group a Communicator is what a section editor is in their section; elsewhere, a Contributor.
  const same = (x) => ({ ...x, id: comm.id });
  check('every draft and story action: in their conference, exactly what a section editor has in their section', answers(comm, N) === answers(same(sec), '', 'news'));
  for (const [name, group] of [['another conference', S], ['none', '']]) check(`...in ${name}, exactly a Contributor`, answers(comm, group) === answers(same(writer), group));
  check('two conferences: both', answers({ ...two, id: comm.id }, S) === answers(same(sec), '', 'news') && answers({ ...two, id: comm.id }, '') === answers(same(writer), ''));
  check('no conference left: a Contributor everywhere', [N, S, ''].every((g) => answers({ ...none, id: comm.id }, g) === answers(same(writer), g)));
  check('the sections of a story give them nothing', !P.can(comm, 'draft.edit', item({ section: 'youth', group: S })) && P.can(comm, 'draft.edit', item({ section: 'youth', group: N })));
  check('never Featured, never administration', !P.can(comm, 'draft.feature', item({ group: N })) && !P.can(comm, 'groups.manage') && !P.can(comm, 'roles.manage') && !P.can(comm, 'admin.manage'));
  check('lists are scoped by conference', JSON.stringify(P.draftScope(comm)).includes(N) && !JSON.stringify(P.draftScope(comm)).includes(S) && JSON.stringify(P.storyScope(comm)).includes(N));
  // Each scoped permission with each scope.
  const scoped = ['stories.edit', 'stories.publish', 'stories.reject', 'stories.issue', 'contact.view'];
  const action = { 'stories.edit': 'draft.edit', 'stories.publish': 'draft.publish', 'stories.reject': 'draft.reject', 'stories.issue': 'draft.set_issue', 'contact.view': 'draft.private' };
  for (const key of scoped) {
    for (const [scope, want] of [['all', [true, true, true]], ['sections', [false, false, false]], ['group', [true, false, false]], ['own', [false, false, false]]]) {
      const actor = { id: 4, role: 'editor', access: 'contributor', roleId: 'r_x', roleName: 'Synthetic', rolePermissions: [['stories.write', 'all'], ['stories.edit', 'all'], [key, scope]].filter(([k, sc]) => key !== 'stories.edit' || k !== 'stories.edit' || sc === scope), groups: [N], sections: [] };
      const got = [N, S, ''].map((group) => P.can(actor, action[key], item({ group, reviewState: 'draft' }))); // a writer edits only what is theirs to work on
      check(`${key} with scope ${scope}: in theirs, another, none`, got.join() === want.join(), got.join());
    }
  }
  // Moves.
  const at = (group, over) => item({ group, ...over });
  check('a move needs the right in both conferences', !P.mayMoveDraft(comm, at(N), 'news', S) && !P.mayMoveDraft(comm, at(S), 'news', N) && !P.mayMoveDraft(comm, at(N), 'news', '') && P.mayMoveDraft(two, at(N), 'news', S) && P.mayMoveDraft(editor, at(N), 'news', S) && P.mayMoveDraft(comm, at(N), 'youth', N));
  check('...the same for a live story', !P.mayMoveStory(comm, 'news', 'news', null, { from: N, to: S }) && P.mayMoveStory(two, 'news', 'news', null, { from: N, to: S }) && P.mayMoveStory(comm, 'news', 'youth', null, { from: N }) && !P.mayMoveStory(comm, 'news', 'news', null, { from: N, to: '' }));
  check('...but their own unpublished draft may go anywhere', P.mayMoveDraft(comm, at(N, { source: 'editor', createdBy: comm.id }), 'news', S));
  check('the menu offers their conferences for another’s draft', P.groupChoices(comm, at(N)).join() === N && P.groupChoices(editor, at(N)) === null && P.groupChoices(comm, at('', { source: 'editor', createdBy: comm.id })) === null);
  // Retired.
  save({ do: 'retire', key: N });
  check('a retired conference gives nothing', A.loadActor(comm.id).groups.length === 0 && !P.can(A.loadActor(comm.id), 'draft.edit', item({ group: N })) && A.loadActor(two.id).groups.join() === S);
  check('...is not offered, but stays on what has it', !G.groupOptions().some((g) => g.key === N) && G.groupOptions(N).some((g) => g.key === N) && !G.groupAllowed(N) && G.groupAllowed(N, N));
  save({ do: 'restore', key: N });
  check('...and comes back', A.loadActor(comm.id).groups.join() === N);
  check('one in use can’t be removed', save({ do: 'remove', key: N }).status === 'invalid');
  // Off.
  feature(false);
  const off = A.loadActor(comm.id);
  check('with the feature off a Communicator is a Contributor, nothing more', [N, S, ''].every((g) => answers({ ...off, id: comm.id }, g) === answers(same(writer), g)));
  check('...nobody has the groups screen', !P.can(A.loadActor(PEOPLE.admin.id), 'groups.manage'));
  check('...the words for readers and filters are gone', G.publicGroup(N) === undefined && G.groupFilter(N) === '' && !G.groupAllowed(S, ''));
  feature(true);
  return { comm, two };
}

// Nobody gives a conference they do not hold.
function passingOn() {
  const manage = [['people.manage', 'all'], ['editors.view', 'all'], ['calendar.view', 'all'], ['media.use', 'all'], ['design.use', 'all'], ['newsletter.edit', 'group'], ['audience.view', 'group'], ['audience.links', 'group'], ['newsletter.draft', 'group'], ['social.edit', 'group'], ['social.post', 'group'], ...['stories.edit', 'stories.publish', 'stories.reject', 'stories.issue', 'contact.view'].map((k) => [k, 'group'])];
  const admin = PEOPLE.admin.id;
  const made = R.createRole(admin, { name: 'Synthetic conference manager', grants: manage }, '');
  check('a role with the conference scope can be made', made.ok, JSON.stringify(made));
  const boss = person('boss', 'manager', { roleId: made.id, groups: [N] });
  const other = person('newbie', 'newbie');
  check('a manager cannot give a conference they do not hold', E.changeRole({ id: boss }, other, 'communicator', '', [], undefined, [S]).status === 403 && A.loadActor(other).groups.length === 0);
  check('...nor two with one of them theirs', E.changeRole({ id: boss }, other, 'communicator', '', [], undefined, [N, S]).status === 403);
  check('...but may give their own', E.changeRole({ id: boss }, other, 'communicator', '', [], undefined, [N]).ok && A.loadActor(other).groups.join() === N);
  check('an older release reads them as a Contributor', one('SELECT access, role FROM users WHERE id = ?', other).access === 'contributor' && one('SELECT role_stamp s FROM users WHERE id = ?', other).s > 0);
  check('the role needs at least one conference', !E.changeRole({ id: admin }, other, 'communicator', '', [], undefined, []).ok);
  check('...and an unknown one is refused', !E.changeRole({ id: admin }, other, 'communicator', '', [], undefined, ['forged']).ok);
  check('leaving the role takes the conferences away', E.changeRole({ id: admin }, other, 'contributor', '').ok && q('SELECT 1 FROM user_groups WHERE user_id = ?', other).length === 0);
  // A group that is retired for a while: what is stored counts, so a gift can't wait there until it is used again.
  const both = person('waiting', 'waiting', { roleId: 'communicator', groups: [N, S] });
  run("DELETE FROM user_permissions WHERE user_id = ?", both);
  const narrow = R.createRole(admin, { name: 'Synthetic narrow', grants: [['media.use', 'all'], ['stories.edit', 'group']] }, '');
  check('the narrow role is given', narrow.ok && E.changeRole({ id: admin }, both, narrow.id, '', [], undefined, [N, S]).ok);
  const give = () => R.setExtra(boss, both, 'stories.publish', { effect: 'grant', scope: 'group' }, '');
  const widen = () => R.setRolePermissions(boss, narrow.id, R.getRole(narrow.id).version, [['media.use', 'all'], ['stories.edit', 'group'], ['stories.publish', 'group']], '');
  run("INSERT INTO role_permissions (role_id, permission, scope) VALUES (?, 'roles.manage', 'all')", made.id);
  check('a right in a conference they lack cannot be given', give().status === 403 && widen().status === 403);
  save({ do: 'retire', key: S });
  check('...nor while that conference is retired', give().status === 403 && widen().status === 403, JSON.stringify([give(), widen()]));
  check('saving a person keeps a retired conference that is ticked, and drops one that is not', E.changeRole({ id: admin }, both, narrow.id, '', [], undefined, [S]).status === 400
    && !E.changeRole({ id: admin }, both, narrow.id, '', [], undefined, [N, S]).ok && E.storedGroups(both).join() === `${N},${S}`
    && E.changeRole({ id: admin }, both, narrow.id, '', [], undefined, [N]).ok && E.storedGroups(both).join() === N);
  check('...and a retired one cannot be newly ticked', !E.changeRole({ id: admin }, both, narrow.id, '', [], undefined, [N, S]).ok);
  save({ do: 'restore', key: S });
  check('an extra in their own conference is given and taken back', give().ok && R.setExtra(boss, both, 'stories.publish', null, '').ok && R.setExtra(boss, both, 'stories.edit', { effect: 'remove' }, '').ok && R.setExtra(boss, both, 'stories.edit', null, '').ok);
  // Whoever keeps the list can't change anyone's rights with it, their own above all.
  const keeperRole = R.createRole(admin, { name: 'Synthetic list keeper', grants: [['groups.manage', 'all'], ['stories.publish', 'group'], ['stories.edit', 'group']] }, '');
  const keeper = person('keeper', 'keeper', { roleId: keeperRole.id, groups: [S] });
  const press = (what, key) => G.saveGroups(change({ do: what, key }), version(), keeper, '');
  save({ do: 'retire', key: S });
  check('they cannot give themselves a retired conference back', press('restore', S).status === 'invalid' && !P.can(A.loadActor(keeper), 'story.publish', { section: 'news', group: S, createdBy: null }), JSON.stringify(press('restore', S)));
  save({ do: 'restore', key: S });
  check('...nor retire their own', press('retire', S).status === 'invalid');
  check('...nor touch one whose people hold more', press('retire', N).status === 'invalid' && !G.listGroups().find((g) => g.key === N).retired);
  check('an empty one they may', save({ do: 'add', name: 'Synthetic Empty', shortName: '' }).status === 'saved' && press('retire', 'synthetic-empty').status === 'saved' && press('restore', 'synthetic-empty').status === 'saved' && press('remove', 'synthetic-empty').status === 'saved');
  check('a name needs a letter or a number', save({ do: 'add', name: '\u200b', shortName: '' }).status === 'invalid');
  check('“None” does not become the word for no conference', save({ do: 'add', name: 'None', shortName: '' }).status === 'saved' && G.listGroups().at(-1).key === 'none-group' && save({ do: 'remove', key: 'none-group' }).status === 'saved');
  feature(false);
  check('while off the role cannot be given', !E.changeRole({ id: admin }, other, 'communicator', '', [], undefined, [N]).ok);
  check('...and the role is listed only because someone has it', R.listRoles().some((r) => r.id === 'communicator'));
  feature(true);
}

// Rolling back: the release before reads users.role, access and its own tables only.
async function rollback() {
  const dir = path.join(scratch, 'previous');
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('tar', ['-x', '-C', dir], { input: execFileSync('git', ['archive', OLD_REF, 'src/lib'], { cwd: ROOT, maxBuffer: 1 << 26 }) });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  const { createServer } = await import('vite');
  const old = await createServer({ configFile: false, root: dir, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null, ws: false }, optimizeDeps: { noDiscovery: true } });
  try {
    const OldA = await old.ssrLoadModule('/src/lib/draft-access.ts');
    const OldP = await old.ssrLoadModule('/src/lib/permissions.ts');
    for (const name of ['comm', 'two', 'none', 'boss']) {
      const before = OldA.loadActor(PEOPLE[name].id), now = A.loadActor(PEOPLE[name].id);
      const more = ['', N, S].flatMap((group) => OldP.DRAFT_ACTIONS.flatMap((a) => items(group, before.id).filter((i) => OldP.can(before, a, i) && !P.can(now, a, i)).map(() => a)));
      more.push(...['', N].flatMap((group) => OldP.STORY_ACTIONS.filter((a) => OldP.can(before, a, { section: 'news', group, createdBy: null }) && !P.can(now, a, { section: 'news', group, createdBy: null }))));
      more.push(...OldP.GLOBAL_ACTIONS.filter((a) => OldP.can(before, a) && !P.can(now, a)));
      check(`rolled back, ${name} may do nothing they may not do here`, more.length === 0, [...new Set(more)].slice(0, 6).join());
    }
  } finally {
    await old.close();
  }
}

// ================= (4) the built server =================
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const BODY = 'Synthetic body text for a conference story, long enough to be published by anyone who may publish it here today.';
async function start(root = ROOT) {
  server = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: dataDir, SITE_URL: BASE, AUTH_SECRET: 'synthetic-groups-auth-' + 's'.repeat(40), AGENT_API_TOKEN: AGENT, PUBLISH_TOKEN: PUBLISH, PUBLISH_ORIGINS: BASE, RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', NO_PROXY: 'localhost,127.0.0.1' },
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
let serial = 0;
function addDraft(title, group, over = {}) {
  const now = Date.now() + ++serial;
  return Number(run("INSERT INTO drafts (status, source, title, dek, section, area, author, date, body, created_at, updated_at, group_key, review_state) VALUES ('new', 'form', ?, 'Synthetic summary.', 'news', 'conference', 'Synthetic Author', '2026-10-01', ?, ?, ?, ?, 'submitted')", title, over.body ?? BODY, now, now, group).lastInsertRowid);
}
const save_ = (who, id, over) => req(who, 'POST', `/api/admin/drafts/${id}/save`, fields(id, over), { Accept: 'application/json' });
const publish = (who, id) => req(who, 'POST', `/api/admin/drafts/${id}/publish`, { version: String(draft(id).updated_at) });
async function settings() {
  const v = () => String(one('SELECT version v FROM group_settings').v);
  const post = (who, extra) => req(who, 'POST', '/admin/groups', { version: v(), page_user: String(PEOPLE[who].id), word: 'Conference', plural: 'Conferences', ...extra });
  check('the screen is for administrators', (await req('editor', 'GET', '/admin/groups')).status === 403 && (await req('comm', 'GET', '/admin/groups')).status === 403 && (await req('editor', 'POST', '/admin/groups', { do: 'save' })).status === 403);
  let r = await req('admin', 'GET', '/admin/groups');
  check('...and shows the list', r.status === 200 && r.text.includes('Synthetic North') && r.text.includes('What you call one') && r.text.includes('</html>'));
  r = await post('admin', { do: 'add', new_name: 'Synthetic West', new_short: 'SW' });
  check('add by a plain form post', r.status === 303 && r.loc.endsWith('n=saved'), `${r.status} ${r.loc}`);
  r = await req('admin', 'POST', '/admin/groups', { version: '1', page_user: String(PEOPLE.admin.id), word: 'Region', plural: 'Regions', do: 'save' });
  check('a stale page saves nothing and says so', r.status === 409 && r.text.includes('Someone else saved') && one('SELECT word w FROM group_settings').w === 'Conference');
  r = await req('admin', 'POST', '/admin/groups', { version: v(), page_user: '999999', word: 'Region', plural: 'Regions', do: 'save' });
  check('a page opened by somebody else is refused', r.status === 409 && one('SELECT word w FROM group_settings').w === 'Conference');
  r = await post('admin', { do: 'add', new_name: 'Synthetic West' });
  check('a refused add keeps what was typed', r.status === 400 && r.text.includes('You already have that one.') && r.text.includes('value="Synthetic West"'));
  r = await post('admin', { word: 'Region', plural: 'Regions', do: 'save' });
  r = await req('admin', 'GET', '/admin/groups');
  check('the word is used by the menu, the screen and the role', r.text.includes('<h1>Regions</h1>') && one("SELECT name FROM roles WHERE id = 'communicator'").name === 'Region communicator');
  await post('admin', { do: 'save' });
}

async function lists() {
  const mine = addDraft('Synthetic northern draft', N), theirs = addDraft('Synthetic southern draft', S), loose = addDraft('Synthetic untagged draft', null);
  for (const url of ['/admin?kind=all', '/admin/content', '/admin/content?type=all&status=all', '/admin/review', '/admin/my-work', '/admin/calendar']) {
    const r = await req('comm', 'GET', url);
    check(`communicator ${url}: opens, nothing of another conference`, r.status === 200 && r.text.includes('</html>') && !r.text.includes('Synthetic southern') && !r.text.includes('Synthetic untagged'), `${r.status}`);
  }
  check('...and sees theirs, with its name', (await req('comm', 'GET', '/admin?kind=all')).text.includes('Synthetic northern draft'));
  const missing = await req('comm', 'GET', '/admin/drafts/999999');
  for (const id of [theirs, loose]) {
    const r = await req('comm', 'GET', `/admin/drafts/${id}`);
    check('a hidden draft answers like a missing one', r.status === 404 && missing.status === 404);
    const s = await save_('comm', id, { title: 'forged' });
    check('...and cannot be saved', s.status === 404 && draft(id).title !== 'forged', `${s.status}`);
    check('...or published', (await publish('comm', id)).status === 404 && draft(id).status === 'new');
  }
  let r = await req('editor', 'GET', `/admin?kind=all&group=${S}`);
  check('the list filter narrows', r.text.includes('Synthetic southern draft') && !r.text.includes('Synthetic northern draft') && r.text.includes('Conference: Synthetic South'));
  r = await req('editor', 'GET', '/admin?kind=all&group=none');
  check('...and "none" finds the untagged', r.text.includes('Synthetic untagged draft') && !r.text.includes('Synthetic southern draft'));
  r = await req('editor', 'GET', '/admin?kind=all&group=%22%3E<x>');
  check('...and an unknown value is ignored', r.text.includes('Synthetic untagged draft') && r.text.includes('Synthetic southern draft') && !r.text.includes('"><x>'));
  for (const url of [`/admin/content?group=${S}`, `/admin/review?group=${S}`]) {
    const x = await req('editor', 'GET', url);
    check(`${url}: filtered`, x.status === 200 && x.text.includes('Synthetic southern draft') && !x.text.includes('Synthetic northern draft'), `${x.status}`);
  }
  // Editor page: the menu, a move, a forged value.
  r = await req('comm', 'GET', `/admin/drafts/${mine}`);
  check('the editor offers only their conference', r.status === 200 && r.text.includes('name="group"') && r.text.includes('Synthetic North') && !r.text.includes('Synthetic South</option>') && r.text.includes('</html>'));
  let s = await save_('comm', mine, { group: S });
  check('moving it to another conference is refused', s.status >= 400 && draft(mine).group_key === N, `${s.status}`);
  s = await save_('editor', mine, { group: 'forged' });
  check('an unknown one is refused for anyone, never dropped quietly', s.status >= 400 && draft(mine).group_key === N, `${s.status}`);
  s = await save_('editor', mine, { title: 'Synthetic northern draft edited' });
  check('a form without the menu keeps it', s.status === 200 && draft(mine).group_key === N, s.text.slice(0, 200));
  run("UPDATE drafts SET review_state = 'approved', review_version = updated_at WHERE id = ?", mine);
  s = await save_('editor', mine, { group: S });
  check('a move by an editor works and takes the approval back', s.status === 200 && draft(mine).group_key === S && draft(mine).review_state === 'submitted', `${s.status} ${draft(mine).review_state}`);
  await save_('editor', mine, { group: N });
  const made = await req('comm', 'POST', '/api/admin/drafts/new', { kind: 'story' });
  const madeId = Number(made.loc.match(/drafts\/(\d+)/)?.[1]);
  check('a new draft by someone with one conference starts in it', draft(madeId)?.group_key === N, `${made.status} ${made.loc}`);
  return { mine, theirs, madeId };
}

async function writers({ mine }) {
  let r = await publish('comm', mine);
  const slug = draft(mine).slug;
  check('a communicator publishes their own conference’s draft', !!slug && story(slug)?.group_key === N, `${r.status} ${r.loc}`);
  check('...and the draft’s choice is used up', draft(mine).group_key === null);
  r = await req('comm', 'GET', '/admin/published');
  check('their published list shows it', r.text.includes(slug) && r.text.includes('Synthetic North'));
  check('...with the filter', (await req('admin', 'GET', `/admin/published?group=${S}`)).text.includes(slug) === false);
  const rev = story(slug).rev;
  await req('editor', 'POST', '/api/admin/stories/edit', { slug });
  r = await save_('editor', mine, { title: 'Synthetic edited live' });
  await publish('editor', mine);
  check('reload, edit without the menu, publish changes: kept', story(slug).group_key === N && story(slug).title === 'Synthetic edited live' && story(slug).rev > rev, JSON.stringify([story(slug).group_key, story(slug).title]));
  // Bulk edit.
  r = await req('admin', 'POST', '/admin/bulk', { action: 'editstory', step: 'run', slug, tick_date: '1', e_date: '2026-10-02' });
  check('a bulk edit of something else keeps it', story(slug).date === '2026-10-02' && story(slug).group_key === N, `${r.status}`);
  r = await req('admin', 'POST', '/admin/bulk', { action: 'editstory', step: 'run', slug, tick_group: '1', e_group: S });
  check('a bulk edit moves it, and bumps rev', story(slug).group_key === S && story(slug).rev > rev + 1, `${r.status} ${story(slug).group_key}`);
  check('...audited with the field name only', one("SELECT detail FROM audit_log WHERE action = 'story.bulk_edit' ORDER BY id DESC").detail.includes('"group"'));
  check('now it is gone for the communicator of the old one', !(await req('comm', 'GET', '/admin/published')).text.includes(slug) && (await req('comm', 'POST', '/api/admin/stories/edit', { slug })).status === 403);
  await req('admin', 'POST', '/admin/bulk', { action: 'editstory', step: 'run', slug, tick_group: '1', e_group: N });
  // Studio publishes over it and knows nothing of conferences.
  r = await api('/api/publish', PUBLISH, { newsletter: { name: 'Synthetic', issueDate: slug.slice(0, 10) }, stories: [{ ref: 'a', title: slug.slice(11).replaceAll('-', ' '), section: 'news', area: 'conference', author: 'Synthetic Author', body: 'Synthetic Studio text.', photos: [] }] });
  check('Studio publishing over it keeps the conference', r.status === 200 && r.text.includes(`"${slug}"`) && story(slug).group_key === N && story(slug).body.includes('Studio'), `${r.status} ${r.text.slice(0, 200)} ${JSON.stringify(story(slug).group_key)}`);
  // Feeds and pages.
  const feed = async () => JSON.parse((await req(null, 'GET', '/stories.json')).text);
  let j = await feed();
  const entry = j.stories.find((x) => x.id === slug);
  check('/stories.json adds the group, version unchanged', entry?.group?.key === N && entry.group.name === 'Synthetic North' && j.version === 1, JSON.stringify(entry?.group));
  check('...only where one is set', j.stories.filter((x) => x.id !== slug).every((x) => !('group' in x)));
  check('/api/stories has it too', JSON.parse((await api('/api/stories', PUBLISH)).text).stories.find((x) => x.id === slug)?.group?.key === N);
  check('the story page labels it', (await req(null, 'GET', `/stories/${slug}/`)).text.includes('Synthetic North'));
  check('...and its card', (await req(null, 'GET', '/news/')).text.includes('Synthetic North'));
  return slug;
}

async function agent() {
  let r = await api('/api/agent/sections', AGENT);
  const listed = JSON.parse(r.text);
  check('the agent reads the list of groups', listed.group?.values.some((g) => g.key === N && g.name === 'Synthetic North'), r.text.slice(0, 200));
  const send = (over) => api('/api/agent/stories', AGENT, { title: 'Synthetic agent story', body: BODY, section: 'news', area: 'conference', sourceUrl: 'https://synthetic.invalid/post/1', ...over });
  r = await send({ group: N });
  const id = JSON.parse(r.text).id;
  check('the agent sets the group of its draft', draft(id)?.group_key === N, `${r.status} ${r.text.slice(0, 200)}`);
  r = await send({ title: 'Synthetic agent story again' });
  check('...omitted keeps it', draft(id).group_key === N && draft(id).title === 'Synthetic agent story again');
  r = await send({ group: 'forged' });
  check('...an unknown one is 400 bad_group', r.status === 400 && JSON.parse(r.text).error === 'bad_group' && draft(id).group_key === N, `${r.status} ${r.text.slice(0, 200)}`);
  check('...read-back returns it', JSON.parse((await api(`/api/agent/stories/${id}`, AGENT)).text).draft?.group === N);
  r = await send({ group: null });
  check('...null means none', draft(id).group_key === '');
  r = await api('/api/agent/stories/batch', AGENT, { requestId: 'synthetic-groups-batch-1', stories: [{ title: 'Synthetic batch story', body: BODY, section: 'news', area: 'conference', group: S }] });
  check('a batch item takes it', draft(JSON.parse(r.text).results[0].id)?.group_key === S, r.text.slice(0, 200));
}

async function reopen(slug) {
  run('DELETE FROM drafts WHERE slug = ?', slug);
  let r = await api('/api/agent/stories/reopen', AGENT, { slug, requestId: 'synthetic-groups-reopen-1', changes: { title: 'Synthetic reopened' } });
  const id = JSON.parse(r.text).id;
  check('reopen keeps the group', !!id && one('SELECT COALESCE(d.group_key, s.group_key) g FROM drafts d JOIN stories s ON s.slug = d.slug WHERE d.id = ?', id)?.g === N, `${r.status} ${r.text.slice(0, 200)}`);
  run('DELETE FROM drafts WHERE id = ?', id);
  r = await api('/api/agent/stories/reopen', AGENT, { slug, requestId: 'synthetic-groups-reopen-2', changes: { group: S } });
  const two = JSON.parse(r.text).id;
  check('...and can change it in the draft only', draft(two)?.group_key === S && story(slug).group_key === N, `${r.status} ${r.text.slice(0, 200)}`);
  // The live story is theirs, but its closed draft was moved to a conference they are not in: editing must not take it over.
  run("UPDATE drafts SET status = 'rejected', body = 'Synthetic southern words.', updated_at = updated_at + 1 WHERE id = ?", two);
  const before = JSON.stringify(draft(two));
  r = await req('comm', 'POST', '/api/admin/stories/edit', { slug });
  check('editing a live story cannot take over a hidden draft of another conference', JSON.stringify(draft(two)) === before && (await req('comm', 'GET', `/admin/drafts/${two}/notes`)).status === 404, `${r.status} ${r.loc}`);
  r = await req('editor', 'POST', '/api/admin/stories/edit', { slug });
  check('...an Editor still may', draft(two).status === 'in_review' && draft(two).group_key === N, `${r.status} ${r.loc} ${draft(two).status} ${draft(two).group_key}`);
  run('DELETE FROM drafts WHERE id = ?', two);
  // The Review screen keeps its filter from one draft to the next.
  const north = addDraft('Synthetic review north', N);
  r = await req('editor', 'POST', `/api/admin/drafts/${north}/reject`, { version: String(draft(north).updated_at), back: 'review', back_group: N });
  check('Review keeps its conference filter after a step', r.loc.includes(`done=${north}`) && r.loc.includes(`group=${N}`), r.loc);
  const again = addDraft('Synthetic review south', S);
  r = await req('editor', 'POST', `/api/admin/drafts/${again}/reject`, { version: String(draft(again).updated_at), back: 'review', back_group: 'x&e=1' });
  check('...and never carries an unknown one', r.loc.includes(`done=${again}`) && !r.loc.includes('group='), r.loc);
  run('DELETE FROM drafts WHERE id IN (?, ?)', north, again);
}

async function off(slug) {
  setFeature(false);
  await sleep(1300);
  check('off: the screen is 404', (await req('admin', 'GET', '/admin/groups')).status === 404);
  for (const [who, url] of [['admin', '/admin?kind=all'], ['admin', '/admin/content'], ['admin', '/admin/published'], ['admin', '/admin/editors'], ['admin', '/admin/roles'], ['admin', '/admin/calendar']]) {
    const r = await req(who, 'GET', url);
    check(`off ${url}: opens with no menu or word of it`, r.status === 200 && r.text.includes('</html>') && !r.text.includes('name="group"') && !r.text.includes('name="groups"') && !r.text.includes('Synthetic North'), `${r.status}`);
  }
  const feed = JSON.parse((await req(null, 'GET', '/stories.json')).text);
  check('off: feeds and pages say nothing', feed.stories.every((x) => !('group' in x)) && !(await req(null, 'GET', `/stories/${slug}/`)).text.includes('Synthetic North'));
  check('off: the agent list has no groups', !('group' in JSON.parse((await api('/api/agent/sections', AGENT)).text)));
  const r = await api('/api/agent/stories', AGENT, { title: 'Synthetic off story', body: BODY, section: 'news', area: 'conference', group: N });
  check('off: the agent’s group is ignored as an unknown field is', !draft(JSON.parse(r.text).id)?.group_key, r.text.slice(0, 200));
  check('off: stored tags stay', story(slug).group_key === N);
  check('off: a communicator is a Contributor', !(await req('comm', 'GET', '/admin?kind=all')).text.includes('Synthetic southern'));
  setFeature(true);
  await sleep(1300);
}

async function browse(ids) {
  const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || '/opt/node-tools', 'package.json'));
  const { chromium } = require('playwright');
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  for (const [width, scheme] of [[1280, 'light'], [390, 'light'], [360, 'dark']]) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme, javaScriptEnabled: width !== 360 });
    await ctx.addCookies([{ name: '__Host-imc_session', value: PEOPLE.admin.token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    for (const [name, url, wait] of [['settings', '/admin/groups', '.grp-form'], ['list', `/admin?kind=all&group=${N}`, 'select[name=group]'], ['editor', `/admin/drafts/${ids.theirs}`, '#f-group'], ['people', '/admin/editors', 'h1'], ['story', `/stories/${one("SELECT slug FROM stories WHERE group_key = ? AND status = 'live' AND draft = 0 ORDER BY id DESC", N).slug}/`, 'h1']]) {
      await page.goto(BASE + url);
      // The top bar's "Story settings" is what a phone shows; both open the same tab.
      if (name === 'editor' && width !== 360) await page.getByText('Story settings', { exact: true }).first().click();
      if (name === 'people') { const who = page.locator('details:has(input[name="groups"])').filter({ hasText: 'Synthetic communicator' }).first(); await who.locator('summary').first().click().catch(() => {}); await who.scrollIntoViewIfNeeded().catch(() => {}); }
      await page.locator(wait).first().waitFor({ state: 'attached', timeout: 5000 });
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      check(`${width} ${name}: no sideways scroll`, wide <= 0, `${wide}px`);
      if (name === 'settings') {
        const small = await page.locator('.grp-form button:not(.visually-hidden), .grp-form input:not([type=hidden])').evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().height < 43.5).map((e) => e.outerHTML.slice(0, 60)));
        check(`${width} settings: 44px targets`, small.length === 0, small.join());
      }
      if (name === 'editor' && width !== 360) await page.locator('#f-group').scrollIntoViewIfNeeded().catch(() => {});
      if (SHOTS && width !== 360) await page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), fullPage: name === 'settings' || name === 'list' });
    }
    check(`${width}: no script errors`, errors.length === 0, errors.join());
    if (width === 360) {
      // No JavaScript: add one with the keyboard.
      await page.goto(BASE + '/admin/groups');
      await page.fill('input[name="new_name"]', 'Synthetic Keyboard');
      await page.locator('button[value="add"]').press('Enter');
      await page.waitForURL(/n=saved/);
      check('without JavaScript: added by keyboard', !!one("SELECT 1 x FROM site_groups WHERE name = 'Synthetic Keyboard'"));
    }
    await ctx.close();
  }
}

try {
  section('upgrade'); upgrade();
  await load();
  setFeature(true); F.forgetFeatures();
  section('the list'); list();
  section('rules'); rules();
  section('passing on'); passingOn();
  section('rollback'); await rollback();
  if (OLD_ROOT) {
    section('the release before, run on the upgraded database');
    await start(OLD_ROOT);
    const id = addDraft('Synthetic kept by the old release', N);
    let r = await publish('admin', id);
    const slug = draft(id).slug;
    check('it starts and publishes', !!slug, `${r.status} ${r.loc}`);
    check('...without touching the tag it does not know', draft(id).group_key === N && story(slug).group_key === '');
    r = await req('comm', 'GET', '/admin/drafts/' + addDraft('Synthetic for old', N));
    check('...and a Communicator is a Contributor there', r.status === 404, `${r.status}`);
    await stop();
    run('DELETE FROM drafts WHERE id = ?', id);
    run('DELETE FROM stories WHERE slug = ?', slug);
  }
  section('server');
  await start();
  await settings();
  const ids = await lists();
  const slug = await writers(ids);
  await agent();
  await reopen(slug);
  await off(slug);
  section('browser'); await browse(ids);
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
