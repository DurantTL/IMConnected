#!/usr/bin/env node
// Protected storage for service keys (issue #247): the encryption, the precedence of the server's environment, migration 060
// on a database from the previous release, and /admin/services end to end against the BUILT server: who may, the fresh
// second factor, version conflicts, and that a saved key appears in no page, API answer, log, audit entry, database file or
// backup. Throwaway DATA_DIR, made-up keys only, a local mock of the email endpoint; nothing real is contacted.
//   npm run build
//   node scripts/test-service-secrets.mjs      # from the repo root; PORT (default 5701), MAIL_PORT = PORT+1
// OLD_ROOT=<built checkout of the previous release> also starts that release on the newer database.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'vite';
import { TOTP, Secret } from 'otpauth';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { createMediaArchive, snapshotDatabase } from '../src/lib/db/backup-core.mjs';

process.env.PHOTO_TWINS_DELAY_MS ||= '3600000';
const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 5701);
const MAIL_PORT = PORT + 1;
const BASE = `http://localhost:${PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-secrets-'));
const data = path.join(scratch, 'data');
const AUTH_SECRET = 'synthetic-services-auth-' + 's'.repeat(40);
const OTHER_SECRET = 'synthetic-other-secret-' + 't'.repeat(40);
const SECRET_32 = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
// Made-up keys. Each is unique, so finding any piece of one anywhere is a leak.
const KEY_A = 're_madeUpKeyAlpha_7Qw3Zk9Lm2Xv8Rt';
const KEY_B = 're_madeUpKeyBravo_4Hs6Nd1Pf5Cj0Gy';
const KEY_ENV = 're_madeUpKeyFromServer_1Ab2Cd3Ef4';
const KEY_C = 're_madeUpKeyCharlie_9Zx8Cv7Bn6Mm5';
const ALL_KEYS = [KEY_A, KEY_B, KEY_C, KEY_ENV];
const forms = (k) => [k, encodeURIComponent(k), Buffer.from(k).toString('base64').replace(/=+$/, ''), Buffer.from(k).toString('hex')];

let passes = 0, fails = 0, server, mail, db, vite;
const logs = [];
const answers = []; // every page and API answer seen
const mails = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(100); } return false; }
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const ALL_MIGRATIONS = readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations'));
const PREVIOUS = ALL_MIGRATIONS.filter((m) => !m.name.startsWith('060_'));
/** Every file of the database (main, write-ahead log, shared memory) as bytes. */
const dbBytes = (dir = data) => Buffer.concat(fs.readdirSync(dir).filter((f) => f.startsWith('imconnected.db')).map((f) => fs.readFileSync(path.join(dir, f))));
const leaked = (buffer, keys = ALL_KEYS) => keys.flatMap((k) => forms(k)).filter((f) => buffer.includes(f));

// ================= (1) one reader and writer =================
function single() {
  const found = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(ts|mjs|js|astro|sql)$/.test(e.name) && /service_secrets/.test(fs.readFileSync(p, 'utf8'))) found.push(path.relative(ROOT, p)); } };
  walk(path.join(ROOT, 'src'));
  check('only service-secrets.ts (and migration 060) names the table', found.sort().join() === 'src/lib/db/migrations/060_service_secrets.sql,src/lib/service-secrets.ts', found.join());
}

// ================= (2) migration on the previous release's database =================
function migration() {
  const dir = path.join(scratch, 'm060');
  const d = openDatabase(dir);
  runMigrations(d, PREVIOUS);
  d.prepare("INSERT INTO users (email, name, role, access, status, created_at, updated_at) VALUES ('a@synthetic.invalid', 'a', 'admin', 'full', 'active', 1, 1), ('b@synthetic.invalid', 'b', 'editor', 'contributor', 'active', 1, 1)").run();
  const before = JSON.stringify(d.prepare('SELECT * FROM users ORDER BY id').all());
  const applied = runMigrations(d, ALL_MIGRATIONS);
  check('migration 060 applies on a populated database from the previous release', applied.join() === '060_service_secrets.sql', applied.join());
  check('...changing no account', JSON.stringify(d.prepare('SELECT * FROM users ORDER BY id').all()) === before);
  check('...and adds an empty table', d.prepare('SELECT COUNT(*) n FROM service_secrets').get().n === 0);
  d.close();
  const old = openDatabase(dir);
  const again = runMigrations(old, PREVIOUS);
  check('the previous release opens the newer database: nothing to apply, no error, data readable', again.length === 0 && old.prepare('SELECT COUNT(*) n FROM users').get().n === 2);
  old.close();
}

// ================= (3) encryption and precedence, in process =================
async function pure() {
  const dir = path.join(scratch, 'unit');
  const d = openDatabase(dir);
  runMigrations(d, ALL_MIGRATIONS);
  d.prepare("INSERT INTO app_state (key, value, updated_at) VALUES ('git_adopted_at', '1', 1)").run(); // nothing to adopt
  d.prepare("INSERT INTO users (id, email, name, role, access, status, created_at, updated_at) VALUES (7, 'u@synthetic.invalid', 'Synthetic Unit', 'admin', 'full', 'active', 1, 1)").run();
  d.close();
  process.env.DATA_DIR = dir;
  process.env.AUTH_SECRET = AUTH_SECRET;
  for (const k of ['RESEND_API_KEY', 'EMAIL_FROM', 'EMAIL_REPLY_TO']) delete process.env[k];
  const S = await vite.ssrLoadModule('/src/lib/service-secrets.ts');
  const E = await vite.ssrLoadModule('/src/lib/email.ts');

  const sealed = S.sealSecret('resend', 'api_key', KEY_A);
  const [v, iv, tag, text] = sealed.split('.');
  check('a sealed value is v1.<nonce>.<tag>.<text> with a 96-bit nonce and a 128-bit tag', v === 'v1' && Buffer.from(iv, 'base64url').length === 12 && Buffer.from(tag, 'base64url').length === 16, sealed.slice(0, 20));
  check('...holds no form of the key', leaked(Buffer.from(sealed)).length === 0);
  check('...and opens', S.openSecret('resend', 'api_key', sealed) === KEY_A);
  const nonces = new Set(Array.from({ length: 200 }, () => S.sealSecret('resend', 'api_key', KEY_A).split('.')[1]));
  check('a new nonce for every write', nonces.size === 200);
  const flip = (part) => { const b = Buffer.from(part, 'base64url'); b[0] ^= 1; return b.toString('base64url'); };
  const bad = {
    'changed nonce': [v, flip(iv), tag, text], 'changed tag': [v, iv, flip(tag), text], 'changed text': [v, iv, tag, flip(text)],
    'shortened tag': [v, iv, Buffer.from(tag, 'base64url').subarray(0, 4).toString('base64url'), text],
    'cut text': [v, iv, tag, text.slice(0, -4)], 'unknown version': ['v2', iv, tag, text], 'extra part': [v, iv, tag, text, 'x'],
    'missing part': [v, iv, tag], 'not base64url': [v, iv, tag, 'a+b/'],
  };
  for (const [name, parts] of Object.entries(bad)) check(`${name} does not open`, S.openSecret('resend', 'api_key', parts.join('.')) === null);
  check('nothing else opens either', [null, undefined, 5, {}, '', 'v1...', KEY_A].every((x) => S.openSecret('resend', 'api_key', x) === null));
  check('a value moved to another field does not open', S.openSecret('resend', 'from', sealed) === null);
  check('a value moved to another service does not open', S.openSecret('other', 'api_key', sealed) === null);
  check('the service and field boundary cannot be shifted', S.openSecret('resenda', 'pi_key', sealed) === null && S.openSecret('resend","api_key', '', sealed) === null);
  process.env.AUTH_SECRET = OTHER_SECRET;
  check('another AUTH_SECRET does not open it', S.openSecret('resend', 'api_key', sealed) === null);
  process.env.AUTH_SECRET = 'short';
  let threw = false;
  try { check('a missing AUTH_SECRET does not open it', S.openSecret('resend', 'api_key', sealed) === null); } catch { threw = true; }
  check('...without throwing', !threw);
  process.env.AUTH_SECRET = AUTH_SECRET;

  const def = S.serviceDef('resend');
  const view = (env = {}) => S.serviceView(def, env);
  const src = (vw, id) => vw.fields.find((f) => f.def.id === id).source;
  check('nothing saved: Not set, version 0', view().status === 'not_set' && view().version === 0 && S.serviceValue('resend', 'api_key', {}) === undefined);
  let r = S.saveService(def, { api_key: KEY_A }, 0, 7, '127.0.0.1', {});
  check('a required field missing is refused', r.result === 'invalid' && /Sender address/.test(r.error) && !r.error.includes(KEY_A), JSON.stringify(r));
  r = S.saveService(def, { api_key: 'two words', from: 'a@example.org' }, 0, 7, 'ip', {});
  check('a key with spaces is refused without echoing it', r.result === 'invalid' && !r.error.includes('two words'));
  r = S.saveService(def, { api_key: 'k'.repeat(201), from: 'a@example.org' }, 0, 7, 'ip', {});
  check('an over-long key is refused', r.result === 'invalid' && /too long/.test(r.error));
  for (const from of ['not an address', 'A <a@example.org>\r\nBcc: x@evil.invalid', 'a@example.org, b@example.org', 'a@example.org, B <b@example.org>', 'boss@example.net <a@example.org>', 'undisclosed: <a@example.org>', 'Smith, J. <a@example.org>', 'A\\B <a@example.org>', 'A (B) <a@example.org>', 'A\ud800 <a@example.org>']) {
    check(`sender ${JSON.stringify(from)} is refused`, S.saveService(def, { api_key: KEY_A, from }, 0, 7, 'ip', {}).result === 'invalid');
  }
  r = S.saveService(def, { api_key: KEY_A, from: 'Synthetic <news@example.org>' }, 0, 7, 'ip', {});
  check('saved', r.result === 'saved' && view().status === 'saved' && view().version === 1 && S.serviceValue('resend', 'api_key', {}) === KEY_A, JSON.stringify(r));
  check('...the view holds no secret', leaked(Buffer.from(JSON.stringify(view()))).length === 0 && view().fields[0].value === '' && view().changedBy === 'Synthetic Unit');
  check('a stale version is a conflict', S.saveService(def, { api_key: KEY_B }, 0, 7, 'ip', {}).result === 'conflict' && S.serviceValue('resend', 'api_key', {}) === KEY_A);
  check('an empty key field keeps the saved one; nothing else changed: unchanged', S.saveService(def, { api_key: '', from: 'Synthetic <news@example.org>' }, 1, 7, 'ip', {}).result === 'unchanged' && view().version === 1);

  // environment first
  const env = { RESEND_API_KEY: KEY_ENV, EMAIL_FROM: 'Server <server@example.org>' };
  check('the server’s values win', S.serviceValue('resend', 'api_key', env) === KEY_ENV && S.serviceValue('resend', 'from', env) === env.EMAIL_FROM);
  check('...status "Set by the server", no secret in the view', view(env).status === 'server' && src(view(env), 'api_key') === 'server' && leaked(Buffer.from(JSON.stringify(view(env)))).length === 0);
  check('...an empty variable does not count', S.serviceValue('resend', 'api_key', { RESEND_API_KEY: '' }) === KEY_A);
  check('...a posted value for a server field is ignored', S.saveService(def, { api_key: KEY_B }, 1, 7, 'ip', env).result === 'unchanged' && S.serviceValue('resend', 'api_key', {}) === KEY_A);
  const whole = { ...env, EMAIL_REPLY_TO: 'reply@example.org', EMAIL_API_URL: 'http://localhost:1/emails' };
  check('with the server setting everything, email settings are exactly the server’s', JSON.stringify(E.emailEnv(whole)) === JSON.stringify(whole));
  check('with the server setting nothing, what is saved is used', E.emailEnv({}).RESEND_API_KEY === KEY_A && E.emailEnv({}).EMAIL_FROM === 'Synthetic <news@example.org>' && E.emailEnv({}).EMAIL_REPLY_TO === undefined && E.emailConfigured({}));

  // another secret, damaged and unknown data
  const w = openDatabase(dir);
  const row = () => w.prepare("SELECT * FROM service_secrets WHERE service = 'resend'").get();
  const good = row();
  process.env.AUTH_SECRET = OTHER_SECRET;
  check('changed AUTH_SECRET: "Enter the key again", no value, no error', view().status === 'reenter' && src(view(), 'api_key') === 'reenter' && S.serviceValue('resend', 'api_key', {}) === undefined && !E.emailConfigured({}));
  check('...the server’s value still works', view(env).status === 'server' && S.serviceValue('resend', 'api_key', env) === KEY_ENV);
  r = S.planService(def, { api_key: '', from: 'a@example.org' }, {});
  check('...and an empty field asks for the key again', !r.ok && /Enter again/.test(r.error));
  process.env.AUTH_SECRET = AUTH_SECRET;
  w.exec('PRAGMA ignore_check_constraints = ON');
  const damage = (column, value) => { w.prepare(`UPDATE service_secrets SET ${column} = ? WHERE service = 'resend'`).run(value); };
  for (const [name, column, value] of [
    ['damaged secrets JSON', 'secrets', '{"api_key":'], ['secrets that is a list', 'secrets', '[]'], ['a secret that is a number', 'secrets', '{"api_key":5}'],
    ['an unknown format', 'secrets', JSON.stringify({ api_key: 'v9.a.b.c' })], ['damaged configuration', 'config', 'null'], ['a sender that is not one', 'config', JSON.stringify({ from: '<script>' })],
  ]) {
    damage(column, value);
    let ok = false;
    try { ok = view().status === 'reenter'; } catch { ok = false; }
    check(`${name}: "Enter the key again", never an exception`, ok);
    damage(column, good[column]);
  }
  w.prepare("UPDATE service_secrets SET secrets = json_set(secrets, '$.later_field', 'x'), config = json_set(config, '$.later_option', 'y') WHERE service = 'resend'").run();
  w.prepare("INSERT INTO service_secrets (service, config, secrets, version, updated_at) VALUES ('from-a-newer-release', '{}', ?, 1, 1)").run(JSON.stringify({ api_key: sealed }));
  check('unknown fields and services are ignored', view().status === 'saved' && S.serviceViews({}).length === S.SERVICES.filter((d) => !d.area).length);
  // A newer release may also have added a column; every row keeps it.
  w.exec("ALTER TABLE service_secrets ADD COLUMN later_column TEXT NOT NULL DEFAULT ''");
  w.exec("UPDATE service_secrets SET later_column = 'kept ' || service");
  const old = row().secrets;
  check('replace', S.saveService(def, { api_key: KEY_B }, 1, 7, 'ip', {}).result === 'saved' && S.serviceValue('resend', 'api_key', {}) === KEY_B);
  check('...keeping what a newer release saved', /later_field/.test(row().secrets) && /later_option/.test(row().config) && !!w.prepare("SELECT 1 x FROM service_secrets WHERE service = 'from-a-newer-release'").get());
  check('...and every column it added', w.prepare('SELECT service, later_column c FROM service_secrets').all().every((x) => x.c === `kept ${x.service}`));
  check('...and the replaced ciphertext is gone from the files', !dbBytes(dir).includes(JSON.parse(old).api_key.split('.')[3]));

  // A reader (the nightly backup) in the way: the clearing is remembered and finished later.
  const D = await vite.ssrLoadModule('/src/lib/db-scrub.ts');
  const reader = openDatabase(dir);
  reader.exec('BEGIN');
  reader.prepare('SELECT count(*) FROM service_secrets').get();
  const held = JSON.parse(row().secrets).api_key.split('.')[3];
  check('a replace while something is reading still saves', S.saveService(def, { api_key: KEY_A }, 2, 7, 'ip', {}).result === 'saved');
  check('...and the clearing is still pending', D.scrubPending(['service_keys_scrub_pending']) && !D.scrubPending(['corrections_scrub_pending']));
  reader.exec('COMMIT');
  reader.close();
  check('...then finished, and the old ciphertext is gone', D.scrubWithRetry() && !D.scrubPending() && !dbBytes(dir).includes(held));

  // error text
  const dirty = `request with ${KEY_B} failed; also ${encodeURIComponent(KEY_A)} ${Buffer.from(KEY_B).toString('base64')} Authorization: Bearer abcdefgh12345678 api_key=zzzz9999yyyy "password": "hunter2hunter2"\nnext`;
  const clean = S.redactSecrets(new Error(dirty), [KEY_B], {});
  check('redactSecrets removes saved, given and credential-looking values', !leaked(Buffer.from(clean), [KEY_A, KEY_B]).length && !/abcdefgh12345678|zzzz9999yyyy|hunter2/.test(clean) && !/\n/.test(clean) && /request with \[redacted\] failed/.test(clean), clean);
  check('...and the server’s own value', !S.redactSecrets(`x ${KEY_ENV}`, [], env).includes(KEY_ENV));
  check('...never throwing, at most 500 characters', S.redactSecrets(undefined) === '' && S.redactSecrets('a'.repeat(2000)).length === 500);

  // remove
  const cipher = JSON.parse(row().secrets).api_key.split('.')[3];
  check('remove with a stale version is a conflict', S.removeService(def, 2, 7, 'ip').result === 'conflict');
  check('removed', S.removeService(def, 3, 7, 'ip').result === 'removed' && view().status === 'not_set' && view().version === 4 && S.serviceValue('resend', 'api_key', {}) === undefined);
  check('...the ciphertext is gone from the files (secure_delete, checkpoint)', !dbBytes(dir).includes(cipher));
  check('...removing again changes nothing', S.removeService(def, 4, 7, 'ip').result === 'unchanged');
  check('a form opened before the removal cannot save over it', S.saveService(def, { api_key: KEY_A, from: 'a@example.org' }, 0, 7, 'ip', {}).result === 'conflict');
  const audits = w.prepare("SELECT action, target, detail FROM audit_log ORDER BY id").all();
  check('audit entries: service and field names only', audits.map((a) => a.action).join() === 'service.update,service.update,service.update,service.remove' && audits.every((a) => a.target === 'service:resend' && Object.keys(JSON.parse(a.detail)).join() === 'service,fields') && !/example\.org/.test(JSON.stringify(audits)) && leaked(Buffer.from(JSON.stringify(audits))).length === 0, JSON.stringify(audits));
  check('no key in the database files', leaked(dbBytes(dir)).length === 0);
  w.close();
}

// ================= server, people =================
const PEOPLE = {};
const sha = (v) => createHash('sha256').update(v).digest('hex');
function addSession(userId, freshAt) {
  const t = randomBytes(32).toString('base64url'), now = Date.now();
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', sha(t), userId, now, now, now + 6 * 86400000, freshAt);
  return t;
}
function person(name, role, access, encrypt, freshAt = Date.now()) {
  const now = Date.now();
  const id = Number(run('INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', `${name}@synthetic.invalid`, `Synthetic ${name}`, role, access, 'active', now, now, now).lastInsertRowid);
  run('INSERT INTO totp_credentials (user_id, secret_enc, confirmed_at, created_at) VALUES (?, ?, 1, 1)', id, encrypt(SECRET_32));
  if (access === 'section') run('INSERT INTO user_sections (user_id, section) VALUES (?, ?)', id, 'news');
  PEOPLE[name] = { id, token: addSession(id, freshAt) };
}
const totp = () => new TOTP({ algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(SECRET_32) }).generate();

function startMail() {
  mail = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => { mails.push({ auth: req.headers.authorization ?? '', body }); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"id":"mock"}'); });
  });
  return new Promise((r) => mail.listen(MAIL_PORT, '127.0.0.1', r));
}
async function start(env = {}, root = ROOT) {
  const clean = { ...process.env };
  for (const k of ['RESEND_API_KEY', 'EMAIL_FROM', 'EMAIL_REPLY_TO']) delete clean[k];
  server = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: root,
    env: { ...clean, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: data, SITE_URL: BASE, AUTH_SECRET, EMAIL_API_URL: `http://127.0.0.1:${MAIL_PORT}/emails`,
      GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', AGENT_API_TOKEN: '', PUBLISH_TOKEN: '', NO_PROXY: 'localhost,127.0.0.1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => logs.push(String(d)));
  server.stderr.on('data', (d) => logs.push(String(d)));
  return until(async () => { try { await fetch(BASE + '/admin/login'); return true; } catch { return false; } });
}
async function stop() {
  if (!server) return;
  const s = server;
  server = undefined;
  const done = new Promise((r) => s.once('exit', r));
  s.kill();
  await done;
}

async function req(who, method, url, fields, { origin = BASE } = {}) {
  const headers = {};
  if (who) headers.Cookie = `__Host-imc_session=${PEOPLE[who].token}`;
  if (method !== 'GET') headers.Origin = origin;
  let body;
  if (fields) { body = new URLSearchParams(fields); headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers, body, redirect: 'manual' });
  const text = await res.text();
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith('__Host-imc_session='));
  if (who && cookie) PEOPLE[who].token = cookie.slice(cookie.indexOf('=') + 1).split(';')[0];
  answers.push(text + ' ' + [...res.headers].join(' '));
  return { status: res.status, text, loc: res.headers.get('location') ?? '', headers: res.headers };
}
const row = () => one("SELECT * FROM service_secrets WHERE service = 'resend'");
const stored = () => JSON.stringify(q('SELECT * FROM service_secrets'));
const version = () => String(row()?.version ?? 0);
const save = (who, over = {}, opts) => req(who, 'POST', '/admin/services', { action: 'save', service: 'resend', version: version(), page_user: String(PEOPLE[who]?.id ?? ''), field_api_key: KEY_A, field_from: 'Synthetic News <news@example.org>', field_reply_to: '', ...over }, opts);
const remove = (who, over = {}) => req(who, 'POST', '/admin/services', { action: 'remove', service: 'resend', version: version(), page_user: String(PEOPLE[who].id), confirm: 'yes', ...over });
const stale = (name) => { PEOPLE[name].token = addSession(PEOPLE[name].id, Date.now() - 3600_000); run('UPDATE totp_credentials SET last_used_step = 0 WHERE user_id = ?', PEOPLE[name].id); run('DELETE FROM login_attempts'); };
/** A post, then the page its redirect opens. `posted` is the status of the post itself. */
const then = async (who, answer) => {
  const first = await answer;
  if (first.status !== 303) return { ...first, posted: first.status };
  if (!/^\/admin\/services\?n=(saved|removed|unchanged)$/.test(first.loc)) return { ...first, posted: first.status, text: '' };
  return { ...(await req(who, 'GET', first.loc)), posted: 303 };
};
const secretInputs = (html) => [...html.matchAll(/<input[^>]*type="password"[^>]*>/g)].map((m) => m[0]);
/** One service's own section of the screen. */
const sectionOf = (html, id) => new RegExp(`<section[^>]*id="svc-${id}"[\\s\\S]*?</section>`).exec(html)?.[0] ?? '';
const invite = async (email) => {
  const n = mails.length;
  await req('admin', 'POST', '/admin/editors', { action: 'invite', name: 'Synthetic Invitee', email, role: 'contributor' });
  return mails.slice(n);
};

/** Every admin page a role can open, plus API answers. */
async function sweep() {
  const pages = [];
  const walk = (d, prefix) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name.includes('[')) continue; if (e.isDirectory()) walk(path.join(d, e.name), `${prefix}/${e.name}`); else if (e.name.endsWith('.astro')) pages.push(prefix + (e.name === 'index.astro' ? '' : `/${e.name.slice(0, -6)}`)); } };
  walk(path.join(ROOT, 'src/pages/admin'), '/admin');
  for (const p of pages) await req('admin', 'GET', p);
  for (const p of ['/admin/services?field_api_key=x', '/api/admin/audit', '/api/admin/nothing', '/api/navigation', '/stories.json', '/rss.xml', '/admin/services']) await req('admin', 'GET', p);
  return pages.length;
}

// ================= (4) the screen =================
async function screen(encrypt) {
  db = openDatabase(data);
  db.exec('PRAGMA busy_timeout = 5000');
  runMigrations(db, ALL_MIGRATIONS);
  run("INSERT INTO app_state (key, value, updated_at) VALUES ('git_adopted_at', '1', 1)");
  person('admin', 'admin', 'full', encrypt);
  person('editor', 'editor', 'full', encrypt);
  person('sectioned', 'editor', 'section', encrypt);
  person('writer', 'editor', 'contributor', encrypt);
  check('built server starts', await start());

  let r = await req('admin', 'GET', '/admin/services');
  check('the administrator sees Connections: Not set', r.status === 200 && /data-status="not_set"/.test(r.text) && r.text.includes('Not set'));
  check('...no-store, noindex', r.headers.get('cache-control') === 'no-store' && /noindex/.test(r.headers.get('x-robots-tag')));
  check('...the key field is a password field that is empty', secretInputs(sectionOf(r.text, 'resend')).length === 1 && secretInputs(r.text).every((i) => !/\svalue=/.test(i) && /autocomplete="new-password"/.test(i)), secretInputs(r.text).join());
  check('...a plain form post that needs no script, with a label for every field', /<form method="post" action="\/admin\/services"/.test(r.text) && ['api_key', 'from', 'reply_to'].every((f) => r.text.includes(`for="svc-resend-${f}"`) && r.text.includes(`id="svc-resend-${f}"`)));
  check('...linked in the Site menu', /href="\/admin\/services"[^>]*aria-current="page"/.test(r.text));

  const empty = stored();
  r = await req(null, 'GET', '/admin/services');
  check('signed out: sent to sign-in', r.status === 302 && r.loc === '/admin/login', `${r.status} ${r.loc}`);
  r = await req(null, 'POST', '/admin/services', { action: 'save', service: 'resend', version: '0', field_api_key: KEY_A });
  check('...and cannot post', r.status === 302 && stored() === empty);
  for (const who of ['editor', 'sectioned', 'writer']) {
    r = await req(who, 'GET', '/admin/services');
    check(`${who}: 403, and no link in the menu`, r.status === 403 && !(await req(who, 'GET', '/admin/account')).text.includes('/admin/services'), String(r.status));
    r = await save(who);
    check(`${who}: cannot save`, r.status === 403 && stored() === empty, String(r.status));
    r = await remove(who);
    check(`${who}: cannot remove`, r.status === 403 && stored() === empty, String(r.status));
  }
  r = await save('admin', {}, { origin: 'https://evil.invalid' });
  check('another origin is refused', r.status === 403 && stored() === empty);
  section('access');

  // fresh second factor
  stale('admin');
  r = await req('admin', 'GET', '/admin/services');
  check('without a recent second step the form asks for one', /id="svc-resend-code"/.test(r.text) && /data-fresh-form/.test(r.text));
  r = await save('admin');
  check('no code: refused, nothing saved', r.status === 401 && stored() === empty, String(r.status));
  check('...the typed key is not sent back; the plain field is kept', !leaked(Buffer.from(r.text)).length && /value="Synthetic News (<|&lt;|&#60;)news@example\.org/.test(r.text));
  r = await save('admin', { code: '000000' });
  check('a wrong code: refused, nothing saved', r.status === 401 && stored() === empty, String(r.status));
  r = await save('admin', { code: totp(), field_from: 'nonsense' });
  check('a form that would be refused says why before using the code', r.status === 400 && stored() === empty && one('SELECT last_used_step s FROM totp_credentials WHERE user_id = ?', PEOPLE.admin.id).s === 0 && !leaked(Buffer.from(r.text)).length, String(r.status));
  r = await then('admin', save('admin', { code: totp() }));
  check('with a fresh code: saved, answered with a redirect so a refresh posts nothing', r.posted === 303 && r.status === 200 && r.text.includes('Saved.') && /data-status="saved"/.test(r.text), `${r.status}`);
  check('...who and when', /data-changed[^>]*>Last changed by Synthetic admin on [A-Z][a-z]{2} \d/.test(r.text), /data-changed[^<]*<?[^<]*/.exec(r.text)?.[0]);
  check('...the button now says Save changes, the field is still empty and never cuts a pasted key short', />Save changes<\/button>/.test(r.text) && !/maxlength/.test(secretInputs(r.text)[0]) && !/\svalue=/.test(secretInputs(r.text)[0]));
  check('...stored encrypted', /"api_key":"v1\./.test(row().secrets) && !leaked(Buffer.from(stored())).length && row().updated_by === PEOPLE.admin.id);

  const saved = stored();
  stale('admin');
  r = await remove('admin');
  check('removing needs a fresh second step too', r.status === 401 && stored() === saved, String(r.status));
  stale('admin');
  r = await remove('admin', { confirm: '', code: totp() });
  check('...and the confirmation', r.status === 400 && stored() === saved, String(r.status));
  PEOPLE.admin.token = addSession(PEOPLE.admin.id, Date.now());

  r = await save('admin', { version: '0', field_api_key: KEY_C });
  check('an old version is a conflict: 409, nothing saved', r.status === 409 && stored() === saved, String(r.status));
  r = await save('admin', { page_user: String(PEOPLE.editor.id), field_api_key: KEY_C });
  check('a form opened by someone else is refused', r.status === 409 && r.text.includes('Someone else is signed in') && stored() === saved, String(r.status));
  r = await save('admin', { service: 'nope' });
  check('an unknown service is refused', r.status === 400 && stored() === saved);
  r = await save('admin', { field_api_key: '' });
  check('an empty key field keeps the saved key', r.status === 200 && r.text.includes('No changes to save.') && stored() === saved);
  section('fresh factor and versions');

  // the saved key sends email
  let sent = await invite('invitee.one@synthetic.invalid');
  check('with nothing set on the server, email is sent with the saved key and sender', sent.length === 1 && sent[0].auth === `Bearer ${KEY_A}` && JSON.parse(sent[0].body).from === 'Synthetic News <news@example.org>', `${sent.length}`);
  r = await then('admin', save('admin', { field_api_key: KEY_B }));
  check('replaced', r.status === 200 && r.text.includes('Saved.'));
  sent = await invite('invitee.two@synthetic.invalid');
  check('...and used at once', sent.length === 1 && sent[0].auth === `Bearer ${KEY_B}`);
  section('sending');

  // nothing leaks
  const count = await sweep();
  check(`no key in any of ${count} admin pages, the API and feed answers, or any other answer`, count > 25 && leaked(Buffer.from(answers.join('\n'))).length === 0);
  check('no key in the server log', leaked(Buffer.from(logs.join(''))).length === 0);
  const audits = q("SELECT * FROM audit_log WHERE action LIKE 'service.%'");
  check('audit: service and field names only', audits.length === 2 && audits.every((a) => a.action === 'service.update' && a.user_id === PEOPLE.admin.id && /^\{"service":"resend","fields":\[("[a-z_]+",?)+\]\}$/.test(a.detail)), JSON.stringify(audits));
  check('no key in the whole audit log', leaked(Buffer.from(JSON.stringify(q('SELECT * FROM audit_log')))).length === 0);
  check('no key in the database files, write-ahead log included', fs.existsSync(path.join(data, 'imconnected.db-wal')) && leaked(dbBytes()).length === 0);
  const snap = path.join(scratch, 'backup.db');
  await snapshotDatabase(data, snap);
  fs.mkdirSync(path.join(data, 'uploads'), { recursive: true });
  const archive = path.join(scratch, 'backup.media.tar.gz');
  await createMediaArchive(data, archive);
  const bytes = Buffer.concat([fs.readFileSync(snap), (await import('node:zlib')).gunzipSync(fs.readFileSync(archive))]);
  check('the backup holds only the encrypted form', leaked(bytes).length === 0 && bytes.includes(JSON.parse(row().secrets).api_key));
  section('no leaks');

  // the server's own values win
  await stop();
  check('server restarts with its own key and sender', await start({ RESEND_API_KEY: KEY_ENV, EMAIL_FROM: 'Server <server@example.org>' }));
  r = await req('admin', 'GET', '/admin/services');
  check('"Set by the server", with the variable named and no field for it', /data-status="server"/.test(r.text) && r.text.includes('RESEND_API_KEY') && secretInputs(sectionOf(r.text, 'resend')).length === 0 && !r.text.includes('field_from') && r.text.includes('field_reply_to') && !leaked(Buffer.from(r.text)).length);
  sent = await invite('invitee.three@synthetic.invalid');
  check('...and the server’s key is the one used', sent.length === 1 && sent[0].auth === `Bearer ${KEY_ENV}` && JSON.parse(sent[0].body).from === 'Server <server@example.org>');

  // another AUTH_SECRET
  await stop();
  check('server restarts with another AUTH_SECRET', await start({ AUTH_SECRET: OTHER_SECRET }));
  const before = stored();
  const logged = logs.length;
  r = await req('admin', 'GET', '/admin/services');
  check('the page works and says "Enter the key again"', r.status === 200 && /data-status="reenter"/.test(r.text) && r.text.includes('Enter the key again'));
  sent = await invite('invitee.four@synthetic.invalid');
  check('...nothing is sent with an unreadable key, and nothing breaks', sent.length === 0);
  check('...no log line holds stored data', !logs.slice(logged).join('').includes(JSON.parse(row().secrets).api_key.split('.')[3]) && stored() === before);
  r = await then('admin', save('admin', { field_api_key: KEY_C }));
  check('entering it again fixes it', r.status === 200 && /data-status="saved"/.test(r.text), `${r.status}`);

  // remove
  await stop();
  check('server restarts', await start({ AUTH_SECRET: OTHER_SECRET }));
  const cipher = JSON.parse(row().secrets).api_key.split('.')[3];
  check('(the ciphertext is in the files before)', dbBytes().includes(cipher));
  r = await then('admin', remove('admin'));
  check('removed: Not set', r.status === 200 && r.text.includes('The saved settings were removed.') && /data-status="not_set"/.test(r.text) && row().secrets === '{}' && row().config === '{}', `${r.status}`);
  check('...gone from the database files (secure_delete on)', !dbBytes().includes(cipher) && leaked(dbBytes()).length === 0);
  const gone = q("SELECT * FROM audit_log WHERE action = 'service.remove'");
  check('...audited with service and field names only', gone.length === 1 && gone[0].detail === '{"service":"resend","fields":["api_key","from"]}', JSON.stringify(gone));
  await sweep();
  check('after everything: no key in any answer or log', leaked(Buffer.from(answers.join('\n'))).length === 0 && leaked(Buffer.from(logs.join(''))).length === 0);
  await stop();
  section('server values, changed secret, removal');

  if (process.env.OLD_ROOT) {
    check('the previous release starts on the newer database', await start({}, process.env.OLD_ROOT));
    PEOPLE.admin.token = addSession(PEOPLE.admin.id, Date.now());
    r = await req('admin', 'GET', '/admin');
    check('...and its dashboard works', r.status === 200, String(r.status));
    check('...and the public site', (await fetch(BASE + '/')).status === 200);
    await stop();
    section('previous release');
  }
}

try {
  single();
  migration();
  section('migration');
  vite = await createServer({ configFile: false, root: ROOT, logLevel: 'silent', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null, ws: false }, optimizeDeps: { noDiscovery: true } });
  await pure();
  section('encryption and precedence');
  const { encryptSecret } = await vite.ssrLoadModule('/src/lib/auth/secret.ts');
  await startMail();
  await screen(encryptSecret);
} catch (err) {
  fails++;
  console.log('FAIL  test crashed', err);
} finally {
  await stop();
  mail?.closeAllConnections();
  mail?.close();
  db?.close();
  await vite?.close();
  if (fails && process.env.VERBOSE) console.log(logs.join('').slice(-4000));
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
