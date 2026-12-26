#!/usr/bin/env node
// Issue #270: family notices. (1) Migration 082 on a database made by the release before (OLD_REF), (2) the rules,
// permissions and the writer, (3) the BUILT server: the public form and its abuse, approval, the public pages, contact
// details searched for everywhere, email, the dashboard, the magazine text, the home page block, retention, the release
// before on the same data, and off = as before, (4) 5,000 notices, (5) a browser. Throwaway DATA_DIR, synthetic names
// only, no network (email goes to a local mock).
//   npm run build && node scripts/test-family-notices.mjs      # from the repo root; PORT (default 25700)
// OLD_ROOT=<built checkout of OLD_REF> compares with and runs that release. SHOTS=<folder> saves screenshots.
// PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1, AXE=<path to axe.min.js>.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 25700);
const BASE = `http://localhost:${PORT}`;
const MAIL_PORT = PORT + 1;
const OLD_REF = process.env.OLD_REF || 'b4dbab8';
const OLD_ROOT = process.env.OLD_ROOT || '';
const SHOTS = process.env.SHOTS || '';
const AXE = process.env.AXE || '';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-family-'));
const dataDir = path.join(scratch, 'data');
let passes = 0, fails = 0, server, db, vite, browser, mail;
const logs = [], emails = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const sha = (v) => createHash('sha256').update(v).digest('hex');
const day = (offset = 0) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

/** Made-up contact details, each easy to find wherever it must not be. */
const SENDER = { senderName: 'Zzsender Quillfeather', senderEmail: 'zz.contact@e2e-mail.com', senderPhone: '555-0177-9931', senderRelation: 'zzrelation neighbour' };
const SECRETS = ['Zzsender', 'zz.contact', '0177-9931', 'zzrelation'];
const leaks = (text) => SECRETS.filter((s) => text.includes(s));
/** A page without its attribute values, where "<" is only a character. */
const outsideValues = (html) => html.replace(/="[^"]*"/g, '=""');

const PEOPLE = {};
function person(name, { roleId = null, groups = [], admin = false, access = 'full' } = {}) {
  const now = Date.now();
  const id = Number(run('INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', `f-${name}@e2e-mail.com`, `Synthetic ${name}`, admin ? 'admin' : 'editor', access, 'active', now, now, now).lastInsertRowid);
  if (roleId) run('UPDATE users SET role_id = ?, role_stamp = COALESCE(role_stamp, 0) + 1 WHERE id = ?', roleId, id);
  for (const g of groups) run('INSERT INTO user_groups (user_id, group_key) VALUES (?, ?)', id, g);
  const t = randomBytes(32).toString('base64url');
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', sha(t), id, now, now, now + 6 * 86400000, now);
  PEOPLE[name] = { id, token: t };
  return id;
}

// ================= (1) migration 082 on the release before =================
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
  person('admin', { admin: true });
  run("INSERT INTO drafts (status, source, title, section, area, body, created_at, updated_at) VALUES ('new', 'editor', 'Synthetic older draft', 'news', 'conference', 'x', ?, ?)", now, now);
  const tables = () => JSON.stringify([q('SELECT id, email, role, access, status, role_id FROM users'), q('SELECT id, title, updated_at FROM drafts'), q('SELECT slug, rev FROM stories'), q('SELECT * FROM homepage_layout'), q('SELECT * FROM feature_settings')]);
  const was = tables();
  const applied = runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  check('082 applies on a database of the release before', applied.includes('082_family_notices.sql'), applied.join());
  check('...changes no account, draft, story, layout or feature', tables() === was);
  check('...seeds no notice', ['family_notices', 'family_notice_contacts', 'family_settings'].every((t) => q(`SELECT 1 FROM ${t}`).length === 0));
  const grants = (role) => q("SELECT permission p FROM role_permissions WHERE role_id = ? AND permission LIKE 'family.%' ORDER BY 1", role).map((r) => r.p).join();
  check('...gives the built-in roles their rights', grants('admin') === 'family.manage,family.settings' && grants('editor') === 'family.manage' && ['section', 'communicator', 'contributor'].every((r) => grants(r) === ''));
}

const setFeature = (on) => run("INSERT INTO feature_settings (id, version, config, updated_at) VALUES (1, 1, ?1, 1) ON CONFLICT (id) DO UPDATE SET config = ?1, version = version + 1", JSON.stringify(on ? { on: ['familynotices', 'magazine', 'groups'] } : { on: ['magazine', 'groups'] }));
let P, A, L, R, F, H;
async function load() {
  process.env.DATA_DIR = dataDir;
  process.env.RESEND_API_KEY = '';
  process.env.SITE_URL = BASE;
  const { createServer } = await import('vite');
  vite = await createServer({ configFile: false, root: ROOT, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null, ws: false }, optimizeDeps: { noDiscovery: true } });
  const m = (p) => vite.ssrLoadModule(p);
  (await m('/src/lib/db/index.ts')).getDb();
  [P, A, L, R, F, H] = [await m('/src/lib/permissions.ts'), await m('/src/lib/draft-access.ts'), await m('/src/lib/family-notices.ts'), await m('/src/lib/family-rules.ts'), await m('/src/lib/features.ts'), await m('/src/lib/homepage-layout.ts')];
}

// ================= (2) rules, permissions and the writer =================
const fields = (over = {}) => ({ kind: 'member', names: 'Synthetic Newcomer', years: '', born: '', date: day(-3), place: '', text: 'Welcomed by baptism.', group: '', church: 'Synthetic Hills Church', photoAlt: '', ...over });
const sender = () => ({ name: SENDER.senderName, email: SENDER.senderEmail, phone: SENDER.senderPhone, relation: SENDER.senderRelation, guardian: false });
function add(over = {}, opts = {}) {
  const checked = R.checkNotice(fields(over), day());
  if (!checked.ok) throw new Error(checked.errors.join());
  return L.createNotice(checked.value, sender(), opts.photo ?? null, { source: opts.source ?? 'form', userId: opts.userId ?? null, ip: '' });
}
const status = (id) => one('SELECT status s, version v FROM family_notices WHERE id = ?', id);
function rules() {
  const bad = (over, what) => check(`refused: ${what}`, !R.checkNotice(fields(over), day()).ok);
  bad({ names: '' }, 'no names');
  bad({ names: 'x'.repeat(121) }, 'long names');
  bad({ text: 'x'.repeat(2001) }, 'long text');
  bad({ kind: 'obituary', born: '2001-02-30', date: day(-1) }, 'an impossible date');
  bad({ kind: 'obituary', born: day(-10), date: day(-20) }, 'died before born');
  bad({ kind: 'obituary', date: day(5) }, 'died in the future');
  bad({ kind: 'anniversary', years: '' }, 'no number of years');
  bad({ kind: 'anniversary', years: '-3' }, 'a negative number');
  bad({ kind: 'birthday', years: '900' }, 'an impossible age');
  check('a birthday keeps no birth date', R.checkNotice(fields({ kind: 'birthday', years: '95', born: '1930-05-05' }), day()).value.born === '');
  const settings = R.DEFAULT_SETTINGS;
  check('below the minimum is said kindly', /50/.test(R.belowMinimum('anniversary', 10, settings) ?? '') && /90/.test(R.belowMinimum('birthday', 60, settings) ?? '') && !R.belowMinimum('anniversary', 50, settings));
  check('guardian needed for a birth and under 18', R.needsGuardian('birth', null, false) && R.needsGuardian('birthday', 10, false) && R.needsGuardian('member', null, true) && !R.needsGuardian('member', null, false));
  check('hostile settings read as defaults', JSON.stringify(R.readSettings({ off: 'x', minAnniversary: -1, minBirthday: 'a', index: 'yes' })) === JSON.stringify(R.DEFAULT_SETTINGS), JSON.stringify(R.readSettings({ off: 'x', minAnniversary: -1, minBirthday: 'a', index: 'yes' })));
  check('line breaks and controls are flattened in names', R.checkNotice(fields({ names: 'A\nB\u202e' }), day()).value.names === 'A B');
}
function permissions() {
  run("INSERT INTO site_groups (key, name, position) VALUES ('synthetic-north', 'Synthetic North', 1)");
  person('editor');
  person('sec', { access: 'section' });
  run("INSERT INTO user_sections (user_id, section) VALUES (?, 'news')", PEOPLE.sec.id);
  person('comm', { roleId: 'communicator', groups: ['synthetic-north'], access: 'contributor' });
  person('writer', { access: 'contributor' });
  run("INSERT INTO roles (id, name, builtin, created_at, updated_at) VALUES ('custom-family', 'Synthetic family helper', 0, 1, 1)");
  run("INSERT INTO role_permissions (role_id, permission, scope) VALUES ('custom-family', 'family.manage', 'all')");
  person('helper', { roleId: 'custom-family', access: 'contributor' });
  setFeature(true); F.forgetFeatures();
  const table = [['admin', true, true, true], ['editor', true, false, true], ['sec', false, false, false], ['comm', false, false, false], ['writer', false, false, false], ['helper', true, false, false]];
  for (const [who, manage, settings, contacts] of table) {
    const a = A.loadActor(PEOPLE[who].id);
    const got = [P.can(a, 'family.manage'), P.can(a, 'family.settings'), P.mayContactNotice(a, '')];
    check(`${who}: manage ${manage}, settings ${settings}, contacts ${contacts}`, got.join() === [manage, settings, contacts].join(), got.join());
  }
  setFeature(false); F.forgetFeatures();
  for (const who of Object.keys(PEOPLE)) check(`${who}: nothing while off`, !P.can(A.loadActor(PEOPLE[who].id), 'family.manage') && !P.can(A.loadActor(PEOPLE[who].id), 'family.settings'));
  setFeature(true); F.forgetFeatures();
}
function writer() {
  const admin = PEOPLE.admin.id, editor = PEOPLE.editor.id;
  const id = add();
  check('a new notice waits', status(id).s === 'new' && L.publicPage(null, 1).length === 0);
  check('the sender is stored apart', !JSON.stringify(one('SELECT * FROM family_notices WHERE id = ?', id)).includes('Zzsender') && L.contactsOf(id).email === SENDER.senderEmail);
  check('a stale approve is a conflict', L.decide(id, 0, 'approve', admin, '').status === 'conflict' && status(id).s === 'new');
  check('a right is needed', L.decide(id, status(id).v, 'approve', PEOPLE.writer.id, '').status !== 'saved' && status(id).s === 'new');
  const v = status(id).v;
  check('approve', L.decide(id, v, 'approve', admin, '').status === 'saved' && status(id).s === 'approved' && L.publicPage(null, 1).length === 1 && one('SELECT approved_at a FROM family_notices WHERE id = ?', id).a > 0);
  check('the second approve of the same version loses', L.decide(id, v, 'approve', editor, '').status !== 'saved');
  const clean = R.checkNotice(fields({ text: 'Synthetic edited.' }), day()).value;
  const at = status(id).v;
  check('edit', L.updateNotice(id, at, clean, null, editor, '').status === 'saved' && status(id).s === 'approved');
  check('a second edit on the old version is a conflict', L.updateNotice(id, at, { ...clean, text: 'Synthetic other.' }, null, admin, '').status === 'conflict' && one('SELECT body b FROM family_notices WHERE id = ?', id).b === 'Synthetic edited.');
  check('take down', L.decide(id, status(id).v, 'remove', admin, '').status === 'saved' && L.publicPage(null, 1).length === 0);
  const audit = q("SELECT action, target, detail FROM audit_log WHERE action LIKE 'family.%'");
  check('audited, with no names, words or contacts', audit.length >= 4 && !leaks(JSON.stringify(audit)).length && !JSON.stringify(audit).includes('Synthetic'), JSON.stringify(audit));

  const low = add({ kind: 'anniversary', names: 'Synthetic Pair', years: '10' });
  check('below the minimum cannot be approved', L.decide(low, status(low).v, 'approve', admin, '').status === 'refused');

  run("INSERT INTO publishing_rules (id, version, config, updated_at) VALUES (1, 1, '{\"secondPerson\":true}', 1)");
  const own = add({ names: 'Synthetic Office Entry' }, { source: 'office', userId: editor });
  check('second person: its only author cannot approve', L.decide(own, status(own).v, 'approve', editor, '').status === 'refused' && status(own).s === 'new');
  check('...another person can', L.decide(own, status(own).v, 'approve', admin, '').status === 'saved');
  const out = L.updateNotice(own, status(own).v, R.checkNotice(fields({ names: 'Synthetic Office Entry 2' }), day()).value, null, editor, '');
  check('...and editing an approved one sends it back to wait', out.status === 'saved' && out.waiting === true && status(own).s === 'new');
  run('DELETE FROM publishing_rules');
  run('DELETE FROM family_notices');
}
async function retention() {
  const admin = PEOPLE.admin.id, old = Date.now() - 200 * 86400000;
  const kept = add({ names: 'Synthetic Kept' }), declined = add({ names: 'Synthetic Declined' }), recent = add({ names: 'Synthetic Recent' });
  for (const [id, what] of [[kept, 'approve'], [declined, 'reject'], [recent, 'reject']]) L.decide(id, status(id).v, what, admin, '');
  run('UPDATE family_notices SET decided_at = ? WHERE id IN (?, ?)', old, kept, declined);
  const out = L.expireFamilyData(Date.now());
  check('after 180 days the sender goes, the notice stays', !L.contactsOf(kept) && status(kept).s === 'approved', JSON.stringify(out));
  check('after 30 days a declined notice goes', !one('SELECT 1 FROM family_notices WHERE id = ?', declined) && !one('SELECT 1 FROM family_notice_contacts WHERE notice_id = ?', declined));
  check('a recent one and its sender stay', !!status(recent) && !!L.contactsOf(recent));
  run('DELETE FROM family_notices');
}

// ================= (3) the built server =================
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
/** The same picture with a text chunk, as a camera or a phone would add where it was taken. */
function located() {
  const data = Buffer.from('Location\0SYNTH-GPS-41.0,-93.0');
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const body = Buffer.concat([Buffer.from('tEXt'), data]);
  let c = 0xffffffff;
  for (const b of body) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  const len = Buffer.alloc(4), crc = Buffer.alloc(4);
  len.writeUInt32BE(data.length); crc.writeUInt32BE((c ^ 0xffffffff) >>> 0);
  return Buffer.concat([PNG.subarray(0, 33), len, body, crc, PNG.subarray(33)]);
}
async function start(root = ROOT, extra = {}) {
  server = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: dataDir, SITE_URL: BASE, AUTH_SECRET: 'synthetic-family-auth-' + 's'.repeat(40), RESEND_API_KEY: 'synthetic-mail-key', EMAIL_API_URL: `http://127.0.0.1:${MAIL_PORT}/emails`, EMAIL_FROM: 'Synthetic <noreply@e2e-mail.com>', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', TURNSTILE_SECRET_KEY: '', SUBMIT_RATE_LIMIT: '1000', NO_PROXY: 'localhost,127.0.0.1', no_proxy: 'localhost,127.0.0.1', NODE_OPTIONS: '--require ' + path.join(ROOT, 'scripts/test-dns-preload.cjs'), ...extra },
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
const restart = async (root, extra) => { await stop(); await start(root, extra); };
async function req(who, method, url, fieldsIn, headers = {}) {
  const h = { ...headers };
  if (who) h.Cookie = `__Host-imc_session=${PEOPLE[who].token}`;
  if (method !== 'GET' && !('Origin' in h)) h.Origin = BASE;
  let body;
  if (fieldsIn instanceof FormData) body = fieldsIn;
  else if (fieldsIn) { body = new URLSearchParams(fieldsIn); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' });
  const bytes = Buffer.from(await res.arrayBuffer());
  return { status: res.status, loc: res.headers.get('location') ?? '', cache: res.headers.get('cache-control') ?? '', headers: res.headers, bytes, text: bytes.toString('utf8') };
}
function form(over = {}, photo = null, photoType = 'image/png') {
  const f = new FormData();
  const all = { date: day(-3), names: 'Synthetic Sent Newcomer', text: 'Welcomed by profession of faith.', church: 'Synthetic Hills Church', ...SENDER, permission: 'yes', ...over };
  for (const [k, v] of Object.entries(all)) if (v !== undefined) f.set(k, v);
  if (photo) f.set('photo', new Blob([photo], { type: photoType }), 'synthetic.png');
  return f;
}
const send = (kind, over, photo, headers, type) => req(null, 'POST', `/family-notices/send/?kind=${kind}`, form(over, photo, type), headers);
const count = () => one('SELECT COUNT(*) n FROM family_notices').n;

async function publicForm() {
  let r = await req(null, 'GET', '/family-notices/send/');
  check('the form starts with the question, six kinds', r.status === 200 && r.text.includes('What would you like to announce?') && (r.text.match(/send\/\?kind=/g) ?? []).length === 6, `${r.status}`);
  r = await req(null, 'GET', '/family-notices/send/?kind=birth');
  check('only that kind’s fields; guardian tick required', r.text.includes('name="names"') && !r.text.includes('name="years"') && /name="guardian"[^>]*required|required[^>]*name="guardian"/.test(r.text));
  check('says what is published and that contacts are not', r.text.includes('What is published') && r.text.includes('What is not'));
  check('an unknown kind is 404', (await req(null, 'GET', '/family-notices/send/?kind=party')).status === 404);
  check('nothing public before anything is approved', (await req(null, 'GET', '/family-notices/')).status === 404);
  const before = count();
  r = await send('member', { permission: undefined });
  check('no permission tick: refused, typed values kept', r.status === 400 && r.text.includes('Please tick') && r.text.includes('value="Synthetic Sent Newcomer"'), `${r.status}`);
  r = await send('birth', { names: 'Synthetic Baby', date: day(-3) });
  check('a birth without the guardian tick is refused', r.status === 400 && r.text.includes('parent or guardian'), `${r.status}`);
  r = await send('anniversary', { names: 'Synthetic Pair', years: '10', date: day(-3) });
  check('below the minimum is refused with the number', r.status === 400 && /50/.test(r.text), `${r.status}`);
  r = await send('obituary', { names: 'Synthetic Person', born: day(-10), date: day(-20) });
  check('dates the wrong way round are refused', r.status === 400, `${r.status}`);
  r = await send('member', { senderName: '', senderEmail: 'not-an-address' });
  check('name and a real email are needed', r.status === 400, `${r.status}`);
  r = await send('member', {}, Buffer.from('<svg onload=alert(1)>'), {}, 'image/png');
  check('a file that is not a photo is refused', r.status === 400, `${r.status}`);
  r = await send('member', {}, PNG);
  check('a photo needs a description', r.status === 400 && r.text.includes('describe the photo'), `${r.status}`);
  r = await send('member', { photoAlt: 'Synthetic picture' }, Buffer.concat([PNG, Buffer.alloc(11 * 1024 * 1024)]));
  check('an oversized photo is refused', r.status === 413 || r.status === 400, `${r.status}`);
  r = await send('member', {}, null, { Origin: 'https://synthetic.invalid' });
  check('another site cannot post it', r.status === 403, `${r.status}`);
  r = await send('member', { website: 'spam' });
  check('the hidden field: told it worked, nothing stored', r.status === 303 && count() === before, `${r.status}`);
  r = await send('member', { t: String(Date.now()) });
  check('sent at once: nothing stored', r.status === 303 && count() === before, `${r.status}`);
  check('no refused form stored anything or a file', count() === before && !fs.existsSync(path.join(dataDir, 'uploads', 'family')));

  emails.length = 0;
  r = await send('member', { names: '<script>alert(1)</script> & Synthetic', text: '**bold** <img src=x onerror=alert(2)>', photoAlt: 'Synthetic "quoted" picture' }, located());
  const id = one('SELECT MAX(id) id FROM family_notices').id;
  check('a good notice is stored and waits', r.status === 303 && r.loc === '/family-notices/send/?sent=1' && count() === before + 1 && status(id).s === 'new', `${r.status} ${r.text.match(/notice error[\s\S]*?<\/ul>/)?.[0]}`);
  check('it says thank you', (await req(null, 'GET', r.loc)).text.includes('Thank you'));
  const files = fs.readdirSync(path.join(dataDir, 'uploads', 'family', String(id)));
  check('the photo is stored under uploads without where it was taken', files.length === 1 && !fs.readFileSync(path.join(dataDir, 'uploads', 'family', String(id), files[0])).includes('SYNTH-GPS') && !fs.existsSync(path.join(dataDir, 'media', 'family')), files.join());
  check('its public photo address is 404 until approved', (await req(null, 'GET', `/family-notices/photo/${id}/${files[0]}`)).status === 404);
  for (let i = 0; i < 40 && emails.length < 2; i++) await sleep(100);
  const sent = JSON.stringify(emails);
  check('editors are told: kind and link only', emails.length >= 1 && sent.includes(`/admin/family-notices/${id}`) && !leaks(sent.replace(/f-\w+@e2e-mail\.com/g, '')).length && !sent.includes('Synthetic "') && !sent.includes('alert'), sent.slice(0, 300));
  check('...and not the sender, nor people without the right', !emails.flat().some((m) => JSON.stringify(m.to ?? '').match(/zz\.contact|f-sec|f-comm|f-writer/)), sent.slice(0, 200));
  return { id, file: files[0] };
}

const act = (who, id, action, extra = {}) => req(who, 'POST', `/admin/family-notices/${id}`, (() => { const f = new FormData(); f.set('page_user', String(PEOPLE[who].id)); f.set('version', String(status(id).v)); f.set('do', action); for (const [k, v] of Object.entries(extra)) f.set(k, v); return f; })());

async function dashboard({ id, file }) {
  const paths = ['/admin/family-notices', `/admin/family-notices/${id}`, '/admin/family-notices/new', '/admin/family-notices/settings', `/api/admin/family-notices/${id}/photo`, '/admin/magazine/notices'];
  for (const who of ['sec', 'comm', 'writer']) for (const p of paths) check(`${who}: ${p} is 404`, (await req(who, 'GET', p)).status === 404);
  for (const who of ['editor', 'helper']) check(`${who}: settings are 404`, (await req(who, 'GET', '/admin/family-notices/settings')).status === 404);
  for (const p of paths) { const r = await req('admin', 'GET', p); check(`admin opens ${p}`, r.status === 200, `${r.status}`); }
  check('signed out is sent to sign in', [302, 303].includes((await req(null, 'GET', '/admin/family-notices')).status));
  check('an unknown notice is 404', (await req('admin', 'GET', '/admin/family-notices/999999')).status === 404 && (await req('admin', 'GET', '/api/admin/family-notices/999999/photo')).status === 404);
  check('the agent has no access', (await req(null, 'GET', '/api/admin/family-notices/1/photo', null, { Authorization: 'Bearer x' })).status !== 200);
  let r = await req('editor', 'GET', `/admin/family-notices/${id}`);
  check('the notice shows who sent it to an Editor, escaped', leaks(r.text).length === 4 && !outsideValues(r.text).includes('<script>alert') && !outsideValues(r.text).includes('<img src=x'), leaks(r.text).join());
  r = await req('helper', 'GET', `/admin/family-notices/${id}`);
  check('...not to someone without the contact right', r.status === 200 && !leaks(r.text).length, leaks(r.text).join());
  r = await req('admin', 'GET', '/admin/family-notices');
  check('the list counts and shows no contacts', r.text.includes('Waiting (') && !leaks(r.text).length);
  check('the dashboard photo is not kept', (await req('admin', 'GET', `/api/admin/family-notices/${id}/photo`)).cache.includes('no-store'));
  r = await req('admin', 'POST', `/admin/family-notices/${id}`, (() => { const f = new FormData(); f.set('page_user', '999'); f.set('version', String(status(id).v)); f.set('do', 'approve'); return f; })());
  check('another person’s tab cannot approve', r.status === 409 && status(id).s === 'new', `${r.status}`);
  r = await req('admin', 'POST', `/admin/family-notices/${id}`, { do: 'approve' }, { Origin: 'https://synthetic.invalid' });
  check('a cross-site post is refused', r.status === 403 && status(id).s === 'new', `${r.status}`);

  // Cache: the public page is asked for before and after each change.
  r = await act('admin', id, 'approve');
  check('approve', r.status === 303 && status(id).s === 'approved', `${r.status} ${r.text.slice(0, 300)}`);
  let pub = await req(null, 'GET', '/family-notices/');
  check('public on the next request, escaped, no contacts, noindex', pub.status === 200 && pub.text.includes('&lt;script&gt;') && !pub.text.includes('<script>alert') && !pub.text.includes('<img src=x') && !leaks(pub.text).length && /noindex/.test(pub.text), `${pub.status}`);
  check('...the kind’s page too, another kind’s not', (await req(null, 'GET', '/family-notices/new-members/')).status === 200 && (await req(null, 'GET', '/family-notices/births/')).status === 404);
  check('...page 1 redirects, page 2 is 404', (await req(null, 'GET', '/family-notices/page/1/')).status === 301 && (await req(null, 'GET', '/family-notices/page/2/')).status === 404);
  r = await req(null, 'GET', `/family-notices/photo/${id}/${file}`);
  check('the photo is served, without where it was taken, briefly cached', r.status === 200 && !r.bytes.includes('SYNTH-GPS') && r.cache === 'public, max-age=60', `${r.status} ${r.cache}`);
  for (const bad of [`/family-notices/photo/${id}/..%2f..%2fdb`, `/family-notices/photo/999/${file}`, `/family-notices/photo/${id}/${'0'.repeat(64)}.png`]) check(`photo ${bad.slice(-20)} is 404`, (await req(null, 'GET', bad)).status === 404);
  check('the sitemap leaves them out by default', !(await req(null, 'GET', '/sitemap.xml')).text.includes('family-notices'));

  const version = status(id).v;
  const edit = (text) => { const f = new FormData(); for (const [k, v] of Object.entries({ page_user: String(PEOPLE.admin.id), version: String(version), do: 'save', names: 'Synthetic Renamed', date: day(-3), text, church: '', photoAlt: 'Synthetic picture' })) f.set(k, v); return req('admin', 'POST', `/admin/family-notices/${id}`, f); };
  const both = await Promise.all([edit('Synthetic first words'), edit('Synthetic second words')]);
  check('two saves of one version: one wins, one is told', both.map((x) => x.status).sort().join() === '303,409', both.map((x) => x.status).join());
  pub = await req(null, 'GET', '/family-notices/');
  check('the edit shows on the next request', pub.text.includes('Synthetic Renamed') && !pub.text.includes('&lt;script&gt;'));

  // Home page block: hidden until shown, then three newest.
  const home = await req(null, 'GET', '/');
  check('the home page does not change by itself', !home.text.includes('family-block'));
  const lay = await req('admin', 'GET', '/admin/homepage');
  check('the block is offered, hidden', lay.text.includes('value="notices"') && lay.text.includes('Family notices'));
  const fd = {};
  for (const m of lay.text.matchAll(/<input[^>]*type="hidden"[^>]*name="(key\.\d+|version)"[^>]*value="([^"]*)"/g)) fd[m[1]] = m[2];
  const keys = Object.entries(fd).filter(([k]) => k.startsWith('key.'));
  for (const [k, v] of keys) { const i = k.slice(4); fd[`visible.${i}`] = 'on'; if (v.startsWith('rail-')) fd[`section.${i}`] = { 'rail-features': 'features', 'rail-youth': 'youth', 'rail-kids': 'kids' }[v]; }
  r = await req('admin', 'POST', '/admin/homepage', { ...fd, design: 'classic', action: 'save' });
  const shown = await req(null, 'GET', '/');
  check('shown after saving, with no contacts', shown.text.includes('family-block') && shown.text.includes('Synthetic Renamed') && !leaks(shown.text).length, `${r.status}`);

  // Magazine.
  const month = (await req('admin', 'GET', '/admin/magazine/notices')).text.match(/option value="(\d{4}-\d{2})"/)[1];
  r = await req('admin', 'POST', `/admin/magazine/notices?month=${month}`, (() => { const f = new FormData(); for (const [k, v] of Object.entries({ page_user: String(PEOPLE.admin.id), id: String(id), was: '', month, do: 'month' })) f.set(k, v); return f; })());
  check('placed in an issue', r.status === 303 && one('SELECT month m FROM family_notices WHERE id = ?', id).m === month, `${r.status}`);
  const text = await req('admin', 'GET', `/admin/magazine/text?month=${month}`);
  check('the layout text ends with the notices: names and words only', text.status === 200 && text.text.includes('FAMILY NOTICES') && text.text.includes('Synthetic Renamed') && !leaks(text.text).length && !text.text.includes('Synthetic Hills'), `${text.status} ${text.text.slice(0, 200)}`);

  // Settings.
  const save = async (over) => {
    const f = new URLSearchParams({ page_user: String(PEOPLE.admin.id), version: String(one('SELECT version v FROM family_settings')?.v ?? 0), minAnniversary: '50', minBirthday: '90', ...over });
    for (const k of ['obituary', 'wedding', 'anniversary', 'birthday', 'member']) f.append('on', k);
    const res = await fetch(BASE + '/admin/family-notices/settings', { method: 'POST', headers: { Cookie: `__Host-imc_session=${PEOPLE.admin.token}`, Origin: BASE, 'Content-Type': 'application/x-www-form-urlencoded' }, body: f, redirect: 'manual' });
    return { status: res.status };
  };
  r = await save({ index: 'yes' });
  check('settings save', r.status === 303, `${r.status}`);
  check('a kind turned off is not offered or accepted', !(await req(null, 'GET', '/family-notices/send/')).text.includes('kind=birth"') && (await req(null, 'GET', '/family-notices/send/?kind=birth')).status === 404);
  pub = await req(null, 'GET', '/family-notices/');
  check('listing allowed: no noindex, and in the sitemap', !/noindex/.test(pub.text) && (await req(null, 'GET', '/sitemap.xml')).text.includes('/family-notices/'));

  // Take down.
  r = await act('admin', id, 'remove');
  check('take down', r.status === 303 && status(id).s === 'removed', `${r.status}`);
  check('gone on the next request: list, photo, home, sitemap', (await req(null, 'GET', '/family-notices/')).status === 404 && (await req(null, 'GET', `/family-notices/photo/${id}/${file}`)).status === 404
    && !(await req(null, 'GET', '/')).text.includes('Synthetic Renamed') && !(await req(null, 'GET', '/sitemap.xml')).text.includes('family-notices'));

  // Nowhere public, and not in the logs or the audit.
  for (const p of ['/', '/news/', '/search/', '/stories.json', '/rss.xml', '/sitemap.xml', '/api/navigation', '/api/search?q=zzsender', '/family-notices/send/']) check(`no contacts in ${p}`, !leaks((await req(null, 'GET', p)).text.replace(/zzsender/g, p.includes('zzsender') ? '' : 'zzsender')).length);
  for (const p of ['/admin/audit', '/admin/family-notices', '/admin/magazine/notices', '/admin/magazine', '/admin/home']) check(`no contacts in ${p}`, !leaks((await req('admin', 'GET', p)).text).length);
  check('no contacts or names in the server log or audit', !leaks(logs.join('')).length && !leaks(JSON.stringify(q('SELECT * FROM audit_log'))).length && !logs.join('').includes('Synthetic Renamed'));

  // Rate limit.
  await restart(ROOT, { SUBMIT_RATE_LIMIT: '3' });
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await send('member', { permission: undefined })).status);
  check('too many in an hour are refused', codes.join() === '400,400,400,429,429', codes.join());
  await restart();
}

async function offAndOld() {
  const PUBLIC = ['/', '/news/', '/submit/', '/stories.json', '/rss.xml', '/sitemap.xml', '/robots.txt', '/api/navigation', '/family-notices/', '/family-notices/send/', '/family-notices/births/', '/family-notices/photo/1/x.png'];
  const PRIVATE = ['/admin/family-notices', '/admin/family-notices/1', '/admin/magazine/notices', '/admin/magazine', '/admin/content'];
  const plain = (s) => s.replace(/<style[^>]*>[\s\S]*?<\/style>/g, '').replace(/\/_astro\/[^"')\s]+/g, '/_astro/x').replace(/data-astro-cid-[a-z0-9]+(="")?/g, '').replace(/astro-[a-z0-9]{8}/g, 'astro-x').replace(/\b\d{13}\b/g, 'T').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'T').replace(/[ \t]+/g, ' ');
  setFeature(false);
  await restart();
  const mine = new Map();
  for (const p of PUBLIC) mine.set(p, await req(null, 'GET', p));
  for (const p of PRIVATE) mine.set(p, await req('admin', 'GET', p));
  check('off: every family address is 404', ['/family-notices/', '/family-notices/send/', '/family-notices/births/', '/admin/family-notices', '/admin/family-notices/1', '/admin/magazine/notices'].every((p) => mine.get(p).status === 404), [...mine].map(([p, x]) => `${p}:${x.status}`).join());
  check('off: nothing posted is taken', (await send('member')).status === 404);
  check('off: nothing on the home page, magazine or menu', !mine.get('/').text.includes('family-block') && !mine.get('/admin/magazine').text.includes('Family notices') && !mine.get('/admin/content').text.includes('/admin/family-notices'));
  check('off: the data is kept', count() > 0);
  if (!OLD_ROOT) { console.log('SKIP  comparison with the release before (set OLD_ROOT)'); return; }
  await restart(OLD_ROOT);
  for (const [p, m] of mine) {
    const o = await req(PRIVATE.includes(p) ? 'admin' : null, 'GET', p);
    const a = plain(m.text), b = plain(o.text);
    let i = 0; while (i < a.length && a[i] === b[i]) i++;
    // A dashboard address the release before never had is its own "Not found"; here it is a feature that is off: the status is what matters.
    const newAddress = p.startsWith('/admin/family') || p === '/admin/magazine/notices';
    check(`off: ${p} answers as the release before`, o.status === m.status && (newAddress || a === b), `${m.status}/${o.status} at ${i}: ${JSON.stringify(a.slice(i - 40, i + 80))} / ${JSON.stringify(b.slice(i - 40, i + 80))}`);
  }
  // Rolling back with the feature on: the release before ignores it all and keeps it.
  setFeature(true);
  await restart(OLD_ROOT);
  const kept = JSON.stringify(q('SELECT * FROM family_notices'));
  check('the release before starts on the upgraded database, without the pages', (await req(null, 'GET', '/')).status === 200 && (await req(null, 'GET', '/family-notices/')).status === 404 && (await req('admin', 'GET', '/admin/homepage')).status === 200);
  const lay = await req('admin', 'GET', '/admin/homepage');
  const fd = {};
  for (const m of lay.text.matchAll(/<input[^>]*type="hidden"[^>]*name="(key\.\d+|version)"[^>]*value="([^"]*)"/g)) fd[m[1]] = m[2];
  for (const [k, v] of Object.entries(fd).filter(([k]) => k.startsWith('key.'))) { const i = k.slice(4); fd[`visible.${i}`] = 'on'; if (v.startsWith('rail-')) fd[`section.${i}`] = v.slice(5); }
  const r = await req('admin', 'POST', '/admin/homepage', { ...fd, design: 'classic', action: 'save' });
  check('...a layout saved there keeps the block', one('SELECT blocks FROM homepage_layout').blocks.includes('"notices"') && r.status === 200, `${r.status}`);
  check('...and changes no notice', JSON.stringify(q('SELECT * FROM family_notices')) === kept);
  await restart();
}

async function many() {
  const now = Date.now();
  db.exec('BEGIN');
  const ins = db.prepare("INSERT INTO family_notices (kind, status, names, body, source, version, created_at, updated_at, approved_at) VALUES ('member', 'approved', ?, 'Synthetic.', 'form', 1, ?, ?, ?)");
  for (let i = 0; i < 5000; i++) ins.run(`Synthetic Many ${i}`, now + i, now + i, now + i);
  db.exec('COMMIT');
  setFeature(true);
  await restart();
  for (const [who, p] of [[null, '/family-notices/'], [null, '/family-notices/page/250/'], [null, '/family-notices/new-members/'], [null, '/'], ['admin', '/admin/family-notices'], ['admin', '/admin/family-notices?page=200'], ['admin', '/admin/magazine/notices']]) {
    const t = Date.now();
    const r = await req(who, 'GET', p);
    check(`5,000: ${p} under 3s`, r.status === 200 && Date.now() - t < 3000, `${r.status} ${Date.now() - t}ms ${r.bytes.length}`);
  }
  check('20 a page', ((await req(null, 'GET', '/family-notices/')).text.match(/class="family-card"/g) ?? []).length === 20);
  run("DELETE FROM family_notices WHERE names LIKE 'Synthetic Many %'");
}

// ================= (5) browser =================
async function browse() {
  let chromium;
  try { ({ chromium } = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || ROOT, 'node_modules', 'x.js'))('playwright')); } catch { console.log('SKIP  browser checks (Playwright not found)'); return; }
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  setFeature(true);
  run('DELETE FROM family_notices'); run('DELETE FROM family_settings'); run('DELETE FROM homepage_layout');
  await restart();
  const admin = PEOPLE.admin.id;
  const png = { bytes: PNG, ext: 'png' };
  const shown = [add({ kind: 'obituary', names: 'Synthetic Elder Name-That-Is-Quite-Long Example', born: '1940-01-01', date: day(-9), place: 'Synthetic Town', text: 'A synthetic life of quiet service.\n\nServices will be held on Sabbath.', group: 'synthetic-north', photoAlt: 'Synthetic portrait' }, { photo: png }), add({ kind: 'wedding', names: 'Synthetic Pair', date: day(-20) }), add({ names: 'Synthetic Newcomer Family' })];
  for (const id of shown) L.decide(id, status(id).v, 'approve', admin, '');
  const waiting = add({ names: 'Synthetic Waiting Person' });
  await restart();
  run("INSERT INTO homepage_layout (id, version, blocks, design, updated_at) VALUES (1, 1, ?, 'classic', 1)", JSON.stringify(H.defaultBlocks().toSpliced(-1, 0, { key: 'notices', visible: true })));
  await restart();
  const month = (await req('admin', 'GET', '/admin/magazine/notices')).text.match(/option value="(\d{4}-\d{2})"/)[1];
  const PAGES = [['send', '/family-notices/send/', false], ['form', '/family-notices/send/?kind=obituary', false], ['public', '/family-notices/', false], ['home', '/', false], ['list', '/admin/family-notices', true], ['notice', `/admin/family-notices/${shown[0]}`, true], ['add', '/admin/family-notices/new?kind=wedding', true], ['magazine', `/admin/magazine/notices?month=${month}`, true], ['settings', '/admin/family-notices/settings', true], ['layout', '/admin/homepage', true]];
  const context = async (width, js, signedIn) => {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, javaScriptEnabled: js });
    if (signedIn) await ctx.addCookies([{ name: '__Host-imc_session', value: PEOPLE.admin.token, url: BASE.replace('http:', 'https:'), httpOnly: true, secure: true, sameSite: 'Lax' }]);
    if (signedIn) await ctx.setExtraHTTPHeaders({ Cookie: `__Host-imc_session=${PEOPLE.admin.token}` });
    return ctx;
  };
  for (const width of [360, 390, 768, 1280]) {
    for (const [name, url, signedIn] of PAGES) {
      const ctx = await context(width, true, signedIn), page = await ctx.newPage(), errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(BASE + url);
      if (name === 'home') await page.locator('.family-block').scrollIntoViewIfNeeded();
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(`${width} ${name}: no sideways scroll`, wide <= 0, String(wide));
      const small = await page.evaluate(() => [...document.querySelectorAll('.fam, .family-page, .family-form, .family-block')].flatMap((root) => [...root.querySelectorAll('a, button, select, input:not([type=hidden]), textarea')])
        .filter((e) => e.checkVisibility() && !e.closest('.hp'))
        .map((e) => { const t = e.matches('[type=checkbox]') ? e.closest('label') ?? e : e; const r = t.getBoundingClientRect(); return { what: `${e.tagName} ${e.name || e.textContent.trim().slice(0, 30)}`, h: r.height }; })
        .filter((x) => x.h < 43.5).map((x) => `${x.what}:${Math.round(x.h)}`));
      check(`${width} ${name}: 44px targets`, small.length === 0, small.join(' | '));
      if (AXE && (width === 360 || width === 1280) && name !== 'layout') {
        await page.addScriptTag({ path: AXE });
        const bad = await page.evaluate(async () => (await window.axe.run({ include: [document.querySelector('main') ?? document.body], exclude: [['.featured-link']] }, { resultTypes: ['violations'] })).violations.map((v) => `${v.id} ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`));
        check(`${width} ${name}: axe`, bad.length === 0, bad.join(' | '));
      }
      if (SHOTS && name !== 'layout') await page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), fullPage: true });
      check(`${width} ${name}: no script errors`, errors.length === 0, errors.join());
      await ctx.close();
    }
  }
  // Without JavaScript and by keyboard: send one, then approve it.
  let ctx = await context(360, false, false), page = await ctx.newPage();
  await page.goto(`${BASE}/family-notices/send/`);
  await page.getByRole('link', { name: 'New member' }).press('Enter');
  await page.fill('#names', 'Synthetic Keyboard Person');
  await page.fill('#text', 'Joined by profession of faith.');
  await page.fill('#date', day(-3));
  await page.fill('#senderName', 'Synthetic Sender');
  await page.fill('#senderEmail', 'keyboard@e2e-mail.com');
  await page.locator('input[name="permission"]').press('Space');
  await page.getByRole('button', { name: 'Send the notice' }).press('Enter');
  await page.waitForURL(/sent=1/);
  const id = one("SELECT id FROM family_notices WHERE names = 'Synthetic Keyboard Person'")?.id;
  check('without JavaScript and by keyboard: sent', !!id);
  await ctx.close();
  ctx = await context(1280, false, true); page = await ctx.newPage();
  await page.goto(`${BASE}/admin/family-notices/${id}`);
  await page.getByRole('button', { name: 'Approve and put on the website' }).press('Enter');
  await page.waitForURL(/n=approve/);
  check('without JavaScript and by keyboard: approved', status(id).s === 'approved' && status(waiting).s === 'new');
  await ctx.close();
}

try {
  mail = http.createServer((q2, res) => { let body = ''; q2.on('data', (d) => (body += d)); q2.on('end', () => { try { emails.push(JSON.parse(body)); } catch { /* not ours */ } res.setHeader('Content-Type', 'application/json'); res.end('{"id":"synthetic"}'); }); });
  await new Promise((r) => mail.listen(MAIL_PORT, '127.0.0.1', r));
  section('upgrade'); upgrade();
  await load();
  setFeature(true); F.forgetFeatures();
  section('rules'); rules();
  section('permissions'); permissions();
  section('writer'); writer();
  section('retention'); await retention();
  section('public form');
  await start();
  const sent = await publicForm();
  section('dashboard'); await dashboard(sent);
  section('off, and the release before'); await offAndOld();
  section('5,000'); await many();
  section('browser'); await browse();
  check('no server errors', !/\bError\b.*\n\s+at /.test(logs.join('')), logs.join('').slice(-1500));
} catch (err) {
  check('script error', false, err.stack);
} finally {
  await browser?.close();
  await stop();
  await vite?.close();
  mail?.close();
  db?.close();
  if (!fails) fs.rmSync(scratch, { recursive: true, force: true });
  else console.log(`data kept in ${scratch}`);
}
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
