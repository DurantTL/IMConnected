#!/usr/bin/env node
// Account and security controls (issue #246), against the BUILT server, a local mock OpenID provider and a local mock of
// the email service: allowed sign-in methods on every path, the times, invitation domains and lifetime, signing out,
// pausing, My account's devices and sign-ins, and a database made by the previous release. Throwaway DATA_DIR, synthetic
// data only, no network.
//   npm run build
//   node scripts/test-account-controls.mjs      # from the repo root; PORT (default 11100, uses PORT..PORT+3)
// Browser checks (360px, targets, no JavaScript) need Playwright: PLAYWRIGHT_ROOT (default /opt/node-tools),
// CHROMIUM_PATH. SHOTS=<folder> saves screenshots at 390 and 1280px. OLD_ROOT=<built previous release> also checks that
// an older image ignores the new column and settings.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { Secret, TOTP } from 'otpauth';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { hashPassword } from '../src/lib/auth/password.ts';
import { deviceLabel, normalizeDomain, readSecurity, acceptedMethods } from '../src/lib/security-rules.ts';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 11100);
const BASE = `http://localhost:${PORT}`;
const OIDC_PORT = PORT + 1, MAIL_PORT = PORT + 2, OLD_PORT = PORT + 3;
const OIDC = `http://localhost:${OIDC_PORT}`;
const TENANT = '11111111-2222-3333-4444-555555555555';
const AUTH_SECRET = 'synthetic-account-controls-' + 's'.repeat(40);
process.env.AUTH_SECRET = AUTH_SECRET;
const PASSWORD = 'a long synthetic password 42';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-controls-'));
const dataDir = path.join(scratch, 'data');
const DAY = 86400000, HOUR = 3600000;
let passes = 0, fails = 0, db, mail;
const children = [], logs = [], sent = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const sha = (v) => createHash('sha256').update(v).digest('hex');
const unescape = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16))).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const chicago = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(ms));

// ---------- data ----------
const P = {};
let HASH;
function person(key, { role = 'editor', access = 'full', status = 'active', password = true, totp = true, name } = {}) {
  const now = Date.now();
  const email = `${key}@synthetic.invalid`;
  const id = Number(run('INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', email, name ?? `Synthetic ${key}`, role, access, status, now, now, status === 'invited' ? null : now).lastInsertRowid);
  if (password) run('INSERT INTO password_credentials (user_id, hash, updated_at) VALUES (?, ?, ?)', id, HASH, now);
  if (totp) run('INSERT INTO totp_credentials (user_id, secret_enc, confirmed_at, last_used_step, created_at) VALUES (?, ?, ?, 0, ?)', id, 'synthetic-unused', now, now);
  P[key] = { id, email };
  P[key].token = newSession(key);
  return id;
}
/** A session made directly, with any age. Returns the token. */
function newSession(key, { age = 0, idle = 0, expiresIn = 30 * DAY, fresh = 0, agent = null } = {}) {
  const token = randomBytes(32).toString('base64url'), now = Date.now();
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, user_agent, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)', sha(token), P[key].id, now - age, now - idle, now + expiresIn, agent, now - fresh);
  return token;
}
const resession = (key, opts) => (P[key].token = newSession(key, opts));
const alive = (token) => !!one('SELECT 1 FROM sessions WHERE id = ?', sha(token));
const sessionsOf = (key) => Number(one('SELECT COUNT(*) n FROM sessions WHERE user_id = ?', P[key].id).n);

// ---------- requests ----------
/** `who` is a key of P, a `{ token }` or `{ jar }`; fields may be an array of pairs. */
async function req(who, method, url, fields, { headers = {}, base = BASE, ip = '10.9.0.1' } = {}) {
  const jar = who && typeof who === 'object' ? (who.jar ??= {}) : null;
  const token = typeof who === 'string' ? P[who].token : who?.token;
  const cookies = [token ? `__Host-imc_session=${token}` : '', ...Object.entries(jar ?? {}).map(([k, v]) => `${k}=${v}`)].filter(Boolean).join('; ');
  const h = { 'X-Forwarded-For': ip, ...(cookies ? { Cookie: cookies } : {}), ...headers };
  if (method !== 'GET') h.Origin = base;
  let body;
  if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(url.startsWith('http') ? url : base + url, { method, headers: h, body, redirect: 'manual' });
  const set = res.headers.getSetCookie();
  for (const c of set) {
    const [pair] = c.split(';'); const i = pair.indexOf('=');
    const name = pair.slice(0, i), value = pair.slice(i + 1);
    if (jar) { if (/max-age=0/i.test(c) || !value) delete jar[name]; else jar[name] = value; }
  }
  return { status: res.status, text: await res.text(), loc: res.headers.get('location') ?? '', cookies: set };
}
const alertOf = (r) => unescape(/class="admin-error" role="alert"[^>]*>([\s\S]*?)<\/p>/.exec(r.text)?.[1] ?? '').trim();
const sessionCookie = (r) => r.cookies.find((c) => c.startsWith('__Host-imc_session=') && !/max-age=0/i.test(c));

const version = () => Number(one('SELECT version FROM security_settings WHERE id = 1')?.version ?? 0);
const config = () => JSON.parse(one('SELECT config FROM security_settings WHERE id = 1')?.config ?? 'null');
const DEFAULT_FORM = { lifetimeDays: '7', idleHours: '12', freshMinutes: '10', inviteDays: '7', domains: '' };
const ALL = ['password', 'passkey', 'google', 'microsoft'];
/** Save the settings screen as the administrator, with a session that just proved its second step. */
const save = (change = {}, { methods = ALL, who = 'admin', extra = {} } = {}) => req(who, 'POST', '/admin/security', [
  ...methods.map((m) => [`method_${m}`, '1']),
  ...Object.entries({ action: 'save', version: String(version()), page_user: String(P[who].id), ...DEFAULT_FORM, ...change, ...extra }),
]);
const reset = async () => { resession('admin'); const r = await save(); if (r.status !== 303) throw new Error(`could not restore settings: ${r.status} ${alertOf(r)}`); };
const editors = (who, fields) => req(who, 'POST', '/admin/editors', [['page_user', String(P[who].id)], ...Object.entries(fields)]);
const seen = async (who, id) => new RegExp(`name="seen" value="([^"]+)"[^>]*>\\s*<input type="hidden" name="id" value="${id}"`).exec((await req(who, 'GET', '/admin/editors')).text)?.[1];

function start(args, env, port, cwd = ROOT) {
  const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  children.push(child);
  return { child, ready: async () => { for (let i = 0; i < 150; i++) { try { await fetch(`http://localhost:${port}/admin/login`, { redirect: 'manual' }); return true; } catch { await sleep(200); } } return false; } };
}
const serverEnv = (port) => ({
  HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dataDir, SITE_URL: `http://localhost:${port}`, AUTH_SECRET, NODE_ENV: 'production', TRUST_PROXY: '1',
  RESEND_API_KEY: 're_synthetic_key', EMAIL_API_URL: `http://localhost:${MAIL_PORT}/emails`, EMAIL_FROM: 'Synthetic <site@synthetic.invalid>',
  GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', NO_PROXY: 'localhost,127.0.0.1', SCHEDULE_CHECK_MS: '300', SCHEDULE_START_DELAY_MS: '0', OAUTH_TEST_ENDPOINTS: '1',
  GOOGLE_CLIENT_ID: 'mock google+client:id%1', GOOGLE_CLIENT_SECRET: 'mock+google secret:%s/x',
  MICROSOFT_CLIENT_ID: 'mock ms+client:id%2', MICROSOFT_CLIENT_SECRET: 'mock+ms secret:%s/y', MICROSOFT_TENANT_ID: TENANT,
  OAUTH_GOOGLE_AUTH_URL: `${OIDC}/google/authorize`, OAUTH_GOOGLE_TOKEN_URL: `${OIDC}/google/token`, OAUTH_GOOGLE_ISSUER: `${OIDC}/google`,
  OAUTH_MICROSOFT_AUTH_URL: `${OIDC}/microsoft/authorize`, OAUTH_MICROSOFT_TOKEN_URL: `${OIDC}/microsoft/token`, OAUTH_MICROSOFT_ISSUER: `${OIDC}/microsoft`,
});

/** Google sign-in as a browser would: start, the mock's redirect, the callback. `between` runs while the person is at the provider. */
async function google(identity, { between, who = { jar: {} }, from = '/admin/oauth/google' } = {}) {
  await fetch(`${OIDC}/__identity`, { method: 'POST', body: JSON.stringify({ email_verified: true, ...identity }) });
  const begin = await req(who, 'GET', from);
  if (!begin.loc.startsWith(OIDC)) return { begin, who };
  const back = await fetch(begin.loc, { redirect: 'manual' });
  await between?.();
  return { begin, who, end: await req(who, 'GET', back.headers.get('location')) };
}
const link = (key) => run("INSERT OR IGNORE INTO oauth_accounts (provider, provider_user_id, user_id, email_at_link, created_at) VALUES ('google', ?, ?, ?, ?)", `sub-${key}`, P[key].id, P[key].email, Date.now());
let ipN = 0;
const login = (key, password = PASSWORD) => req({ jar: {} }, 'POST', '/admin/login', { email: P[key].email, password }, { ip: `10.20.${++ipN}.1` });

/** A database as the release before this one left it: every migration below 062, people and a session with a whole user agent. */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
async function seedPrevious() {
  HASH = await hashPassword(PASSWORD);
  db = openDatabase(dataDir);
  runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')).filter((m) => m.name < '062'));
  run('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, 1)', 'git_adopted_at', '1');
  person('admin', { role: 'admin' });
  person('second', { role: 'admin' });
  person('editor');
  person('writer', { access: 'contributor' });
  P.old = { id: P.editor.id, token: newSession('editor', { agent: UA, expiresIn: 3 * DAY }) };
}

async function defaults() {
  check('migration 062 applied to the previous release’s database', !!one("SELECT 1 FROM schema_migrations WHERE name = '062_account_controls.sql'") && !one('SELECT 1 FROM security_settings') && !one('SELECT 1 FROM users WHERE paused_until IS NOT NULL'));
  check('a session made before still works', (await req('old', 'GET', '/admin/account')).status === 200);
  check('...and only a short browser name is kept of it', one('SELECT user_agent a FROM sessions WHERE id = ?', sha(P.old.token)).a === 'Chrome on Windows');
  check('the administrator role was given the new permission', !!one("SELECT 1 FROM role_permissions WHERE role_id = 'admin' AND permission = 'security.manage'") && Number(one("SELECT COUNT(*) n FROM role_permissions WHERE permission = 'security.manage'").n) === 1);
  const page = await req('admin', 'GET', '/admin/security');
  check('the screen opens for an administrator, with the standard times chosen', page.status === 200 && ['7 days (standard)', '12 hours (standard)', '10 minutes (standard)'].every((t) => new RegExp(`selected[^>]*>${t.replace(/[()]/g, '\\$&')}`).test(page.text)) && /two-step sign-in is always required/i.test(page.text));
  check('...and there is no switch for two-step sign-in', !/name="(two_step|twostep|mfa|method_totp)/i.test(page.text));
  check('an editor gets 403, and the menu doesn’t offer it', (await req('editor', 'GET', '/admin/security')).status === 403 && !(await req('editor', 'GET', '/admin/my-work')).text.includes('/admin/security') && (await req('admin', 'GET', '/admin/my-work')).text.includes('href="/admin/security"'));
  check('...and can’t post to it', (await req('editor', 'POST', '/admin/security', { action: 'signout_everyone', confirm: '1' })).status === 403 && alive(P.editor.token));
  const signedOut = await req(null, 'GET', '/admin/login');
  check('the sign-in page offers every method as before', /name="password"/.test(signedOut.text) && signedOut.text.includes('Sign in with Google') && signedOut.text.includes('Sign in with Microsoft'));
  for (const [name, opts, ok] of [['idle 11 hours', { idle: 11 * HOUR }, true], ['idle 13 hours', { idle: 13 * HOUR }, false], ['6.9 days old', { age: 6.9 * DAY }, true], ['7.1 days old, whatever expiry is stored', { age: 7.1 * DAY }, false]]) {
    const token = newSession('editor', opts);
    check(`defaults: a session ${name} is ${ok ? 'accepted' : 'refused'}`, ((await req({ token }, 'GET', '/admin/account')).status === 200) === ok);
  }
  check('defaults: a second step 9 minutes old is fresh, 11 minutes old is asked again', !(await req({ token: newSession('admin', { fresh: 9 * 60000 }) }, 'GET', '/admin/security')).text.includes('id="sec-code"') && (await req({ token: newSession('admin', { fresh: 11 * 60000 }) }, 'GET', '/admin/security')).text.includes('id="sec-code"'));
  const r = await login('editor');
  check('defaults: a sign-in lasts 7 days in the cookie, and keeps only a short browser name', r.status === 303 && /max-age=604800/i.test(sessionCookie(r) ?? ''), sessionCookie(r));
}

function rules() {
  check('device labels are short and stable', deviceLabel(UA) === 'Chrome on Windows' && deviceLabel('Chrome on Windows') === 'Chrome on Windows' && deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1') === 'Safari on iPhone' && deviceLabel('curl/8.0 <script>') === 'Unknown browser');
  check('domains are exact and normalized', normalizeDomain(' @Example.ORG. ') === 'example.org' && [ 'localhost', '*.example.org', 'a@b.org', 'exa mple.org', '1.2.3.4', '' ].every((d) => normalizeDomain(d) === null));
  const d = readSecurity({ methods: { password: false, passkey: 'no' }, lifetimeDays: 999, idleHours: '1', domains: ['Bad Domain', 'ok.example'] });
  check('stored values are read leniently, each falling back alone', !d.methods.password && d.methods.passkey && d.lifetimeDays === 7 && d.idleHours === 12 && d.domains.join() === 'ok.example' && readSecurity(null).methods.password && readSecurity('x').freshMinutes === 10);
  check('when no turned-on method works on this server, the password is accepted', acceptedMethods({ password: false, passkey: false, google: true, microsoft: false }, { password: true, passkey: true, google: false, microsoft: false }).password === true);
}

async function validation() {
  const before = () => version();
  let v = before();
  for (const [name, r] of [
    ['a time that is not a choice', await save({ idleHours: '2' })],
    ['a domain that is not one', await save({ domains: 'not a domain!' })],
    ['every method off', await save({}, { methods: [] })],
  ]) check(`${name} is refused and nothing is saved`, r.status === 400 && version() === v, `${r.status} ${alertOf(r)}`);
  check('no JavaScript is needed to save', (await save({ idleHours: '8' })).status === 303 && config().idleHours === 8);
  const audit = one("SELECT user_id, detail, target FROM audit_log WHERE action = 'security.update' ORDER BY id DESC");
  check('the audit entry holds field names and ids only', audit.user_id === P.admin.id && JSON.stringify(JSON.parse(audit.detail)) === '{"fields":["idleHours"],"version":1}');
  v = before();
  let r = await save({ idleHours: '4' }, { extra: { version: '0' } });
  check('a page from an older version is refused (409) and shows the stored values', r.status === 409 && version() === v && /selected[^>]*>8 hours/.test(r.text), `${r.status} ${alertOf(r)}`);
  r = await save({ idleHours: '4' }, { extra: { page_user: String(P.editor.id) } });
  check('a page someone else opened on this computer changes nothing', r.status === 409 && version() === v);
  P.admin.token = newSession('admin', { fresh: HOUR });
  r = await save({ idleHours: '4' });
  check('saving needs a fresh second step', r.status === 401 && version() === v, `${r.status}`);
  r = await req('admin', 'POST', '/admin/security', { action: 'signout_everyone', confirm: '1', keep: '1', page_user: String(P.admin.id) });
  check('...and so does signing everyone out', r.status === 401 && sessionsOf('editor') > 0);
  run('INSERT INTO security_settings (id, config, version, updated_at) VALUES (1, ?, 1, 1) ON CONFLICT (id) DO UPDATE SET config = excluded.config', '{"lifetimeDays":999,"methods":7,"domains":"x"}');
  check('an unreadable row is the standard behaviour', (await req({ token: newSession('editor', { age: 6 * DAY }) }, 'GET', '/admin/account')).status === 200 && (await req(null, 'GET', '/admin/login')).text.includes('name="password"'));
  await reset();
}

async function methods() {
  let v = version();
  let r = await save({}, { methods: ['google', 'microsoft', 'passkey'] });
  check('turning passwords off is refused while no administrator has another way in', r.status === 409 && /no active administrator/.test(alertOf(r)) && version() === v, alertOf(r));
  link('admin');
  r = await save({}, { methods: ['google', 'microsoft', 'passkey'] });
  check('...then it names who would have no way in, and saves nothing yet', r.status === 409 && version() === v && r.text.includes('no way to sign in') && r.text.includes('<li>Synthetic editor</li>') && r.text.includes('<li>Synthetic second</li>') && !r.text.includes('<li>Synthetic admin</li>'), alertOf(r));
  const mark = /name="mark" value="([^"]+)"/.exec(r.text)?.[1];
  r = await save({}, { methods: ['google', 'microsoft', 'passkey'], extra: { confirm: '1', mark: 'something-else' } });
  check('a confirmation of another list is not enough', r.status === 409 && version() === v);
  const already = P.editor.token;
  r = await save({}, { methods: ['google', 'microsoft', 'passkey'], extra: { confirm: '1', mark } });
  check('confirmed, it saves', r.status === 303 && config().methods.password === false, alertOf(r));
  check('people already signed in stay signed in', (await req({ token: already }, 'GET', '/admin/account')).status === 200);

  // Every path that uses a password.
  r = await req(null, 'GET', '/admin/login');
  check('password off: the sign-in page has no password form', !r.text.includes('name="password"') && r.text.includes('Sign in with Google'));
  r = await login('editor');
  check('password off: a posted password is refused and starts no session', r.status === 403 && !sessionCookie(r) && /turned off/.test(alertOf(r)));
  resession('editor');
  const hash = one('SELECT hash FROM password_credentials WHERE user_id = ?', P.editor.id).hash;
  r = await req('editor', 'POST', '/admin/account', { action: 'password', current: PASSWORD, next: PASSWORD + '!', confirm: PASSWORD + '!' });
  check('password off: changing it is refused, and the stored one is kept', r.status === 403 && one('SELECT hash FROM password_credentials WHERE user_id = ?', P.editor.id).hash === hash);
  person('nopass', { password: false });
  r = await req('nopass', 'POST', '/admin/account', { action: 'password_set', next: PASSWORD, confirm: PASSWORD });
  check('password off: setting one is refused', r.status === 403 && !one('SELECT 1 FROM password_credentials WHERE user_id = ?', P.nopass.id));
  check('password off: My account offers no password card', !(await req('editor', 'GET', '/admin/account')).text.includes('name="current"'));
  person('guest', { status: 'invited', password: false, totp: false, access: 'contributor' });
  const invite = randomBytes(32).toString('base64url');
  run('INSERT INTO invites (token_hash, user_id, expires_at) VALUES (?, ?, ?)', sha(invite), P.guest.id, Date.now() + DAY);
  r = await req(null, 'GET', `/admin/invite/${invite}`);
  check('password off: the invitation offers the work accounts instead', r.status === 200 && !r.text.includes('name="password"') && r.text.includes('Sign in with Google'));
  r = await req(null, 'POST', `/admin/invite/${invite}`, { name: 'Synthetic guest', password: PASSWORD, confirm: PASSWORD });
  check('password off: accepting with a password is refused', r.status === 403 && one('SELECT status FROM users WHERE id = ?', P.guest.id).status === 'invited' && !one('SELECT 1 FROM password_credentials WHERE user_id = ?', P.guest.id));
  let g = await google({ sub: 'sub-admin', email: P.admin.email });
  check('password off: a linked Google account still signs in', g.end?.loc === '/admin/2fa', g.end?.loc);
  resession('admin');
  await reset();
  r = await login('editor');
  check('turned on again, the stored password works again', r.status === 303 && r.loc === '/admin/2fa');

  // Google off.
  link('editor');
  g = await google({ sub: 'sub-editor', email: P.editor.email }, { between: async () => { resession('admin'); const s = await save({}, { methods: ['password', 'passkey', 'microsoft'], extra: {} }); if (s.status === 409) { const m = /name="mark" value="([^"]+)"/.exec(s.text)?.[1]; await save({}, { methods: ['password', 'passkey', 'microsoft'], extra: { confirm: '1', mark: m } }); } } });
  check('Google off while at the provider: the callback refuses', g.end?.loc === '/admin/login?oauth=unavailable' && !g.who.jar['__Host-imc_session'], g.end?.loc);
  r = await req(null, 'GET', '/admin/oauth/google');
  check('Google off: starting is refused, and no button shows', r.loc === '/admin/login?oauth=unavailable' && !(await req(null, 'GET', '/admin/login')).text.includes('Sign in with Google'));
  resession('second');
  r = await req('second', 'POST', '/admin/account', { action: 'oauth_link', provider: 'google' });
  check('Google off: linking is refused', r.status === 403 && !r.loc);
  check('Google off: the link stays stored', !!one("SELECT 1 FROM oauth_accounts WHERE user_id = ?", P.editor.id));
  await reset();
  g = await google({ sub: 'sub-editor', email: P.editor.email });
  check('turned on again, the same link signs in', g.end?.loc === '/admin/2fa', g.end?.loc);

  // Unlinking counts only methods that work.
  await save({}, { methods: ['google', 'passkey', 'microsoft'] }).then(async (s) => { const m = /name="mark" value="([^"]+)"/.exec(s.text)?.[1]; if (m) await save({}, { methods: ['google', 'passkey', 'microsoft'], extra: { confirm: '1', mark: m } }); });
  resession('editor');
  r = await req('editor', 'POST', '/admin/account', { action: 'oauth_unlink', provider: 'google' });
  check('with passwords off, the only linked account can’t be unlinked for a password that doesn’t work', r.status === 409 && !!one('SELECT 1 FROM oauth_accounts WHERE user_id = ?', P.editor.id), `${r.status} ${alertOf(r)}`);
  // ...and the last administrator who can sign in is protected.
  resession('admin'); resession('second', {});
  run("UPDATE users SET role = 'admin', access = 'full', role_stamp = role_stamp + 1 WHERE id = ?", P.editor.id);
  await reset();

  run("UPDATE users SET role = 'editor', access = 'full', role_id = NULL, role_stamp = role_stamp + 1 WHERE id = ?", P.editor.id);

  // Passkeys off.
  r = await save({}, { methods: ['password', 'google', 'microsoft'] });
  check('passkeys can be turned off', r.status === 303, alertOf(r));
  r = await req(null, 'POST', '/api/admin/passkeys/login/options');
  check('passkey off: no sign-in options', r.status === 403);
  r = await req({ jar: {} }, 'POST', '/admin/login', { passkey: '{"id":"x"}' });
  check('passkey off: a posted passkey sign-in is refused', r.status === 403 && !sessionCookie(r));
  resession('writer');
  check('passkey off: no options to add one', (await req('writer', 'POST', '/api/admin/passkeys/register/options')).status === 403);
  r = await req('writer', 'POST', '/admin/account', { action: 'passkey_add', passkey: '{"id":"x"}' });
  check('passkey off: adding one is refused', r.status === 403 && !one('SELECT 1 FROM passkeys WHERE user_id = ?', P.writer.id));
  check('passkey off: the sign-in page has no passkey button', !(await req(null, 'GET', '/admin/login')).text.includes('passkey-card'));
  run("INSERT INTO passkeys (id, user_id, public_key, counter, device_name, created_at) VALUES ('synthetic-credential', ?, 'x', 0, 'Synthetic key', ?)", P.writer.id, Date.now());
  check('passkey off: an existing one is still listed and still serves as the second step', (await req('writer', 'GET', '/admin/account')).text.includes('Synthetic key') && (await req('writer', 'POST', '/api/admin/passkeys/options')).status === 200);
  run("DELETE FROM passkeys WHERE id = 'synthetic-credential'");
  await reset();
}

/** The last way in that works can't be taken away, and someone left without one can be let back in. */
async function waysIn() {
  const OFF = ['google', 'microsoft', 'passkey'];
  const off = async () => { resession('admin'); const a = await save({}, { methods: OFF }); const m = /name="mark" value="([^"]+)"/.exec(a.text)?.[1]; const b = m ? await save({}, { methods: OFF, extra: { confirm: '1', mark: m } }) : a; if (b.status !== 303) throw new Error(`could not turn passwords off: ${b.status} ${alertOf(b)}`); };
  const key = (who, id) => run("INSERT INTO passkeys (id, user_id, public_key, counter, device_name, created_at) VALUES (?, ?, 'x', 0, 'Synthetic key', ?)", id, P[who].id, Date.now());
  const has = (who, table) => !!one(`SELECT 1 FROM ${table} WHERE user_id = ?`, P[who].id);
  const status = (who) => one('SELECT status FROM users WHERE id = ?', P[who].id).status;
  const act = async (who, target, action, extra = {}) => editors(who, { action, id: String(P[target].id), seen: (await seen(who, P[target].id)) ?? '', ...extra });

  // The forms can be confirmed with a passkey.
  key('admin', 'synthetic-admin-key');
  let r = await req({ token: newSession('admin', { fresh: HOUR }) }, 'GET', '/admin/security');
  const forms = [...r.text.matchAll(/<form class="admin-card sec-form"[\s\S]*?<\/form>/g)].map((m) => m[0]);
  check('both forms on the screen can be confirmed with a passkey', forms.length === 2 && forms.every((f) => f.includes('data-has-passkeys') && /name="assertion"/.test(f) && f.includes('leave empty to confirm with a passkey') && !/name="code"[^>]*required/.test(f)));
  r = await req({ token: newSession('admin') }, 'GET', '/admin/security');
  check('with a recent second step, neither form asks for a passkey first', r.text.includes('sec-form') && !r.text.includes('data-fresh-form') && !r.text.includes('data-has-passkeys'));

  // My account: a passkey that is the last way in.
  link('admin'); // so that turning passwords off is allowed
  await off();
  run('DELETE FROM oauth_accounts WHERE user_id = ?', P.admin.id);
  resession('admin');
  r = await req('admin', 'POST', '/admin/account', { action: 'passkey_remove', id: 'synthetic-admin-key' });
  check('with passwords off, the passkey that is the last way in can’t be removed', r.status === 409 && has('admin', 'passkeys') && /last one that works/.test(alertOf(r)), `${r.status} ${alertOf(r)}`);
  key('admin', 'synthetic-admin-key-2');
  r = await req('admin', 'POST', '/admin/account', { action: 'passkey_remove', id: 'synthetic-admin-key-2' });
  check('...a spare one is not refused: it only asks for the code this page always asks for', r.status === 401 && /not valid/.test(alertOf(r)), `${r.status} ${alertOf(r)}`);

  // Another administrator, with only a password, can't take the last one who can sign in away.
  resession('second');
  for (const [action, extra] of [['reset2fa', {}], ['disable', {}], ['role', { role: 'editor' }], ['pause', { until: chicago(Date.now()) }]]) {
    r = await act('second', 'admin', action, extra);
    check(`...nor can another administrator: ${action}`, r.status === 409 && /only administrator who can sign in/.test(alertOf(r)) && status('admin') === 'active' && has('admin', 'passkeys') && !one('SELECT paused_until p FROM users WHERE id = ?', P.admin.id).p, `${r.status} ${alertOf(r)}`);
  }
  run('DELETE FROM passkeys WHERE user_id = ?', P.admin.id);
  link('admin');
  r = await act('second', 'admin', 'oauth_unlink', { provider: 'google' });
  check('...nor unlink their only work account', r.status === 409 && has('admin', 'oauth_accounts'), `${r.status} ${alertOf(r)}`);

  // Someone with a saved password that doesn't work.
  person('stuck');
  link('stuck');
  resession('admin');
  r = await act('admin', 'stuck', 'reset2fa');
  check('a reset while passwords are off puts someone with a saved password back to Invited', r.status === 200 && status('stuck') === 'invited' && has('stuck', 'password_credentials') && !has('stuck', 'oauth_accounts'), `${r.status} ${alertOf(r)}`);
  r = await act('admin', 'stuck', 'resend');
  check('...and they can be invited again', r.status === 200 && has('stuck', 'invites'), `${r.status} ${alertOf(r)}`);
  let g = await google({ sub: 'sub-stuck', email: P.stuck.email });
  check('...and accept with a work account', g.end?.loc === '/admin/2fa/setup' && status('stuck') === 'active', g.end?.loc);
  person('back', { status: 'disabled' });
  resession('admin');
  r = await act('admin', 'back', 'enable');
  check('enabling someone whose only way in is turned off puts them back to Invited', r.status === 200 && status('back') === 'invited', `${r.status} ${alertOf(r)}`);

  await act('admin', 'back', 'resend');
  g = await google({ sub: 'sub-back', email: P.back.email });
  check('...and after accepting they prove the second step they still have', g.end?.loc === '/admin/2fa' && status('back') === 'active' && (await req(g.who, 'GET', '/admin/2fa')).status === 200, g.end?.loc);

  // The server script judges a password that is turned off as none.
  const script = (who, ...args) => spawnSync(process.execPath, ['scripts/reset-2fa.mjs', P[who].email, ...args], { cwd: ROOT, env: { ...process.env, DATA_DIR: dataDir }, encoding: 'utf8' });
  person('phone');
  let s = script('phone');
  check('reset-2fa: with passwords off, someone with a saved password goes back to Invited', s.status === 0 && status('phone') === 'invited' && has('phone', 'password_credentials'), `${s.status} ${s.stderr.slice(0, 200)}`);
  run("UPDATE users SET paused_until = ? WHERE role = 'admin' AND id <> ?", Date.now() + DAY, P.admin.id);
  s = script('admin');
  check('reset-2fa: ...and the only administrator is refused, with what to run first', s.status === 2 && s.stderr.includes('reset-security-settings.mjs') && status('admin') === 'active' && has('admin', 'totp_credentials'), `${s.status} ${s.stderr.slice(0, 200)}`);
  run('UPDATE users SET paused_until = NULL');

  // Nobody left who could sign in: the password is accepted again, and only then.
  check('passwords stay off while an administrator can sign in', (await login('editor')).status === 403);
  run('DELETE FROM oauth_accounts WHERE user_id = ?', P.admin.id);
  r = await login('second');
  check('when no administrator could sign in, passwords work again, still with the second step', r.status === 303 && r.loc === '/admin/2fa', `${r.status} ${alertOf(r)}`);
  resession('admin');
  r = await act('admin', 'second', 'disable');
  check('...and administrators can still be managed', r.status === 200 && status('second') === 'disabled', `${r.status} ${alertOf(r)}`);
  run("UPDATE users SET status = 'active' WHERE id = ?", P.second.id);
  link('editor');
  resession('editor');
  r = await req('editor', 'POST', '/admin/account', { action: 'oauth_unlink', provider: 'google' });
  check('...a password accepted only for now does not count as the other way in', r.status === 409 && has('editor', 'oauth_accounts'), `${r.status} ${alertOf(r)}`);

  // A first step begun before a method is turned off can't be finished; ended sessions stay ended.
  await reset();
  link('admin');
  await login('editor');
  check('a first step is waiting', Number(one('SELECT COUNT(*) n FROM sessions WHERE mfa_passed = 0').n) > 0);
  await off();
  check('...and turning a method off ends it', Number(one('SELECT COUNT(*) n FROM sessions WHERE mfa_passed = 0').n) === 0);
  run("UPDATE security_settings SET config = json_set(config, '$.methods.later', json('false'), '$.laterField', 7)");
  await reset();
  check('what a later release stored stays', config().methods.later === false && config().laterField === 7);
  resession('admin');
  await save({ idleHours: '1' });
  const left = newSession('editor', { idle: 5 * HOUR });
  resession('admin');
  await save({ idleHours: '24' });
  check('a longer idle time never brings back a sign-in that had ended', !alive(left) && (await req({ token: left }, 'GET', '/admin/account')).status === 302);
  await reset();

  // A pause changed by someone else.
  person('leave');
  const day = (n) => chicago(Date.now() + n * DAY);
  resession('admin'); resession('second');
  await act('admin', 'leave', 'pause', { until: day(3), seen_pause: '' });
  const until = () => one('SELECT paused_until p FROM users WHERE id = ?', P.leave.id).p;
  const old = String(until());
  check('the page carries the pause it shows', (await req('admin', 'GET', '/admin/editors')).text.includes(`name="seen_pause" value="${old}"`));
  await act('second', 'leave', 'pause', { until: day(20), seen_pause: old });
  const longer = until();
  r = await act('admin', 'leave', 'unpause', { seen_pause: old });
  check('an old page can’t end a pause someone else made longer', r.status === 409 && until() === longer && longer > Number(old), `${r.status} ${alertOf(r)}`);
  r = await act('admin', 'leave', 'unpause', { seen_pause: String(longer) });
  check('...a current one can', r.status === 200 && !until(), `${r.status} ${alertOf(r)}`);
}

async function times() {
  const open = async (opts) => (await req({ token: newSession('editor', opts) }, 'GET', '/admin/account')).status === 200;
  const old = newSession('editor', { idle: 2 * HOUR }), aged = newSession('editor', { age: 2 * DAY });
  resession('admin');
  await save({ idleHours: '1' });
  check('a shorter idle time applies to a session that already exists, at its next request', (await req({ token: old }, 'GET', '/admin/account')).status === 302 && !alive(old));
  check('...59 minutes is still in', await open({ idle: 50 * 60000 }));
  resession('admin');
  await save({ lifetimeDays: '1' });
  check('a shorter lifetime applies to a session that already exists', await open({}) && (await req({ token: aged }, 'GET', '/admin/account')).status === 302 && !alive(aged));
  let r = await login('writer');
  const made = one('SELECT created_at c, expires_at e FROM sessions WHERE user_id = ? ORDER BY created_at DESC', P.writer.id);
  check('a new sign-in gets the chosen lifetime, in the cookie too', /max-age=86400/i.test(sessionCookie(r) ?? '') && made.e - made.c === DAY);
  resession('admin');
  await save({ lifetimeDays: '30', idleHours: '24' });
  check('a longer lifetime does not revive or extend a session that was given less', !(await open({ expiresIn: -1000 })) && await open({ age: 20 * DAY }) && await open({ idle: 23 * HOUR }) && !(await open({ age: 31 * DAY })));
  resession('admin');
  await save({ freshMinutes: '5' });
  const stale = newSession('admin', { fresh: 6 * 60000 });
  check('a shorter fresh time applies at once', (await req({ token: stale }, 'GET', '/admin/security')).text.includes('id="sec-code"'));
  resession('admin');
  await save({ freshMinutes: '30' });
  check('...and a longer one too', !(await req({ token: newSession('admin', { fresh: 20 * 60000 }) }, 'GET', '/admin/security')).text.includes('id="sec-code"'));
  await reset();
  const token = newSession('editor', { idle: 5 * 60000 });
  const draft = Number(run("INSERT INTO drafts (status, source, title, section, area, body, review_state, created_at, updated_at) VALUES ('new', 'editor', 'Synthetic draft', 'news', 'conference', 'Made up.', 'draft', 5, 5)").lastInsertRowid);
  const last = one('SELECT last_seen_at l FROM sessions WHERE id = ?', sha(token)).l;
  await req({ token }, 'POST', `/api/admin/drafts/${draft}/presence`, { tab: 'synthetic-tab-0001' });
  check('the presence heartbeat still isn’t activity', one('SELECT last_seen_at l FROM sessions WHERE id = ?', sha(token)).l === last);
}

async function invitations() {
  const invite = (email) => { resession('admin'); return editors('admin', { action: 'invite', name: 'Synthetic Person', email, role: 'contributor' }); };
  const inviteRow = (email) => one('SELECT i.expires_at e, i.token_hash t, u.id FROM users u JOIN invites i ON i.user_id = u.id WHERE u.email = ? AND i.used_at IS NULL', email);
  let r = await invite('first@synthetic.invalid');
  const first = inviteRow('first@synthetic.invalid');
  const firstLink = sent.at(-1)?.text.match(/\/admin\/invite\/\S+/)?.[0];
  check('standard: an invitation lasts 7 days and the email says so', r.status === 200 && Math.abs(first.e - Date.now() - 7 * DAY) < 60000 && /works for 7 days/.test(sent.at(-1).text) && /choose a password/.test(sent.at(-1).text));
  resession('admin');
  await save({ inviteDays: '1', domains: '@Allowed.Invalid, other.invalid' });
  check('domains are stored normalized', config().domains.join() === 'allowed.invalid,other.invalid');
  check('an invitation already sent keeps its date', inviteRow('first@synthetic.invalid').e === first.e);
  for (const bad of ['person@synthetic.invalid', 'person@sub.allowed.invalid', 'person@allowed.invalid.example']) {
    r = await invite(bad);
    check(`inviting ${bad.split('@')[1]} is refused`, r.status === 400 && /domain/.test(alertOf(r)) && !one('SELECT 1 FROM users WHERE email = ?', bad), `${r.status} ${alertOf(r)}`);
  }
  r = await invite('Person@ALLOWED.invalid');
  const allowed = inviteRow('person@allowed.invalid');
  check('an allowed domain is invited, for the chosen time', r.status === 200 && Math.abs(allowed.e - Date.now() - DAY) < 60000 && /works for 1 day\./.test(sent.at(-1).text));
  resession('admin');
  r = await editors('admin', { action: 'resend', id: String(first.id) });
  check('sending again to a domain no longer allowed is refused, and the old date stays', r.status === 400 && /domain/.test(alertOf(r)) && inviteRow('first@synthetic.invalid').t === first.t, alertOf(r));
  r = await req(null, 'GET', firstLink);
  check('...and it can’t be accepted', r.status === 404);
  r = await req(null, 'POST', firstLink, { name: 'Synthetic Person', password: PASSWORD, confirm: PASSWORD });
  check('...nor by posting', r.status === 404 && one('SELECT status FROM users WHERE id = ?', first.id).status === 'invited');
  const g = await google({ sub: 'sub-first', email: 'first@synthetic.invalid' });
  check('...nor with a work account', g.end?.loc === '/admin/login?oauth=no_account' && one('SELECT status FROM users WHERE id = ?', first.id).status === 'invited', g.end?.loc);
  await reset();
  check('with no domains listed any domain may accept again', (await req(null, 'GET', firstLink)).status === 200);
  resession('admin');
  r = await editors('admin', { action: 'revoke', id: String(first.id) });
  check('cancelling an invitation works as before', r.status === 200 && !one('SELECT 1 FROM users WHERE id = ?', first.id));
}

async function signingOut() {
  resession('admin'); resession('writer'); resession('editor'); newSession('writer');
  let mark = await seen('admin', P.writer.id);
  let r = await editors('admin', { action: 'signout', id: String(P.writer.id), seen: 'older-view' });
  check('signing someone out from an older view of them is refused', r.status === 409 && sessionsOf('writer') > 0);
  r = await editors('admin', { action: 'signout', id: String(P.admin.id), seen: mark });
  check('your own devices are signed out on My account, not here', r.status === 400 && sessionsOf('admin') > 0);
  run("INSERT INTO user_permissions (user_id, permission, effect, scope, created_at) VALUES (?, 'people.manage', 'grant', 'all', 1)", P.writer.id);
  r = await editors('writer', { action: 'signout', id: String(P.second.id) });
  check('someone who manages people can’t sign out a person who holds more', r.status === 403 && sessionsOf('second') > 0, `${r.status}`);
  run('DELETE FROM user_permissions WHERE user_id = ?', P.writer.id);
  P.admin.token = newSession('admin', { fresh: HOUR });
  r = await editors('admin', { action: 'signout', id: String(P.writer.id), seen: mark });
  check('signing out needs a fresh second step', r.status === 401 && sessionsOf('writer') > 0);
  resession('admin');
  r = await editors('admin', { action: 'signout', id: String(P.writer.id), seen: mark });
  check('sign one person out everywhere', r.status === 200 && sessionsOf('writer') === 0 && sessionsOf('editor') > 0, alertOf(r));
  check('...audited with ids and a count', one("SELECT target, detail FROM audit_log WHERE action = 'admin.signed_out' ORDER BY id DESC").target === `user:${P.writer.id}`);

  r = await req('admin', 'POST', '/admin/security', { action: 'signout_everyone', keep: '1', page_user: String(P.admin.id) });
  check('signing everyone out needs the confirmation', r.status === 400 && sessionsOf('editor') > 0);
  r = await req('admin', 'POST', '/admin/security', { action: 'signout_everyone', keep: '1', confirm: '1', page_user: String(P.admin.id) });
  check('everyone out, keeping this device', r.status === 303 && r.loc === '/admin/security?n=signedout' && Number(one('SELECT COUNT(*) n FROM sessions').n) === 1 && alive(P.admin.token));
  resession('editor');
  r = await req('admin', 'POST', '/admin/security', { action: 'signout_everyone', confirm: '1', page_user: String(P.admin.id) });
  check('everyone out, this device too', r.status === 303 && r.loc === '/admin/login' && Number(one('SELECT COUNT(*) n FROM sessions').n) === 0 && r.cookies.some((c) => /__Host-imc_session=;?.*max-age=0/i.test(c)));
  for (const k of ['admin', 'editor', 'second', 'writer']) resession(k);
}

async function pausing() {
  const today = chicago(Date.now());
  const pause = async (key, until, who = 'admin') => editors(who, { action: 'pause', id: String(P[key].id), until, seen: await seen(who, P[key].id) });
  let r = await pause('writer', chicago(Date.now() - 2 * DAY));
  check('a pause can’t end in the past', r.status === 400 && !one('SELECT paused_until p FROM users WHERE id = ?', P.writer.id).p);
  r = await editors('admin', { action: 'pause', id: String(P.admin.id), until: today, seen: 'x' });
  check('you can’t pause yourself', r.status === 400 && alive(P.admin.token));

  // Work that waits for the person, before the pause.
  person('publisher');
  link('publisher');
  const at = Date.now();
  const scheduled = Number(run("INSERT INTO drafts (status, source, title, section, area, author, date, body, review_state, created_at, updated_at, assignee_id) VALUES ('new', 'editor', 'Synthetic scheduled draft', 'news', 'conference', 'Synthetic Author', '2026-01-02', ?, 'draft', 5, 5, ?)", 'Made up sample words. '.repeat(20), P.publisher.id).lastInsertRowid);
  resession('admin');
  r = await pause('publisher', today);
  const until = one('SELECT paused_until p FROM users WHERE id = ?', P.publisher.id).p;
  check('pause: stored as the first moment of the day after the last day, Central Time', r.status === 200 && chicago(until) > today && chicago(until - 1) === today, alertOf(r));
  check('pause: signed out at once', sessionsOf('publisher') === 0 && (await req('publisher', 'GET', '/admin/account')).status === 302);
  check('pause: shown on People', /data-paused[^>]*>Paused until /.test((await req('admin', 'GET', '/admin/editors')).text));
  r = await login('publisher');
  check('pause: the password is refused like a wrong one', r.status === 401 && alertOf(r) === 'Email or password is incorrect.' && !sessionCookie(r));
  const g = await google({ sub: 'sub-publisher', email: P.publisher.email });
  check('pause: a work account is refused', g.end?.loc === '/admin/login?oauth=no_account' && sessionsOf('publisher') === 0, g.end?.loc);
  const forged = newSession('publisher');
  check('pause: even a session that exists is refused', (await req({ token: forged }, 'GET', '/admin/account')).status === 302 && !alive(forged));
  check('pause: the draft "needs a new owner", and they are not offered', (await req('admin', 'GET', '/admin?work=owner')).text.includes('Synthetic scheduled draft') && !(await req('admin', 'GET', `/admin/drafts/${scheduled}/notes`)).text.includes(`<option value="${P.publisher.id}"`));

  // Email to people who may open a draft.
  resession('writer');
  const writerDraft = Number(run("INSERT INTO drafts (status, source, title, section, area, author, date, body, review_state, created_at, created_by, updated_at) VALUES ('new', 'editor', 'Synthetic review draft', 'news', 'conference', 'Synthetic Author', '2026-01-02', ?, 'draft', 5, ?, 5)", 'Made up sample words. '.repeat(20), P.writer.id).lastInsertRowid);
  sent.length = 0;
  r = await req('writer', 'POST', `/api/admin/drafts/${writerDraft}/submit`, { version: '5' });
  for (let i = 0; i < 80 && sent.length < 3; i++) await sleep(200);
  await sleep(1500);
  const to = sent.map((m) => String(m.to));
  check('pause: no workflow email to a paused person; others still get it', to.includes(P.second.email) && !to.includes(P.publisher.email), `${r.status} ${to}`);

  run('UPDATE drafts SET publish_at = ?, publish_at_by = ? WHERE id = ?', at - 1000, P.publisher.id, scheduled);
  for (let i = 0; i < 40 && !one('SELECT publish_error e FROM drafts WHERE id = ?', scheduled).e; i++) await sleep(250);
  check('pause: a schedule they set does not run', one('SELECT publish_error e, status FROM drafts WHERE id = ?', scheduled).e === 'schedule_owner_inactive' && !one("SELECT 1 FROM stories WHERE title = 'Synthetic scheduled draft'"));

  // The last administrator.
  resession('admin'); resession('second');
  r = await pause('second', today);
  check('another administrator can be paused while one remains', r.status === 200, alertOf(r));
  r = await editors('admin', { action: 'role', id: String(P.admin.id), role: 'editor' });
  check('with every other administrator paused, the last one can’t step down', r.status === 409 && /last active administrator/.test(alertOf(r)) && one('SELECT role FROM users WHERE id = ?', P.admin.id).role === 'admin', `${r.status} ${alertOf(r)}`);

  // It ends by itself.
  run('UPDATE users SET paused_until = ? WHERE id = ?', Date.now() - 1000, P.publisher.id);
  r = await login('publisher');
  check('after the last day the account works again, with nothing having run', r.status === 303 && r.loc === '/admin/2fa', `${r.status}`);
  run("INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES ('synthetic', ?, 0, 0, 0, 1, 0)", P.publisher.id);
  run("DELETE FROM sessions WHERE id = 'synthetic'");
  resession('admin');
  r = await editors('admin', { action: 'unpause', id: String(P.second.id), seen: await seen('admin', P.second.id) });
  check('a pause can be ended early', r.status === 200 && !one('SELECT paused_until p FROM users WHERE id = ?', P.second.id).p, alertOf(r));
  check('pauses are audited with ids and dates only', q("SELECT target, detail FROM audit_log WHERE action IN ('admin.paused', 'admin.pause_ended')").every((a) => /^user:\d+$/.test(a.target) && !String(a.detail).includes('@')));

  // The server script counts a paused administrator as unable to sign in.
  run('DELETE FROM password_credentials WHERE user_id = ?', P.admin.id);
  run("UPDATE users SET paused_until = ? WHERE role = 'admin' AND id <> ?", Date.now() + DAY, P.admin.id);
  const s = spawnSync(process.execPath, ['scripts/reset-2fa.mjs', P.admin.email], { cwd: ROOT, env: { ...process.env, DATA_DIR: dataDir }, encoding: 'utf8' });
  check('reset-2fa refuses to strand the only unpaused administrator', s.status === 2, `${s.status} ${s.stderr.slice(0, 100)}`);
  run('INSERT INTO password_credentials (user_id, hash, updated_at) VALUES (?, ?, 1)', P.admin.id, HASH);
  run('UPDATE users SET paused_until = NULL');
}

/** No query or test may ask only for status 'active': a paused person is not active. */
function onePlace() {
  const bad = [];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) return void (e.name !== 'migrations' && walk(file));
    if (!/\.(ts|astro|mjs)$/.test(e.name) || ['actor-sql.ts', 'db-core.mjs'].includes(e.name)) return;
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (/(?<!SET )\bstatus = '?\\?'active\\?'/.test(line) && !/SET status = 'active'/.test(line)) bad.push(`${path.relative(ROOT, file)}:${i + 1}`);
    });
  });
  walk(path.join(ROOT, 'src'));
  check('every query for active accounts goes through activeSql()', bad.length === 0, bad.join(', '));
}

async function myAccount() {
  for (const k of ['admin', 'editor']) resession(k);
  run('DELETE FROM sessions WHERE user_id = ?', P.writer.id);
  run("DELETE FROM audit_log WHERE user_id = ?", P.writer.id);
  const ip = '10.77.0.9';
  const signIn = (password) => req({ jar: {} }, 'POST', '/admin/login', { email: P.writer.email, password }, { ip, headers: { 'User-Agent': UA } });
  await signIn('a wrong password entirely');
  const good = await signIn(PASSWORD);
  P.writer.token = newSession('writer', { agent: 'Safari on iPhone' });
  let r = await req('writer', 'GET', '/admin/account');
  const devices = r.text.split('id="sess"')[1]?.split('id="recent"')[0] ?? '';
  const recent = r.text.split('id="recent"')[1]?.split('api/admin/logout')[0] ?? '';
  check('Your devices: plain names, when, and which one this is', devices.includes('Safari on iPhone') && devices.includes('Chrome on Windows') && devices.includes('This device') && /Signed in \d{4}-/.test(devices) && devices.includes('last used'), devices.slice(0, 300));
  check('...no session id and no whole user agent in the page', q('SELECT id FROM sessions WHERE user_id = ?', P.writer.id).every((s) => !r.text.includes(s.id.slice(0, 16))) && !r.text.includes('AppleWebKit'));
  check('...and only the short name is stored', q('SELECT user_agent a FROM sessions').every((s) => s.a === null || deviceLabel(s.a) === s.a));
  check('Recent sign-ins: the time, the method and success or refusal, without any address', recent.includes('Password') && recent.includes('Refused') && recent.includes('Second step not finished') && !recent.includes(ip) && !recent.includes('@'), recent.slice(0, 400));
  const refs = [...devices.matchAll(/name="ref" value="([^"]+)"/g)].map((m) => m[1]);
  check('each other device has a button with a one-way reference', refs.length === 1 && /^[\w-]{22}$/.test(refs[0]));
  const other = one('SELECT id FROM sessions WHERE user_id = ? AND id <> ?', P.writer.id, sha(P.writer.token)).id;
  await req('editor', 'POST', '/admin/account', { action: 'revoke', ref: refs[0], page_user: String(P.editor.id) });
  check('someone else’s reference does nothing', !!one('SELECT 1 FROM sessions WHERE id = ?', other));
  await req('writer', 'POST', '/admin/account', { action: 'revoke', ref: refs[0], page_user: String(P.writer.id) });
  check('sign one device out, without JavaScript', !one('SELECT 1 FROM sessions WHERE id = ?', other) && alive(P.writer.token), String(good.status));
  for (let i = 0; i < 30; i++) run("INSERT INTO audit_log (at, user_id, action, detail) VALUES (?, ?, 'auth.login', '{\"method\":\"passkey\"}')", 1000 + i, P.writer.id);
  r = await req('writer', 'GET', '/admin/account');
  check('at most the last 20 are listed', (r.text.split('id="recent"')[1].split('api/admin/logout')[0].match(/<li>/g) ?? []).length === 20);
}

async function recovery() {
  resession('admin');
  await save({ idleHours: '1' });
  run('UPDATE users SET paused_until = ? WHERE id = ?', Date.now() + DAY, P.editor.id);
  const ended = newSession('second', { idle: 5 * HOUR }), still = newSession('second', { idle: 60000 });
  const v = version();
  const s = spawnSync(process.execPath, ['scripts/reset-security-settings.mjs', P.editor.email], { cwd: ROOT, env: { ...process.env, DATA_DIR: dataDir }, encoding: 'utf8' });
  check('the server script restores the standard settings and ends the named pause', s.status === 0 && version() === v + 1 && Object.keys(config()).length === 0 && !one('SELECT paused_until p FROM users WHERE id = ?', P.editor.id).p, s.stderr.slice(0, 200));
  check('...without bringing back a sign-in that had ended, or signing anyone else out', !alive(ended) && alive(still));
}

async function browser() {
  let chromium;
  try { ({ chromium } = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || '/opt/node-tools', 'package.json'))('playwright')); } catch { console.log('SKIP  browser checks (no Playwright)'); return; }
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
  const shots = process.env.SHOTS;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  run('DELETE FROM sessions');
  resession('admin', { agent: 'Chrome on Windows' });
  newSession('admin', { agent: 'Safari on iPhone', idle: HOUR, age: DAY });
  run('UPDATE users SET paused_until = ? WHERE id = ?', Date.now() + 5 * DAY, P.writer.id);
  for (const width of [360, 390, 1280]) {
    const ctx = await b.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    await ctx.addCookies([{ name: '__Host-imc_session', value: P.admin.token, domain: 'localhost', path: '/', secure: true }]);
    const page = await ctx.newPage();
    for (const [name, url] of [['security', '/admin/security'], ['account', '/admin/account'], ['people', '/admin/editors']]) {
      await page.goto(BASE + url);
      if (name === 'people') await page.locator(`[data-person="${P.writer.id}"] summary`).click();
      const scope = name === 'security' ? 'main' : name === 'account' ? 'section:is([aria-labelledby="sess"], [aria-labelledby="recent"])' : `[data-person="${P.writer.id}"]`;
      check(`${name} at ${width}px: no sideways scrolling`, (await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0);
      const small = await page.evaluate((s) => [...document.querySelectorAll(`:is(${s}) :is(button, input:not([type=hidden]):not([type=checkbox]), select, textarea, summary, label.notify-check)`)].filter((e) => e.getClientRects().length && e.getBoundingClientRect().height < 44).map((e) => `${e.tagName}[${e.getAttribute('name') ?? ''}] ${Math.round(e.getBoundingClientRect().height)}`), scope);
      check(`${name} at ${width}px: targets are 44px tall`, small.length === 0, small.slice(0, 6).join(', '));
      const unnamed = await page.evaluate((s) => [...document.querySelectorAll(`:is(${s}) :is(input:not([type=hidden]), select, textarea)`)].filter((e) => !e.labels?.length).map((e) => e.outerHTML.slice(0, 80)), scope);
      check(`${name} at ${width}px: every field has a label`, unnamed.length === 0, unnamed.slice(0, 3).join());
      if (shots && width !== 360) await page.screenshot({ path: path.join(shots, `${name}-${width}.png`), fullPage: true });
    }
    // The list of who would be locked out, as shown before saving.
    await page.goto(BASE + '/admin/security');
    await page.locator('input[name="method_password"]').uncheck();
    await page.locator('form:has(input[value="save"]) button[type="submit"]').click();
    await page.waitForLoadState();
    check(`lock-out list at ${width}px: shown with a box to tick`, await page.locator('.sec-lockout input[name="confirm"]').isVisible() && (await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0);
    if (shots && width !== 360) await page.screenshot({ path: path.join(shots, `security-lockout-${width}.png`), fullPage: true });
    await ctx.close();
  }
  const ctx = await b.newContext({ javaScriptEnabled: false });
  await ctx.addCookies([{ name: '__Host-imc_session', value: resession('admin'), domain: 'localhost', path: '/', secure: true }]);
  const page = await ctx.newPage();
  await page.goto(BASE + '/admin/security');
  await page.selectOption('select[name="idleHours"]', '4');
  await page.locator('form:has(input[value="save"]) button[type="submit"]').click();
  await page.waitForLoadState();
  check('without JavaScript the screen saves', config()?.idleHours === 4);
  await ctx.close();
  await b.close();
}

async function olderImage() {
  const old = process.env.OLD_ROOT;
  if (!old) return console.log('SKIP  older image (OLD_ROOT not set)');
  run('UPDATE users SET paused_until = ? WHERE id = ?', Date.now() + DAY, P.editor.id);
  run("INSERT INTO security_settings (id, config, version, updated_at) VALUES (1, '{\"methods\":{\"password\":false}}', 99, 1) ON CONFLICT (id) DO UPDATE SET config = excluded.config");
  const s = start(['dist/server/entry.mjs'], serverEnv(OLD_PORT), OLD_PORT, old);
  check('the previous release starts on the new database', await s.ready());
  const r = await req({ jar: {} }, 'POST', '/admin/login', { email: P.editor.email, password: PASSWORD }, { base: `http://localhost:${OLD_PORT}`, ip: '10.30.0.1' });
  check('...and ignores the pause and the settings, as docs/STORAGE.md says', r.status === 303 && r.loc === '/admin/2fa', `${r.status} ${r.loc}`);
  s.child.kill();
}

async function main() {
  mail = http.createServer((q_, res) => { let body = ''; q_.on('data', (c) => (body += c)); q_.on('end', () => { try { sent.push(JSON.parse(body)); } catch { /* not ours */ } res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"id":"mock"}'); }); });
  await new Promise((r) => mail.listen(MAIL_PORT, '127.0.0.1', r));
  await seedPrevious();
  const oidc = start(['scripts/mock-oidc.mjs'], { MOCK_OIDC_PORT: String(OIDC_PORT) }, OIDC_PORT);
  const server = start(['dist/server/entry.mjs'], serverEnv(PORT), PORT);
  if (!(await server.ready()) || !(await oidc.ready())) throw new Error('the server did not start\n' + logs.join(''));
  await req('old', 'GET', '/admin/account'); // the first use of the database applies the migration
  for (const [name, part] of [['rules', rules], ['defaults', defaults], ['validation', validation], ['methods', methods], ['times', times], ['invitations', invitations], ['signing out', signingOut], ['pausing', pausing], ['one place', onePlace], ['my account', myAccount], ['ways in', waysIn], ['recovery', recovery], ['browser', browser], ['older image', olderImage]]) {
    await part();
    section(name);
  }
  check('no password, token or address in the server log', !logs.join('').includes(PASSWORD) && !/[a-z]+@synthetic\.invalid/.test(logs.join('').replace(/^.*mock OIDC.*$/gm, '')));
}

try {
  await main();
} catch (err) {
  fails++;
  console.log('FAIL  the run stopped:', err?.stack ?? err);
  console.log(logs.join('').slice(-3000));
} finally {
  for (const c of children) c.kill();
  mail?.close();
  db?.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
