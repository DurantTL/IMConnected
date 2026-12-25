#!/usr/bin/env node
// Issue #219: "My profile". Starts the BUILT server against a throwaway DATA_DIR with invented people and stories (no real
// names, no email sent, no network). With MAIN_DIR=<a built checkout of the release before this one> it also proves that
// unchanged profiles render byte for byte as before, and rolls back to that release and forward again.
//   npm run build
//   PORT=6030 [MAIN_DIR=<folder>] [SHOTS=<folder>] [PLAYWRIGHT_ROOT=<folder>] [CHROMIUM_PATH=<browser>] [CHROMIUM_NO_SANDBOX=1] [AXE_JS=<axe.min.js>] node scripts/test-my-profile.mjs
// Without Playwright the browser checks are skipped; without MAIN_DIR the comparison and rollback are skipped (both say so).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { createMediaArchive, extractMediaArchive } from '../src/lib/db/backup-core.mjs';
import * as P from '../src/lib/permissions.ts';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 6030);
const BASE = `http://localhost:${PORT}`;
const MAIN_DIR = process.env.MAIN_DIR ? path.resolve(process.env.MAIN_DIR) : '';
const SHOTS = process.env.SHOTS ? path.resolve(process.env.SHOTS) : '';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-my-profile-'));
let fails = 0, passes = 0;
const check = (name, ok, extra = '') => { if (ok) passes++; else fails++; if (!ok || process.env.VERBOSE) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + String(extra).slice(0, 600)}`); };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => createHash('sha256').update(b).digest('hex');

// ---- synthetic images (a drawn head and shoulders) ----
const png = (w, h, rgb) => {
  const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return (~c) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.writeUInt8(8, 8); head.writeUInt8(2, 9);
  const at = (x, y) => (Math.hypot(x - w / 2, y - h * 0.34) < w * 0.22 || Math.hypot((x - w / 2) / 1.5, y - h) < h * 0.4 ? rgb : [224, 245, 247]);
  const rows = Array.from({ length: h }, (_, y) => Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, (_, x) => at(x, y)).flat())]));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
};
const PUBLISHED_PHOTO = png(240, 320, [11, 57, 84]);
const NEW_PHOTO = png(200, 260, [8, 126, 139]);
const OTHER_PHOTO = png(180, 240, [88, 44, 131]);

// ---- data, seeded before this release opens it ----
const open = () => openDatabase(scratch);
const q = (sql, ...a) => { const d = open(); try { return d.prepare(sql).all(...a); } finally { d.close(); } };
const one = (sql, ...a) => q(sql, ...a)[0];
const run = (sql, ...a) => { const d = open(); try { return d.prepare(sql).run(...a); } finally { d.close(); } };
const now = Date.now() - 100_000;
const PEOPLE = {};
const session = (d, id) => {
  const token = randomBytes(32).toString('base64url');
  d.prepare('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)').run(sha(token), id, Date.now(), Date.now(), Date.now() + 3600_000, Date.now());
  return `__Host-imc_session=${token}`;
};
{
  const d = open();
  runMigrations(d, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')).filter((m) => m.name < '055'));
  d.prepare("INSERT INTO app_state(key,value,updated_at) VALUES('git_adopted_at','synthetic',?)").run(now);
  const user = (who, name, role, access, status = 'active') => {
    const id = Number(d.prepare('INSERT INTO users (email, name, role, status, created_at, updated_at, activated_at, access) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(`${who}-login@example.test`, name, role, status, now, now, status === 'invited' ? null : now, access).lastInsertRowid);
    d.prepare('INSERT INTO password_credentials (user_id, hash, updated_at) VALUES (?, ?, ?)').run(id, 'synthetic-hash', now);
    if (access === 'section') d.prepare("INSERT INTO user_sections (user_id, section) VALUES (?, 'news')").run(id);
    PEOPLE[who] = { id, cookie: status === 'active' ? session(d, id) : '' };
  };
  user('admin', 'Synthetic Admin', 'admin', 'full');
  user('editor', 'Synthetic Editor', 'editor', 'full');
  user('section', 'Synthetic Section', 'editor', 'section');
  user('writer', 'Synthetic Writer', 'editor', 'contributor');
  user('other', 'Synthetic Other', 'editor', 'contributor');
  user('third', 'Synthetic Third', 'editor', 'contributor');
  user('invitee', 'Synthetic Invitee', 'editor', 'contributor', 'invited');
  d.close();
}
let tick = 0;
const story = (slug, author, title) => run("INSERT INTO stories (slug, title, dek, section, area, author, author_title, date, body, status, source, published_at, updated_at, draft, featured) VALUES (?, ?, 'A made-up summary.', 'news', 'churches', ?, 'Volunteer', '2026-09-01', 'A made-up paragraph.', 'live', 'editor', ?, ?, 0, 0)", slug, title, author, now + tick, now + tick++);
story('picnic', 'Jordan Avery', 'Church picnic brings three generations together');
story('bake-sale', 'Jordan Avery', 'Bake sale helps send children to camp');
story('choir', 'Morgan Vale', 'Choir sings at the harvest supper');
story('garden', 'J. Avery', 'Neighbors share a community garden');

// ---- server and requests ----
const logs = [];
let server;
async function start(dir = ROOT, extra = {}) {
  server = spawn(process.execPath, [path.join(dir, 'dist/server/entry.mjs')], { cwd: dir, env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: scratch, SITE_URL: BASE, AUTH_SECRET: 'synthetic-profile-secret-' + 'x'.repeat(40), TRUST_PROXY: 'true', RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', PROFILE_SENDS_PER_HOUR: '1000', ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => logs.push(String(d)));
  server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { if ((await fetch(BASE + '/admin/login')).status === 200) return; } catch { /* starting */ } await sleep(100); }
  throw new Error('the server did not start: ' + logs.join('').slice(-2000));
}
async function stop() { if (!server) return; const done = new Promise((r) => server.once('exit', r)); server.kill(); await done; server = undefined; }
async function req(who, method, url, body, { origin = BASE, headers = {} } = {}) {
  const h = { ...headers, ...(who ? { Cookie: PEOPLE[who].cookie } : {}), ...(method === 'GET' || method === 'HEAD' ? {} : { Origin: origin }) };
  const r = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' });
  const buf = Buffer.from(await r.arrayBuffer());
  return { status: r.status, text: buf.toString('utf8'), buf, loc: r.headers.get('location') ?? '', headers: r.headers };
}
const get = (url, who = null) => req(who, 'GET', url);
const fd = (fields) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) if (v !== undefined) f.append(k, v); return f; };
const post = (who, url, fields, o) => req(who, 'POST', url, fields instanceof FormData ? fields : fd(fields), o);
const un = (v) => v.replace(/&#34;|&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/** The fields a browser would send from the form that holds the button with this action value. */
function formFields(html, action) {
  const body = [...html.matchAll(/<form[\s\S]*?<\/form>/g)].map((m) => m[0]).find((f) => f.includes(`value="${action}"`));
  if (!body) return null;
  const out = { action };
  for (const [tag] of body.matchAll(/<input[^>]*>/g)) {
    const at = (n) => new RegExp(` ${n}="([^"]*)"`).exec(tag)?.[1];
    if (!at('name') || at('type') === 'file' || (at('type') === 'checkbox' && !/ checked(?=[ />=])/.test(tag))) continue;
    out[at('name')] = un(at('value') ?? '');
  }
  for (const [, name, value] of body.matchAll(/<textarea name="([^"]+)"[^>]*>([\s\S]*?)<\/textarea>/g)) out[name] = un(value);
  return out;
}
const photoBlob = (bytes) => new Blob([bytes], { type: 'image/png' });
/** Open My profile and press its main button with these changes. */
async function save(who, over = {}, file) {
  const page = await get('/admin/profile', who);
  const f = fd({ ...formFields(page.text, 'save'), ...over });
  if (file) f.set('photo', photoBlob(file), 'face.png');
  return post(who, '/admin/profile', f);
}
const review = async (person, who = 'editor') => get(`/admin/authors/changes/${PEOPLE[person].id}`, who);
/** Open the review page and press Approve or Send back. */
async function answer(person, action, over = {}, who = 'editor') {
  const page = await review(person, who);
  return post(who, `/admin/authors/changes/${PEOPLE[person].id}`, { ...formFields(page.text, action), ...over });
}
const author = (id) => one('SELECT * FROM authors WHERE id = ?', id);
const profileOf = (who) => one('SELECT * FROM authors WHERE user_id = ?', PEOPLE[who].id);
const change = (who) => one('SELECT * FROM profile_changes WHERE user_id = ?', PEOPLE[who].id);
const files = (folder) => { const dir = path.join(scratch, 'uploads', folder); return fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name).sort() : []; };
const age = (folder) => { for (const f of files(folder)) { const t = new Date(Date.now() - 2 * 3600_000); fs.utimesSync(path.join(scratch, 'uploads', folder, f), t, t); } };
const main = (html) => html.match(/<main[\s\S]*<\/main>/)?.[0] ?? '';
const feed = (text) => text.replace(/"generated": "[^"]*"/, '').replace(/<lastBuildDate>[^<]*<\/lastBuildDate>/, '');
const state = () => JSON.stringify([q('SELECT * FROM authors ORDER BY id'), q('SELECT * FROM profile_changes ORDER BY user_id'), files('authors'), files('authors/waiting')]);

const PUBLIC = ['/authors/jordan-avery/', '/stories/picnic/', '/stories/choir/', '/', '/news/', '/issues/'];
const publicSnapshot = async () => {
  const out = {};
  for (const u of PUBLIC) out[u] = main((await get(u)).text);
  out.json = feed((await get('/stories.json')).text);
  out.rss = feed((await get('/rss.xml')).text);
  // A new process answers "not ready" until its index is checked (issue #38).
  for (let i = 0; i < 100; i++) { out.search = (await get('/api/search?q=picnic')).text; if (out.search.includes('"ok":true')) break; await sleep(100); }
  out.api = (await get('/api/churches')).text;
  return out;
};
const sameAs = (a, b) => Object.keys(a).filter((k) => a[k] !== b[k]);

let browser;
try {
  // ================= pure rules =================
  {
    const admin = { id: 1, role: 'admin' }, editor = { id: 2, role: 'editor', access: 'full' }, sec = { id: 3, role: 'editor', access: 'section', sections: ['news'] }, writer = { id: 4, role: 'editor', access: 'contributor' };
    check('who: every role has profile.edit; a disabled or unknown person has nothing', [admin, editor, sec, writer].every((a) => P.can(a, 'profile.edit')) && !P.can({ ...writer, status: 'disabled' }, 'profile.edit') && !P.can(null, 'profile.edit'));
    check('who: approving and connecting need author.manage', P.can(admin, 'author.manage') && P.can(editor, 'author.manage') && !P.can(sec, 'author.manage') && !P.can(writer, 'author.manage'));
    check('who: writers reach their own profile pages and no review address', [writer, sec].every((a) => P.mayReachPath(a, '/admin/profile') && P.mayReachPath(a, '/admin/profile/photo') && !P.mayReachPath(a, '/admin/authors/changes/4') && !P.mayReachPath(a, '/admin/authors/changes/4/photo') && !P.mayReachPath(a, '/admin/authors/1')));
  }

  // ================= the release before: two published profiles =================
  const seedProfile = () => {
    fs.mkdirSync(path.join(scratch, 'uploads', 'authors'), { recursive: true });
    fs.writeFileSync(path.join(scratch, 'uploads', 'authors', `${sha(PUBLISHED_PHOTO)}.png`), PUBLISHED_PHOTO);
    run("INSERT INTO authors (id, slug, name, other_names, title, bio, photo_file, photo_alt, visible, created_at, updated_at) VALUES (1, 'jordan-avery', 'Jordan Avery', '[]', 'Volunteer writer', 'A made-up biography.', ?, 'A drawing of a person', 1, ?, ?)", `${sha(PUBLISHED_PHOTO)}.png`, now, now);
    run("INSERT INTO authors (id, slug, name, visible, created_at, updated_at) VALUES (2, 'riley-hidden', 'Riley Hidden', 0, ?, ?)", now, now);
    run("INSERT INTO profile_slugs (kind, slug, profile_id) VALUES ('author', 'jordan-avery', 1), ('author', 'riley-hidden', 2)");
    run("UPDATE stories SET author_id = 1, rev = rev + 1 WHERE slug IN ('picnic', 'bake-sale', 'garden')");
  };
  seedProfile();
  let before = null;
  if (MAIN_DIR) {
    await start(MAIN_DIR);
    before = await publicSnapshot();
    await stop();
    check('main build: the pages to compare with were read', PUBLIC.every((u) => before[u].length > 100) && before['/stories/picnic/'].includes('/authors/jordan-avery/'));
  } else console.log('SKIP  comparison with and rollback to the release before (set MAIN_DIR to its built checkout)');

  await start();
  const authorsBefore = JSON.stringify(q('SELECT id, slug, name, other_names, title, bio, photo_file, photo_alt, visible, updated_at FROM authors ORDER BY id'));
  check('migration 056 applied to a database with profiles, and changed none', q("SELECT name FROM schema_migrations WHERE name LIKE '056%'").length === 1 && JSON.stringify(q('SELECT id, slug, name, other_names, title, bio, photo_file, photo_alt, visible, updated_at FROM authors ORDER BY id')) === authorsBefore && q('SELECT COUNT(*) n FROM authors WHERE user_id IS NOT NULL')[0].n === 0);
  const baseline = await publicSnapshot();
  if (before) { const d = sameAs(before, baseline); check('unchanged profiles: pages, bylines, feeds and search are byte for byte the release before', d.length === 0, d.map((k) => `${k}: ${before[k].slice(0, 300)} <> ${baseline[k].slice(0, 300)}`).join()); }

  // ================= access, every role and method =================
  for (const [who, expect] of [[null, 302], ['admin', 200], ['editor', 200], ['section', 200], ['writer', 200]]) {
    const before_ = state();
    const g = await get('/admin/profile', who);
    const h = await req(who, 'HEAD', '/admin/profile');
    check(`${who ?? 'signed out'}: GET and HEAD of My profile -> ${expect}, changing nothing`, g.status === expect && h.status === expect && state() === before_, `${g.status} ${h.status}`);
    if (who) check(`${who}: the page is private and not indexed`, g.headers.get('cache-control') === 'no-store' && g.headers.get('x-robots-tag') === 'noindex');
    for (const method of ['PUT', 'DELETE', 'PATCH']) {
      const r = await req(who, method, '/admin/profile', fd({ name: 'Forged', action: 'save' }));
      check(`${who ?? 'signed out'}: ${method} changes nothing`, state() === before_, `${r.status}`);
    }
  }
  {
    const before_ = state();
    check('signed out: POST goes to sign-in', (await post(null, '/admin/profile', { action: 'save', name: 'Forged' })).loc === '/admin/login' && state() === before_);
    check('a cross-origin post is refused', (await post('writer', '/admin/profile', { action: 'save', name: 'Forged', mode: 'approval' }, { origin: 'https://elsewhere.example.invalid' })).status === 403 && state() === before_);
    for (const who of ['writer', 'section']) {
      const statuses = [
        (await get(`/admin/authors/changes/${PEOPLE.writer.id}`, who)).status,
        (await post(who, `/admin/authors/changes/${PEOPLE.writer.id}`, { action: 'approve', token: 'x', version: '1' })).status,
        (await get(`/admin/authors/changes/${PEOPLE.writer.id}/photo`, who)).status,
        (await post(who, '/admin/authors/1', { action: 'connect', login: String(PEOPLE[who].id) })).status,
        (await post(who, '/admin/authors/1', { action: 'disconnect', login: String(PEOPLE[who].id) })).status,
        (await get('/admin/authors/1/photo', who)).status,
      ];
      check(`${who}: cannot review, approve, connect (not even their own login) or fetch another profile's photo`, statuses.every((s) => s === 403) && state() === before_, statuses.join());
      check(`${who}: the menu has My profile and no Authors`, (await get('/admin/profile', who)).text.includes('href="/admin/profile"') && !(await get('/admin/profile', who)).text.includes('href="/admin/authors"'));
    }
    check('My account links to My profile', (await get('/admin/account', 'writer')).text.match(/href="\/admin\/profile"/g).length >= 2);
  }
  section('access');

  // ================= a new profile by a Contributor =================
  const badge = async (who) => /href="\/admin\/authors"[\s\S]{0,700}?<\/a>/.exec((await get('/admin', who)).text)?.[0].match(/nav-count"><span aria-hidden="true">(\d+)/)?.[1] ?? '';
  {
    const r = await save('writer', { name: 'Casey Fern', title: 'Youth volunteer', bio: 'A made-up bio.\nSecond line.', photoAlt: 'A drawing of Casey' }, NEW_PHOTO);
    check('new profile: sent for approval', r.status === 303 && r.loc.includes('profile_sent'), `${r.status} ${r.loc}`);
    const a = profileOf('writer'), c = change('writer');
    check('...a hidden profile holding only the name, connected to the login, and one waiting change', a?.visible === 0 && a.name === 'Casey Fern' && a.bio === '' && a.photo_file === '' && c?.state === 'waiting' && c.author_id === a.id && c.new_profile === 1, JSON.stringify([a, c]));
    check('...the photo waits in the private folder, not among published photos', files('authors/waiting').includes(c.photo_file) && !files('authors').includes(c.photo_file) && !fs.existsSync(path.join(scratch, 'media', c.photo_file)));
    check('...readers get the same 404 for it and for its photo', (await get('/authors/casey-fern/')).status === 404 && (await get('/authors/casey-fern/photo')).status === 404);
    for (const u of [`/media/authors/waiting/${c.photo_file}`, `/media/uploads/authors/waiting/${c.photo_file}`, `/media/..%2Fuploads%2Fauthors%2Fwaiting%2F${c.photo_file}`]) check(`...not served under /media (${u.slice(0, 30)})`, (await get(u)).status !== 200);
    const own = await get('/admin/profile', 'writer');
    check('...the person sees the state and a preview', own.text.includes('Not public yet. Waiting') && own.text.includes('How it will look once approved') && own.text.includes('Youth volunteer') && own.text.includes('<p>Second line.</p>'));
    const mine = await get('/admin/profile/photo?which=waiting', 'writer');
    check('...the person is served their waiting photo, uncached', mine.status === 200 && mine.buf.length > 0 && mine.headers.get('cache-control') === 'no-store');
    check('...so are those who manage profiles', (await get(`/admin/authors/changes/${PEOPLE.writer.id}/photo`, 'editor')).status === 200);
    check('...nobody else: signed out, another writer (own address has nothing, review address refused)', (await get('/admin/profile/photo?which=waiting')).status === 302 && (await get('/admin/profile/photo?which=waiting', 'other')).status === 404 && (await get(`/admin/authors/changes/${PEOPLE.writer.id}/photo`, 'other')).status === 403 && (await get(`/admin/profile/photo?which=waiting&user=${PEOPLE.writer.id}&id=${a.id}`, 'other')).status === 404);
    check('the waiting count is on the Authors menu item for those who manage, not others', await badge('editor') === '1' && await badge('admin') === '1' && !(await get('/admin', 'writer')).text.includes('profile change waiting') && !(await get('/admin', 'section')).text.includes('profile change waiting'));
    const list = await get('/admin/authors', 'editor');
    check('the Authors list shows it, by name only for an editor', list.text.includes('Waiting for approval (1)') && list.text.includes('New profile from Synthetic Writer') && !list.text.includes('writer-login@'));
    check('nothing public changed', sameAs(baseline, await publicSnapshot()).length === 0);
  }

  // ---- a name that is already a (hidden) profile ----
  {
    const n = q('SELECT COUNT(*) n FROM authors')[0].n;
    const r = await save('other', { name: 'riley hidden', bio: 'I am someone else, or not.' });
    check('a name already in use: no second profile is made', r.status === 303 && r.loc.includes('profile_sent') && q('SELECT COUNT(*) n FROM authors')[0].n === n && change('other').author_id === null && author(2).user_id === null && author(2).bio === '', r.loc);
    const match = await get('/admin/profile', 'other');
    const stubPage = await get('/admin/profile', 'writer');
    const shape = (html) => main(html).replace(/<div class="pf-previews">[\s\S]*?<\/figure>\s*<\/div>/, '').replace(/<(input|textarea)[^>]*>(?:[^<]*<\/textarea>)?/g, '').replace(/<img[^>]*>/g, '').replace(/Sent [^.]*Central Time\./, '');
    const hidden = /riley-hidden|\/authors\/2\b|already (a|exists|in use)/i;
    check('...and nothing on the page tells that the hidden profile exists', !hidden.test(main(match.text)) && match.text.includes('Not public yet. Waiting') && shape(match.text).includes('An editor will connect it to your login') && shape(stubPage.text).includes('An editor will connect it to your login'));
    const seen = (html) => formFields(html, 'save').seen;
    check('...the form holds no profile id in either case', /^[0-9a-f]{32}$/.test(seen(match.text)) && /^[0-9a-f]{32}$/.test(seen(stubPage.text)) && !/name="(profile|author)/.test(match.text));
    const rv = await review('other');
    check('the editor sees the request and which profile has the name', rv.status === 200 && rv.text.includes('data-same') && rv.text.includes('Riley Hidden (hidden)') && rv.text.includes('This is someone who already has a profile'));
  }

  // ---- a request that matched a name, approved as its own person; and one moved to an existing profile ----
  {
    run("INSERT INTO authors (id, slug, name, other_names, visible, created_at, updated_at) VALUES (30, 'sam-lane', 'Sam Lane', '[\"S. Lane\"]', 0, ?, ?)", now, now);
    await save('section', { name: 's. lane', title: 'Another Sam' });
    check('a match on another name also makes no profile', change('section').author_id === null && !profileOf('section'));
    const stale = formFields((await review('section')).text, 'approve');
    const staleConnect = formFields((await review('section')).text, 'connect');
    await save('section', { title: 'Another Sam, truly' });
    check('a stale approval of a request is refused', (await post('editor', `/admin/authors/changes/${PEOPLE.section.id}`, stale)).status === 409 && !profileOf('section'));
    check('a stale "connect to this profile" is refused', (await post('editor', `/admin/authors/changes/${PEOPLE.section.id}`, { ...staleConnect, target: '30' })).status === 409 && author(30).user_id === null);
    const r = await answer('section', 'approve', { show: undefined });
    const made = profileOf('section');
    check('approved as a separate profile: its own address, hidden because the box was unticked', r.status === 303 && made?.name === 's. lane' && made.id !== 30 && made.slug === 's-lane' && made.visible === 0 && author(30).user_id === null && !change('section'), `${r.status} ${JSON.stringify(made)}`);
    run('UPDATE authors SET user_id = NULL WHERE id = ?', made.id);
    await save('section', { name: 'Sammy New', title: 'Moved' });
    const stub = profileOf('section');
    const c = formFields((await review('section')).text, 'connect');
    const moved = await post('editor', `/admin/authors/changes/${PEOPLE.section.id}`, { ...c, target: '30' });
    check('a new request moved to an existing profile drops the unused hidden one', moved.status === 303 && author(30).user_id === PEOPLE.section.id && !author(stub.id) && change('section').author_id === 30, `${moved.status}`);
    await answer('section', 'approve');
    check('...what they filled in applies; what they left empty stays; it stays hidden', author(30).name === 'Sammy New' && author(30).title === 'Moved' && JSON.parse(author(30).other_names).join() === 'S. Lane' && author(30).visible === 0, JSON.stringify(author(30)));
  }

  // ---- what the reviewer and the person are told ----
  {
    let rv = await review('writer');
    check('nothing edited since it was sent: the reviewer is not told the profile was edited', rv.status === 200 && !rv.text.includes('data-moved') && change('writer').base_version === profileOf('writer').updated_at, `${change('writer').base_version} ${profileOf('writer').updated_at}`);
    check('the heading follows the state: waiting', /admin-eyebrow[^>]*>Waiting for approval</.test(rv.text));
    check('someone without a profile is told an editor will connect it', main((await get('/admin/profile?n=profile_sent', 'writer')).text).includes('connect it to your login') && main((await get('/admin/profile?n=profile_sent', 'other')).text).includes('connect it to your login'));
    rv = await review('admin');
    check('the heading follows the state: nothing to review', !/admin-eyebrow[^>]*>Waiting for approval</.test(rv.text));
  }

  // ================= approval =================
  {
    const stale = await review('writer');
    const staleFields = formFields(stale.text, 'approve');
    check('the reviewer compares: the new name, photo and the hidden note', stale.text.includes('After approval') && stale.text.includes('Stored now (readers see nothing)') && stale.text.includes('Changes:'));
    // The person sends something newer while the reviewer's page is open.
    await save('writer', { bio: 'A newer made-up bio.' });
    const s = state();
    const r = await post('editor', `/admin/authors/changes/${PEOPLE.writer.id}`, staleFields);
    check('a newer change refuses the older approval (409) and changes nothing', r.status === 409 && state() === s, `${r.status}`);
    // The profile is edited while the reviewer's page is open.
    const stale2 = formFields((await review('writer')).text, 'approve');
    run('UPDATE authors SET updated_at = updated_at + 1 WHERE id = ?', profileOf('writer').id);
    const s2 = state();
    const r2 = await post('editor', `/admin/authors/changes/${PEOPLE.writer.id}`, stale2);
    check('a profile edited meanwhile refuses the approval too', r2.status === 409 && state() === s2, `${r2.status}`);
    // Two reviewers at once: one of them wins.
    const f = formFields((await review('writer')).text, 'approve');
    const both = await Promise.all([post('editor', `/admin/authors/changes/${PEOPLE.writer.id}`, f), post('admin', `/admin/authors/changes/${PEOPLE.writer.id}`, f)]);
    check('two approvals at once: exactly one is applied', both.map((x) => x.status).sort().join() === '303,409', both.map((x) => x.status).join());
    const a = profileOf('writer');
    check('approval writes the reviewed version, shows it, clears the change and moves the photo', a.visible === 1 && a.bio === 'A newer made-up bio.' && a.title === 'Youth volunteer' && a.photo_alt === 'A drawing of Casey' && !change('writer') && files('authors').includes(a.photo_file), JSON.stringify(a));
    age('authors/waiting'); age('authors');
    await save('third', { name: 'Third Person' });
    check('the cleanup removes the waiting copy and no photo in use', !files('authors/waiting').includes(a.photo_file) && files('authors').includes(a.photo_file) && files('authors').includes(`${sha(PUBLISHED_PHOTO)}.png`), JSON.stringify([files('authors'), files('authors/waiting')]));
    story('casey-story', 'Casey Fern', 'A made-up story by Casey');
    run('UPDATE stories SET author_id = ?, rev = rev + 1 WHERE slug = ?', a.id, 'casey-story');
    // An approval (of something else) refreshes the public caches, so the new story shows.
    await save('writer', { title: 'Youth correspondent' });
    await answer('writer', 'approve');
    const page = await get('/authors/casey-fern/');
    check('the public page is kept in the cache', (await get('/authors/casey-fern/')).headers.get('x-page-cache') === 'hit');
    check('someone with a profile is not told about connecting one', !main((await get('/admin/profile?n=profile_sent', 'writer')).text).includes('connect it to your login') && main((await get('/admin/profile?n=profile_sent', 'writer')).text).includes('Sent for approval'));
    await save('writer', { bio: 'Fresh from the latest approval.' });
    await answer('writer', 'approve');
    const after = await get('/authors/casey-fern/');
    check('approving clears the public cache at once', after.text.includes('Fresh from the latest approval.') && after.headers.get('x-page-cache') === 'miss', after.headers.get('x-page-cache'));
    await save('writer', { bio: 'A newer made-up bio.' });
    await answer('writer', 'approve');
    check('readers now see the approved profile, and no login, email or role', page.status === 200 && page.text.includes('Youth correspondent') && !/writer-login|Synthetic Writer|Contributor/.test(page.text), `${page.status}`);
  }
  section('approval');

  // ================= send back =================
  {
    const published = JSON.stringify(profileOf('writer'));
    await save('writer', { bio: 'Please do not publish this yet.', photoAlt: 'A second drawing' }, OTHER_PHOTO);
    const waitingFile = change('writer').photo_file;
    check('a change to a public profile waits; readers keep the approved version', JSON.stringify(profileOf('writer')) === published && (await get('/authors/casey-fern/')).text.includes('A newer made-up bio') && !(await get('/authors/casey-fern/photo')).buf.equals(OTHER_PHOTO));
    age('authors/waiting'); age('authors');
    await save('third', { title: 'sweep' });
    check('the cleanup leaves a photo that is still waiting', files('authors/waiting').includes(waitingFile), files('authors/waiting').join());
    const served = await get('/authors/casey-fern/photo');
    check('...the public photo address serves the published photo, not the waiting one', served.status === 200 && served.buf.length > 0 && sha(served.buf) === profileOf('writer').photo_file.split('.')[0]);
    const NOTE = 'Please shorten <script>alert(1)</script> & "quote" this.';
    let s = state();
    let r = await answer('writer', 'send_back', { note: 'n'.repeat(501) });
    check('a note over 500 characters is refused, not cut, and stays in the box', r.status === 400 && state() === s && r.text.includes('n'.repeat(501)), `${r.status}`);
    r = await answer('writer', 'send_back', { note: '   ' });
    check('an empty note is refused', r.status === 400 && state() === s);
    const stale = formFields((await review('writer')).text, 'send_back');
    await save('writer', { bio: 'Edited once more.' });
    s = state();
    r = await post('editor', `/admin/authors/changes/${PEOPLE.writer.id}`, { ...stale, note: NOTE });
    check('a stale tab cannot send back; the typed note is kept', r.status === 409 && state() === s && r.text.includes('&lt;script&gt;'), `${r.status}`);
    const form = (await review('writer')).text;
    check('the reviewer is offered to remove the photo, unticked', /name="removePhoto" value="1"(?![^>]*checked)/.test(form));
    r = await answer('writer', 'send_back', { note: NOTE });
    let c = change('writer');
    check('sent back: the note is stored, the profile is untouched', r.status === 303 && c.state === 'returned' && c.note === NOTE && JSON.stringify(profileOf('writer')) === published, `${r.status}`);
    check('...what they sent is kept: photo, description and choice', c.photo_file === waitingFile && c.photo_action === 'new' && c.photo_alt === 'A second drawing' && c.bio === 'Edited once more.' && c.photo_dropped === '', JSON.stringify(c));
    age('authors/waiting'); age('authors');
    await save('third', { title: 'x' });
    check('...and the cleanup leaves its file', files('authors/waiting').includes(waitingFile) && (await get('/admin/profile/photo?which=waiting', 'writer')).status === 200);
    const kept = (await get('/admin/profile', 'writer')).text;
    check('...the person is not told it was removed', !kept.includes('data-dropped') && kept.includes('The photo you sent is still here') && kept.includes('value="A second drawing"'));
    // Fixing only the bio and sending again still includes the photo.
    await save('writer', { bio: 'Only the bio fixed.' });
    check('sending again with only the bio fixed still includes the photo', change('writer').state === 'waiting' && change('writer').photo_file === waitingFile && change('writer').photo_action === 'new' && change('writer').photo_alt === 'A second drawing' && change('writer').note === '', JSON.stringify(change('writer')));
    r = await answer('writer', 'send_back', { note: NOTE, removePhoto: '1' });
    c = change('writer');
    check('"Also remove the photo" removes it and remembers why', r.status === 303 && c.photo_file === '' && c.photo_action === 'keep' && c.dropped_alt === 'A second drawing' && c.photo_dropped === 'editor' && (await get('/admin/profile/photo?which=waiting', 'writer')).status === 404, JSON.stringify(c));
    age('authors/waiting'); age('authors');
    await save('third', { title: 'y' });
    check('...and its file is removed; published photos stay', !files('authors/waiting').includes(waitingFile) && files('authors').includes(profileOf('writer').photo_file));
    check('...and then the person is told', /data-dropped[^>]*>The new photo you sent was removed\. Choose another/.test((await get('/admin/profile', 'writer')).text));
    const own = await get('/admin/profile', 'writer');
    check('the person sees the state and the note, escaped', own.text.includes('Sent back') && own.text.includes('Please shorten &lt;script&gt;') && !own.text.includes('<script>alert(1)') && own.text.includes('You described it as'));
    check('the heading follows the state: sent back', /admin-eyebrow[^>]*>Sent back</.test((await review('writer')).text));
    for (const who of ['other', 'section']) check(`${who} never sees that note`, !(await get('/admin/profile', who)).text.includes('Please shorten'));
    check('the note is not in the audit log, the server log or anything public', !JSON.stringify(q('SELECT * FROM audit_log')).includes('shorten') && !logs.join('').includes('shorten') && !(await get('/authors/casey-fern/')).text.includes('shorten'));
    r = await answer('writer', 'approve');
    check('a sent-back change cannot be approved', r.status === 409 || r.status === 404 || r.status === 400, `${r.status}`);
    // Resubmitting puts it back in the queue with no note.
    await save('writer', { bio: 'Shorter.' });
    check('sending again waits again, without the old note', change('writer').state === 'waiting' && change('writer').note === '');
    r = await post('writer', '/admin/profile', formFields((await get('/admin/profile', 'writer')).text, 'withdraw'));
    check('withdraw removes the change and leaves the profile', r.status === 303 && !change('writer') && JSON.stringify(profileOf('writer')) === published);
    const stubId = profileOf('third').id;
    await post('third', '/admin/profile', formFields((await get('/admin/profile', 'third')).text, 'withdraw'));
    check('withdrawing a new request removes the unused hidden profile', !author(stubId) && !change('third'));
  }
  section('send back');

  // ================= two tabs =================
  {
    const tabA = formFields((await get('/admin/profile', 'writer')).text, 'save');
    const tabB = { ...tabA };
    let r = await post('writer', '/admin/profile', { ...tabA, bio: 'From tab A.' });
    check('tab A sends', r.status === 303);
    let s = state();
    const f = fd({ ...tabB, bio: 'Typed in tab B.' });
    f.set('photo', photoBlob(OTHER_PHOTO), 'b.png');
    r = await post('writer', '/admin/profile', f);
    const kept = formFields(r.text, 'save');
    check('tab B is refused (409), keeps its text and its old version, and says to choose the photo again', r.status === 409 && kept.bio === 'Typed in tab B.' && kept.seen === tabB.seen && r.text.includes('Choose the photo again') && change('writer').bio === 'From tab A.', `${r.status}`);
    age('authors/waiting');
    await save('third', { name: 'Third Person' });
    check('...the refused upload is cleaned up', !files('authors/waiting').some((x) => x.startsWith(sha(OTHER_PHOTO))));
    r = await post('writer', '/admin/profile', kept);
    check('...and sending it again is still refused', r.status === 409 && change('writer').bio === 'From tab A.');
    const tabC = formFields((await get('/admin/profile', 'writer')).text, 'save');
    await answer('writer', 'approve');
    r = await post('writer', '/admin/profile', { ...tabC, bio: 'After approval.' });
    check('a page from before the approval cannot send', r.status === 409 && !change('writer'));
    // The same page sent twice at once: one is accepted.
    const d = formFields((await get('/admin/profile', 'writer')).text, 'save');
    const twice = await Promise.all([post('writer', '/admin/profile', { ...d, bio: 'Race one.' }), post('writer', '/admin/profile', { ...d, bio: 'Race two.' })]);
    check('two sends at once: exactly one is accepted', twice.map((x) => x.status).sort().join() === '303,409', twice.map((x) => x.status).join());
    // Send and approve at once.
    const d2 = formFields((await get('/admin/profile', 'writer')).text, 'save');
    const a2 = formFields((await review('writer')).text, 'approve');
    const mixed = await Promise.all([post('writer', '/admin/profile', { ...d2, bio: 'Newest.' }), post('editor', `/admin/authors/changes/${PEOPLE.writer.id}`, a2)]);
    check('a send and an approval at once: one wins, and nothing unreviewed is published', mixed.map((x) => x.status).sort().join() === '303,409' && profileOf('writer').bio !== 'Newest.', mixed.map((x) => x.status).join());
    if (change('writer')) await answer('writer', 'approve');
  }

  // ---- a stale tab must not withdraw a newer change ----
  {
    await save('writer', { bio: 'Older change.' });
    const stale = formFields((await get('/admin/profile', 'writer')).text, 'withdraw');
    await save('writer', { bio: 'Newer change.' });
    const r = await post('writer', '/admin/profile', stale);
    check('a stale tab cannot withdraw a newer change', r.status === 409 && change('writer')?.bio === 'Newer change.', `${r.status}`);
    await post('writer', '/admin/profile', formFields((await get('/admin/profile', 'writer')).text, 'withdraw'));
  }

  // ================= shared computer =================
  {
    const writerForm = formFields((await get('/admin/profile', 'writer')).text, 'save');
    const s = state();
    let r = await post('other', '/admin/profile', { ...writerForm, bio: 'PRIVATE-TYPED-TEXT' });
    check('another person signed in: the send is refused and their text is not shown', r.status === 409 && state() === s && !r.text.includes('PRIVATE-TYPED-TEXT') && r.text.includes('Someone else is signed in'), `${r.status}`);
    await save('writer', { bio: 'Waiting for the mix-up.' });
    const rf = formFields((await review('writer')).text, 'send_back');
    const s2 = state();
    r = await post('admin', `/admin/authors/changes/${PEOPLE.writer.id}`, { ...rf, note: 'PRIVATE-NOTE-TEXT' });
    check('the same on the review page', r.status === 409 && state() === s2 && !r.text.includes('PRIVATE-NOTE-TEXT'), `${r.status}`);
    const page = (await get('/admin/authors/1', 'editor')).text;
    const s3 = state();
    r = await post('admin', '/admin/authors/1', { ...formFields(page, 'save'), bio: 'PRIVATE-BIO' });
    check('and on the Authors page', r.status === 409 && state() === s3 && !r.text.includes('PRIVATE-BIO'), `${r.status}`);
    for (const html of [(await get('/admin/profile', 'writer')).text, (await review('writer')).text, page]) {
      const forms = [...main(html).matchAll(/<form[\s\S]*?<\/form>/g)];
      check('every form on the page posts page_user', forms.length > 0 && forms.every((m) => m[0].includes('name="page_user"')), forms.map((m) => m[0].slice(0, 80)).join());
    }
    await answer('writer', 'approve');
  }
  section('tabs');

  // ================= connect and disconnect =================
  {
    let r = await post('editor', '/admin/authors/2', { action: 'connect', login: String(PEOPLE.other.id), page_user: String(PEOPLE.editor.id) });
    check('an editor connects a waiting request to the existing profile', r.status === 303 && author(2).user_id === PEOPLE.other.id && change('other').author_id === 2 && change('other').new_profile === 0, `${r.status} ${r.loc}`);
    check('...the profile itself is unchanged until approval', author(2).name === 'Riley Hidden' && author(2).bio === '' && author(2).visible === 0);
    r = await answer('other', 'approve');
    check('...approving applies what they filled in and keeps it hidden', r.status === 303 && author(2).name === 'riley hidden' && author(2).bio === 'I am someone else, or not.' && author(2).visible === 0, JSON.stringify(author(2)));
    r = await post('editor', '/admin/authors/1', { action: 'connect', login: String(PEOPLE.other.id) });
    check('one login, one profile', r.status === 409 && author(1).user_id === null, `${r.status}`);
    r = await post('editor', '/admin/authors/2', { action: 'connect', login: String(PEOPLE.admin.id) });
    check('one profile, one login (the person asking holds no profile)', r.status === 409 && author(2).user_id === PEOPLE.other.id && !profileOf('admin'), `${r.status}`);
    r = await post('editor', '/admin/authors/2', { action: 'disconnect', login: String(PEOPLE.section.id) });
    check('a stale disconnect (another login) is refused', r.status === 409 && author(2).user_id === PEOPLE.other.id);
    await save('other', { bio: 'One more change.' });
    r = await post('editor', '/admin/authors/2', { action: 'disconnect', login: String(PEOPLE.other.id) });
    check('disconnecting waits until the change is answered', r.status === 409 && author(2).user_id === PEOPLE.other.id && !!change('other'));
    const listed = await get('/admin/authors/2', 'editor');
    check('the profile page shows the login and the waiting change', listed.text.includes('Synthetic Other') && listed.text.includes(`/admin/authors/changes/${PEOPLE.other.id}`) && !listed.text.includes('other-login@'));
    const del = await post('editor', '/admin/authors/2', { action: 'delete', version: String(author(2).updated_at) });
    check('a profile with a waiting change cannot be deleted', del.status === 409 && !!author(2) && !!change('other'), `${del.status}`);
    await answer('other', 'send_back', { note: 'Later.' });
    r = await post('editor', '/admin/authors/2', { action: 'disconnect', login: String(PEOPLE.other.id) });
    check('disconnect: the profile stays as it is; the sent-back change goes', r.status === 303 && author(2).user_id === null && author(2).bio === 'I am someone else, or not.' && !change('other'));
    check('the disconnected person cannot see the profile any more', !(await get('/admin/profile', 'other')).text.includes('I am someone else'));
  }

  // ================= names: what stops and starts linking; merging with an editor's edits =================
  {
    const unconnected = await publicSnapshot();
    await post('editor', '/admin/authors/1', { action: 'connect', login: String(PEOPLE.third.id) });
    check('setup: Jordan is connected to a login', author(1).user_id === PEOPLE.third.id);
    const d = sameAs(unconnected, await publicSnapshot());
    check('a connected profile changes nothing public', d.length === 0, d.join());
    check('the person is told that a name change affects linking', (await get('/admin/profile', 'third')).text.includes('stories signed the old way stop linking'));
    await save('third', { name: 'J. Avery' });
    let rv = await review('third');
    check('the reviewer sees how many live stories would stop and start linking', /data-impact[\s\S]*?2 live stories would stop linking to this profile and 1 would start/.test(rv.text), /data-impact[\s\S]{0,200}/.exec(rv.text)?.[0]);
    check('...and can keep the old name', rv.text.includes('name="keepOldName"'));
    let r = await answer('third', 'approve', { keepOldName: '1' });
    check('approving with the old name kept: both link', r.status === 303 && author(1).name === 'J. Avery' && JSON.parse(author(1).other_names).includes('Jordan Avery') && author(1).slug === 'jordan-avery' && (await get('/stories/picnic/')).text.includes('/authors/jordan-avery/'), JSON.stringify(author(1)));

    // The person changes the bio; meanwhile an editor removes the photo and changes the title.
    await save('third', { bio: 'A bio proposed by the person.', photoAlt: 'A new description of the old photo' });
    const saveAuthorPage = async (over) => post('editor', '/admin/authors/1', fd({ ...formFields((await get('/admin/authors/1', 'editor')).text, 'save'), ...over }));
    await saveAuthorPage({ title: 'Title set by an editor', removePhoto: '1', photoAlt: '' });
    check('setup: the editor removed the photo', author(1).photo_file === '');
    rv = await review('third');
    check('the reviewer is told the profile was edited meanwhile', rv.text.includes('data-moved'));
    r = await answer('third', 'approve');
    check('approval applies only what the person changed: the removed photo stays removed, the title stays', r.status === 303 && author(1).photo_file === '' && author(1).title === 'Title set by an editor' && author(1).bio === 'A bio proposed by the person.' && author(1).photo_alt === '', JSON.stringify(author(1)));
    // Removing and keeping.
    await save('third', { photoAlt: 'Back again' }, NEW_PHOTO);
    await answer('third', 'approve');
    await save('third', { removePhoto: '1' });
    check('removing the photo waits too', author(1).photo_file !== '' && change('third').photo_action === 'remove');
    await save('third', { keepPublished: '1', photoAlt: 'Back again' });
    check('"keep the published photo" takes the removal back, so nothing is waiting', !change('third') && author(1).photo_file !== '');
    r = await save('third', {});
    check('sending nothing new queues nothing', r.loc.includes('profile_nothing') && !change('third'), r.loc);
    r = await save('third', { name: ' ' });
    check('an empty name is refused', r.status === 400 && !change('third'), `${r.status}`);
    r = await save('third', { bio: 'b'.repeat(1001) });
    check('a long bio is refused whole and kept in the box', r.status === 400 && r.text.includes('b'.repeat(1001)) && !change('third'));
    r = await save('third', { photoAlt: '' });
    check('a photo keeps needing a description', r.status === 400 && !change('third'), `${r.status}`);
    r = await save('third', {}, Buffer.from('<svg onload=alert(1)>'));
    check('a file that is not a picture is refused', r.status === 400 && files('authors/waiting').every((f) => !f.endsWith('.svg')) && !change('third'), `${r.status}`);
  }
  section('names and merging');

  // ================= roles =================
  const setRole = (who, access) => run('UPDATE users SET access = ? WHERE id = ?', access, PEOPLE[who].id);
  {
    // A manager saves live, with today's checks.
    let r = await post('editor', '/admin/profile', { ...formFields((await get('/admin/profile', 'editor')).text, 'save'), name: 'Edith Manager' });
    check('a manager’s new profile is hidden unless ticked, and nothing waits', r.status === 303 && profileOf('editor').visible === 0 && !change('editor'), `${r.status}`);
    r = await save('editor', { bio: 'Saved at once.' });
    check('a manager’s save is live', r.loc.includes('profile_saved') && profileOf('editor').bio === 'Saved at once.' && !change('editor'));
    r = await save('admin', { name: 'Ada Admin', visible: '1' });
    check('...and visible when ticked', profileOf('admin').visible === 1);
    // Promoted while a change waits: saving publishes it, and the old page says the role changed first.
    await save('writer', { bio: 'Waiting when promoted.', photoAlt: 'Waiting photo' }, OTHER_PHOTO);
    const oldPage = formFields((await get('/admin/profile', 'writer')).text, 'save');
    setRole('writer', 'full');
    r = await post('writer', '/admin/profile', oldPage);
    check('promoted: an older page is told saving now publishes, and nothing happens yet', r.status === 409 && r.text.includes('publishes at once') && profileOf('writer').bio !== 'Waiting when promoted.', `${r.status}`);
    r = await save('writer', {});
    check('...saving then publishes the waiting text and photo and ends the wait', r.status === 303 && profileOf('writer').bio === 'Waiting when promoted.' && profileOf('writer').photo_file.startsWith(sha(OTHER_PHOTO)) && profileOf('writer').photo_alt === 'Waiting photo' && !change('writer'), `${r.status} ${JSON.stringify(profileOf('writer'))}`);
    const managerForm = formFields((await get('/admin/profile', 'writer')).text, 'save');
    setRole('writer', 'contributor');
    r = await post('writer', '/admin/profile', { ...managerForm, bio: 'Demoted while typing.' });
    check('demoted: an older page cannot publish', r.status === 409 && r.text.includes('wait for approval') && profileOf('writer').bio === 'Waiting when promoted.' && !change('writer'), `${r.status}`);
  }
  {
    // Disabled: the profile stays public and connected; the waiting change can still be answered.
    await save('writer', { bio: 'Sent before being disabled.' });
    const id = profileOf('writer').id;
    const pub = (await get('/authors/casey-fern/')).text;
    const r = await post('admin', '/admin/editors', { action: 'disable', id: String(PEOPLE.writer.id) });
    check('setup: the account is disabled', one('SELECT status FROM users WHERE id = ?', PEOPLE.writer.id).status === 'disabled', `${r.status}`);
    check('disabled: signed out, profile still connected and public, change still waiting', (await get('/admin/profile', 'writer')).status === 302 && author(id).user_id === PEOPLE.writer.id && author(id).visible === 1 && !!change('writer') && main((await get('/authors/casey-fern/')).text) === main(pub));
    check('...listed for review and marked disabled', (await get('/admin/authors', 'editor')).text.includes('disabled)'));
    const a = await answer('writer', 'approve');
    check('...and can be approved', a.status === 303 && author(id).bio === 'Sent before being disabled.' && !change('writer'), `${a.status}`);
    // A never-activated invite removed: the profile stays, the link is cleared.
    const made = await post('editor', '/admin/authors', { name: 'Invited Person' });
    const pid = Number(/authors\/(\d+)/.exec(made.loc)?.[1]);
    await post('editor', `/admin/authors/${pid}`, { action: 'connect', login: String(PEOPLE.invitee.id) });
    check('setup: an invited account is connected', author(pid)?.user_id === PEOPLE.invitee.id);
    const profile = JSON.stringify({ ...author(pid), user_id: null });
    const rv = await post('admin', '/admin/editors', { action: 'revoke', id: String(PEOPLE.invitee.id) });
    check('invite removed: the user is gone, the profile stays unchanged and unconnected', !one('SELECT 1 x FROM users WHERE id = ?', PEOPLE.invitee.id) && JSON.stringify(author(pid)) === profile, `${rv.status}`);
  }
  {
    const actions = q("SELECT action, target, detail FROM audit_log WHERE action LIKE 'author.%'");
    const want = ['author.change_submit', 'author.change_withdraw', 'author.change_approve', 'author.change_send_back', 'author.connect', 'author.disconnect', 'author.update'];
    check('audit: every step is recorded', want.every((a) => actions.some((x) => x.action === a)), [...new Set(actions.map((x) => x.action))].join());
    const all = JSON.stringify(actions);
    check('audit: ids and field names only', !/Casey|Jordan|Avery|made-up|drawing|shorten|example\.test|Later\./.test(all), all.slice(0, 300));
    check('the server log holds no name, text or address', !/Casey|Jordan Avery|made-up|shorten|@example\.test/.test(logs.join('')));
  }
  section('roles');

  // ================= a forged "show" on a hidden profile; addresses; look-alike names =================
  {
    run("INSERT INTO authors (id, slug, name, title, visible, created_at, updated_at, user_id) VALUES (40, 'kit-hidden', 'Kit Hidden', '', 0, ?, ?, ?)", now, now + 1, PEOPLE.other.id);
    await save('other', { bio: 'Kit writes this.' });
    const r = await answer('other', 'approve', { show: '1' });
    check('a forged show=1 does not show an existing hidden profile', r.status === 303 && author(40).bio === 'Kit writes this.' && author(40).visible === 0, `${r.status} ${JSON.stringify(author(40))}`);
    run('UPDATE authors SET user_id = NULL WHERE id = 40');

    const slugs = () => q("SELECT slug FROM profile_slugs WHERE slug LIKE 'lee-meadow%' ORDER BY slug").map((x) => x.slug).join();
    const withdraw = async () => post('other', '/admin/profile', formFields((await get('/admin/profile', 'other')).text, 'withdraw'));
    for (let i = 0; i < 2; i++) { await save('other', { name: 'Lee Meadow' }); await withdraw(); }
    await save('other', { name: 'Lee Meadow' });
    check('a withdrawn request that was never visible does not use up its address', profileOf('other').slug === 'lee-meadow' && slugs() === 'lee-meadow', slugs());
    let id = profileOf('other').id;
    await answer('other', 'send_back', { note: 'n' });
    await post('editor', `/admin/authors/${id}`, { action: 'disconnect', login: String(PEOPLE.other.id) });
    await post('editor', `/admin/authors/${id}`, { action: 'delete', version: String(author(id).updated_at) });
    check('...nor does a removed one', !author(id) && slugs() === '', slugs());
    await save('other', { name: 'Lee Meadow' });
    await save('other', { name: 'Lee Meadows' });
    await answer('other', 'approve', { show: undefined });
    check('...nor the first spelling of one approved under another name', profileOf('other').slug === 'lee-meadows' && slugs() === 'lee-meadows', slugs());
    // A profile that was shown once keeps its address for good.
    id = profileOf('other').id;
    run('UPDATE authors SET user_id = NULL WHERE id = ?', id);
    run("INSERT INTO authors (id, slug, name, visible, created_at, updated_at) VALUES (41, 'was-shown', 'Was Shown', 0, ?, ?)", now, now + 5);
    run("INSERT INTO profile_slugs (kind, slug, profile_id) VALUES ('author', 'was-shown', 41)");
    await post('editor', '/admin/authors/41', { action: 'delete', version: String(now + 5) });
    check('...a profile that had been saved keeps its address taken', !author(41) && !!one("SELECT 1 x FROM profile_slugs WHERE slug = 'was-shown'"));

    // Look-alikes: a Cyrillic "o", an accent, and a joiner nobody sees.
    for (const [typedName, want] of [['M\u043ergan Vale', 'different alphabets'], ['Mórgan Vale', 'It looks like'], ['Morgan\u200d Vale', 'can’t be seen']]) {
      run("INSERT OR IGNORE INTO authors (id, slug, name, visible, created_at, updated_at) VALUES (42, 'morgan-vale', 'Morgan Vale', 0, ?, ?)", now, now);
      run("INSERT OR IGNORE INTO profile_slugs (kind, slug, profile_id) VALUES ('author', 'morgan-vale', 42)");
      await save('other', { name: typedName });
      const mine = (await get('/admin/profile', 'other')).text;
      const rv = (await review('other')).text;
      const note = /data-lookalike[\s\S]*?<\/p>/.exec(rv)?.[0] ?? '';
      check(`look-alike name (${want}): the reviewer is warned`, note.includes(want) && note.includes('Morgan Vale'), note || change('other')?.name);
      const told = /data-lookalike|looks like|different alphabets|seen by|data-same|morgan-vale|\/authors\/42\b/i.exec(main(mine));
      check(`look-alike name (${want}): the person is told nothing`, !told && !!change('other'), told ? main(mine).slice(told.index - 100, told.index + 100) : 'nothing was sent');
      await withdraw();
    }
    await save('other', { name: 'Perfectly Ordinary' });
    check('an ordinary name brings no warning', !(await review('other')).text.includes('data-lookalike'));
    await withdraw();
  }

  // ================= refused sends store nothing; the hourly limit =================
  {
    await stop();
    await start(ROOT, { PROFILE_SENDS_PER_HOUR: '2' });
    const before_ = () => [files('authors/waiting').join(), files('authors').join()].join('|');
    const page = formFields((await get('/admin/profile', 'other')).text, 'save');
    const attempt = (over, bytes) => { const f = fd({ ...page, name: 'Perfectly Ordinary', ...over }); f.set('photo', photoBlob(bytes), 'x.png'); return post('other', '/admin/profile', f); };
    const s0 = before_();
    let r = await attempt({ seen: '0'.repeat(32), photoAlt: 'x' }, png(120, 160, [1, 2, 3]));
    check('a stale send with a photo stores nothing', r.status === 409 && before_() === s0, `${r.status}`);
    r = await attempt({ photoAlt: '' }, png(120, 160, [4, 5, 6]));
    check('a send refused for its text stores nothing', r.status === 400 && before_() === s0, `${r.status}`);
    r = await attempt({ photoAlt: 'x', mode: 'live' }, png(120, 160, [7, 8, 9]));
    check('a send refused for the role stores nothing', r.status === 409 && before_() === s0, `${r.status}`);
    const m = formFields((await get('/admin/profile', 'editor')).text, 'save');
    const f = fd({ ...m, photoAlt: 'x', seen: '0'.repeat(32) }); f.set('photo', photoBlob(png(120, 160, [9, 9, 9])), 'x.png');
    r = await post('editor', '/admin/profile', f);
    check('a manager’s refused save stores nothing either', r.status === 409 && before_() === s0, `${r.status}`);
    for (let i = 0; i < 2; i++) r = await save('other', { name: 'Perfectly Ordinary', bio: `Send ${i}` });
    check('two sends are within the limit of two', r.status === 303 && change('other').bio === 'Send 1', `${r.status}`);
    const s1 = before_();
    r = await save('other', { bio: 'One too many', photoAlt: 'x' }, png(120, 160, [3, 3, 3]));
    check('the next is refused (429), keeps the text and stores nothing', r.status === 429 && r.text.includes('One too many') && change('other').bio === 'Send 1' && before_() === s1, `${r.status}`);
    check('another person is not limited by it', (await save('third', { bio: 'Someone else sends.' })).status === 303);
    await post('third', '/admin/profile', formFields((await get('/admin/profile', 'third')).text, 'withdraw'));
    await post('other', '/admin/profile', formFields((await get('/admin/profile', 'other')).text, 'withdraw'));
    await stop();
    await start();
  }

  // ================= a sent-back photo is kept 30 days =================
  {
    await save('third', { photoAlt: 'Old one' }, png(130, 170, [20, 90, 30]));
    await answer('third', 'send_back', { note: 'n' });
    await save('other', { name: 'Young Person', photoAlt: 'Young one' }, png(130, 170, [90, 20, 30]));
    await answer('other', 'send_back', { note: 'n' });
    const oldFile = change('third').photo_file, youngFile = change('other').photo_file;
    const day = 24 * 3600_000;
    run('UPDATE profile_changes SET updated_at = ? WHERE user_id = ?', Date.now() - 31 * day, PEOPLE.third.id);
    run('UPDATE profile_changes SET updated_at = ? WHERE user_id = ?', Date.now() - 29 * day, PEOPLE.other.id);
    age('authors/waiting');
    await stop();
    await start(); // the daily cleanup runs on the first dashboard request
    await get('/admin', 'editor');
    const c = change('third');
    check('31 days after it was sent back, the cleanup removes the photo', c.photo_file === '' && c.photo_action === 'keep' && c.photo_dropped === 'expired' && c.dropped_alt === 'Old one' && !files('authors/waiting').includes(oldFile), JSON.stringify(c));
    check('...the rest of what was sent stays', c.state === 'returned' && c.note === 'n' && c.name !== '');
    check('...and the person’s page says so', (await get('/admin/profile', 'third')).text.includes('more than 30 days ago'));
    check('29 days after, it is still there', change('other').photo_file === youngFile && files('authors/waiting').includes(youngFile));
    for (const who of ['third', 'other']) await post(who, '/admin/profile', formFields((await get('/admin/profile', who)).text, 'withdraw'));
  }

  // ================= the question asked before a send =================
  {
    const ask = (who, o = {}) => req(who, 'POST', '/api/admin/profile/check', new URLSearchParams(o.need ? { need: o.need } : {}), { headers: o.user ? { 'X-Page-User': String(o.user) } : {}, origin: o.origin ?? BASE });
    const s0 = state();
    let r = await ask(null);
    check('check: signed out is the app’s own 401', r.status === 401 && JSON.parse(r.text).ok === false);
    r = await ask('section', { user: PEOPLE.section.id });
    check('check: the same person is 204 and nothing changes', r.status === 204 && state() === s0, `${r.status}`);
    r = await ask('section', { user: PEOPLE.other.id });
    check('check: someone else signed in is 409', r.status === 409 && JSON.parse(r.text).reason === 'other_user');
    check('check: the review question is for those who manage profiles', (await ask('section', { need: 'review' })).status === 404 && (await ask('editor', { need: 'review' })).status === 204);
    check('check: a cross-origin request is refused', (await ask('section', { origin: 'https://elsewhere.example.invalid' })).status === 403);
    const token = PEOPLE.section.cookie.split('=')[1];
    const seenAt = () => one('SELECT last_seen_at t FROM sessions WHERE id = ?', sha(token)).t;
    run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', Date.now() - 20 * 60_000, sha(token));
    const old = seenAt();
    await ask('section');
    check('check: it does not extend the session', seenAt() === old);
    await get('/admin/profile', 'section');
    check('...though opening a page does', seenAt() > old);
    run('UPDATE sessions SET mfa_passed = 0 WHERE id = ?', sha(token));
    r = await ask('section');
    check('check: two-step sign-in needed is the app’s own 403', r.status === 403 && JSON.parse(r.text).reason === 'mfa', r.text);
    run('UPDATE sessions SET mfa_passed = 1 WHERE id = ?', sha(token));
  }
  section('round two');

  // ================= a photo that cannot be stored =================
  for (const [who, folder, label] of [['section', 'authors/waiting', 'a send for approval'], ['editor', 'authors', 'a manager’s save']]) {
    const dir = path.join(scratch, 'uploads', folder);
    fs.mkdirSync(dir, { recursive: true });
    fs.renameSync(dir, `${dir}.away`);
    fs.writeFileSync(dir, 'in the way'); // a folder that can't be made, as on a full or broken disk
    const s0 = JSON.stringify([q('SELECT * FROM authors ORDER BY id'), q('SELECT * FROM profile_changes ORDER BY user_id')]);
    const r = await save(who, { bio: 'Typed beside a photo that cannot be stored.', photoAlt: 'x' }, png(150, 190, [7, 70, 7]));
    check(`${label}: a photo that can’t be stored is answered in words, the text kept, nothing changed`, r.status === 500 && r.text.includes('The photo could not be stored, so nothing was sent') && r.text.includes('Typed beside a photo that cannot be stored.') && JSON.stringify([q('SELECT * FROM authors ORDER BY id'), q('SELECT * FROM profile_changes ORDER BY user_id')]) === s0, `${r.status} ${r.text.slice(0, 200)}`);
    fs.rmSync(dir);
    fs.renameSync(`${dir}.away`, dir);
  }

  // ================= backups hold waiting photos =================
  {
    await save('third', { photoAlt: 'Waiting for backup' }, OTHER_PHOTO);
    const c = change('third');
    const tar = path.join(scratch, 'media.tar.gz'), out = path.join(scratch, 'restored');
    await createMediaArchive(scratch, tar);
    await extractMediaArchive(tar, out);
    check('the nightly archive holds the waiting photo and restores it', !!c?.photo_file && fs.existsSync(path.join(out, 'uploads', 'authors', 'waiting', c.photo_file)));
    fs.rmSync(tar); fs.rmSync(out, { recursive: true, force: true });
  }

  // ================= browser =================
  let chromium;
  try {
    const rq = process.env.PLAYWRIGHT_ROOT ? createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'package.json')) : createRequire(import.meta.url);
    ({ chromium } = rq('playwright'));
  } catch { /* not installed */ }
  if (!chromium) console.log('SKIP  browser checks (Playwright not found; set PLAYWRIGHT_ROOT)');
  else {
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
    const axePath = process.env.AXE_JS && fs.existsSync(process.env.AXE_JS) ? process.env.AXE_JS : '';
    const context = async (who, opts = {}) => {
      const c = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...opts });
      await c.addCookies([{ name: '__Host-imc_session', value: PEOPLE[who].cookie.split('=')[1], domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
      await c.route((u) => !String(u).startsWith(BASE), (route) => route.abort());
      return c;
    };
    // Screenshot states, from fresh synthetic data: a public profile with a waiting change.
    await answer('third', 'approve');
    await save('third', { bio: 'A made-up writer who covers church picnics.\nAlso the choir.', title: 'Volunteer correspondent', photoAlt: 'A drawing of a person' }, OTHER_PHOTO);
    const shoot = async (who, url, name, widths = [390, 1280]) => {
      for (const width of widths) {
        const c = await context(who, { viewport: { width, height: 900 } });
        const page = await c.newPage();
        await page.goto(BASE + url);
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        check(`${name} at ${width}px: no sideways scroll`, over <= 0, String(over));
        const small = await page.evaluate(() => [...document.querySelectorAll('main a, main button, main input:not([type=hidden]), main textarea, main select, .adm-profile-link')].filter((e) => e.getClientRects().length).map((e) => { const t = e.type === 'checkbox' ? e.closest('label') : e; const r = t.getBoundingClientRect(); return r.height < 43.5 ? `${e.tagName} ${e.textContent.trim().slice(0, 30)} ${Math.round(r.height)}` : ''; }).filter(Boolean));
        check(`${name} at ${width}px: tap targets are at least 44px`, small.length === 0, small.join(' | '));
        if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), fullPage: true }); }
        if (axePath) {
          await page.addScriptTag({ path: axePath });
          const found = await page.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`));
          check(`axe on ${name} at ${width}px`, found.length === 0, found.join(' | '));
        }
        await c.close();
      }
    };
    await shoot('third', '/admin/profile', 'my-profile-waiting');
    await shoot('editor', `/admin/authors/changes/${PEOPLE.third.id}`, 'review-comparison');
    await shoot('editor', '/admin/authors', 'authors-waiting', [390, 1280]);
    await shoot('editor', '/admin/authors/1', 'author-login', [390]);
    await answer('third', 'send_back', { note: 'Please shorten the bio to one sentence, then send it again.' });
    await shoot('third', '/admin/profile', 'my-profile-sent-back');
    await post('third', '/admin/profile', formFields((await get('/admin/profile', 'third')).text, 'withdraw'));
    await shoot('third', '/admin/profile', 'my-profile');

    // Leaving with unsent text warns; sending does not.
    const c = await context('third');
    const page = await c.newPage();
    await page.goto(BASE + '/admin/profile');
    const dialogs = [];
    page.on('dialog', async (d) => { dialogs.push(d.type()); await d.dismiss(); });
    const leaves = async () => { dialogs.length = 0; await page.evaluate(() => { location.href = '/admin/account'; }); await sleep(600); return !page.url().endsWith('/admin/account'); };
    await page.locator('textarea[name="bio"]').fill('Typed in the browser and not sent.');
    check('browser: leaving with unsent text warns and stays', await leaves() && dialogs[0] === 'beforeunload', dialogs.join());
    // By keyboard: tab to the button and press it.
    await page.locator('input[name="photoAlt"]').focus();
    for (let i = 0; i < 8 && !(await page.evaluate(() => document.activeElement?.value === 'save')); i++) await page.keyboard.press('Tab');
    dialogs.length = 0;
    await Promise.all([page.waitForEvent('load'), page.keyboard.press('Enter')]);
    check('browser: sending by keyboard works without a warning', dialogs.length === 0 && change('third')?.bio === 'Typed in the browser and not sent.', dialogs.join());
    await c.close();

    // ---- typed text survives a session that ended before Send ----
    {
      const bc = await context('third');
      const pg = await bc.newPage();
      const asked = [];
      pg.on('dialog', async (d) => { asked.push(d.type()); await d.accept(); });
      const token = PEOPLE.third.cookie.split('=')[1];
      const row = () => one('SELECT * FROM sessions WHERE id = ?', sha(token));
      const mine = `imc.profile.${PEOPLE.third.id}.own`;
      const kept = () => pg.evaluate((k) => sessionStorage.getItem(k), mine);
      const bio = pg.locator('textarea[name="bio"]');
      const send = () => pg.getByRole('button', { name: 'Send for approval' }).click();
      const lost = async () => { await pg.locator('[data-send-lost]').first().waitFor({ state: 'visible', timeout: 5000 }); return pg.locator('[data-lost-text]').first().textContent(); };
      await post('third', '/admin/profile', formFields((await get('/admin/profile', 'third')).text, 'withdraw') ?? {});
      await pg.goto(BASE + '/admin/profile');
      await bio.fill('Typed before the session ended.');
      await pg.locator('input[type="file"]').setInputFiles({ name: 'n.png', mimeType: 'image/png', buffer: png(140, 180, [60, 60, 60]) });
      await pg.locator('input[name="photoAlt"]').fill('A grey drawing');
      const saved = row();
      run('DELETE FROM sessions WHERE id = ?', sha(token));
      await send();
      let why = await lost();
      const held = async () => (await bio.inputValue()) === 'Typed before the session ended.' && (await pg.locator('input[type="file"]').evaluate((el) => el.files.length)) === 1;
      check('browser: signed out at Send stays on the page with the text and the file', why.includes('signed out') && pg.url().endsWith('/admin/profile') && await held(), why);
      check('browser: ...with a sign-in link that opens a new tab', await pg.locator('[data-send-lost] a[target="_blank"]').first().isVisible());
      run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 0, ?)', saved.id, saved.user_id, saved.created_at, Date.now(), saved.expires_at, saved.fresh_at);
      await send();
      await sleep(400);
      why = await lost();
      check('browser: the same when two-step sign-in is needed', why.includes('Two-step') && await held(), why);
      run('UPDATE sessions SET mfa_passed = 1 WHERE id = ?', saved.id);
      await bc.addCookies([{ name: '__Host-imc_session', value: PEOPLE.other.cookie.split('=')[1], domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
      await send();
      await sleep(400);
      why = await lost();
      check('browser: the same when someone else is signed in', why.includes('Someone else') && await held() && !change('third') && !change('other'), why);
      await bc.addCookies([{ name: '__Host-imc_session', value: token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
      check('browser: the text is kept in this tab for this person', (await kept())?.includes('Typed before the session ended.'));
      await pg.reload();
      check('browser: after a reload the text comes back, and says so', (await bio.inputValue()) === 'Typed before the session ended.' && await pg.locator('[data-restored]').isVisible());
      await pg.locator('input[name="photoAlt"]').fill('');
      await pg.locator('input[name="photoAlt"]').fill(change('third')?.photo_alt ?? 'A drawing of a person');
      await Promise.all([pg.waitForEvent('load'), send()]);
      check('browser: sending forgets it', await kept() === null && change('third')?.bio === 'Typed before the session ended.', await kept());
      await bio.fill('Typed, then withdrawn.');
      await Promise.all([pg.waitForEvent('load'), pg.getByRole('button', { name: 'Withdraw my change' }).click()]);
      check('browser: withdrawing forgets it', await kept() === null);
      await bio.fill('Typed, then signed out.');
      check('browser: ...typed again', !!(await kept()));
      // Sign out from the menu; the kept text goes with the person.
      const session_ = row();
      await Promise.all([pg.waitForURL(/\/admin\/login/), pg.locator('form[action="/api/admin/logout"] button').click()]);
      check('browser: signing out forgets it', await kept() === null);
      run('INSERT OR IGNORE INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', session_.id, session_.user_id, session_.created_at, Date.now(), session_.expires_at, session_.fresh_at);
      await bc.close();

      // The reviewer's note, the same way.
      await save('third', { bio: 'For the reviewer.' });
      const ec = await context('editor');
      const ep = await ec.newPage();
      ep.on('dialog', async (d) => { await d.accept(); });
      const etoken = PEOPLE.editor.cookie.split('=')[1];
      const noteKey = `imc.profile.${PEOPLE.editor.id}.note.${PEOPLE.third.id}`;
      const note = ep.locator('textarea[name="note"]');
      await ep.goto(`${BASE}/admin/authors/changes/${PEOPLE.third.id}`);
      await note.fill('A note typed before the session ended.');
      const es = one('SELECT * FROM sessions WHERE id = ?', sha(etoken));
      run('DELETE FROM sessions WHERE id = ?', sha(etoken));
      await ep.getByRole('button', { name: 'Send back' }).click();
      await ep.locator('[data-send-lost]').waitFor({ state: 'visible', timeout: 5000 });
      check('browser: a signed-out reviewer keeps the note on the page', (await note.inputValue()) === 'A note typed before the session ended.' && ep.url().endsWith(`/changes/${PEOPLE.third.id}`) && change('third').state === 'waiting');
      run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', es.id, es.user_id, es.created_at, Date.now(), es.expires_at, es.fresh_at);
      await ep.reload();
      check('browser: ...and it comes back after a reload', (await note.inputValue()) === 'A note typed before the session ended.');
      await Promise.all([ep.waitForEvent('load'), ep.getByRole('button', { name: 'Send back' }).click()]);
      check('browser: ...and is forgotten once sent', await ep.evaluate((k) => sessionStorage.getItem(k), noteKey) === null && change('third').note === 'A note typed before the session ended.');
      await ec.close();
      await post('third', '/admin/profile', formFields((await get('/admin/profile', 'third')).text, 'withdraw'));
    }

    // ---- the text-keeping script itself ----
    {
      const cookie = (who) => ({ name: '__Host-imc_session', value: PEOPLE[who].cookie.split('=')[1], domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' });
      const bc = await context('third');
      const pg = await bc.newPage();
      pg.on('dialog', async (d) => { await d.accept(); });
      const boxes = () => pg.evaluate(() => [...document.querySelectorAll('main textarea, main input[type="text"]')].map((e) => e.value).join(' | '));
      const bio = pg.locator('textarea[name="bio"]');
      const mine = `imc.profile.${PEOPLE.third.id}.own`;
      const kept = () => pg.evaluate((k) => JSON.parse(sessionStorage.getItem(k) ?? 'null')?.values ?? null, mine);
      const clear = () => pg.evaluate(() => sessionStorage.clear());
      const editorSaves = async (over) => post('editor', '/admin/authors/1', fd({ ...formFields((await get('/admin/authors/1', 'editor')).text, 'save'), ...over }));

      // Shared computer: Back must not put the first person's text into the second person's form.
      await pg.goto(BASE + '/admin/profile');
      await bio.fill('PRIVATE words of the first person.');
      await pg.locator('input[name="name"]').fill('PRIVATE Name');
      await pg.goto(BASE + '/admin/account');
      await bc.addCookies([cookie('section')]);
      await pg.goBack();
      await sleep(700);
      check('browser: after another person signs in, Back shows none of the first person’s text', pg.url().endsWith('/admin/profile') && !(await boxes()).includes('PRIVATE'), await boxes());
      await bc.addCookies([cookie('third')]);
      await pg.goto(BASE + '/admin/profile');
      check('browser: ...and the first person still gets their own back', (await bio.inputValue()) === 'PRIVATE words of the first person.' && (await pg.locator('input[name="name"]').inputValue()) === 'PRIVATE Name');
      await clear();

      // Only what was typed comes back, so an editor's later edit is not undone.
      await pg.goto(BASE + '/admin/profile');
      await bio.fill('Only the bio is typed.');
      check('browser: only the field typed in is kept', Object.keys((await kept()) ?? {}).join() === 'bio', JSON.stringify(await kept()));
      await editorSaves({ title: 'Title changed by the editor meanwhile' });
      await pg.reload();
      check('browser: the typed bio comes back and the editor’s new title stays', (await bio.inputValue()) === 'Only the bio is typed.' && (await pg.locator('input[name="title"]').inputValue()) === 'Title changed by the editor meanwhile', await boxes());
      await bio.fill(await bio.evaluate((el) => el.defaultValue));
      check('browser: putting a field back as it was forgets it', (await kept()) === null, JSON.stringify(await kept()));
      await pg.reload();
      await pg.locator('input[type="file"]').setInputFiles({ name: 'n.png', mimeType: 'image/png', buffer: png(140, 180, [50, 50, 90]) });
      check('browser: only a photo chosen keeps no text', (await kept()) === null, JSON.stringify(await kept()));
      await editorSaves({ bio: 'Bio changed by the editor meanwhile.' });
      await pg.reload();
      check('browser: ...so the editor’s new bio is what comes back', (await bio.inputValue()) === 'Bio changed by the editor meanwhile.' && !(await pg.locator('[data-restored]').isVisible()), await boxes());

      // After a refusal the page shows the typed text as its own; what was kept stays kept.
      await bio.fill('Typed before a refusal.');
      await pg.locator('input[type="file"]').setInputFiles({ name: 'n.png', mimeType: 'image/png', buffer: png(140, 180, [50, 90, 50]) });
      await pg.locator('input[name="photoAlt"]').fill('');
      await Promise.all([pg.waitForEvent('load'), pg.getByRole('button', { name: 'Send for approval' }).click()]);
      await pg.locator('input[name="title"]').fill('Typed after the refusal');
      const after = (await kept()) ?? {};
      check('browser: after a refusal what was typed before stays kept, with what is typed since', after.bio === 'Typed before a refusal.' && after.title === 'Typed after the refusal' && !('name' in after), JSON.stringify(after));
      await clear();

      // The notice leaves the address once it has done its forgetting.
      await pg.goto(BASE + '/admin/profile');
      await bio.fill('Sent from the address test.');
      await Promise.all([pg.waitForEvent('load'), pg.getByRole('button', { name: 'Send for approval' }).click()]);
      check('browser: after sending, the notice shows and leaves the address', (await pg.locator('[data-forget]').count()) === 1 && !pg.url().includes('n='), pg.url());
      await bio.fill('Typed after sending.');
      await pg.reload();
      check('browser: a reload then keeps the newer unsent text', (await bio.inputValue()) === 'Typed after sending.', await boxes());

      // While the question is out; when nothing answers; when the right is gone.
      const lost = pg.locator('[data-send-lost]').first(), link = pg.locator('[data-send-lost] a').first(), checking = pg.locator('[data-checking]').first();
      const send = () => pg.getByRole('button', { name: 'Send for approval' }).click();
      const url = '**/api/admin/profile/check';
      await pg.route(url, () => { /* never answered */ });
      const t0 = Date.now();
      await send();
      check('browser: "Checking…" shows while the question is out', (await checking.textContent()) === 'Checking…' && await checking.isVisible());
      await lost.waitFor({ state: 'visible', timeout: 14_000 }).catch(() => {});
      const waited = Date.now() - t0;
      check('browser: no answer within about ten seconds says the server could not be reached, with no sign-in link', await lost.isVisible() && waited > 8000 && waited < 13_000 && /could not be reached/.test(await lost.textContent()) && !(await link.isVisible()) && (await checking.textContent()) === '', `${waited}`);
      await pg.unroute(url);
      await pg.route(url, (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{"ok":false}' }));
      await send();
      await sleep(400);
      check('browser: when the right is gone there is no sign-in link', /can no longer/.test(await lost.textContent()) && !(await link.isVisible()));
      await pg.unroute(url);
      const token = PEOPLE.third.cookie.split('=')[1];
      const saved = one('SELECT * FROM sessions WHERE id = ?', sha(token));
      run('DELETE FROM sessions WHERE id = ?', sha(token));
      await send();
      await sleep(600);
      check('browser: signed out, the link is back', /signed out/.test(await lost.textContent()) && await link.isVisible());
      run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', saved.id, saved.user_id, saved.created_at, Date.now(), saved.expires_at, saved.fresh_at);
      await clear();
      await bc.close();

      // The reviewer: Back after another reviewer signs in, and the address after answering.
      const ec = await context('editor');
      const ep = await ec.newPage();
      ep.on('dialog', async (d) => { await d.accept(); });
      const at = `${BASE}/admin/authors/changes/${PEOPLE.third.id}`;
      const note = ep.locator('textarea[name="note"]');
      await ep.goto(at);
      await note.fill('PRIVATE note of the first reviewer.');
      await ep.goto(BASE + '/admin/account');
      await ec.addCookies([cookie('admin')]);
      await ep.goBack();
      await sleep(700);
      check('browser: the second reviewer’s note box is empty after Back', (await note.inputValue()) === '', await note.inputValue());
      await ec.addCookies([cookie('editor')]);
      await ep.goto(at);
      check('browser: ...and the first reviewer gets theirs back', (await note.inputValue()) === 'PRIVATE note of the first reviewer.');
      await Promise.all([ep.waitForEvent('load'), ep.getByRole('button', { name: 'Send back' }).click()]);
      check('browser: the Authors list drops the answer from the address', (await ep.locator('[data-forget]').count()) === 1 && !/answered=|n=/.test(ep.url()), ep.url());
      await ec.close();
      await post('third', '/admin/profile', formFields((await get('/admin/profile', 'third')).text, 'withdraw'));
    }

    // Without JavaScript: the whole round, with a photo.
    const off = await context('third', { javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
    const p = await off.newPage();
    await p.goto(BASE + '/admin/profile');
    await p.locator('textarea[name="bio"]').fill('Sent without JavaScript.');
    await p.locator('input[type="file"]').setInputFiles({ name: 'n.png', mimeType: 'image/png', buffer: NEW_PHOTO });
    await p.locator('input[name="photoAlt"]').fill('A drawing');
    await Promise.all([p.waitForURL(/profile_sent/), p.getByRole('button', { name: 'Send for approval' }).click()]);
    const offEd = await context('editor', { javaScriptEnabled: false });
    const e = await offEd.newPage();
    await e.goto(`${BASE}/admin/authors/changes/${PEOPLE.third.id}`);
    await Promise.all([e.waitForURL(/profile_approved/), e.getByRole('button', { name: 'Approve' }).click()]);
    check('browser without JavaScript: send and approve work', author(1).bio === 'Sent without JavaScript.' && author(1).photo_alt === 'A drawing');
    await off.close(); await offEd.close();
  }

  // ================= rollback to the release before, and forward =================
  if (MAIN_DIR) {
    await save('third', { bio: 'Waiting across a rollback.', photoAlt: 'Rollback photo' }, OTHER_PHOTO);
    const waiting = JSON.stringify(change('third'));
    const file = change('third').photo_file;
    const newPublic = await publicSnapshot();
    await stop();
    age('authors/waiting');
    await start(MAIN_DIR);
    const d = sameAs(newPublic, await publicSnapshot());
    check('rolled back: the public site is byte for byte the same', d.length === 0, d.join());
    check('rolled back: there is no My profile page', [403, 404].includes((await get('/admin/profile', 'third')).status) && (await get('/admin/profile', 'admin')).status === 404);
    // Its cleanup runs on the first dashboard request and after a save.
    const page = (await get('/admin/authors/2', 'editor')).text;
    const r = await post('editor', '/admin/authors/2', { ...formFields(page, 'save'), title: 'Edited by the older release' });
    check('rolled back: the older release still edits profiles', r.status === 200 && author(2).title === 'Edited by the older release', `${r.status}`);
    check('rolled back: its cleanup leaves the waiting photo alone', files('authors/waiting').includes(file));
    await stop();
    await start();
    check('forward again: the waiting change and the connection are intact', JSON.stringify(change('third')) === waiting && author(1).user_id === PEOPLE.third.id && (await get('/admin/profile/photo?which=waiting', 'third')).status === 200);
    const a = await answer('third', 'approve');
    check('forward again: it can be approved', a.status === 303 && author(1).bio === 'Waiting across a rollback.', `${a.status}`);
  }
} catch (err) {
  fails++;
  console.log('FAIL  the test itself stopped:', err.stack, logs.join('').slice(-1500));
} finally {
  if (browser) await browser.close();
  await stop();
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
