#!/usr/bin/env node
// Issue #181: workflow emails, and coming back to the page you were going to after signing in. (1) Migration 048 and the
// pure rules, (2) against the BUILT server with a local mock of the email service: every event and non-event, who gets
// each one, the settings, races, the service failing, hanging, refusing or not configured, hostile titles, what the
// emails and logs hold, (3) sign-in return for password + code, recovery code, first-time setup, Google and Microsoft,
// with a table of hostile return addresses, and (4) in a real browser: passkeys, My account without JavaScript, axe,
// 390 and 1280px. Throwaway DATA_DIR, synthetic data only, no real email and no real Google or Microsoft.
//   npm run build
//   node scripts/test-workflow-emails.mjs     # from the repo root; PORT (default 5501; also uses PORT+1 and PORT+2)
// Optional: SHOTS=<folder> saves screenshots. PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1, AXE_JS.
// NO_BROWSER=1 skips part (4). OLD_ROOT=<built checkout of the version before this one> also rolls back to it and
// forward again on the same data.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { hashPassword } from '../src/lib/auth/password.ts';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 5501);
const MAIL_PORT = PORT + 1;
const OIDC_PORT = PORT + 2;
const BASE = `http://localhost:${PORT}`;
const OIDC = `http://localhost:${OIDC_PORT}`;
const SHOTS = process.env.SHOTS || '';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-workflow-mail-'));
const AUTH_SECRET = 'synthetic-workflow-mail-' + 's'.repeat(40);
const TENANT = '11111111-2222-4333-8444-555555555555';
const OID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
let passes = 0, fails = 0, server, oidc, db, browser, vite;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ================= the mock email service =================
const mails = [];
/** address -> 'fail' | 'hang' | 'limit' (429 once) | 'limit-always' | 'limit-long' (429, Retry-After 30) | 'limit-slow' (429 after 7 s). '*' applies to everyone. */
let mailModes = {};
let mailDelay = 0;
let mailServer;
function startMail() {
  mailServer = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    let m;
    try { m = JSON.parse(raw); } catch { m = {}; }
    const list = Array.isArray(m) ? m : [m];
    const to = list[0]?.to?.[0] ?? '';
    const mode = mailModes[to] ?? mailModes['*'];
    for (const one of list) mails.push({ ...one, to: one.to?.[0] ?? '', all: one.to ?? [], url: req.url, mode: mode ?? 'ok', at: Date.now(), raw });
    if (mode === 'hang') return; // never answered
    if (mode === 'limit') { delete mailModes[to]; res.writeHead(429, { 'retry-after': '1' }); return res.end('{}'); }
    if (mode === 'limit-always' || mode === 'limit-long') { res.writeHead(429, { 'retry-after': mode === 'limit-long' ? '30' : '1' }); return res.end('{}'); }
    if (mode === 'limit-slow') { await sleep(7000); res.writeHead(429, { 'retry-after': '1' }); return res.end('{}'); }
    if (mailDelay) await sleep(mailDelay);
    res.writeHead(mode === 'fail' ? 500 : 200, { 'Content-Type': 'application/json' });
    res.end('{"id":"mock"}');
  });
  return new Promise((r) => mailServer.listen(MAIL_PORT, r));
}
function stopMail() {
  mailServer.closeAllConnections();
  return new Promise((r) => mailServer.close(r));
}
/** Wait until no new message has arrived for `quiet` ms (queued messages are sent 1 s apart). */
async function settle(quiet = 1500) {
  let n = -1;
  while (n !== mails.length) { n = mails.length; await sleep(quiet); }
}
const KIND = { 'Ready for review': 'review', 'Changes requested': 'changes', Approved: 'approved', 'Assigned to you': 'assigned' };
const kindOf = (m) => KIND[String(m.subject).split(':')[0]] ?? 'other';
const workflowMails = (list) => list.filter((m) => kindOf(m) !== 'other');
const who = (email) => email.split('@')[0];
const summary = (list) => workflowMails(list).map((m) => `${kindOf(m)}:${who(m.to)}`).sort().join(' ');

// ================= server, people, drafts =================
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const PEOPLE = {};
const emailOf = (name) => `${name}@synthetic.invalid`;
const token = () => randomBytes(32).toString('base64url');
function person(name, access, sections = [], { role = 'editor', status = 'active', second = 'totp' } = {}) {
  const now = Date.now();
  const id = Number(run('INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', emailOf(name), `Synthetic ${name}`, role, access, status, now, now, now).lastInsertRowid);
  for (const s of sections) run('INSERT INTO user_sections (user_id, section) VALUES (?, ?)', id, s);
  if (second === 'totp') run('INSERT INTO totp_credentials (user_id, secret_enc, confirmed_at, created_at) VALUES (?, ?, ?, ?)', id, 'not-a-real-secret', now, now);
  if (second === 'passkey') run("INSERT INTO passkeys (id, user_id, public_key, device_name, created_at) VALUES (?, ?, 'x', 'Synthetic key', ?)", `synthetic-${name}`, id, now);
  const t = token();
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', createHash('sha256').update(t).digest('hex'), id, now, now, now + 6 * 86400000, now);
  PEOPLE[name] = { id, token: t };
  return id;
}

const baseEnv = () => ({
  ...process.env, EMAIL_CONFIRM_SECRET: 'z'.repeat(40), HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: scratch, SITE_URL: BASE, AUTH_SECRET, TRUST_PROXY: 'true',
  AGENT_API_TOKEN: 'made-up-agent-token-' + 'w'.repeat(24), PUBLISH_TOKEN: 'made-up-publish-token-' + 'w'.repeat(24),
  GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', NO_PROXY: 'localhost,127.0.0.1', NODE_ENV: 'production',
  RESEND_API_KEY: 'mock-resend-key', EMAIL_FROM: 'IMConnected <noreply@example.test>', EMAIL_API_URL: `http://localhost:${MAIL_PORT}/emails`,
  SCHEDULE_CHECK_MS: '500', OAUTH_TEST_ENDPOINTS: '1',
  GOOGLE_CLIENT_ID: 'mock google+client:id%1', GOOGLE_CLIENT_SECRET: 'mock+google secret:%s/x',
  MICROSOFT_CLIENT_ID: 'mock ms+client:id%2', MICROSOFT_CLIENT_SECRET: 'mock+ms secret:%s/y', MICROSOFT_TENANT_ID: TENANT,
  OAUTH_GOOGLE_AUTH_URL: `${OIDC}/google/authorize`, OAUTH_GOOGLE_TOKEN_URL: `${OIDC}/google/token`, OAUTH_GOOGLE_ISSUER: `${OIDC}/google`,
  OAUTH_MICROSOFT_AUTH_URL: `${OIDC}/microsoft/authorize`, OAUTH_MICROSOFT_TOKEN_URL: `${OIDC}/microsoft/token`, OAUTH_MICROSOFT_ISSUER: `${OIDC}/microsoft`,
});
async function startServer(env = baseEnv(), root = ROOT) {
  server = spawn(process.execPath, ['--require', path.join(ROOT, 'scripts/test-dns-preload.cjs'), 'dist/server/entry.mjs'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => logs.push(String(d)));
  server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 100; i++) { try { await fetch(BASE + '/admin/login'); return true; } catch { await sleep(200); } }
  throw new Error('the server did not start');
}
async function stopServer() {
  const done = new Promise((r) => server.once('exit', r));
  server.kill();
  await done;
}

async function req(name, method, url, fields, headers = {}) {
  const h = { ...headers };
  if (name) h.Cookie = `__Host-imc_session=${PEOPLE[name].token}`;
  if (method !== 'GET') h.Origin = BASE;
  let body;
  if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' });
  return { status: res.status, loc: res.headers.get('location') ?? '', text: await res.text() };
}

const BODY = 'Synthetic BODYMARKER text for a workflow email test story, long enough to be published by anyone allowed to.';
let serial = 0;
function draft({ by = 'writer', source = 'editor', section = 'news', title, review, assignee = null, additional = null } = {}) {
  serial++;
  const now = Date.now() + serial;
  return Number(run(
    `INSERT INTO drafts (status, source, title, section, area, author, date, body, created_at, created_by, updated_at, review_state, assignee_id, additional_sections,
       submitter_name, submitter_email, submitter_phone)
     VALUES (?, ?, ?, ?, ?, 'Synthetic Author', '2026-10-01', ?, ?, ?, ?, ?, ?, ?, 'SUBMITTERMARKER Person', 'submitter-marker@example.test', '555-0142')`,
    source === 'editor' ? 'in_review' : 'new', source, title ?? `Synthetic draft ${serial}`, section, section === 'news' ? 'conference' : section === 'youth' ? 'youth' : '', BODY, now,
    by ? PEOPLE[by].id : null, now, review ?? (source === 'editor' ? 'draft' : 'submitted'), assignee ? PEOPLE[assignee].id : null, additional ? JSON.stringify(additional) : '[]',
  ).lastInsertRowid);
}
const row = (id) => one('SELECT * FROM drafts WHERE id = ?', id);
const act = (name, id, action, extra = {}, version = row(id).updated_at) => req(name, 'POST', `/api/admin/drafts/${id}/${action}`, { version: String(version), ...extra });
const notesUrl = (id) => `/admin/drafts/${id}/notes`;
const assign = (name, id, assignee, due = '', version = row(id).work_version) =>
  req(name, 'POST', notesUrl(id), { op: 'assign', work_version: String(version), assignee: assignee === null ? '' : assignee === 'keep' ? 'keep' : String(PEOPLE[assignee]?.id ?? assignee), due });

/** Run one action and check exactly which workflow emails it caused (by kind and recipient). */
async function expect(name, expected, fn, ok = (r) => r.status === 303 && !r.loc.includes('e=')) {
  await settle(100);
  const mark = mails.length;
  const r = await fn();
  if (ok) check(`${name}: the action itself answers as expected`, ok(r), `${r?.status} ${r?.loc}`);
  await settle(expected ? 1500 : 900);
  const got = summary(mails.slice(mark));
  const want = expected.split(' ').filter(Boolean).sort().join(' ');
  check(`${name}: ${want || 'no email'}`, got === want, `got "${got}"`);
  return mails.slice(mark);
}
const REVIEWERS_NEWS = 'review:admin review:editor review:editor2 review:keyed review:newsed';

// ================= (1) migration and pure rules =================
function migration() {
  const dir = path.join(scratch, 'm048');
  const d = openDatabase(dir);
  const all = readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations'));
  runMigrations(d, all.filter((m) => m.name < '047'));
  d.prepare("INSERT INTO users (email, name, role, access, status, notify_submissions, created_at, updated_at) VALUES ('a@synthetic.invalid', 'a', 'editor', 'full', 'active', 0, 1, 1), ('b@synthetic.invalid', 'b', 'admin', 'full', 'active', 1, 1, 1)").run();
  const before = JSON.stringify(d.prepare('SELECT id, email, role, access, status, notify_submissions FROM users ORDER BY id').all());
  check('migration 048 applies on a populated database', runMigrations(d, all).includes('048_workflow_emails.sql'));
  check('...the existing submission-email choice is kept', JSON.stringify(d.prepare('SELECT id, email, role, access, status, notify_submissions FROM users ORDER BY id').all()) === before);
  check('...and the four new settings are on', d.prepare('SELECT COUNT(*) n FROM users WHERE notify_review = 1 AND notify_changes = 1 AND notify_approved = 1 AND notify_assigned = 1').get().n === 2);
  d.close();
}

async function pure() {
  const R = await vite.ssrLoadModule('/src/lib/sign-in-return.ts');
  const E = await vite.ssrLoadModule('/src/lib/email.ts');
  for (const [raw, want] of [
    ['/admin', '/admin'], ['/admin/', '/admin'], ['/admin/drafts/7', '/admin/drafts/7'], ['/admin/drafts/007/', '/admin/drafts/7'], ['/admin/drafts/7?n=saved&next=//x.invalid', '/admin/drafts/7'],
    ['/admin/drafts/7/notes', '/admin/drafts/7/notes'], ['/admin/my-work', '/admin/my-work'], ['/admin/account?oauth=linked', '/admin/account'], ['/admin/issues?issue=12', '/admin/issues?issue=12'],
    ['/admin?q=harvest&status=all&junk=//x.invalid', null], ['/admin/published?sort=event&x=https://x.invalid', '/admin/published?sort=event'], ['/admin/announcements?kind=story', '/admin/announcements'],
  ]) {
    const got = R.safeDestination(raw);
    if (want !== null) check(`return address ${raw} is rebuilt as ${want}`, got === want, String(got));
    else check(`return address ${raw} keeps no foreign value`, !!got && got.startsWith('/admin') && !got.includes('invalid'), String(got));
  }
  const hostile = [
    'https://evil.invalid/admin', 'http://evil.invalid', '//evil.invalid', '//evil.invalid/admin', '/\\evil.invalid', '\\\\evil.invalid', '/admin\\@evil.invalid', '/admin/drafts/1\\..\\x',
    '/%2f%2fevil.invalid', '/admin/%2e%2e/api', '/admin/drafts/1%2F..', '/admin%00', '%2Fadmin', '/admin/drafts/1\n', '/admin/drafts/1\r\nSet-Cookie: x=1', '/admin\t', '/admin ', ' /admin', '\u0000/admin',
    '/admin//evil.invalid', '/admin/..', '/admin/../x', '/admin/drafts/1/..', '/admin/drafts/', '/admin/drafts/abc', '/admin/drafts/1/notes/x', '/admin/drafts/1234567890123', '/administrator', '/adminx',
    '/admin/login', '/admin/2fa', '/admin/2fa/setup', '/admin/oauth/google', '/admin/invite/abc', '/admin/bulk', '/admin/homepage/preview', '/api/admin/drafts/1/publish', '/api/admin/logout', '/', '/submit/',
    'admin', 'javascript:alert(1)', '/admin#//evil.invalid', '/admin/drafts/1?' + 'a'.repeat(2000), '', null, undefined, 7, ['/admin'], '/admin/ｄrafts/1',
  ];
  const let_through = hostile.filter((h) => R.safeDestination(h) !== null);
  check(`${hostile.length} hostile or unlisted return addresses are all refused`, let_through.length === 0, JSON.stringify(let_through));
  const messy = E.mailTitle('A\r\nBcc: x@evil.invalid\u2028B\u0085\u202eC\u0000');
  check('a title becomes one line with no control or direction characters', messy === 'A Bcc: x@evil.invalid B C', JSON.stringify(messy));
  check('a very long title is cut, an empty one named', [...E.mailTitle('x'.repeat(500))].length === 150 && E.mailTitle(' \n ') === 'Untitled story');
}

// ================= (2) events =================
function people() {
  person('admin', 'full', [], { role: 'admin' });
  person('editor', 'full');
  person('editor2', 'full');
  person('newsed', 'section', ['news']);
  person('youthed', 'section', ['youth']);
  person('writer', 'contributor');
  person('writer2', 'contributor');
  person('keyed', 'full', [], { second: 'passkey' });
  person('invited', 'full', [], { status: 'invited' });
  person('disabled', 'full', [], { status: 'disabled' });
  person('nofactor', 'full', [], { second: '' });
  // The public form's existing new-submission email is not what is being tested here.
  run('UPDATE users SET notify_submissions = 0');
}

async function events() {
  let id = draft({ title: 'Synthetic harvest day' });
  let got = await expect('a writer sends a news draft for review', REVIEWERS_NEWS, () => act('writer', id, 'submit'));
  check('...one separate message each, to one address, not the batch endpoint', got.every((m) => m.all.length === 1 && !m.url.endsWith('/batch')) && new Set(got.map((m) => m.to)).size === got.length);
  check('...each holds the title, what happened and the draft’s link', got.every((m) => m.subject === 'Ready for review: Synthetic harvest day' && m.text.includes('A draft was sent for review.') && m.text.includes(`${BASE}/admin/drafts/${id}\n`) && m.html.includes(`href="${BASE}/admin/drafts/${id}"`)));
  await expect('taking it back', '', () => act('writer', id, 'withdraw'));
  await expect('sending it again within 15 minutes emails nobody a second time', '', () => act('writer', id, 'submit'));
  got = await expect('a reviewer approves it', 'approved:writer', () => act('editor', id, 'approve'));
  check('...the approval says publishing is separate', got[0]?.text.includes('Approving does not publish it.'));
  await expect('approving an approved draft again', '', () => act('editor2', id, 'approve'));
  await expect('a stale approve button', '', () => act('editor', id, 'approve', {}, 1), (r) => r.loc.includes('e=conflict'));
  got = await expect('changes requested', 'changes:writer', () => act('editor', id, 'changes', { review_note: 'NOTEMARKER please add the date.' }));
  check('...says a note is waiting and never includes it', got[0]?.text.includes('note is waiting') && !JSON.stringify(got).includes('NOTEMARKER'));
  await expect('changes requested again before it came back', '', () => act('editor', id, 'changes', { review_note: 'x' }), (r) => r.loc.includes('e='));
  await expect('sent again after changes were requested: the reviewers hear again', REVIEWERS_NEWS, () => act('writer', id, 'submit'));
  await expect('...and a second round of changes emails the writer again', 'changes:writer', () => act('editor', id, 'changes', { review_note: 'Synthetic' }));
  await expect('changes requested with no note is refused', '', () => act('editor', draft({ review: 'submitted' }), 'changes', { review_note: '  ' }), (r) => r.loc.includes('e='));
  await expect('a writer cannot approve', '', () => act('writer', draft({ review: 'submitted' }), 'approve'), (r) => r.status === 403);
  await expect('an incomplete draft cannot be sent', '', () => act('writer', draft({ title: '' }), 'submit'), (r) => r.loc.includes('e=review_incomplete'));
  await expect('a stale submit', '', () => act('writer', draft(), 'submit', {}, 1), (r) => r.loc.includes('e=conflict'));

  id = draft({ title: 'Synthetic youth rally', section: 'youth', by: 'writer' });
  await expect('a youth draft reaches the youth section editor, not the news one', 'review:admin review:editor review:editor2 review:keyed review:youthed', () => act('writer', id, 'submit'));
  id = draft({ additional: ['youth'] });
  await expect('an additional section gives its editor nothing', REVIEWERS_NEWS, () => act('writer', id, 'submit'));
  id = draft({ by: 'editor' });
  await expect('an editor who submits their own draft is not emailed about it', 'review:admin review:editor2 review:keyed review:newsed', () => act('editor', id, 'submit'));
  await expect('...nor about approving their own', '', () => act('editor', id, 'approve'));
  id = draft({ by: 'editor' });
  await expect('(submit by the creator)', 'review:admin review:editor2 review:keyed review:newsed', () => act('editor', id, 'submit'));
  await expect('another person approves: the creator hears', 'approved:editor', () => act('admin', id, 'approve'));
  // Approved, taken back, changed and sent again: the reviewers think it is settled, so they must hear.
  id = draft();
  await expect('(submit)', REVIEWERS_NEWS, () => act('writer', id, 'submit'));
  await expect('(taken back before anyone answered)', '', () => act('writer', id, 'withdraw'));
  await expect('...sent again: nobody is told twice', '', () => act('writer', id, 'submit'));
  await expect('(approve)', 'approved:writer', () => act('editor', id, 'approve'));
  await expect('(taken back after the approval)', '', () => act('writer', id, 'withdraw'));
  await expect('...sent again: the reviewers hear', REVIEWERS_NEWS, () => act('writer', id, 'submit'));

  // Opening a draft is not enough to be told it waits for review: the person must be able to publish it.
  id = draft({ by: 'writer' });
  await expect('an editor sends a writer’s draft for review: the writer, who can open but not publish it, is not told', 'review:admin review:editor2 review:keyed review:newsed', () => act('editor', id, 'submit'));
  id = draft({ by: 'youthed', section: 'news' });
  await expect('a section editor’s own draft outside their section: they are not told either', 'review:admin review:editor2 review:keyed review:newsed', () => act('editor', id, 'submit'));

  for (const source of ['form', 'agent']) {
    id = draft({ by: null, source, review: 'submitted' });
    await expect(`approving a ${source} draft (no creator account)`, '', () => act('editor', id, 'approve'));
    await expect(`changes requested on a ${source} draft`, '', () => act('editor', id, 'changes', { review_note: 'Synthetic note' }));
  }
  id = draft({ review: 'submitted' });
  run("UPDATE drafts SET slug = ?, published_at = 1 WHERE id = ?", `synthetic-was-live-${id}`, id);
  await expect('a creator who can no longer open the draft is not told', '', () => act('editor', id, 'approve'));
  id = draft({ by: 'writer2', review: 'submitted' });
  run("UPDATE users SET status = 'disabled' WHERE id = ?", PEOPLE.writer2.id);
  await expect('a disabled creator is not told', '', () => act('editor', id, 'approve'));
  run("UPDATE users SET status = 'active' WHERE id = ?", PEOPLE.writer2.id);

  id = draft({ review: 'submitted' });
  run('UPDATE drafts SET publish_at = ?, publish_at_by = ? WHERE id = ?', Date.now() + 9e8, PEOPLE.editor.id, id);
  await expect('changes requested on a scheduled draft: one email', 'changes:writer', () => act('editor', id, 'changes', { review_note: 'Synthetic note' }));
  id = draft({ review: 'draft' });
  run('UPDATE drafts SET publish_at = ?, publish_at_by = ? WHERE id = ?', Date.now() + 9e8, PEOPLE.editor.id, id);
  await expect('a refused submit (scheduled)', '', () => act('writer', id, 'submit'), null);
  section('review events');
}

async function assignments() {
  let id = draft({ title: 'Synthetic assignment' });
  let got = await expect('assigning the writer their own draft', 'assigned:writer', () => assign('editor', id, 'writer'));
  check('...title, what happened and the link only', got[0]?.subject === 'Assigned to you: Synthetic assignment' && got[0].text.includes('A draft was assigned to you.') && got[0].text.includes(`${BASE}/admin/drafts/${id}\n`));
  await expect('only the due date changes', '', () => assign('editor', id, 'writer', '2027-05-01'));
  await expect('the assignee is kept', '', () => assign('editor', id, 'keep', '2027-05-02'));
  await expect('nothing changes', '', () => assign('editor', id, 'writer', '2027-05-02'));
  await expect('a stale assignment is refused', '', () => assign('editor', id, 'admin', '', 0), (r) => r.status === 409);
  await expect('a bad due date is refused', '', () => assign('editor', id, 'admin', 'tomorrow'), (r) => r.status === 400);
  await expect('a person who cannot work on it is refused', '', () => assign('editor', id, 'writer2'), (r) => r.status === 400);
  await expect('a writer cannot assign', '', () => assign('writer', id, 'admin'), (r) => r.status === 403);
  await expect('handing back', '', () => req('writer', 'POST', notesUrl(id), { op: 'hand_back', work_version: String(row(id).work_version) }));
  await expect('assigned again after handing it back: they hear again', 'assigned:writer', () => assign('editor', id, 'writer'));
  await expect('reassigned: only the new person', 'assigned:newsed', () => assign('editor', id, 'newsed'));
  await expect('back to someone already told', '', () => assign('editor', id, 'writer'));
  await expect('assigning yourself', '', () => assign('editor', id, 'editor'));
  await expect('setting it to nobody', '', () => assign('editor', id, null));
  await expect('assigning a passkey-only editor', 'assigned:keyed', () => assign('editor', id, 'keyed'));
  await expect('an editor who has not set up sign-in gets nothing', '', () => assign('editor', id, 'nofactor'));
  await expect('a note is added', '', () => req('editor', 'POST', notesUrl(id), { op: 'note', note: 'NOTEMARKER private' }));
  section('assignment events');
}

async function nonEvents() {
  const mark = mails.length;
  const A = draft({ by: 'editor', assignee: 'writer2' });
  const B = draft({ by: 'writer', review: 'submitted' });
  let r = await req('editor', 'POST', `/api/admin/drafts/${A}/save`, { version: String(row(A).updated_at), title: 'Saved again', section: 'news', area: 'conference', body: BODY, author: 'Synthetic Author', date: '2026-10-01' });
  check('a save works', r.status === 200, r.text.slice(0, 200));
  r = await act('editor', A, 'publish');
  check('publish works', r.loc.includes('n=published'), r.loc);
  const slug = row(A).slug;
  r = await req('editor', 'POST', '/api/admin/stories/edit', { slug });
  check('a person reopening a live story works', r.status === 303, `${r.status} ${r.loc}`);
  r = await req('editor', 'POST', '/api/admin/stories/unpublish', { slug });
  check('unpublish works', r.status === 303, `${r.status} ${r.loc}`);
  r = await act('editor', B, 'reject');
  check('reject works', r.loc.includes('n=rejected'), r.loc);
  r = await act('editor', B, 'restore');
  check('restore works (it waits for review again)', r.loc.includes('n=restored'), r.loc);
  const bulk = async (action, ids, extra = {}) => {
    const p = new URLSearchParams({ action, step: 'run', ...extra });
    for (const id of ids) { p.append('id', String(id)); p.append(`v_${id}`, String(row(id).updated_at)); }
    return req('editor', 'POST', '/admin/bulk', p);
  };
  const C = draft({ by: 'writer', review: 'submitted' }), D = draft({ by: 'writer', review: 'submitted' }), E = draft({ by: 'writer', review: 'submitted' });
  await act('editor', C, 'approve');
  await settle();
  const after = mails.length;
  r = await bulk('edit', [C], { tick_section: '1', e_section: 'youth|youth' });
  check('a bulk section move (ends the approval) works', r.status === 200 && row(C).section === 'youth', `${r.status} ${row(C).section}`);
  r = await bulk('publish', [D]);
  check('bulk publish works', r.status === 200 && row(D).status === 'published', row(D).status);
  r = await bulk('reject', [E]);
  check('bulk reject works', r.status === 200 && row(E).status === 'rejected', row(E).status);
  const F = draft({ by: 'writer', review: 'submitted' });
  run('UPDATE drafts SET publish_at = ?, publish_at_by = ? WHERE id = ?', Date.now() - 1000, PEOPLE.editor.id, F);
  for (let i = 0; i < 20 && row(F).status !== 'published'; i++) await sleep(300);
  check('a scheduled publish runs', row(F).status === 'published', `${row(F).status} ${row(F).publish_error}`);
  const G = draft({ by: 'editor' });
  await req('editor', 'POST', `/api/admin/drafts/${G}/save`, { version: String(row(G).updated_at), title: 'Changed once', section: 'news', area: 'conference', body: BODY, author: 'Synthetic Author', date: '2026-10-01' });
  const rev = one('SELECT id FROM draft_revisions WHERE draft_id = ?', G);
  r = await req('editor', 'POST', `/api/admin/drafts/${G}/revisions`, { version: String(row(G).updated_at), revisionId: String(rev.id) });
  check('restoring a revision works', r.status === 200, r.text.slice(0, 200));
  const agent = { Authorization: 'Bearer made-up-agent-token-' + 'w'.repeat(24), 'Content-Type': 'application/json' };
  const post = async (url, body) => { const res = await fetch(BASE + url, { method: 'POST', headers: agent, body: JSON.stringify(body) }); return res.status; };
  check('the agent creates a draft', (await post('/api/agent/stories', { title: 'Synthetic agent story', body: BODY, section: 'news', sourceUrl: 'https://example.invalid/wm-1' })) < 300);
  check('...updates it', (await post('/api/agent/stories', { title: 'Synthetic agent story two', body: BODY, section: 'news', sourceUrl: 'https://example.invalid/wm-1' })) < 300);
  check('...sends a batch', (await post('/api/agent/stories/batch', { requestId: 'wm-batch-1', stories: [{ title: 'Synthetic batch', body: BODY, section: 'news', sourceUrl: 'https://example.invalid/wm-2' }] })) < 300);
  const reopened = await post('/api/agent/stories/reopen', { requestId: 'wm-reopen-1', slug: row(D).slug, changes: { title: 'Reopened by the agent' } });
  check('...and reopens a live story', reopened < 300, String(reopened));
  const form = new FormData();
  for (const [k, v] of Object.entries({ kind: 'story', title: 'Synthetic form story', name: 'Riley Sample', email: 'riley.sample@e2e-mail.com', church: 'Example Hills Church', section: 'news', area: 'churches', body: BODY.repeat(3), consent: 'yes', website: '', t: String(Date.now() - 10000) })) form.set(k, v);
  const sent = await fetch(BASE + '/api/submit', { method: 'POST', headers: { Origin: BASE }, body: form });
  check('the public form accepts a story', sent.status === 200, (await sent.text()).replace(/<style[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, ' ').slice(-300));
  await settle();
  check('saving, publishing, reopening, unpublishing, rejecting and restoring send no workflow email', summary(mails.slice(mark, after)) === 'approved:writer', summary(mails.slice(mark, after)));
  check('bulk actions, scheduled publishing, revision restore, the agent and the form send none', summary(mails.slice(after)) === '', summary(mails.slice(after)));
  section('non-events');
}

// ---- criterion 4: new-submission emails go only to people who may open the draft ----
async function submissionNotices() {
  run("UPDATE users SET notify_submissions = 1");
  await settle();
  const mark = mails.length;
  const form = new FormData();
  for (const [k, v] of Object.entries({ kind: 'story', title: 'Synthetic news for notices', name: 'Riley Sample', email: 'riley.sample@e2e-mail.com', church: 'Example Hills Church', section: 'news', area: 'churches', body: BODY.repeat(3), consent: 'yes', website: '', t: String(Date.now() - 10000) })) form.set(k, v);
  await fetch(BASE + '/api/submit', { method: 'POST', headers: { Origin: BASE }, body: form });
  await settle();
  const to = mails.slice(mark).filter((m) => m.subject.startsWith('New story submission:')).map((m) => who(m.to)).sort().join();
  check('new-submission email: only those who may open the draft (no Contributor, no other section, nobody disabled or invited)', to === 'admin,editor,editor2,keyed,newsed,nofactor', to);
  run('UPDATE users SET notify_submissions = 0');
  section('new submissions');
}

// ---- settings ----
async function settings() {
  let r = await req('writer', 'GET', '/admin/account');
  const boxes = (html) => [...html.matchAll(/<input id="(notify\w*)" name="\1" type="checkbox"[^>]*>/g)].map((m) => `${m[1]}${/checked/.test(m[0]) ? '+' : '-'}`).join();
  check('a Contributor sees the three kinds that can reach them, all on', boxes(r.text) === 'notify_changes+,notify_approved+,notify_assigned+', boxes(r.text));
  r = await req('newsed', 'GET', '/admin/account');
  check('a section editor sees all five', boxes(r.text) === 'notify-,notify_review+,notify_changes+,notify_approved+,notify_assigned+', boxes(r.text));
  run("UPDATE users SET access = 'section' WHERE id = ?", PEOPLE.writer2.id);
  r = await req('writer2', 'GET', '/admin/account');
  check('a section editor with no section has a Contributor’s choices', boxes(r.text) === 'notify_changes+,notify_approved+,notify_assigned+', boxes(r.text));
  run("UPDATE users SET access = 'contributor' WHERE id = ?", PEOPLE.writer2.id);

  const save = (name, shown, on) => {
    const p = new URLSearchParams({ action: 'notify' });
    for (const k of shown) p.append('shown', k);
    for (const k of on) p.set(k, '1');
    return req(name, 'POST', '/admin/account', p);
  };
  const flags = (name) => { const u = one('SELECT notify_submissions s, notify_review r, notify_changes c, notify_approved a, notify_assigned g FROM users WHERE id = ?', PEOPLE[name].id); return `${u.s}${u.r}${u.c}${u.a}${u.g}`; };
  const ALL = ['review', 'changes', 'approved', 'assigned'];
  r = await save('editor', ALL, ['notify', 'notify_changes', 'notify_approved', 'notify_assigned']);
  check('turning one kind off saves it and leaves the others', r.status === 200 && flags('editor') === '10111' && r.text.includes('Your email settings were saved.'), flags('editor'));
  await expect('...that editor no longer hears about reviews', 'review:admin review:editor2 review:keyed review:newsed', () => act('writer', draft(), 'submit'));
  await save('editor', ALL, ALL.map((k) => `notify_${k}`));
  check('the submission choice is its own box', flags('editor') === '01111', flags('editor'));
  r = await req('editor', 'POST', '/admin/account', { action: 'notify', notify: '1' });
  check('a page left open from before the update keeps the new settings', flags('editor') === '11111' && r.status === 200, flags('editor'));
  run('UPDATE users SET notify_submissions = 0 WHERE id = ?', PEOPLE.editor.id);
  r = await save('writer', ['review', 'changes', 'approved', 'assigned'], ['notify', 'notify_review', 'notify_assigned']);
  check('a Contributor cannot set the kinds that are not theirs', r.status === 200 && flags('writer') === '01001', flags('writer'));
  const id = draft({ review: 'submitted' });
  await expect('approved turned off: nothing', '', () => act('editor', id, 'approve'));
  await expect('changes turned off: nothing', '', () => act('editor', id, 'changes', { review_note: 'Synthetic' }));
  await expect('assigned still on', 'assigned:writer', () => assign('editor', id, 'writer'));
  await save('writer', ['changes', 'approved', 'assigned'], ['notify_changes', 'notify_approved']);
  await expect('assigned turned off: nothing', '', () => assign('editor', draft(), 'writer'));
  run('UPDATE users SET notify_review = 1, notify_changes = 1, notify_approved = 1, notify_assigned = 1');
  section('settings');
}

// ---- races ----
async function races() {
  let id = draft();
  await expect('two submits at once', REVIEWERS_NEWS, async () => {
    const v = row(id).updated_at;
    const both = await Promise.all([act('writer', id, 'submit', {}, v), act('writer', id, 'submit', {}, v)]);
    check('...one of them wins', both.filter((r) => r.loc.includes('n=review_submitted')).length === 1, both.map((r) => r.loc).join(' '));
  }, null);
  await expect('two approvals at once', 'approved:writer', async () => {
    const v = row(id).updated_at;
    await Promise.all([act('editor', id, 'approve', {}, v), act('editor2', id, 'approve', {}, v)]);
  }, null);
  id = draft({ by: 'editor' });
  await expect('two assignments at once: only the one that was stored', 'assigned:editor2', async () => {
    const v = row(id).work_version;
    const both = await Promise.all([assign('admin', id, 'editor2', '', v), assign('admin', id, 'editor2', '', v)]);
    check('...one is told to look again', both.map((r) => r.status).sort().join() === '303,409', both.map((r) => r.status).join());
  }, null);
  // The service is slow and things change while messages wait their turn.
  mailDelay = 1500;
  id = draft();
  await settle(100);
  let mark = mails.length;
  await act('writer', id, 'submit');
  await act('writer', id, 'withdraw');
  await settle(2500);
  check('withdrawn while the messages were going out: the rest are not sent', mails.length - mark <= 1, summary(mails.slice(mark)));
  id = draft();
  await settle(100);
  mark = mails.length;
  await act('writer', id, 'submit');
  run("UPDATE users SET notify_review = 0 WHERE id = ?", PEOPLE.editor2.id);
  run("UPDATE users SET status = 'disabled' WHERE id = ?", PEOPLE.keyed.id);
  run("UPDATE user_sections SET section = 'youth' WHERE user_id = ?", PEOPLE.newsed.id);
  await settle(2500);
  check('a setting, account or section changed before their turn: not sent to them', summary(mails.slice(mark)) === 'review:admin review:editor', summary(mails.slice(mark)));
  run('UPDATE users SET notify_review = 1');
  run("UPDATE users SET status = 'active' WHERE id = ?", PEOPLE.keyed.id);
  run("UPDATE user_sections SET section = 'news' WHERE user_id = ?", PEOPLE.newsed.id);

  // A review fan-out keeps the sender busy while things change underneath the messages that wait.
  mailDelay = 2500;
  const about = (list, id_) => summary(list.filter((m) => m.text?.includes(`/admin/drafts/${id_}\n`)));
  const busy = async () => { await settle(100); const from = mails.length; await act('writer', draft(), 'submit'); return from; };
  let d = draft({ review: 'submitted' });
  mark = await busy();
  await act('editor', d, 'approve');
  await settle(3500);
  const order = workflowMails(mails.slice(mark)).map(kindOf);
  check('an approval does not wait behind the review emails', order.indexOf('approved') === 1 && order.length === 6, order.join());
  d = draft({ review: 'submitted' });
  mark = await busy();
  await act('editor', d, 'approve');
  await act('writer', d, 'withdraw');
  await settle(3500);
  check('approved, then withdrawn before the email went: no "approved"', about(mails.slice(mark), d) === '', about(mails.slice(mark), d));
  d = draft({ review: 'submitted' });
  mark = await busy();
  await act('editor', d, 'approve');
  await act('editor', d, 'changes', { review_note: 'Synthetic' });
  await settle(3500);
  check('approved, then changes requested: only "changes"', about(mails.slice(mark), d) === 'changes:writer', about(mails.slice(mark), d));
  d = draft({ by: 'editor', review: 'submitted' });
  mark = await busy();
  await act('admin', d, 'approve');
  await act('admin', d, 'publish');
  await settle(3500);
  check('approved, then published: the creator still hears it was approved', row(d).status === 'published' && about(mails.slice(mark), d) === 'approved:editor', `${row(d).status} ${about(mails.slice(mark), d)}`);
  d = draft({ review: 'submitted' });
  mark = await busy();
  await act('editor', d, 'changes', { review_note: 'Synthetic' });
  await act('writer', d, 'submit');
  await settle(3500);
  check('changes requested, then sent again before the email went: no "changes", one "review" each', about(mails.slice(mark), d) === REVIEWERS_NEWS.split(' ').sort().join(' '), about(mails.slice(mark), d));
  mailDelay = 0;
  run('UPDATE users SET notify_review = 1');
  run("UPDATE users SET status = 'active' WHERE id = ?", PEOPLE.keyed.id);
  run("UPDATE user_sections SET section = 'news' WHERE user_id = ?", PEOPLE.newsed.id);
  section('races');
}

// ---- repeating an action ----
async function repeats() {
  let id = draft();
  await settle(100);
  let mark = mails.length;
  await act('writer', id, 'submit');
  await act('writer', id, 'withdraw');
  await act('writer', id, 'submit');
  await settle(2000);
  check('submit, withdraw, submit at once: one email each', summary(mails.slice(mark)) === REVIEWERS_NEWS.split(' ').sort().join(' '), summary(mails.slice(mark)));
  mark = mails.length;
  for (let i = 0; i < 6; i++) { await act('writer', id, 'withdraw'); await act('writer', id, 'submit'); await sleep(700); }
  await settle(2000);
  check('six more withdraw and submit cycles: nothing more', summary(mails.slice(mark)) === '', summary(mails.slice(mark)));
  id = draft({ by: 'editor' });
  mark = mails.length;
  for (let i = 0; i < 4; i++) { await assign('editor', id, 'editor2'); await assign('editor', id, 'newsed'); await sleep(700); }
  await settle(2000);
  check('assigning back and forth: one email each', summary(mails.slice(mark)) === 'assigned:editor2 assigned:newsed', summary(mails.slice(mark)));

  // Stopped by the hourly limit: nothing was tried, so the pause of 15 minutes does not start.
  await sleep(1200);
  id = draft();
  run("INSERT INTO email_settings (id, config, version, updated_at) VALUES (1, ?, 1, 1)", JSON.stringify({ hourlyLimit: 1 }));
  run('INSERT INTO email_hour (at) VALUES (?)', Date.now());
  mark = mails.length;
  const logAt = logs.join('').length;
  await act('writer', id, 'submit');
  await sleep(7000);
  check('with the hourly limit used up nothing is sent, and the log says why', summary(mails.slice(mark)) === '' && (logs.join('').slice(logAt).match(/was not sent: the hourly email limit was reached/g) ?? []).length === 5 && !/failed unexpectedly/.test(logs.join('').slice(logAt)), logs.join('').slice(logAt).slice(-500));
  run('DELETE FROM email_settings');
  await act('writer', id, 'withdraw');
  await act('writer', id, 'submit');
  await settle(2000);
  check('...and sending it again once there is room does email everyone', summary(mails.slice(mark)) === REVIEWERS_NEWS.split(' ').sort().join(' '), summary(mails.slice(mark)));

  const { createCooldown, COOLDOWN_MS } = await vite.ssrLoadModule('/src/lib/workflow-mail.ts');
  const c = createCooldown(COOLDOWN_MS);
  c.add('review:1:2', 1000);
  c.add('assigned:1:2', 2000);
  check('the cooldown is 15 minutes: still on a moment before, off at 15', COOLDOWN_MS === 900000 && c.has('review:1:2', 1000 + 899999) && !c.has('review:1:2', 1000 + 900000));
  check('...and expired entries are removed', c.size() === 1 && !c.has('nothing', 2000 + 900000) && c.size() === 0);
  c.add('review:1:2', 1); c.add('review:11:2', 1); c.add('assigned:1:2', 1);
  c.forget('review:1:');
  check('...requesting changes forgets that draft’s reviews only', !c.has('review:1:2', 2) && c.has('review:11:2', 2) && c.has('assigned:1:2', 2));
  section('repeats');
}

// ---- "too many requests" for every email ----
async function tooMany() {
  const E = await vite.ssrLoadModule('/src/lib/email.ts');
  const env = { RESEND_API_KEY: 'mock', EMAIL_FROM: 'IMConnected <noreply@example.test>', EMAIL_API_URL: `http://localhost:${MAIL_PORT}/emails` };
  const send = async (mode) => {
    const to = `${mode}-${mails.length}@example.test`;
    mailModes = { [to]: mode };
    const t = Date.now();
    const r = await E.postEmail({ to, subject: 's', text: 't', html: 'h' }, env);
    mailModes = {};
    return { r, ms: Date.now() - t, n: mails.filter((m) => m.to === to).length };
  };
  let x = await send('limit');
  check('429 once: retried after Retry-After and sent', x.r.sent && x.n === 2 && x.ms >= 900 && x.ms < 2500, JSON.stringify(x));
  x = await send('limit-always');
  check('429 every time: two attempts only', !x.r.sent && x.n === 2, JSON.stringify(x));
  x = await send('limit-long');
  check('a long Retry-After is capped at 2 seconds', x.n === 2 && x.ms >= 1900 && x.ms < 3500, JSON.stringify(x));
  x = await send('fail');
  check('a 5xx is never retried', !x.r.sent && x.n === 1, JSON.stringify(x));
  x = await send('limit-slow');
  check('a 429 that arrives late is not retried: never longer than 8 seconds', x.n === 1 && x.ms < 8300, JSON.stringify(x));
  x = await send('hang');
  check('a timeout is never retried', !x.r.sent && x.n === 1 && x.ms < 8600, JSON.stringify(x));

  // The three other emails that had no retry.
  const tries = (address) => mails.filter((m) => m.to === address).length;
  const form = new FormData();
  for (const [k, v] of Object.entries({ kind: 'story', title: 'Synthetic confirmation', name: 'Riley Sample', email: 'confirm.me@e2e-mail.com', church: 'Example Hills Church', section: 'news', area: 'churches', body: BODY.repeat(3), consent: 'yes', website: '', t: String(Date.now() - 10000) })) form.set(k, v);
  mailModes = { 'confirm.me@e2e-mail.com': 'limit' };
  const logAt = logs.join('').length;
  await fetch(BASE + '/api/submit', { method: 'POST', headers: { Origin: BASE }, body: form });
  check('submission confirmation: retried once and sent', tries('confirm.me@e2e-mail.com') === 2 && logs.join('').slice(logAt).includes('confirmation email sent'), String(tries('confirm.me@e2e-mail.com')));
  const id = draft({ by: null, source: 'form' });
  run("UPDATE drafts SET email_verified = 1, submitter_email = 'thanks.me@example.test' WHERE id = ?", id);
  mailModes = { 'thanks.me@example.test': 'limit' };
  await act('editor', id, 'publish');
  await settle(2500);
  check('thank-you on publish: retried once and sent', tries('thanks.me@example.test') === 2 && !!one("SELECT 1 x FROM audit_log WHERE action = 'draft.submitter_notified' AND target = ?", `draft:${id}`), String(tries('thanks.me@example.test')));
  run('UPDATE sessions SET fresh_at = ? WHERE user_id = ?', Date.now(), PEOPLE.admin.id);
  mailModes = { 'invite.me@example.test': 'limit' };
  const r = await req('admin', 'POST', '/admin/editors', { action: 'invite', name: 'Synthetic Invitee', email: 'invite.me@example.test', role: 'contributor' });
  check('invite: retried once and sent', tries('invite.me@example.test') === 2, `${r.status} ${tries('invite.me@example.test')}`);
  mailModes = {};
  section('too many requests');
}

// ---- the service failing ----
async function failures() {
  const quickly = async (name, fn) => {
    const t = Date.now();
    const r = await fn();
    check(`${name}: the action succeeds without waiting`, r.status === 303 && !r.loc.includes('e=') && Date.now() - t < 1500, `${r.status} ${r.loc} ${Date.now() - t}ms`);
    return r;
  };
  const logMark = () => logs.join('').length;
  let at = logMark();
  mailModes = { [emailOf('editor')]: 'fail' };
  await expect('the service refuses one address: everyone else still gets theirs, no retry', REVIEWERS_NEWS, () => quickly('refused', () => act('writer', draft(), 'submit')), null);
  check('...the failure is logged by kind, draft id and user id', new RegExp(`\\[workflow-mail\\] review email for draft \\d+ to user ${PEOPLE.editor.id} was not sent: the email service answered 500`).test(logs.join('').slice(at)));
  mailModes = { [emailOf('writer')]: 'limit' };
  const id = draft({ review: 'submitted' });
  let got = await expect('“too many requests” is tried once more (it was not accepted)', 'approved:writer approved:writer', () => act('editor', id, 'approve'));
  check('...after the wait it asked for', got.length === 2 && got[1].at - got[0].at >= 900, String(got[1]?.at - got[0]?.at));
  mailModes = { [emailOf('admin')]: 'hang' };
  at = logMark();
  await settle(100);
  let mark = mails.length;
  await quickly('hanging', () => act('writer', draft(), 'submit'));
  await settle(10_000);
  got = mails.slice(mark);
  check('an unanswered message times out once, is not sent again, and the others follow', summary(got) === REVIEWERS_NEWS.split(' ').sort().join(' '), summary(got));
  check('...logged as a time-out', logs.join('').slice(at).includes('the email service timed out'));
  mailModes = {};
  at = logMark();
  await stopMail();
  await quickly('service down (submit)', () => act('writer', draft(), 'submit'));
  await quickly('service down (assign)', () => assign('editor', draft(), 'writer'));
  await sleep(9000); // long enough for every queued message to have had its (failed) attempt
  check('with the service down the failures are logged', (logs.join('').slice(at).match(/could not be reached/g) ?? []).length >= 2);
  await startMail();
  await expect('...and nothing is sent later', '', async () => ({}), null);

  await stopServer();
  const env = baseEnv();
  delete env.RESEND_API_KEY;
  await startServer(env);
  mark = mails.length;
  const A = draft(), B = draft({ review: 'submitted' });
  await quickly('not configured (submit)', () => act('writer', A, 'submit'));
  await quickly('not configured (approve)', () => act('editor', B, 'approve'));
  await quickly('not configured (assign)', () => assign('editor', draft(), 'writer'));
  await sleep(1500);
  await stopServer();
  await startServer();
  await sleep(1500);
  check('not configured: nothing is sent, and nothing for those actions once it is', mails.length === mark, summary(mails.slice(mark)));
  section('email service');
}

// ---- hostile titles and privacy ----
async function hostile() {
  const E = await vite.ssrLoadModule('/src/lib/email.ts');
  for (const [raw, want] of [
    ['a\u061cb\u200bc\u2060d\ufeffe\u00adf\u180e', 'abcdef'], ['\u{e0041}\u{e0042}', 'Untitled story'], ['\u200d\ufe0f', 'Untitled story'], ['\u200b\u200c\u200b', 'Untitled story'],
    ['\u3164\u034f', 'Untitled story'], ['\ud800x', '\ufffdx'],
  ]) check(`title ${JSON.stringify(raw)} is mailed as ${JSON.stringify(want)}`, E.mailTitle(raw) === want, JSON.stringify(E.mailTitle(raw)));
  const fine = '\u{1f468}\u200d\u{1f469}\u200d\u{1f467} \u2764\ufe0f Fam\u00edlia Cafe\u0301 \u65e5\u672c\u8a9e \u0627\u0644\u0639\u0631\u0628\u064a\u0629 \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645 \u0928\u092e\u0938\u094d\u0924\u0947 \u{1f3f4}\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}';
  check('emoji, flags, accents and non-Latin text are untouched', E.mailTitle(fine) === fine, JSON.stringify(E.mailTitle(fine)));

  const title = '<script>alert(1)</script> "&\' \r\nBcc: victim@evil.invalid\u202e <a href="https://evil.invalid">x</a>';
  const id = draft({ title });
  const got = await expect('a hostile title', 'assigned:writer', () => assign('editor', id, 'writer'));
  const m = got[0];
  check('...the subject is one line', !!m && !/[\r\n\u202e]/.test(m.subject), JSON.stringify(m?.subject));
  check('...the HTML holds it escaped, with one link: ours', !!m && !/<script|<a href="https:\/\/evil/.test(m.html) && m.html.includes('&lt;script&gt;') && (m.html.match(/<a /g) ?? []).length === 1);
  check('...the text part keeps it on the title line', !!m && m.text.split('\n').filter((l) => l.includes('victim@')).every((l) => l.startsWith('Title: ')));
  check('...and only the intended person is addressed', !!m && m.all.length === 1 && m.to === emailOf('writer') && !m.raw.includes('"bcc"') && !m.raw.includes('"cc"'));

  const all = workflowMails(mails);
  const leaked = all.filter((x) => /BODYMARKER|NOTEMARKER|SUBMITTERMARKER|submitter-marker|555-0142|Riley Sample|Example Hills|riley.sample/.test(x.raw));
  check(`none of the ${all.length} workflow emails holds story text, note text or submitter details`, all.length > 30 && leaked.length === 0, leaked[0]?.raw.slice(0, 300));
  const others = all.filter((x) => Object.keys(PEOPLE).some((n) => emailOf(n) !== x.to && x.raw.includes(emailOf(n))) || /Synthetic (admin|editor|writer|newsed)/.test(x.raw));
  check('...nor another person’s address or name', others.length === 0, others[0]?.raw.slice(0, 300));
  check('no email address or title is in the server’s output', !/@synthetic\.invalid|@evil\.invalid|submitter-marker|Synthetic harvest/.test(logs.join('')), logs.join('').match(/.{60}@synthetic.{20}/)?.[0]);
  check('no address is in the audit log', !q('SELECT detail, target FROM audit_log').some((a) => `${a.detail}${a.target}`.includes('@synthetic')));
  section('hostile titles and privacy');
}

// ================= (3) sign-in return =================
const PASSWORD = 'Synthetic-passphrase-for-tests-1!';
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function totp(secret) {
  let bits = '';
  for (const c of secret.replace(/\s/g, '')) bits += B32.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac('sha1', key).update(counter).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

/** A minimal browser: keeps cookies, never follows redirects. */
function client() {
  const jar = {};
  const send = async (method, url, fields) => {
    const h = { Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') };
    if (method === 'POST') { h.Origin = BASE; h['Content-Type'] = 'application/x-www-form-urlencoded'; }
    const res = await fetch(url.startsWith('http') ? url : BASE + url, { method, headers: h, body: fields ? new URLSearchParams(fields) : undefined, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq), value = pair.slice(eq + 1);
      if (!value || /max-age=0/i.test(c)) delete jar[name]; else jar[name] = value;
    }
    return { status: res.status, loc: res.headers.get('location') ?? '', text: await res.text(), cookies: res.headers.getSetCookie() };
  };
  return { jar, get: (u) => send('GET', u), post: (u, f = {}) => send('POST', u, f) };
}
const next = (c) => (c.jar['__Host-imc_next'] ? decodeURIComponent(c.jar['__Host-imc_next']) : null);

async function signInReturn() {
  const { encryptSecret } = await vite.ssrLoadModule('/src/lib/auth/secret.ts');
  const { generateRecoveryCodes } = await vite.ssrLoadModule('/src/lib/auth/recovery.ts');
  const hash = await hashPassword(PASSWORD);
  const login = (name, access = 'full', opts = {}) => {
    const id = person(name, access, [], { second: '', ...opts });
    run('INSERT INTO password_credentials (user_id, hash, updated_at) VALUES (?, ?, ?)', id, hash, Date.now());
    if (opts.enrolled !== false) run('INSERT INTO totp_credentials (user_id, secret_enc, confirmed_at, created_at) VALUES (?, ?, 1, 1)', id, encryptSecret(SECRET));
    return id;
  };
  const fresh = (name) => run('UPDATE totp_credentials SET last_used_step = 0 WHERE user_id = ?', PEOPLE[name].id);
  login('pat');
  login('cody', 'contributor');
  const target = draft({ by: 'editor' });
  const url = `/admin/drafts/${target}`;
  const password = (c, name) => c.post('/admin/login', { email: emailOf(name), password: PASSWORD });
  const code = async (c, name) => { fresh(name); return c.post('/admin/2fa', { code: totp(SECRET) }); };

  // password + code
  let c = client();
  let r = await c.get(url);
  check('a signed-out link goes to sign-in and is remembered', r.status === 302 && r.loc === '/admin/login' && next(c) === url, `${r.status} ${r.loc} ${next(c)}`);
  const cookie = r.cookies.find((x) => x.startsWith('__Host-imc_next='));
  check('...in a short-lived __Host- cookie: HttpOnly, Secure, SameSite=Lax, path /', /HttpOnly/i.test(cookie) && /Secure/i.test(cookie) && /SameSite=Lax/i.test(cookie) && /Path=\//i.test(cookie) && /Max-Age=1800/i.test(cookie) && !/Domain=/i.test(cookie), cookie);
  check('...and no session', !c.jar['__Host-imc_session']);
  r = await password(c, 'pat');
  check('password goes to the second step, destination kept', r.loc === '/admin/2fa' && next(c) === url, `${r.loc} ${next(c)}`);
  r = await c.get(url);
  check('before the second step the page still is not reachable', r.status === 302 && r.loc === '/admin/2fa', `${r.status} ${r.loc}`);
  r = await c.post('/admin/2fa', { code: '000000' });
  check('a wrong code goes nowhere and keeps the destination', r.status === 401 && next(c) === url, String(r.status));
  r = await code(c, 'pat');
  check('after the code: the draft', r.status === 303 && r.loc === url, `${r.status} ${r.loc}`);
  check('...and the destination is forgotten', next(c) === null);
  check('...which opens', (await c.get(url)).status === 200);

  for (const [path_, want] of [[`${url}/notes`, `${url}/notes`], ['/admin?kind=all&sort=due', '/admin?kind=all&sort=due'], ['/admin/published?sort=event&back=https://evil.invalid', '/admin/published?sort=event']]) {
    c = client();
    await c.get(path_);
    await password(c, 'pat');
    r = await code(c, 'pat');
    check(`${path_} returns to ${want}`, r.loc === want, r.loc);
  }

  // recovery code
  const [recovery] = generateRecoveryCodes(PEOPLE.pat.id);
  c = client();
  await c.get(url);
  await password(c, 'pat');
  r = await c.post('/admin/2fa', { code: recovery });
  check('after a recovery code: the draft', r.status === 303 && r.loc === url, `${r.status} ${r.loc}`);

  // no destination
  for (const [name, home] of [['pat', '/admin'], ['cody', '/admin/my-work']]) {
    c = client();
    await password(c, name);
    r = await code(c, name);
    check(`with no destination ${name} lands where they did before`, r.loc === home, r.loc);
  }
  c = client();
  await c.get(url);
  await c.get('/admin');
  check('plain /admin means no particular page: an earlier one is forgotten', next(c) === null);
  await password(c, 'cody');
  r = await code(c, 'cody');
  check('...so a Contributor still lands on My work', r.loc === '/admin/my-work', r.loc);

  // administrators-only pages
  for (const [name, want] of [['pat', '/admin'], ['boss', '/admin/audit']]) {
    if (name === 'boss') login('boss', 'full', { role: 'admin' });
    c = client();
    await c.get('/admin/audit');
    await password(c, name);
    r = await code(c, name);
    check(`a link to an administrators-only page takes ${name} to ${want}`, r.loc === want, r.loc);
  }

  // permissions are not bypassed
  c = client();
  await c.get(url);
  await password(c, 'cody');
  r = await code(c, 'cody');
  check('a Contributor sent to another’s draft lands on its address', r.loc === url, r.loc);
  r = await c.get(url);
  check('...which answers 404, as before', r.status === 404, String(r.status));
  for (const path_ of ['/admin/audit', '/admin/published', '/admin/editors']) {
    c = client();
    await c.get(path_);
    await password(c, 'cody');
    r = await code(c, 'cody');
    check(`a Contributor sent to ${path_} goes home instead`, r.loc === '/admin/my-work', r.loc);
  }

  // already signed in
  c = client();
  await password(c, 'pat');
  await code(c, 'pat');
  r = await c.get('/admin/login');
  check('signed in with nothing remembered, the login page goes home', r.loc === '/admin', r.loc);
  c.jar['__Host-imc_next'] = encodeURIComponent(url);
  r = await c.get('/admin/login');
  check('...and with a destination, once', r.loc === url && next(c) === null, `${r.loc} ${next(c)}`);

  // signing out forgets it
  c = client();
  await c.get(url);
  await c.post('/api/admin/logout');
  check('signing out forgets the destination', next(c) === null);
  // nothing but a dashboard page GET is remembered
  c = client();
  await c.post(`/api/admin/drafts/${target}/publish`, { version: '1' });
  await c.get(`/api/admin/photos/1`);
  await c.get('/admin/bulk');
  check('API calls and unlisted pages are never remembered', next(c) === null, String(next(c)));
  r = await c.get('/');
  check('public pages set no cookie', r.cookies.length === 0);

  // hostile values, in the address bar and in the cookie itself
  c = client();
  for (const path_ of ['//evil.invalid/admin', '/admin//evil.invalid', '/admin/%2f%2fevil.invalid', '/admin/drafts/1%2F..%2F..', '/admin/drafts/1%5Cevil', '/admin/drafts/%0d%0aSet-Cookie:x', '/admin/x/../../evil', '/%61dmin/drafts/1']) {
    r = await c.get(path_);
    const n = next(c);
    check(`requesting ${path_} remembers nothing unsafe`, n === null || /^\/admin\/drafts\/\d+(\/notes)?$/.test(n), String(n));
  }
  const values = ['https://evil.invalid/', '//evil.invalid', '/\\evil.invalid', '%2F%2Fevil.invalid', '/admin/%2e%2e/%2e%2e', '/admin\r\nLocation: https://evil.invalid', 'javascript:alert(1)', '/admin/drafts/1?' + 'a'.repeat(1500), '/api/admin/logout', '/admin/2fa/setup', '/admin\u0000'];
  const bad = [];
  for (const value of values) {
    c = client();
    await password(c, 'pat');
    c.jar['__Host-imc_next'] = encodeURIComponent(value);
    r = await code(c, 'pat');
    if (r.status !== 303 || r.loc !== '/admin') bad.push(`${JSON.stringify(value)} -> ${r.status} ${r.loc}`);
  }
  check(`${values.length} hostile cookie values all land on /admin`, bad.length === 0, bad.join('; '));

  // first-time authenticator setup
  login('newton', 'contributor', { enrolled: false });
  const own = draft({ by: 'newton' });
  c = client();
  await c.get(`/admin/drafts/${own}`);
  await password(c, 'newton');
  r = await c.get('/admin/2fa');
  check('first sign-in goes to set up two-step', r.loc === '/admin/2fa/setup', r.loc);
  r = await c.get('/admin/2fa/setup');
  const secret = /class="totp-secret"[^>]*>([A-Z2-7 ]+)</.exec(r.text)?.[1];
  r = await c.post('/admin/2fa/setup', { code: totp(secret) });
  check('after first setup the Continue button leads to the draft', r.status === 200 && r.text.includes(`href="/admin/drafts/${own}"`) && next(c) === null, `${r.status} ${/class="admin-button" href="([^"]*)"/.exec(r.text)?.[1]}`);

  // Google and Microsoft
  const setIdentity = (id) => fetch(OIDC + '/__identity', { method: 'POST', body: JSON.stringify(id) });
  const provider = async (c2, name, identity) => {
    await setIdentity(identity);
    const start = await c2.get(`/admin/oauth/${name}`);
    const auth = await fetch(start.loc, { redirect: 'manual' });
    const back = new URL(auth.headers.get('location'));
    return c2.get(back.pathname + back.search);
  };
  const link = (name, sub, user) => run('INSERT INTO oauth_accounts (provider, provider_user_id, user_id, email_at_link, created_at) VALUES (?, ?, ?, ?, 1)', name, sub, PEOPLE[user].id, emailOf(user));
  link('google', 'g-pat', 'pat');
  link('microsoft', `${TENANT}:${OID}`, 'pat');
  for (const [name, identity] of [['google', { email: emailOf('pat'), email_verified: true, sub: 'g-pat' }], ['microsoft', { email: emailOf('pat'), tid: TENANT, oid: OID }]]) {
    c = client();
    await c.get(url);
    r = await provider(c, name, identity);
    check(`${name}: the provider returns to the second step, destination kept`, r.loc === '/admin/2fa' && next(c) === url, `${r.loc} ${next(c)}`);
    r = await code(c, 'pat');
    check(`${name}: then the draft`, r.loc === url, r.loc);
    c = client();
    r = await provider(c, name, identity);
    r = await code(c, 'pat');
    check(`${name}: with no destination, /admin as before`, r.loc === '/admin', r.loc);
  }
  // an invited editor who joins with Google: first setup returns too
  person('ivy', 'full', [], { status: 'invited', second: '' });
  run('INSERT INTO invites (token_hash, user_id, expires_at) VALUES (?, ?, ?)', 'seed-ivy', PEOPLE.ivy.id, Date.now() + 3600_000);
  c = client();
  await c.get(url);
  r = await provider(c, 'google', { email: emailOf('ivy'), email_verified: true, sub: 'g-ivy' });
  check('invite through Google goes to setup with the destination kept', r.loc === '/admin/2fa/setup' && next(c) === url, `${r.loc} ${next(c)}`);
  r = await c.get('/admin/2fa/setup');
  r = await c.post('/admin/2fa/setup', { code: totp(/class="totp-secret"[^>]*>([A-Z2-7 ]+)</.exec(r.text)?.[1]) });
  check('...and Continue leads to the draft', r.text.includes(`href="${url}"`), String(r.status));
  section('sign-in return');
}

// ================= (4) browser =================
async function browserChecks() {
  const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || '/opt/node-tools', 'package.json'));
  const { chromium } = require('playwright');
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  for (const [name, user] of [['account-editor', 'editor'], ['account-contributor', 'writer']]) for (const width of [390, 1280]) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, javaScriptEnabled: false });
    await ctx.addCookies([{ name: '__Host-imc_session', value: PEOPLE[user].token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
    const page = await ctx.newPage();
    await page.goto(`${BASE}/admin/account`, { waitUntil: 'networkidle' });
    const card = page.locator('section[aria-labelledby="nt"]');
    if (SHOTS) await card.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`) });
    check(`no sideways scroll: ${name} at ${width}`, await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
    const small = await card.evaluate((el) => [...el.querySelectorAll('.notify-check, button')].map((e) => [e.textContent.trim().slice(0, 30), Math.round(e.getBoundingClientRect().height)]).filter(([, h]) => h < 44));
    check(`44px targets: ${name} at ${width}`, small.length === 0, JSON.stringify(small));
    // Without JavaScript and by keyboard: untick "approved" with the space bar and save with Enter.
    const column = () => one('SELECT notify_approved n FROM users WHERE id = ?', PEOPLE[user].id).n;
    await page.focus('#notify_approved');
    await page.keyboard.press('Space');
    await card.locator('button[type=submit]').focus();
    await Promise.all([page.waitForNavigation(), page.keyboard.press('Enter')]);
    check(`no JavaScript, keyboard: ${name} at ${width} saves`, column() === 0 && (await page.content()).includes('Your email settings were saved.'));
    run('UPDATE users SET notify_approved = 1');
    await ctx.close();
    if (process.env.AXE_JS) {
      const axeCtx = await browser.newContext({ viewport: { width, height: 900 }, bypassCSP: true });
      await axeCtx.addCookies([{ name: '__Host-imc_session', value: PEOPLE[user].token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
      const p = await axeCtx.newPage();
      await p.goto(`${BASE}/admin/account`, { waitUntil: 'networkidle' });
      await p.addScriptTag({ path: process.env.AXE_JS });
      const found = await p.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`));
      check(`axe: ${name} at ${width}`, found.length === 0, found.join(' | '));
      await axeCtx.close();
    }
  }
  if (SHOTS) {
    const { buildWorkflowEmail } = await vite.ssrLoadModule('/src/lib/email.ts');
    for (const kind of ['review', 'changes', 'approved', 'assigned']) for (const width of [390, 1280]) {
      const m = buildWorkflowEmail(kind, 'Spring work day at the Example Hills church', 'https://stories.imadventist.org/admin/drafts/12');
      const page = await browser.newPage({ viewport: { width, height: 420 } });
      await page.setContent(m.html.replace('<body ', `<body data-x `).replace(/(<body[^>]*>)/, `$1<p style="font-size:13px;color:#555;border-bottom:1px solid #ccc;padding-bottom:8px">Subject: ${m.subject}</p>`));
      await page.screenshot({ path: path.join(SHOTS, `email-${kind}-${width}.png`), fullPage: true });
      await page.close();
    }
  }

  // Passkeys: first setup, the second step and passwordless all return to the draft.
  const id = person('kay', 'full', [], { second: '' });
  run('INSERT INTO password_credentials (user_id, hash, updated_at) VALUES (?, ?, ?)', id, await hashPassword(PASSWORD), Date.now());
  const target = draft({ by: 'editor' });
  const url = `${BASE}/admin/drafts/${target}`;
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  const viaPassword = async (after) => {
    await page.goto(url);
    check('browser: the link goes to sign-in', page.url() === `${BASE}/admin/login`, page.url());
    await page.fill('#email', emailOf('kay'));
    await page.fill('#password', PASSWORD);
    await Promise.all([page.waitForURL(`**/admin/${after}`), page.click('form button[type=submit] >> nth=0')]);
  };
  await viaPassword('2fa/setup');
  await Promise.all([page.waitForNavigation(), page.click('button[data-passkey="register"]')]);
  await Promise.all([page.waitForURL(url), page.click('text=I’ve saved them, continue')]);
  check('passkey as first setup continues to the draft', page.url() === url, page.url());
  await ctx.clearCookies();
  await viaPassword('2fa');
  await Promise.all([page.waitForURL(url), page.click('button[data-passkey="second"]')]);
  check('passkey as the second step returns to the draft', page.url() === url, page.url());
  await ctx.clearCookies();
  await page.goto(url);
  await Promise.all([page.waitForURL(url), page.click('button[data-passkey="login"]')]);
  check('passwordless passkey sign-in returns to the draft', page.url() === url, page.url());
  await ctx.clearCookies();
  await page.goto(`${BASE}/admin/login`);
  await Promise.all([page.waitForURL(`${BASE}/admin`), page.click('button[data-passkey="login"]')]);
  check('passwordless with no destination lands on /admin', page.url() === `${BASE}/admin`, page.url());
  await ctx.close();
  section('browser');
}

// ================= (5) roll back and forward =================
async function rollback() {
  run('UPDATE users SET notify_review = 1, notify_changes = 1, notify_approved = 1, notify_assigned = 1');
  run('UPDATE users SET notify_approved = 0, notify_submissions = 1 WHERE id = ?', PEOPLE.editor.id);
  const keep = () => JSON.stringify(q('SELECT id, notify_review, notify_changes, notify_approved, notify_assigned FROM users ORDER BY id'));
  const before = keep();
  const id = draft({ title: 'Synthetic rollback' });
  await settle();
  const mark = mails.length;
  db.close();
  await stopServer();
  check('rollback: the earlier version starts on the newer database', await startServer(baseEnv(), process.env.OLD_ROOT));
  db = openDatabase(scratch);
  check('rollback: the draft and My account open', (await req('editor', 'GET', `/admin/drafts/${id}`)).status === 200 && (await req('editor', 'GET', '/admin/account')).status === 200);
  let r = await act('writer', id, 'submit');
  check('rollback: sending for review works', r.loc.includes('n=review_submitted'), r.loc);
  r = await act('editor', id, 'approve');
  check('rollback: approving works', r.loc.includes('n=review_approved'), r.loc);
  r = await req('editor', 'POST', '/admin/account', { action: 'notify', notify: '1' });
  check('rollback: the submission setting still saves', r.status === 200, String(r.status));
  await settle();
  check('rollback: the earlier version sends no workflow email and leaves the new settings alone', summary(mails.slice(mark)) === '' && keep() === before, summary(mails.slice(mark)));
  db.close();
  await stopServer();
  check('rollback: forward again', await startServer());
  db = openDatabase(scratch);
  await settle();
  check('forward: nothing is sent for what happened in the meantime', summary(mails.slice(mark)) === '', summary(mails.slice(mark)));
  await expect('forward: a new action sends again, with the settings kept', 'changes:writer', () => act('editor', id, 'changes', { review_note: 'Synthetic' }));
  section('rollback');
}

try {
  Object.assign(process.env, { DATA_DIR: scratch, AUTH_SECRET });
  const { createServer } = await import('vite');
  vite = await createServer({ configFile: false, root: ROOT, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null, ws: false }, optimizeDeps: { noDiscovery: true } });
  migration();
  await pure();
  await startMail();
  oidc = spawn(process.execPath, ['scripts/mock-oidc.mjs'], { env: { ...process.env, MOCK_OIDC_PORT: String(OIDC_PORT) }, stdio: 'ignore' });
  await startServer();
  db = openDatabase(scratch);
  people();
  await events();
  await assignments();
  await nonEvents();
  await submissionNotices();
  await settings();
  await races();
  await repeats();
  await tooMany();
  await failures();
  await hostile();
  await signInReturn();
  if (!process.env.NO_BROWSER) await browserChecks();
  if (process.env.OLD_ROOT) await rollback();
} catch (err) {
  fails++;
  console.log('FAIL  the test stopped:', err.stack);
  console.log(logs.join('').slice(-2000));
} finally {
  await browser?.close();
  server?.kill();
  oidc?.kill();
  if (mailServer?.listening) await stopMail();
  await vite?.close();
  try { db?.close(); } catch { /* already closed */ }
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
