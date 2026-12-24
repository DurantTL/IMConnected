#!/usr/bin/env node
// Roles and permissions (issue #177): the pure rules, the 041-or-earlier to 042 migration on a database with accounts,
// and an end-to-end matrix over every admin page, API route and action as signed out, Contributor, Editor and
// Administrator against the BUILT server, asserting that the database is unchanged whenever something is refused.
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

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 4621);
const MAIL_PORT = Number(process.env.MAIL_PORT || PORT + 1);
const BASE = `http://localhost:${PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-permissions-'));
const SHOTS = process.env.SHOTS || '';
let fails = 0, passes = 0, server, mail, db, browser;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(100); } return false; }

// ================= (a) the pure rules =================
function unit() {
  const admin = { id: 1, role: 'admin', access: 'contributor' }, editor = { id: 2, role: 'editor', access: 'full' }, writer = { id: 3, role: 'editor', access: 'contributor' };
  const own = { createdBy: 3, source: 'editor', status: 'in_review', everLive: false, scheduled: false, section: 'news' };
  check('levels: admin, full editor, contributor', P.effectiveLevel(admin) === 'admin' && P.effectiveLevel(editor) === 'editor' && P.effectiveLevel(writer) === 'contributor');
  for (const access of ['', 'FULL', 'Full', 'owner', null, undefined]) check(`an editor with access ${JSON.stringify(access)} is a Contributor`, P.effectiveLevel({ id: 3, role: 'editor', access }) === 'contributor');
  for (const actor of [null, undefined, {}, { id: 3, role: 'owner', access: 'full' }, { id: 3, role: '', access: 'full' }, { id: 0, role: 'admin' }, { id: '1', role: 'admin' }, { id: 1, role: 'admin', status: 'disabled' }, { id: 1, role: 'admin', status: 'invited' }]) {
    check(`nobody recognised (${JSON.stringify(actor)}) may do nothing`, P.ACTIONS.every((a) => !P.can(actor, a, own)) && P.draftScope(actor) === 'none' && !P.mayReachPath(actor, '/admin'));
  }
  for (const actor of [admin, editor, writer]) for (const action of ['draft.destroy', 'admin', '', 'toString', 'constructor', '__proto__']) check(`unknown action ${JSON.stringify(action)} is refused (${actor.id})`, !P.can(actor, action, own));
  for (const actor of [admin, editor, writer]) for (const action of [...P.DRAFT_ACTIONS, ...P.STORY_ACTIONS]) check(`${action} without an item is refused (${actor.id})`, !P.can(actor, action) && !P.can(actor, action, null));
  check('administrators may do every action', P.ACTIONS.every((a) => P.can(admin, a, own)));
  check('editors may do everything but admin.manage', P.ACTIONS.every((a) => P.can(editor, a, own) === (a !== 'admin.manage')));
  check('a contributor may only view and edit their own open draft, create, and manage their account', P.ACTIONS.filter((a) => P.can(writer, a, own)).sort().join() === 'account.manage,draft.create,draft.edit,draft.view', P.ACTIONS.filter((a) => P.can(writer, a, own)).join());
  for (const [name, over] of [['another person', { createdBy: 2 }], ['nobody', { createdBy: null }], ['a form submission', { source: 'form' }], ['an agent draft', { source: 'agent' }], ['a studio record', { source: 'studio' }], ['an unknown source', { source: 'x' }], ['ever live', { everLive: true }], ['ever-live unknown', { everLive: undefined }]]) {
    const item = { ...own, ...over };
    check(`a contributor cannot open a draft of ${name}`, !P.can(writer, 'draft.view', item) && !P.can(writer, 'draft.edit', item) && P.decideDraft(writer, 'draft.edit', item) === 'hidden');
  }
  check('a scheduled or closed own draft is read only', !P.can(writer, 'draft.edit', { ...own, scheduled: true }) && !P.can(writer, 'draft.edit', { ...own, status: 'rejected' }) && !P.can(writer, 'draft.edit', { ...own, status: 'published' }) && !P.can(writer, 'draft.edit', { ...own, status: 'odd' }) && P.can(writer, 'draft.view', { ...own, status: 'rejected' }));
  check('decideDraft: forbidden for something they may open', P.decideDraft(writer, 'draft.publish', own) === 'forbidden' && P.decideDraft(writer, 'draft.edit', own) === 'ok' && P.decideDraft(writer, 'draft.view', null) === 'hidden');
  check('storedLevel: only the three roles', P.storedLevel('owner') === null && P.storedLevel('') === null && P.storedLevel('contributor').access === 'contributor' && P.storedLevel('editor').access === 'full');
  check('list scope', P.draftScope(admin) === 'all' && P.draftScope(editor) === 'all' && P.draftScope(writer).own === 3);
  for (const p of ['/admin/editors', '/admin/published', '/admin/bulk', '/admin/audit', '/admin/new-page', '/api/admin/stories/edit', '/api/admin/new', '/api/admin', '/admin/drafts/1/x', '/admin/%65ditors']) check(`a contributor cannot reach ${p}`, !P.mayReachPath(writer, p));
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

// ================= server, mail mock, clients =================
const SECRET = { email: 'private-submitter-7f3@contacts.invalid', phone: '555-0199-7f3', name: 'Privatename Sevenfthree', church: 'Privatechurch 7f3', note: 'agentnote-7f3 private', url: 'https://example.invalid/private-source-7f3', reject: 'rejectnote-7f3', otherTitle: 'SECRETTITLE-7f3' };
const contributorBodies = [];
const sentMail = [], mailText = [];
async function start() {
  mail = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => { try { const j = JSON.parse(body); for (const m of Array.isArray(j) ? j : [j]) { sentMail.push(...m.to); mailText.push(m.text ?? ''); } } catch { /* not json */ } res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"data":[]}'); });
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
  return { status: res.status, loc: res.headers.get('location') ?? '', text };
}

// Everything a refusal must leave untouched (sessions slide their own timestamps, so they are not here).
// Every table is compared except: sessions and users (compared by column below), the audit log and sign-in attempts (a refusal may be
// recorded), one-time challenges, migrations, and the search index's own shadow tables (stories is compared).
const SKIP_TABLES = /^(sqlite_.*|sessions|users|audit_log|login_attempts|webauthn_challenges|schema_migrations|migrations|stories_fts.*)$/;
function snapshot(except) {
  const out = q("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((r) => r.name).filter((t) => t !== except && !SKIP_TABLES.test(t)).map((t) => JSON.stringify(q(`SELECT * FROM ${t}`)));
  out.push(JSON.stringify(q('SELECT id, email, name, role, access, status, notify_submissions FROM users ORDER BY id')));
  const files = [];
  const walk = (d) => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(path.join(d, e.name)) : files.push(path.join(d, e.name)); };
  walk(path.join(scratch, 'uploads')); walk(path.join(scratch, 'media'));
  out.push(files.sort().map((f) => `${f}:${sha(fs.readFileSync(f))}`).join());
  return out.join('\n');
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
let serial = 0;
const BODY = 'Synthetic body text for a permissions test story, long enough to be published.';
/** A fresh draft: kind own (the contributor's), other (an editor's), form, agent, or live (the contributor's, published). */
async function fixture(kind, { photos = 2, status, title } = {}) {
  serial++;
  const now = Date.now();
  const by = kind === 'own' || kind === 'live' ? PEOPLE.writer.id : kind === 'other' ? PEOPLE.editor.id : null;
  const source = kind === 'form' || kind === 'agent' ? kind : 'editor';
  const name = title ?? (kind === 'own' || kind === 'live' ? `Synthetic mine ${serial}` : `${SECRET.otherTitle} ${serial}`);
  const id = Number(run(
    `INSERT INTO drafts (status, source, title, section, area, author, date, body, submitter_name, submitter_email, submitter_phone, submitter_church, agent_note, source_url, reject_note, created_at, created_by, updated_at)
     VALUES (?, ?, ?, 'news', 'conference', 'Synthetic Author', '2026-10-01', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    status ?? (source === 'editor' ? 'in_review' : 'new'), source, name, BODY,
    ...(kind === 'form' ? [SECRET.name, SECRET.email, SECRET.phone, SECRET.church] : [null, null, null, null]),
    kind === 'agent' ? SECRET.note : null, kind === 'agent' ? SECRET.url + serial : null, status === 'rejected' ? SECRET.reject : null, now, by, now,
  ).lastInsertRowid);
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
    { name: 'replace', fields: (d) => { const f = new FormData(); f.set('version', ver(d.id)); f.set('op', `replace:${d.photoIds[0] ?? 999999}`); f.set(`replacement_${d.photoIds[0] ?? 999999}`, new Blob([PNG], { type: 'image/png' }), 'y.png'); return f; } },
  ],
};
const WRITER_ALLOWED = new Set(['save', 'preview', 'upload', 'up', 'down', 'lead', 'delete', 'move', 'replace']);

async function actionMatrix() {
  for (const [action, cases] of Object.entries(ACTION_CASES)) {
    for (const c of cases) for (const who of WHO) for (const kind of KINDS) {
      const d = await fixture(kind);
      c.prepare?.(d);
      const fields = c.fields(d);
      const before = snapshot();
      const r = await req(who === 'out' ? null : who, 'POST', `/api/admin/drafts/${d.id}/${action}`, fields, { Accept: 'application/json' });
      const changed = snapshot() !== before;
      const label = `${who} ${c.name} on ${kind}: ${r.status} ${r.loc} ${r.text.slice(0, 120)}`;
      const refused = (status) => check(`refused ${status} and unchanged: ${who} ${c.name} on ${kind}`, r.status === status && !changed, label + (changed ? ' CHANGED' : ''));
      if (who === 'out') refused(401);
      else if (who === 'writer') {
        if (kind !== 'own') refused(404);
        else if (!WRITER_ALLOWED.has(c.name)) refused(403);
        else check(`allowed: writer ${c.name} on own`, (r.status === 200 || r.status === 303) && changed === !c.readOnly && !r.loc.includes('e='), label);
      } else if (kind === 'live') {
        check(`closed draft: ${who} ${c.name} on live is not a permission refusal and publishes nothing new`, ![401, 403, 404].includes(r.status) && (action === 'preview' ? r.status === 200 : !changed), label);
      } else {
        check(`allowed: ${who} ${c.name} on ${kind}`, (r.status === 200 || r.status === 303) && !r.loc.includes('e=') && changed === !c.readOnly, label);
      }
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
  const own = await fixture('own'), other = await fixture('other'), live = await fixture('live');
  const layout = JSON.stringify([{ id: 'a', type: 'divider' }]);
  const editorsLayout = Number(run('INSERT INTO editor_layouts(user_id, name, blocks, created_at) VALUES (?, ?, ?, ?)', PEOPLE.editor.id, SECRET.otherTitle, layout, Date.now()).lastInsertRowid);
  const s = (out, writer, editor, admin) => ({ out, writer, editor, admin });
  const all = (out, x) => s(out, x, x, x);
  const adminOnly = s('login', 403, 403, 200);
  const PAGES = {
    'admin/index.astro': ['/admin', all('login', 200)],
    'admin/announcements.astro': ['/admin/announcements', all('login', 200)],
    'admin/events.astro': ['/admin/events', all('login', 200)],
    'admin/drafts/index.astro': ['/admin/drafts', all('login', 302)],
    'admin/drafts/[id].astro': [`/admin/drafts/${own.id}`, all('login', 200)],
    'admin/account.astro': ['/admin/account', all('login', 200)],
    'admin/2fa/index.astro': ['/admin/2fa', all('login', 302)],
    // Existing behaviour, not a role: someone with no second factor may enroll, someone who has one may not.
    'admin/2fa/setup.astro': ['/admin/2fa/setup', s('login', 200, 403, 403)],
    'admin/login.astro': ['/admin/login', s(200, 302, 302, 302)],
    'admin/invite/[token].astro': ['/admin/invite/not-a-real-token', all(404, 404)],
    'admin/oauth/[provider]/index.ts': ['/admin/oauth/google', null],
    'admin/oauth/[provider]/callback.ts': ['/admin/oauth/google/callback', null],
    'admin/published.astro': ['/admin/published', s('login', 403, 200, 200)],
    'admin/editors.astro': ['/admin/editors', s('login', 403, 200, 200)],
    'admin/bulk.astro': ['/admin/bulk', s('login', 403, 302, 302)],
    'admin/audit.astro': ['/admin/audit', adminOnly],
    'admin/backups.astro': ['/admin/backups', adminOnly],
    'admin/homepage.astro': ['/admin/homepage', adminOnly],
    'admin/homepage/preview.astro': ['/admin/homepage/preview', s('login', 403, 403, 303)], // a GET goes back to the editor
    'admin/navigation.astro': ['/admin/navigation', adminOnly],
    'admin/header-footer.astro': ['/admin/header-footer', adminOnly],
    'admin/issues.astro': ['/admin/issues', adminOnly],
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

  const API = {
    'api/admin/[...path].ts': [['GET', '/api/admin/nothing', null, s(401, 403, 404, 404)], ['POST', '/api/admin/nothing', { a: '1' }, s(401, 403, 404, 404)]],
    'api/admin/drafts/new.ts': [['POST', '/api/admin/drafts/new', { kind: 'event' }, s(401, 303, 303, 303), true]],
    'api/admin/drafts/[id]/[action].ts': [], // the action matrix above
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
    'api/admin/layouts.ts': [
      ['GET', '/api/admin/layouts', null, all(401, 200)],
      ['POST', '/api/admin/layouts', { op: 'save', name: 'Synthetic layout', blocks: layout }, s(401, 201, 201, 201), true],
      ['POST', '/api/admin/layouts', { op: 'delete', id: String(editorsLayout) }, s(401, 404, 'owner', 404)],
    ],
    'api/admin/stories/edit.ts': [['POST', '/api/admin/stories/edit', { slug: live.slug }, s(401, 403, 303, 303), true]],
    'api/admin/stories/unpublish.ts': [['POST', '/api/admin/stories/unpublish', { slug: live.slug }, s(401, 403, 303, 303), true]],
    'api/admin/passkeys/options.ts': [['POST', '/api/admin/passkeys/options', {}, null]],
    'api/admin/passkeys/login/options.ts': [['POST', '/api/admin/passkeys/login/options', {}, null]],
    'api/admin/passkeys/register/options.ts': [['POST', '/api/admin/passkeys/register/options', {}, null]],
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
  for (const url of ['/admin/navigation', '/admin/homepage', '/admin/homepage/preview', '/admin/header-footer', '/admin/issues', '/admin/audit', '/admin/backups', '/admin/editors']) {
    for (const who of ['writer', 'editor']) {
      const before = snapshot();
      const r = await req(who, 'POST', url, { action: 'role', id: String(PEOPLE.writer.id), role: 'admin', version: '0' });
      check(`${who} POST ${url} is 403 and unchanged`, r.status === 403 && snapshot() === before, `${r.status}`);
    }
  }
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
  return { pages: Object.keys(PAGES), api: Object.keys(API) };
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
    'api/admin/[...path].ts': 'ALL', 'api/admin/drafts/new.ts': 'POST', 'api/admin/drafts/[id]/[action].ts': 'POST', 'api/admin/drafts/[id]/revisions.ts': 'ALL,GET,POST',
    'api/admin/photos/[id].ts': 'GET', 'api/admin/layouts.ts': 'ALL,GET,POST', 'api/admin/stories/edit.ts': 'POST', 'api/admin/stories/unpublish.ts': 'POST', 'api/admin/logout.ts': 'POST',
    'api/admin/passkeys/options.ts': 'POST', 'api/admin/passkeys/login/options.ts': 'POST', 'api/admin/passkeys/register/options.ts': 'POST',
    'admin/oauth/[provider]/index.ts': 'GET', 'admin/oauth/[provider]/callback.ts': 'GET',
  };
  const wrong = files.filter((f) => f.endsWith('.ts')).filter((f) => {
    const text = fs.readFileSync(path.join(ROOT, 'src/pages', f), 'utf8');
    const found = [...text.matchAll(/export\s+(?:const|let|var|async\s+function|function)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ALL)\b/g)].map((m) => m[1]).sort().join();
    return found !== METHODS[f] || /export\s*(\*|\{)/.test(text);
  });
  check('every admin route exports only the HTTP methods the matrix covers', wrong.length === 0, wrong.join());
  const src = fs.readFileSync(path.join(ROOT, 'src/pages/api/admin/drafts/[id]/[action].ts'), 'utf8');
  const actions = [.../const ACTIONS[^=]*= \{([^}]*)\}/.exec(src)[1].matchAll(/(\w+): '/g)].map((m) => m[1]);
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
async function shots() {
  fs.mkdirSync(SHOTS, { recursive: true });
  const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || '/opt/node-tools', 'package.json'));
  const { chromium } = require('playwright');
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
  const own = await fixture('own', { title: 'Synthetic church picnic recap', photos: 0 });
  const pages = [['contributor-dashboard', 'writer', '/admin'], ['contributor-editor', 'writer', `/admin/drafts/${own.id}`], ['contributor-account', 'writer', '/admin/account'], ['admin-editors', 'admin', '/admin/editors']];
  for (const [name, who, url] of pages) for (const width of [390, 1280]) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, bypassCSP: true });
    await ctx.addCookies([{ name: '__Host-imc_session', value: PEOPLE[who].token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    run('UPDATE drafts SET title = ? WHERE id = ?', 'Synthetic church picnic recap', own.id);
    await page.goto(BASE + url, { waitUntil: 'networkidle' });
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
  leaks();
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
