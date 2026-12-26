#!/usr/bin/env node
// Issue #249: granular email notices, against the BUILT server with a local mock of the email service and real requests.
// (1) with no choices made, the very same requests as the release before, (2) that release's database, (3) the Email
// notices screen, (4) what the organization's choices and words do, (5) each person's choices, (6) the daily summary and
// quiet hours, with the server's clock set (daylight saving and midnight included), (7) two processes, restarts, an
// unknown answer and the hourly limit, (8) rolling back. Throwaway folders, synthetic data only, no real email.
//   npm run build
//   OLD_ROOT=<built checkout of the release before> node scripts/test-email-notices.mjs   # PORT (default 12400; also PORT+1, PORT+2)
// Without OLD_ROOT parts (1), (2) and (8) are left out, and it says so. SHOTS=<folder> saves screenshots (needs a
// browser: PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1; with AXE_JS also checks accessibility).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase } from '../src/lib/db/db-core.mjs';

const ROOT = process.cwd();
const OLD_ROOT = process.env.OLD_ROOT || '';
const PORT = Number(process.env.PORT || 12400);
const MAIL_PORT = PORT + 1;
const PORT2 = PORT + 2;
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.SHOTS || '';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-notices-'));
let scratch = path.join(root, 'data');
let passes = 0, fails = 0, db, mailServer, browser, vite;
const servers = [];
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- the mock email service ----------
const mails = [];
let mailMode = 'ok';
let mailDelay = 0;
function startMail() {
  mailServer = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    let m;
    try { m = JSON.parse(raw); } catch { m = {}; }
    for (const one of Array.isArray(m) ? m : [m]) mails.push({ ...one, to: one.to?.[0] ?? '', url: req.url, raw, auth: req.headers.authorization, type: req.headers['content-type'] });
    const mode = mailMode;
    if (mode === 'hang') return;
    if (mailDelay) await sleep(mailDelay);
    res.writeHead(mode === 'fail' ? 500 : mode === 'refuse' ? 401 : 200, { 'Content-Type': 'application/json' });
    res.end('{"id":"mock"}');
  });
  return new Promise((r) => mailServer.listen(MAIL_PORT, r));
}
/** Wait until nothing new has arrived for `quiet` ms (messages are sent 1 s apart). */
async function settle(quiet = 1600) {
  let n = -1;
  while (n !== mails.length) { n = mails.length; await sleep(quiet); }
}
const who = (email) => email.split('@')[0];
const to = (list) => list.map((m) => who(m.to)).sort().join(' ');

// ---------- the server, people, drafts ----------
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
let PEOPLE = {};
const emailOf = (name) => `${name}@synthetic.invalid`;
let NOW = null; // the server's clock, when set
const clock = () => (NOW ? Date.parse(NOW) : Date.now());

function person(name, access, sections = [], { role = 'editor', status = 'active' } = {}) {
  const now = Date.now();
  const id = Number(run('INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', emailOf(name), `Synthetic ${name}`, role, access, status, now, now, now).lastInsertRowid);
  for (const s of sections) run('INSERT INTO user_sections (user_id, section) VALUES (?, ?)', id, s);
  run('INSERT INTO totp_credentials (user_id, secret_enc, confirmed_at, created_at) VALUES (?, ?, ?, ?)', id, 'not-a-real-secret', now, now);
  const t = randomBytes(32).toString('base64url');
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', createHash('sha256').update(t).digest('hex'), id, now, now, now + 6 * 86400000, now);
  PEOPLE[name] = { id, token: t };
}
/** Move every session to the server's clock, so nobody is signed out by setting it. */
const retime = () => run('UPDATE sessions SET created_at = ?, last_seen_at = ?, expires_at = ?, fresh_at = ?', clock(), clock(), clock() + 6 * 86400000, clock());

function people() {
  PEOPLE = {};
  person('admin', 'full', [], { role: 'admin' });
  person('editor', 'full');
  person('newsed', 'section', ['news']);
  person('writer', 'contributor');
}

let RETRY_UNIT = '150'; // one "minute" between tries, in ms
const serverEnv = (port, extra = {}) => ({
  ...process.env, EMAIL_CONFIRM_SECRET: 'z'.repeat(40), HOST: '127.0.0.1', PORT: String(port), DATA_DIR: scratch, SITE_URL: BASE, AUTH_SECRET: 'synthetic-notices-' + 's'.repeat(40), TRUST_PROXY: 'true',
  AGENT_API_TOKEN: 'made-up-agent-token-' + 'w'.repeat(24), GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', NO_PROXY: 'localhost,127.0.0.1', NODE_ENV: 'production',
  RESEND_API_KEY: 'mock-resend-key', EMAIL_FROM: 'IMConnected <noreply@example.test>', EMAIL_API_URL: `http://localhost:${MAIL_PORT}/emails`,
  NOTICE_CHECK_MS: '300', NOTICE_START_DELAY_MS: '0', NOTICE_RETRY_MINUTE_MS: RETRY_UNIT, ...extra,
});
async function startServer(dir = ROOT, port = PORT) {
  const clockArgs = NOW ? ['--require', path.join(ROOT, 'scripts/test-clock-preload.cjs')] : [];
  const child = spawn(process.execPath, ['--require', path.join(ROOT, 'scripts/test-dns-preload.cjs'), ...clockArgs, 'dist/server/entry.mjs'], { cwd: dir, env: serverEnv(port, NOW ? { TEST_NOW: NOW } : {}), stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  servers.push(child);
  for (let i = 0; i < 150; i++) { try { await fetch(`http://localhost:${port}/admin/login`); return child; } catch { await sleep(100); } }
  throw new Error('the server did not start');
}
async function stopServers(signal = 'SIGTERM') {
  await Promise.all(servers.splice(0).map((c) => (c.exitCode !== null ? null : new Promise((r) => { c.once('exit', r); c.kill(signal); }))));
}
/** Restart with the server's clock at this moment, and let the timer run. */
async function at(iso, dir = ROOT) {
  await stopServers();
  NOW = iso;
  retime();
  const mark = mails.length;
  await startServer(dir);
  await settle(1800);
  return mails.slice(mark);
}

async function req(name, method, url, fields, headers = {}) {
  const h = { ...headers };
  if (name) h.Cookie = `__Host-imc_session=${PEOPLE[name].token}`;
  if (method !== 'GET') h.Origin ??= BASE;
  let body;
  if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' });
  return { status: res.status, loc: res.headers.get('location') ?? '', text: await res.text() };
}

const BODY = 'Synthetic BODYMARKER text for a notice test story, long enough to be published by anyone allowed to.';
let serial = 0;
function draft({ title, section = 'news', by = 'writer', source = 'editor', verified = 0 } = {}) {
  const now = Date.now() - 60_000;
  serial++;
  return Number(run(
    `INSERT INTO drafts (status, source, title, section, area, author, date, body, created_at, created_by, updated_at, review_state, submitter_name, submitter_email, email_verified)
     VALUES (?, ?, ?, ?, ?, 'Synthetic Author', '2026-10-01', ?, ?, ?, ?, ?, 'SUBMITTERMARKER Person', 'submitter-marker@example.test', ?)`,
    source === 'editor' ? 'in_review' : 'new', source, title ?? `Synthetic draft ${serial}`, section, section === 'news' ? 'conference' : section === 'youth' ? 'youth' : '', BODY, now,
    by ? PEOPLE[by].id : null, now, source === 'editor' ? 'draft' : 'submitted', verified,
  ).lastInsertRowid);
}
const row = (id) => one('SELECT * FROM drafts WHERE id = ?', id);
const act = async (name, id, action, extra = {}) => {
  const r = await req(name, 'POST', `/api/admin/drafts/${id}/${action}`, { version: String(row(id).updated_at), ...extra });
  check(`(${action} by ${name} is accepted)`, r.status === 303 && !r.loc.includes('e='), `${r.status} ${r.loc}`);
  return r;
};
const assign = (name, id, assignee) => req(name, 'POST', `/admin/drafts/${id}/notes`, { op: 'assign', work_version: String(row(id).work_version), assignee: String(PEOPLE[assignee].id), due: '' });
/** Run an action and return the mail it caused. */
async function caused(fn, quiet) {
  await settle(100);
  const mark = mails.length;
  await fn();
  await settle(quiet ?? 1500);
  return mails.slice(mark);
}
const AGENT = { Authorization: 'Bearer made-up-agent-token-' + 'w'.repeat(24), 'Content-Type': 'application/json' };
const agentStory = async (title, sectionKey = 'news', url = title) => {
  const res = await fetch(`${BASE}/api/agent/stories`, { method: 'POST', headers: AGENT, body: JSON.stringify({ title, body: BODY, section: sectionKey, sourceUrl: `https://example.invalid/${encodeURIComponent(url)}` }) });
  return res.status;
};
async function submitForm(title) {
  const form = new FormData();
  for (const [k, v] of Object.entries({ kind: 'story', title, name: 'Riley Sample', email: 'riley.sample@e2e-mail.com', church: 'Example Hills Church', section: 'news', area: 'churches', body: BODY.repeat(3), consent: 'yes', website: '', t: String(clock() - 10000) })) form.set(k, v);
  const res = await fetch(`${BASE}/api/submit`, { method: 'POST', headers: { Origin: BASE }, body: form });
  return res.status;
}

// ---------- (1) the same requests as before ----------
async function scenario() {
  people();
  const mark = mails.length;
  const review = draft({ title: 'Synthetic review story' });
  await act('writer', review, 'submit');
  await settle();
  await act('editor', review, 'changes', { review_note: 'NOTEMARKER' });
  await settle();
  await act('writer', review, 'submit'); // within 15 minutes: the reviewers are not told again
  await act('editor', review, 'approve');
  await settle();
  await assign('admin', draft({ title: 'Synthetic assigned <b>story</b>', by: 'editor' }), 'editor');
  await settle();
  check('(the agent creates a draft)', (await agentStory('Synthetic agent story')) < 300);
  await settle();
  const batch = await fetch(`${BASE}/api/agent/stories/batch`, { method: 'POST', headers: AGENT, body: JSON.stringify({ requestId: 'n-batch-1', stories: ['One', 'Two'].map((n) => ({ title: `Synthetic batch ${n}`, body: BODY, section: 'news', sourceUrl: `https://example.invalid/b-${n}` })) }) });
  check('(the agent sends a batch)', batch.status < 300);
  await settle();
  check('(the public form accepts a story)', (await submitForm('Synthetic form story')) === 200);
  await settle();
  await act('editor', draft({ title: 'Synthetic confirmed story', source: 'form', by: null, verified: 1 }), 'publish');
  await settle();
  const invite = await req('admin', 'POST', '/admin/editors', { action: 'invite', email: 'invitee@synthetic.invalid', name: 'Synthetic Invitee', role: 'editor' });
  check('(an invitation is made)', invite.status < 400, String(invite.status));
  await settle();
  return mails.slice(mark);
}
/** The random parts of a request: the confirmation and invitation tokens. */
const stable = (m) => `${m.url} ${m.auth} ${m.type}\n${m.raw.replace(/(\?t=|\/invite\/)[A-Za-z0-9._~%-]+/g, '$1TOKEN')}`;

async function identity() {
  if (!OLD_ROOT) return console.log('-- OLD_ROOT is not set: the comparison with the release before is left out');
  const requests = async (dir, data) => {
    scratch = data;
    fs.mkdirSync(data, { recursive: true });
    await startServer(dir);
    db = openDatabase(data);
    const got = await scenario();
    db.close();
    await stopServers();
    return got.map(stable).sort();
  };
  const before = await requests(OLD_ROOT, path.join(root, 'old'));
  const after = await requests(ROOT, path.join(root, 'new'));
  check('the release before sent mail of every kind this compares', before.length >= 12, String(before.length));
  const missing = before.filter((x) => !after.includes(x)), extra = after.filter((x) => !before.includes(x));
  check(`with no choices made, the same ${before.length} requests byte for byte (random tokens aside)`, before.length === after.length && !missing.length && !extra.length, `\nMISSING ${missing[0]}\nEXTRA ${extra[0]}`);
  section('defaults are as before');

  // ---------- (2) the database the release before made, with its people and drafts ----------
  scratch = path.join(root, 'old');
  PEOPLE = {};
  db = openDatabase(scratch);
  const columns = () => JSON.stringify(q('SELECT id, email, role, access, status, notify_submissions, notify_review, notify_changes, notify_approved, notify_assigned FROM users ORDER BY id'));
  const stored = columns();
  db.close();
  await startServer(); // the new server migrates it on its first request
  await stopServers();
  db = openDatabase(scratch);
  check('migration 063 runs on that database', !!one("SELECT 1 FROM schema_migrations WHERE name LIKE '063%'"));
  check('...administrators get the new permission and no other role does', JSON.stringify(q("SELECT role_id FROM role_permissions WHERE permission = 'notices.manage'").map((r) => r.role_id)) === '["admin"]');
  check('...no choices are made for anyone', !one('SELECT 1 FROM notice_settings') && !one('SELECT 1 FROM notice_prefs') && !one('SELECT 1 FROM notice_queue'));
  check('...and every account is as it was', columns() === stored);
  db.close();
}

// ---------- helpers for the screens ----------
const settingsVersion = () => String(one('SELECT version FROM notice_settings')?.version ?? 0);
const config = () => JSON.parse(one('SELECT config FROM notice_settings')?.config ?? '{}');
const KINDS = ['submission', 'review', 'changes', 'approved', 'assigned', 'confirm', 'published'];
const ROLES = () => q('SELECT id FROM roles ORDER BY id').map((r) => r.id);
/** The switches form as the page posts it: everything on except what is named. */
function switches({ off = [], exclude = {}, version = settingsVersion(), extra = [] } = {}) {
  const f = [['action', 'switches'], ['version', version], ['page_user', String(PEOPLE.admin.id)], ...extra];
  for (const k of KINDS) {
    f.push([`has_${k}`, '1']);
    if (!off.includes(k)) f.push([`send_${k}`, '1']);
    if (k === 'confirm' || k === 'published') continue;
    for (const r of ROLES()) {
      f.push([`roles_${k}`, r]);
      if (!exclude[k]?.includes(r)) f.push([`role_${k}`, r]);
    }
  }
  return f;
}
const setOrg = async (options) => {
  const r = await req('admin', 'POST', '/admin/notices', switches(options));
  check('(the organization settings save)', r.status === 303, `${r.status} ${r.text.slice(0, 200)}`);
};
const words = (kind, open, close, action = 'words', name = 'admin', extra = {}) =>
  req(name, 'POST', `/admin/notices?kind=${kind}`, { action, version: settingsVersion(), page_user: String(PEOPLE[name].id), open, close, ...extra });
/** My account's form as the page posts it. `boxes` = what is ticked. */
function prefs(name, { boxes = ['notify', 'notify_review', 'notify_changes', 'notify_approved', 'notify_assigned'], daily = [], quiet = ['', ''], sections = [], version, shown } = {}) {
  const f = [['action', 'notify'], ['page_user', String(PEOPLE[name].id)], ['version', version ?? String(one('SELECT version FROM notice_prefs WHERE user_id = ?', PEOPLE[name].id)?.version ?? 0)],
    ['quiet_start', quiet[0]], ['quiet_end', quiet[1]], ['sections_shown', '1']];
  const kinds = name === 'writer' ? ['changes', 'approved', 'assigned'] : ['review', 'changes', 'approved', 'assigned'];
  for (const k of shown ?? kinds) f.push(['shown', k]);
  for (const k of [...(name === 'writer' ? [] : ['submission']), ...kinds]) f.push([`when_${k}`, daily.includes(k) ? 'daily' : 'now']);
  for (const b of boxes) f.push([b, '1']);
  for (const s of sections) f.push(['section', s]);
  return f;
}
const save = async (name, options) => {
  const r = await req(name, 'POST', '/admin/account', prefs(name, options));
  check(`(${name}'s choices save)`, r.status === 200 && /class="admin-ok"/.test(r.text), `${r.status} ${/class="admin-error"[^<]*<\/p>/.exec(r.text)?.[0]}`);
};

// ---------- (3) the screen ----------
async function screen() {
  let r = await req('admin', 'GET', '/admin/notices');
  check('an administrator opens Email notices', r.status === 200 && /<h1[^>]*>Email notices<\/h1>/.test(r.text));
  check('...it says security messages can’t be turned off, delayed or summarised', r.text.includes('can’t be turned off, delayed or put in a summary by anyone') && !/name="send_(invite|backup)"|name="role_(invite|backup)"/.test(r.text));
  check('...and the menu links to it', r.text.includes('href="/admin/notices" title="Email notices"'));
  check('...without JavaScript of its own', !/<script[^>]*src="[^"]*notices/.test(r.text));
  for (const name of ['editor', 'newsed', 'writer']) {
    check(`${name} is refused the screen`, (await req(name, 'GET', '/admin/notices')).status === 403);
    check(`${name} is refused a save`, (await req(name, 'POST', '/admin/notices', switches({ off: ['review'] }))).status === 403);
    check(`${name} is refused the words`, (await words('review', 'x', '', 'words', name)).status === 403);
    check(`${name} sees no menu link`, !(await req(name, 'GET', '/admin/my-work')).text.includes('/admin/notices'));
  }
  r = await req(null, 'GET', '/admin/notices');
  check('signed out goes to sign-in', r.status === 302 || r.status === 303, `${r.status} ${r.loc}`);
  check('a post from another site is refused', (await req('admin', 'POST', '/admin/notices', switches({ off: ['review'] }), { Origin: 'http://evil.invalid' })).status === 403);
  check('...and nothing was saved by any of those', !one('SELECT 1 FROM notice_settings'));
  check('an unknown kind of words is not found', (await req('admin', 'GET', '/admin/notices?kind=nothing')).status === 404);
  await setOrg({ off: ['approved'] });
  check('a save stores the choice, version 1', settingsVersion() === '1' && config().kinds.approved.off === true);
  const entry = () => one("SELECT detail FROM audit_log WHERE action = 'notices.update' ORDER BY id DESC");
  check('...audited with field names only', entry()?.detail === '{"fields":["approved.off"]}', entry()?.detail);
  r = await req('admin', 'POST', '/admin/notices', switches({ version: '0' }));
  check('a stale save is refused and changes nothing', r.status === 409 && r.text.includes('nothing was saved') && config().kinds.approved.off === true);
  r = await req('admin', 'POST', '/admin/notices', switches().map(([k, v]) => [k, k === 'page_user' ? String(PEOPLE.editor.id) : v]));
  check('a page opened by someone else is refused', r.status === 409 && settingsVersion() === '1');
  r = await req('admin', 'POST', '/admin/notices', switches({ off: ['invite'], extra: [['has_invite', '1'], ['has_backup', '1'], ['roles_invite', 'admin']] }));
  check('a forged switch for invitations or backup warnings does nothing', r.status === 303 && !config().kinds.invite && !config().kinds.backup, `${r.status} ${JSON.stringify(config())}`);
  r = await req('admin', 'POST', '/admin/notices', switches({ extra: [['role_review', 'no-such-role']] }));
  check('a role the page did not show is refused', r.status === 400);
  db.prepare("UPDATE notice_settings SET config = '{\"kinds\":{\"review\":{\"off\":\"yes\",\"excluded\":7,\"open\":\"http://evil.invalid\"}}}'").run();
  r = await req('admin', 'GET', '/admin/notices?kind=review');
  check('a damaged row reads as the defaults', r.status === 200 && !r.text.includes('evil.invalid'));
  await setOrg({});
  await setOrg({ exclude: { review: ['editor', 'admin'] } });
  run("UPDATE notice_settings SET config = json_set(config, '$.kinds.review.excluded', json('[\"admin\",\"editor\"]'))");
  let version = settingsVersion();
  await setOrg({ exclude: { review: ['editor', 'admin'] } });
  run("UPDATE notice_settings SET config = json_set(config, '$.kinds.review.excluded', json('[\"editor\",\"admin\"]'))");
  await setOrg({ exclude: { review: ['editor', 'admin'] } });
  check('the same roles in another order are not a change', settingsVersion() === version);
  await setOrg({});
  r = await req('admin', 'GET', '/admin/notices');
  const kindBlock = (k) => r.text.split(`data-kind="${k}"`)[1].split('data-kind=')[0];
  const cannot = (k, role) => new RegExp(`value="${role}"[^>]*>[^<]*<span class="admin-note"[^>]*> \\(can’t get it`).test(kindBlock(k));
  check('a role that can’t get a message anyway says so', cannot('review', 'contributor') && cannot('submission', 'contributor') && !cannot('changes', 'contributor') && !['admin', 'editor', 'section_editor'].some((x) => cannot('review', x)), kindBlock('review').slice(0, 1500));
  section('the screen');
}

// ---------- (4) what the organization's choices do ----------
async function organization() {
  const reviewers = async () => { const d = draft(); return to(await caused(() => act('writer', d, 'submit'))); };
  check('as they are, review goes to everyone who may publish it', (await reviewers()) === 'admin editor newsed');
  await setOrg({ off: ['review'] });
  check('turned off: nobody', (await reviewers()) === '');
  await setOrg({ exclude: { review: ['editor'] } });
  check('a role left out gets none', (await reviewers()) === 'admin newsed', await reviewers());
  await setOrg({ exclude: { review: ['admin'] } });
  check('...administrators can be left out too', (await reviewers()) === 'editor newsed');
  await setOrg({});
  check('a role choice never gives anyone more: a Contributor is still not asked to review', (await reviewers()) === 'admin editor newsed');
  await setOrg({ off: ['submission', 'confirm', 'published'] });
  let got = await caused(async () => { await submitForm('Synthetic unsent story'); await agentStory('Synthetic unsent agent story'); });
  check('submission and address confirmation off: nothing for a submission', got.length === 0, to(got));
  got = await caused(() => act('editor', draft({ source: 'form', by: null, verified: 1 }), 'publish'));
  check('thank-you off: nothing when published, and the first publish is still recorded', got.length === 0 && q('SELECT 1 FROM drafts WHERE status = \'published\' AND submitter_notified_at IS NULL').length === 0);
  await setOrg({});
  got = await caused(() => act('editor', draft({ source: 'form', by: null, verified: 1 }), 'publish'));
  check('turned on again: it goes', to(got) === 'submitter-marker', to(got));
  await setOrg({ off: KINDS, exclude: {} });
  got = await caused(() => req('admin', 'POST', '/admin/editors', { action: 'invite', email: 'second@synthetic.invalid', name: 'Synthetic Second', role: 'editor' }));
  check('with everything off, an invitation is still sent', to(got) === 'second', to(got));
  await setOrg({});

  // words
  let r = await words('review', 'Hello <team> & "all"\nfrom {site}', 'Write to {contact}');
  check('words save', r.status === 303, `${r.status} ${r.text.slice(0, 200)}`);
  got = await caused(() => act('writer', draft({ title: 'Synthetic worded' }), 'submit'));
  const m = got.find((x) => x.to === emailOf('editor'));
  check('the message opens and closes with them, placeholders filled', !!m && m.text.startsWith('Hello <team> & "all"\nfrom IMConnected\n\n') && /\n\nWrite to [^{\n]+@[^{\n]+$/.test(m.text), m?.text);
  check('...escaped in the page version', !!m && m.html.includes('Hello &lt;team&gt; &amp; &quot;all&quot;<br>from IMConnected') && !m.html.includes('<team>'));
  check('...with the message’s own words and link unchanged', !!m && m.text.includes('A draft was sent for review.') && m.text.includes(`${BASE}/admin/drafts/`) && m.subject === 'Ready for review: Synthetic worded');
  for (const [why, open] of [['a web address', 'See http://example.invalid'], ['www', 'see www.example.invalid now'], ['a bare domain', 'visit example.org today'], ['wide letters', 'visit ｅｘａｍｐｌｅ．ｏｒｇ'], ['an email address', 'write a@b'], ['a mail link', 'mailto:x'], ['an unknown placeholder', 'Hi {name}'], ['a placeholder made into a web address', 'visit {site}.org'], ['a contact address made longer', 'write {contact}.co'], ['letters joined to a placeholder', 'write x{contact}'], ['two placeholders joined', '{site}{contact}'], ['a path after a placeholder', '{site}/join'],
    ['a filler hidden in a web address', 'visit example\u115F.org'], ['a hidden mark in a web address', 'visit exam\uFE0Fple.\uFE0Forg'], ['a number address', 'at 10.0.0.1'], ['a control character', 'a\u0007b'], ['too long', 'x'.repeat(601)]]) {
    const version = settingsVersion();
    r = await words('review', open, '');
    check(`words with ${why} are refused, kept on screen and not stored`, r.status === 400 && settingsVersion() === version && r.text.includes('Opening words:'), `${r.status}`);
  }
  r = await words('review', 'From {site}. Questions? Write to {contact}, or call. ({site})', '');
  check('placeholders with ordinary punctuation are accepted', r.status === 303, `${r.status} ${/id="ntc-error"[^<]*/.exec(r.text)?.[0]}`);
  r = await words('review', 'My typed <b>opening</b>', 'My typed closing', 'words', 'admin', { version: '1' });
  check('a stale save of words shows what is saved in the boxes', r.status === 409 && /<textarea id="ntc-open"[^>]*>From \{site\}\. Questions/.test(r.text) && /<textarea id="ntc-close"[^>]*><\/textarea>/.test(r.text), String(r.status));
  check('...with the typed words beside them, escaped and marked not saved', r.text.includes('It is not saved.') && r.text.includes('My typed &lt;b&gt;opening&lt;/b&gt;') && r.text.includes('My typed closing') && !config().kinds.review.open.includes('typed'));
  r = await words('review', 'y'.repeat(600), 'Bring a friend. We start at 9:30, i.e. early.'.replace('i.e. ', ''));
  check('600 characters and an ordinary sentence are accepted whole', r.status === 303 && config().kinds.review.open.length === 600);
  const version = settingsVersion(), stored = JSON.stringify(config()), audits = one('SELECT COUNT(*) n FROM audit_log').n, mark = mails.length;
  r = await words('invite', '<i>Welcome</i> aboard', 'See you soon', 'preview');
  await sleep(500);
  check('a preview shows the words with the invitation’s own link and instructions', r.status === 200 && r.text.includes('Preview: not saved, nothing sent') && r.text.includes('&lt;i&gt;Welcome&lt;/i&gt; aboard') && !r.text.includes('<i>Welcome</i>') && r.text.includes('admin/invite/example'));
  check('...and writes and sends nothing', settingsVersion() === version && JSON.stringify(config()) === stored && one('SELECT COUNT(*) n FROM audit_log').n === audits && mails.length === mark);
  r = await words('review', 'ignored', 'ignored', 'restore');
  check('Restore brings the standard words back', r.status === 303 && config().kinds.review.open === '' && config().kinds.review.close === '');
  await words('invite', 'Welcome to the team', '');
  got = await caused(() => req('admin', 'POST', '/admin/editors', { action: 'invite', email: 'third@synthetic.invalid', name: 'Synthetic Third', role: 'editor' }));
  check('invitation words are added and its link stays', got[0]?.text.startsWith('Welcome to the team\n\n') && got[0].text.includes('/admin/invite/'), got[0]?.text);
  await words('invite', '', '', 'restore');
  check('the audit names fields, never the words', q("SELECT detail FROM audit_log WHERE action = 'notices.update'").every((a) => !a.detail.includes('Welcome') && !a.detail.includes('yyy')));
  section('organization');
}

// ---------- (5) each person's choices ----------
async function personal() {
  let r = await req('editor', 'GET', '/admin/account');
  check('My account offers timing, quiet hours and sections', r.text.includes('name="when_review"') && r.text.includes('name="quiet_start"') && r.text.includes('name="section"') && r.text.includes('can’t be turned off'));
  check('...every section for someone who opens them all, none to choose for an editor of one', ['news', 'youth', 'features', 'kids'].every((k) => r.text.includes(`name="section" value="${k}"`)) && !(await req('newsed', 'GET', '/admin/account')).text.includes('name="section"'));
  check('...a writer has no review or submission row', !/name="when_(review|submission)"|name="section"/.test((await req('writer', 'GET', '/admin/account')).text));
  r = await req('editor', 'POST', '/admin/account', prefs('editor', { daily: ['review'], version: '5' }));
  check('a stale page is refused and nothing saved', r.status === 409 && !one('SELECT 1 FROM notice_prefs'));
  r = await req('editor', 'POST', '/admin/account', prefs('editor').map(([k, v]) => [k, k === 'page_user' ? String(PEOPLE.admin.id) : v]));
  check('a page opened by someone else is refused', r.status === 409);
  for (const [why, quiet] of [['only a start', ['21:00', '']], ['equal times', ['21:00', '21:00']], ['not a time', ['25:00', '07:00']]]) {
    r = await req('editor', 'POST', '/admin/account', prefs('editor', { quiet }));
    check(`quiet hours with ${why} are refused`, r.status === 400 && !one('SELECT 1 FROM notice_prefs'), String(r.status));
  }
  await save('editor', { boxes: ['notify', 'notify_changes', 'notify_approved', 'notify_assigned'], daily: ['approved'] });
  const cols = () => one('SELECT notify_review r, notify_approved a, notify_submissions s FROM users WHERE id = ?', PEOPLE.editor.id);
  check('off is stored in the column an older release reads, once a day counts as on', cols().r === 0 && cols().a === 1 && cols().s === 1);
  check('...audited with field names only', one("SELECT detail FROM audit_log WHERE action = 'account.notice_prefs' ORDER BY id DESC").detail === '{"fields":["daily"]}');
  let d = draft();
  check('off: no review email for them', to(await caused(() => act('writer', d, 'submit'))) === 'admin newsed');
  r = await req('editor', 'POST', '/admin/account', { action: 'notify', notify: '1', shown: 'review', notify_review: '1' });
  check('a page left open from before an update still saves the boxes', r.status === 200 && cols().r === 1 && one('SELECT daily FROM notice_prefs').daily === '["approved"]');
  await setOrg({ off: ['changes'], exclude: { assigned: ['editor'] } });
  r = await req('editor', 'GET', '/admin/account');
  check('what the organization stopped is named and not offered', r.text.includes('id="notices-stopped"') && !r.text.includes('name="when_changes"') && !r.text.includes('name="when_assigned"'));
  await save('editor', { boxes: ['notify', 'notify_review', 'notify_approved'], shown: ['review', 'approved'] });
  check('...and saving leaves their stored choice for it alone', one('SELECT notify_changes c, notify_assigned a FROM users WHERE id = ?', PEOPLE.editor.id).c === 1);
  await setOrg({});

  // only my sections
  await save('admin', { sections: ['youth'] });
  d = draft();
  check('only my sections: a news draft for review passes them by', to(await caused(() => act('writer', d, 'submit'))) === 'editor newsed');
  d = draft({ section: 'youth' });
  check('...a youth one reaches them', to(await caused(() => act('writer', d, 'submit'))) === 'admin editor');
  check('...for new submissions too', to(await caused(() => agentStory('Synthetic section news'))) === 'editor newsed' && to(await caused(() => agentStory('Synthetic section youth', 'youth'))) === 'admin editor');
  check('...but what is assigned to them always comes', to(await caused(() => assign('editor', draft({ by: 'editor' }), 'admin'))) === 'admin');
  await save('newsed', { sections: ['youth'] });
  d = draft({ section: 'youth' });
  check('choosing a section never opens one: the news editor gets no youth draft', to(await caused(() => act('writer', d, 'submit'))) === 'admin editor');
  await save('admin', {});
  await save('newsed', {});
  section('each person');
}

// ---------- (6) the daily summary and quiet hours ----------
const queue = () => q('SELECT * FROM notice_queue ORDER BY id');
const links = (m) => [...m.text.matchAll(/\/admin\/drafts\/(\d+)/g)].map((x) => Number(x[1]));
async function waiting() {
  run('DELETE FROM notice_queue');
  let got = await at('2027-03-12T15:00:00Z'); // Friday 09:00 Central, standard time
  await save('editor', { daily: ['review'] });
  const a = draft({ title: 'Synthetic summary A' }), b = draft({ title: 'Synthetic summary B' });
  got = await caused(async () => { await act('writer', a, 'submit'); await act('writer', b, 'submit'); }, 2000);
  check('once a day: nothing now for them, the others at once', !got.some((m) => who(m.to) === 'editor') && got.filter((m) => who(m.to) === 'admin').length === 2, to(got));
  const held = queue();
  check('...two rows wait, holding ids and times only', held.length === 2 && JSON.stringify(Object.keys(held[0])) === '["id","user_id","kind","draft_id","created_at","claimed_at"]' && held.every((h) => h.kind === 'review' && h.claimed_at === null));
  run("UPDATE drafts SET title = 'Synthetic retitled <B>' WHERE id = ?", b);
  got = await at('2027-03-13T12:59:00Z'); // 06:59
  check('nothing before 7:00', got.length === 0, to(got));
  got = await at('2027-03-13T13:01:00Z'); // 07:01
  let m = got[0];
  check('one summary after 7:00', got.length === 1 && who(m.to) === 'editor' && m.subject === 'IMConnected: your daily summary (2)', `${to(got)} ${m?.subject}`);
  check('...grouped, linked, with titles read at sending and escaped', !!m && m.text.includes('Sent for review') && JSON.stringify(links(m)) === JSON.stringify([a, b]) && m.text.includes('Synthetic retitled <B>') && m.html.includes('Synthetic retitled &lt;B&gt;') && !m.html.includes('<B>'), m?.text);
  check('...with no submitter, note or story text', !!m && !/SUBMITTERMARKER|submitter-marker|BODYMARKER/.test(m.raw));
  check('...and nothing is left waiting', queue().length === 0);

  // The same day again: it waits for the next morning, which is the day the clocks go forward (7:00 is 12:00 UTC).
  const c = draft({ title: 'Synthetic summary C' });
  got = await caused(() => act('writer', c, 'submit'), 2000);
  check('after today’s summary, the next waits for tomorrow', !got.some((x) => who(x.to) === 'editor') && queue().length === 1);
  got = await at('2027-03-14T11:59:00Z'); // 06:59 daylight time
  check('spring forward: nothing at 6:59', got.length === 0, to(got));
  got = await at('2027-03-14T12:01:00Z');
  check('spring forward: sent at 7:01', got.length === 1 && links(got[0])[0] === c, to(got));

  // Judged again when it is sent.
  got = await at('2027-03-16T15:00:00Z');
  await save('newsed', { daily: ['review'] });
  const moved = draft({ title: 'Synthetic moved' }), taken = draft({ title: 'Synthetic withdrawn' }), stays = draft({ title: 'Synthetic stays' });
  for (const id of [moved, taken, stays]) await act('writer', id, 'submit');
  run("UPDATE drafts SET section = 'youth', area = 'youth' WHERE id = ?", moved);
  await act('writer', taken, 'withdraw');
  got = await at('2027-03-17T13:00:00Z');
  const mine = got.find((x) => who(x.to) === 'newsed');
  check('a draft they can no longer open, and one withdrawn, are left out', !!mine && JSON.stringify(links(mine)) === JSON.stringify([stays]) && !/Synthetic moved|Synthetic withdrawn/.test(mine.raw), mine?.text);
  for (const [why, lose, restore] of [
    ['their sections are taken away', () => run('DELETE FROM user_sections WHERE user_id = ?', PEOPLE.newsed.id), () => run("INSERT INTO user_sections (user_id, section) VALUES (?, 'news')", PEOPLE.newsed.id)],
    ['their account is disabled', () => run("UPDATE users SET status = 'disabled' WHERE id = ?", PEOPLE.newsed.id), () => run("UPDATE users SET status = 'active' WHERE id = ?", PEOPLE.newsed.id)],
    ['they turn it off', () => run('UPDATE users SET notify_review = 0 WHERE id = ?', PEOPLE.newsed.id), () => run('UPDATE users SET notify_review = 1 WHERE id = ?', PEOPLE.newsed.id)],
    ['the organization turns it off', () => run(`INSERT INTO notice_settings (id, config, version, updated_at) VALUES (1, '{"kinds":{"review":{"off":true}}}', 99, 1) ON CONFLICT(id) DO UPDATE SET config = excluded.config`), () => run("UPDATE notice_settings SET config = '{}'")],
  ]) {
    run('DELETE FROM notice_queue');
    run('UPDATE notice_prefs SET summary_day = NULL');
    await at('2027-03-18T15:00:00Z');
    await act('writer', draft(), 'submit');
    lose();
    got = await at('2027-03-19T13:00:00Z');
    check(`${why} before the summary: nothing is sent to them and the row goes`, !got.some((x) => who(x.to) === 'newsed') && !queue().some((h) => h.user_id === PEOPLE.newsed.id), to(got));
    restore();
  }
  await save('newsed', {});

  // At most 30 lines.
  run('DELETE FROM notice_queue');
  run('UPDATE notice_prefs SET summary_day = NULL');
  await at('2027-03-22T15:00:00Z');
  await save('editor', { daily: ['assigned'] });
  const many = [];
  for (let i = 0; i < 35; i++) { many.push(draft({ by: 'admin' })); await assign('admin', many[i], 'editor'); }
  got = await at('2027-03-23T13:00:00Z');
  m = got.find((x) => who(x.to) === 'editor');
  check('35 notices: 30 lines then "and 5 more", one email', got.length === 1 && !!m && links(m).length === 30 && m.text.includes('...and 5 more: ') && m.html.includes('and 5 more') && m.subject.endsWith('(35)'), `${got.length} ${m && links(m).length}`);

  // Quiet hours past midnight, on the night the clocks go back.
  run('DELETE FROM notice_queue');
  await at('2027-11-07T03:00:00Z'); // Saturday 22:00, daylight time
  await save('editor', { quiet: ['21:00', '07:00'] });
  const n = draft({ title: 'Synthetic night' });
  got = await caused(() => act('writer', n, 'submit'), 2000);
  const normal = got.find((x) => who(x.to) === 'admin');
  check('in quiet hours: held for them, others at once', !!normal && !got.some((x) => who(x.to) === 'editor') && queue().length === 1, to(got));
  got = await at('2027-11-07T12:01:00Z'); // 06:01 standard time (07:01 had the clocks not moved)
  check('fall back: still quiet at 6:01', got.length === 0, to(got));
  got = await at('2027-11-07T13:01:00Z');
  m = got[0];
  check('fall back: sent at 7:01', got.length === 1 && who(m.to) === 'editor', to(got));
  check('...one held notice is the very message they would have had', !!m && !!normal && m.subject === normal.subject && m.text === normal.text && m.html === normal.html, m?.text);

  await at('2027-11-10T05:30:00Z'); // 23:30
  await save('editor', { quiet: ['23:00', '01:00'] });
  const n1 = draft(), n2 = draft();
  got = await caused(async () => { await act('writer', n1, 'submit'); await act('writer', n2, 'submit'); }, 2000);
  check('23:30 is inside 23:00 to 01:00', !got.some((x) => who(x.to) === 'editor') && queue().length === 2);
  got = await at('2027-11-10T06:30:00Z'); // 00:30
  check('...and so is 00:30', got.length === 0, to(got));
  got = await at('2027-11-10T07:01:00Z'); // 01:01
  check('...after it, one combined message', got.length === 1 && got[0].subject === 'IMConnected: notices held for you (2)' && JSON.stringify(links(got[0])) === JSON.stringify([n1, n2]), `${to(got)} ${got[0]?.subject}`);

  await at('2027-11-11T13:30:00Z'); // 07:30
  await save('editor', { daily: ['review'], quiet: ['06:00', '08:00'] });
  run('DELETE FROM notice_queue');
  run('UPDATE notice_prefs SET summary_day = NULL');
  run('INSERT INTO notice_queue (user_id, kind, draft_id, created_at) VALUES (?, ?, ?, ?)', PEOPLE.editor.id, 'review', n1, Date.parse('2027-11-10T20:00:00Z'));
  got = await at('2027-11-11T13:30:00Z');
  check('a summary due inside quiet hours waits for them to end', got.length === 0, to(got));
  got = await at('2027-11-11T14:01:00Z');
  check('...then goes', got.length === 1 && got[0].subject === 'IMConnected: your daily summary (1)', `${to(got)} ${got[0]?.subject}`);

  // Held, taken back, looked at (dropped), then sent for review again: that is news. One server throughout: 09:00.
  run('DELETE FROM notice_queue');
  await at('2027-11-12T15:00:00Z');
  await save('editor', { quiet: ['08:00', '10:00'] });
  const again = draft({ title: 'Synthetic taken back' });
  await caused(() => act('writer', again, 'submit'));
  await act('writer', again, 'withdraw');
  check('taken back while it waits: still in the queue', queue().length === 1);
  got = await caused(() => save('editor', {}));
  check('...looked at when quiet hours end: nothing is sent and the row goes', got.length === 0 && queue().length === 0, to(got));
  got = await caused(() => act('writer', again, 'submit'));
  check('...sent for review again: they are told', got.some((x) => who(x.to) === 'editor'), to(got));

  // Their own action is never told to them later.
  await save('editor', { quiet: ['08:00', '10:00'] });
  const own = draft({ by: 'admin' });
  got = await caused(() => assign('admin', own, 'editor'));
  check('assigned in quiet hours: waits', got.length === 0 && queue().length === 1);
  await assign('admin', own, 'admin');
  await assign('editor', own, 'editor');
  got = await caused(() => save('editor', {}));
  check('...then they took it themselves: never told of it', !got.some((x) => who(x.to) === 'editor') && queue().length === 0, to(got));

  // One person's row that can't be written never costs anyone the message.
  await save('editor', { daily: ['submission', 'review'] });
  run(`CREATE TRIGGER broken_queue BEFORE INSERT ON notice_queue WHEN NEW.user_id = ${PEOPLE.editor.id} BEGIN SELECT RAISE(ABORT, 'synthetic'); END`);
  got = await caused(() => agentStory('Synthetic unqueued story'));
  check('a notice that can’t be kept is sent now, to everyone', to(got) === 'admin editor newsed', to(got));
  run('DROP TRIGGER broken_queue');
  run(`CREATE TRIGGER broken_queue BEFORE INSERT ON notice_queue WHEN NEW.user_id = ${PEOPLE.editor.id} AND EXISTS (SELECT 1 FROM drafts WHERE id = NEW.draft_id AND title LIKE '%second%') BEGIN SELECT RAISE(ABORT, 'synthetic'); END`);
  got = await caused(() => fetch(`${BASE}/api/agent/stories/batch`, { method: 'POST', headers: AGENT, body: JSON.stringify({ requestId: 'synthetic-batch-half', stories: ['first', 'second'].map((n) => ({ title: `Synthetic batch ${n}`, body: BODY, section: 'news', sourceUrl: `https://example.invalid/half-${n}` })) }) }));
  check('a batch kept only in part is told once, now, with nothing left to repeat', to(got) === 'admin editor newsed' && queue().length === 0, `${to(got)} ${queue().length}`);
  run('DROP TRIGGER broken_queue');
  run(`CREATE TRIGGER broken_queue BEFORE INSERT ON notice_queue WHEN NEW.user_id = ${PEOPLE.editor.id} BEGIN SELECT RAISE(ABORT, 'synthetic'); END`);
  const unkept = draft();
  got = await caused(() => act('writer', unkept, 'submit'));
  check('...for review too', to(got) === 'admin editor newsed', to(got));
  run('DROP TRIGGER broken_queue');
  await save('editor', {});
  section('summary and quiet hours');
}

// ---------- (7) two processes, restarts, an unknown answer, the hourly limit ----------
async function once() {
  await stopServers();
  NOW = null;
  run('DELETE FROM notice_queue');
  run('DELETE FROM notice_prefs');
  const crowd = [];
  for (let i = 0; i < 8; i++) { person(`crowd${i}`, 'full'); crowd.push(`crowd${i}`); }
  const mine = Object.fromEntries(crowd.map((name) => [name, draft({ by: 'admin' })]));
  for (const name of crowd) run('UPDATE drafts SET assignee_id = ? WHERE id = ?', PEOPLE[name].id, mine[name]);
  const hold = (name, age = 1000) => run('INSERT INTO notice_queue (user_id, kind, draft_id, created_at) VALUES (?, ?, ?, ?)', PEOPLE[name].id, 'assigned', mine[name], Date.now() - age);
  crowd.forEach((name) => hold(name));
  let mark = mails.length;
  mailDelay = 150;
  await Promise.all([startServer(ROOT, PORT), startServer(ROOT, PORT2)]);
  await settle(2500);
  check('two processes: everyone gets exactly one', to(mails.slice(mark)) === crowd.join(' '), to(mails.slice(mark)));
  check('...and nothing is left', queue().length === 0);
  mailDelay = 0;
  await stopServers();

  hold('crowd0');
  mailMode = 'fail';
  mark = mails.length;
  await startServer();
  await settle(2000);
  mailMode = 'ok';
  await stopServers();
  await startServer();
  await settle(2000);
  check('an unknown answer is tried once and never sent again', mails.length - mark === 1 && queue().length === 0, `${mails.length - mark}`);
  await stopServers();

  hold('crowd1');
  mailMode = 'hang';
  mark = mails.length;
  await startServer();
  for (let i = 0; i < 100 && mails.length === mark; i++) await sleep(100);
  await stopServers('SIGKILL');
  mailMode = 'ok';
  check('stopped while sending: the row stays claimed', queue().length === 1 && queue()[0].claimed_at !== null);
  await startServer();
  await settle(2000);
  check('...and a restart does not send it again', mails.length - mark === 1, `${mails.length - mark}`);
  await stopServers();

  run('DELETE FROM notice_queue');
  run('DELETE FROM email_hour');
  run(`INSERT INTO email_settings (id, config, version, updated_at) VALUES (1, '{"hourlyLimit":1}', 1, 1)`);
  hold('crowd2');
  hold('crowd3');
  mark = mails.length;
  await startServer();
  await settle(2500);
  await sleep(1500);
  const limitedRows = one("SELECT COUNT(*) n FROM email_log WHERE result = 'limited'").n;
  check('...and it is not tried (or logged) at every check', limitedRows >= 1 && limitedRows <= 4, String(limitedRows));
  check('at the hourly limit one goes and the other waits, not lost', mails.length - mark === 1 && queue().length === 1 && queue()[0].claimed_at === null, `${mails.length - mark} ${JSON.stringify(queue())}`);
  run('DELETE FROM email_settings');
  await settle(2000);
  check('...and goes when the limit allows', mails.length - mark === 2 && queue().length === 0);

  // A certain refusal (a wrong key, say): tried again later, a few times only.
  await stopServers();
  RETRY_UNIT = '10';
  hold('crowd5');
  mailMode = 'refuse';
  mark = mails.length;
  await startServer();
  for (let i = 0; i < 100 && mails.length === mark; i++) await sleep(20);
  await sleep(60);
  mailMode = 'ok';
  await settle(1500);
  check('certainly refused, then the service works again: it still arrives, once', queue().length === 0 && mails.length - mark >= 2 && mails.length - mark <= 3, `${mails.length - mark} ${queue().length}`);
  hold('crowd6');
  mailMode = 'refuse';
  mark = mails.length;
  await settle(3500);
  mailMode = 'ok';
  check('refused every time: four tries, then dropped', mails.length - mark === 4 && queue().length === 0, `${mails.length - mark} ${queue().length}`);

  hold('crowd4', 8 * 86400_000);
  mark = mails.length;
  await settle(1500);
  check('a row a week old is deleted unsent', mails.length === mark && queue().length === 0);
  await stopServers();
  section('once only');
}

// ---------- screenshots ----------
async function shots() {
  if (!SHOTS) return;
  const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || '/opt/node-tools', 'package.json'));
  const { chromium } = require('playwright');
  fs.mkdirSync(SHOTS, { recursive: true });
  NOW = null;
  retime();
  run("DELETE FROM users WHERE email LIKE 'crowd%'");
  await startServer();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
  for (const width of [360, 390, 1280]) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, javaScriptEnabled: false });
    const page = await ctx.newPage();
    const visit = async (user, url) => {
      await ctx.clearCookies();
      await ctx.addCookies([{ name: '__Host-imc_session', value: PEOPLE[user].token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
      await page.goto(BASE + url, { waitUntil: 'networkidle' });
      check(`no sideways scroll: ${url} at ${width}`, await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
      const small = await page.evaluate(() => [...document.querySelectorAll('.ntc .notify-check, .ntc button, .ntc-words-link, .notices .notify-check, .notices button, .notices select, .notices input[type=time]')].map((e) => [e.tagName, e.textContent.trim().slice(0, 30), Math.round(e.getBoundingClientRect().height)]).filter(([, , h]) => h && h < 44));
      check(`44px targets: ${url} at ${width}`, small.length === 0, JSON.stringify(small.slice(0, 5)));
    };
    await visit('admin', '/admin/notices');
    await page.screenshot({ path: path.join(SHOTS, `notices-${width}.png`), fullPage: true });
    await visit('admin', '/admin/notices?kind=review');
    await page.fill('#ntc-open', 'A made-up hello from {site}.');
    await page.focus('#ntc-open');
    await Promise.all([page.waitForNavigation(), page.click('button[value=preview]')]);
    await page.screenshot({ path: path.join(SHOTS, `notices-words-preview-${width}.png`), fullPage: true });
    await visit('admin', '/admin/account');
    await page.locator('section[aria-labelledby="nt"]').screenshot({ path: path.join(SHOTS, `account-${width}.png`) });
    // By keyboard, without JavaScript.
    await visit('editor', '/admin/account');
    await page.focus('#when_approved');
    await page.keyboard.press('o');
    await page.locator('section[aria-labelledby="nt"] button[type=submit]').focus();
    await Promise.all([page.waitForNavigation(), page.keyboard.press('Enter')]);
    check(`no JavaScript, keyboard: once a day saves at ${width}`, one('SELECT daily FROM notice_prefs WHERE user_id = ?', PEOPLE.editor.id)?.daily.includes('approved'), one('SELECT daily FROM notice_prefs WHERE user_id = ?', PEOPLE.editor.id)?.daily);
    run('DELETE FROM notice_prefs');
    await ctx.close();
  }
  if (process.env.AXE_JS) {
    for (const width of [390, 1280]) for (const [user, url] of [['admin', '/admin/notices'], ['admin', '/admin/notices?kind=review'], ['editor', '/admin/account']]) {
      const ctx = await browser.newContext({ viewport: { width, height: 900 }, bypassCSP: true });
      await ctx.addCookies([{ name: '__Host-imc_session', value: PEOPLE[user].token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
      const page = await ctx.newPage();
      await page.goto(BASE + url, { waitUntil: 'networkidle' });
      await page.addScriptTag({ path: process.env.AXE_JS });
      const found = await page.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`));
      check(`axe: ${url} at ${width}`, found.length === 0, found.join(' | '));
      await ctx.close();
    }
  }
  const { buildSummaryEmail } = await (await import('vite')).createServer({ configFile: false, root: ROOT, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null, ws: false }, optimizeDeps: { noDiscovery: true } }).then((v) => { vite = v; return v.ssrLoadModule('/src/lib/email.ts'); });
  const m = buildSummaryEmail([{ name: 'New submissions', lines: [{ title: 'Spring work day at the Example Hills church', link: `${BASE}/admin/drafts/1` }] }, { name: 'Sent for review', lines: Array.from({ length: 33 }, (_, i) => ({ title: `A made-up school fair ${i + 1}`, link: `${BASE}/admin/drafts/${i + 2}` })) }], true, `${BASE}/admin/my-work`);
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 700 } });
    await page.setContent(m.html);
    await page.screenshot({ path: path.join(SHOTS, `summary-email-${width}.png`), fullPage: true });
    await page.close();
  }
  await stopServers();
  section('browser');
}

// ---------- (8) rolling back ----------
async function rollback() {
  if (!OLD_ROOT) return;
  await stopServers();
  NOW = null;
  run('DELETE FROM notice_queue');
  run('DELETE FROM notice_prefs');
  run(`INSERT INTO notice_prefs (user_id, daily, quiet_start, quiet_end) VALUES (?, '["review"]', 0, 1439)`, PEOPLE.editor.id);
  run('UPDATE users SET notify_review = 1');
  run('UPDATE users SET notify_review = 0 WHERE id = ?', PEOPLE.newsed.id);
  retime();
  const d = draft();
  await startServer(OLD_ROOT);
  check('rolled back: My account opens', (await req('editor', 'GET', '/admin/account')).status === 200);
  let got = await caused(() => act('writer', d, 'submit'));
  check('...once a day counts as on there, off stays off', got.some((m) => who(m.to) === 'editor') && !got.some((m) => who(m.to) === 'newsed'), to(got));
  await stopServers();
  await startServer();
  got = await caused(() => act('writer', draft(), 'submit'));
  check('forward again: the stored choices apply again', !got.some((m) => who(m.to) === 'editor') && queue().length === 1, to(got));
  await stopServers();
  section('rollback');
}

try {
  await startMail();
  await identity();
  scratch = path.join(root, 'data');
  fs.mkdirSync(scratch, { recursive: true });
  await startServer();
  db = openDatabase(scratch);
  people();
  await screen();
  await organization();
  await personal();
  await waiting();
  await once();
  await shots();
  await rollback();
  const all = logs.join('');
  check('the server logs hold no address, title or words', !/@synthetic\.invalid|submitter-marker|riley\.sample|Synthetic (draft|summary|worded)|Welcome to the team/.test(all));
} catch (err) {
  fails++;
  console.log('FAIL  the run stopped:', err?.stack ?? err);
  console.log(logs.join('').slice(-3000));
} finally {
  await browser?.close().catch(() => {});
  await vite?.close().catch(() => {});
  await stopServers('SIGKILL');
  mailServer?.closeAllConnections();
  mailServer?.close();
  try { db?.close(); } catch { /* closed already */ }
  fs.rmSync(root, { recursive: true, force: true });
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
}
