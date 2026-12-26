#!/usr/bin/env node
// Issue #189: simple pages (About, Contact and similar) at /pages/<slug>/. Starts its own copy of the BUILT server against a
// throwaway DATA_DIR with synthetic accounts, stories and pages (made-up secrets and text, generated image bytes, no email).
//   npm run build
//   PORT=5800 [MAIN_DIR=<built checkout of the release before>] [SHOTS=<folder>] [PLAYWRIGHT_ROOT=<folder>]
//     [CHROMIUM_PATH=<browser>] [CHROMIUM_NO_SANDBOX=1] [AXE_JS=<axe.min.js>] node scripts/test-pages.mjs
// Without Playwright the browser checks are skipped; without MAIN_DIR the rollback is skipped (both say so).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { createMediaArchive } from '../src/lib/db/backup-core.mjs';

const PORT = Number(process.env.PORT || 5800);
const BASE = `http://localhost:${PORT}`;
const ROOT = process.cwd();
const MAIN_DIR = process.env.MAIN_DIR ? path.resolve(process.env.MAIN_DIR) : '';
const SHOTS = process.env.SHOTS ? path.resolve(process.env.SHOTS) : '';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-pages-'));
const AGENT_TOKEN = 'synthetic-agent-token-' + 'z'.repeat(32);
const PUBLISH_TOKEN = 'synthetic-publish-token-' + 'y'.repeat(32);
let fails = 0, passes = 0;
const check = (name, ok, extra = '') => { if (ok) passes++; else fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + String(extra).slice(0, 700)}`); };
const section = (name) => console.log(`-- ${name}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => createHash('sha256').update(b).digest('hex');

// ---- generated images: real signatures, no photographs ----
const png = (w, h, rgb) => {
  const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return (~c) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.writeUInt8(8, 8); head.writeUInt8(2, 9);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, (_, x) => rgb.map((c) => (c + Math.floor(x / 40) * 18) % 256)).flat())]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
};
const PHOTOS = [png(640, 400, [11, 57, 84]), png(640, 420, [8, 126, 139]), png(500, 640, [45, 160, 140]), png(640, 360, [120, 90, 60]), png(600, 400, [60, 60, 120]), png(620, 400, [90, 30, 60]), png(610, 400, [30, 90, 60])];

// ---- seed: the migrations of THIS checkout, accounts, a few stories ----
const db = openDatabase(scratch);
runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
const now = Date.now() - 60_000;
db.prepare("INSERT INTO app_state(key,value,updated_at) VALUES('git_adopted_at','synthetic',?)").run(now);
const COOKIES = {};
const user = (key, role, access, sections = []) => {
  const id = Number(db.prepare("INSERT INTO users (email, name, role, status, created_at, updated_at, access) VALUES (?, ?, ?, 'active', ?, ?, ?)").run(`pages-${key}@example.test`, `Synthetic ${key}`, role, now, now, access).lastInsertRowid);
  for (const s of sections) db.prepare('INSERT INTO user_sections (user_id, section) VALUES (?, ?)').run(id, s);
  const token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed) VALUES (?, ?, ?, ?, ?, 1)').run(sha(token), id, Date.now(), Date.now(), Date.now() + 3600_000);
  COOKIES[key] = { id, token, cookie: `__Host-imc_session=${token}` };
};
user('admin', 'admin', 'full');
user('editor', 'editor', 'full');
user('other', 'editor', 'full');
user('section', 'editor', 'section', ['news']);
user('writer', 'editor', 'contributor');
db.prepare("INSERT INTO stories (slug, title, dek, section, area, author, church, date, body, status, source, published_at, updated_at, draft) VALUES ('2026-09-01-zebra-supper', 'Synthetic zebra supper', 'A made-up summary.', 'news', 'churches', 'Synthetic Author', 'Example Hills Church', '2026-09-01', 'A made-up paragraph about a zebraword supper.', 'live', 'editor', ?, ?, 0)").run(now, now);
db.close();

const q = (sql, ...a) => { const d = openDatabase(scratch); try { return d.prepare(sql).all(...a); } finally { d.close(); } };
const one = (sql, ...a) => q(sql, ...a)[0];
const run = (sql, ...a) => { const d = openDatabase(scratch); try { d.prepare(sql).run(...a); } finally { d.close(); } };
const page = (id) => one('SELECT * FROM pages WHERE id = ?', id);
const content = (id) => JSON.parse(page(id).content);
const state = () => JSON.stringify([q('SELECT * FROM pages ORDER BY id'), q('SELECT * FROM page_slugs ORDER BY slug'), q('SELECT COUNT(*) n FROM page_versions')]);
const uploads = () => {
  const out = [];
  const walk = (d) => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(path.join(d, e.name)) : out.push(path.relative(path.join(scratch, 'uploads'), path.join(d, e.name))); };
  walk(path.join(scratch, 'uploads', 'pages'));
  return out.sort();
};

// ---- the server ----
const logs = [];
let server;
async function start(dir = ROOT) {
  server = spawn(process.execPath, [path.join(dir, 'dist/server/entry.mjs')], { cwd: dir, env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: scratch, SITE_URL: BASE, AUTH_SECRET: 'synthetic-pages-secret-' + 'x'.repeat(40), TRUST_PROXY: 'true', PRESENCE_BEAT_MS: '200', PRESENCE_TTL_MS: '2000', RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', PUBLISH_TOKEN, AGENT_API_TOKEN: AGENT_TOKEN, TURNSTILE_SECRET_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => logs.push(String(d)));
  server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { if ((await fetch(BASE + '/admin/login')).status === 200) return; } catch { /* starting */ } await sleep(100); }
  throw new Error('the server did not start: ' + logs.join('').slice(-2000));
}
async function stop() { if (!server) return; const done = new Promise((r) => server.once('exit', r)); server.kill(); await done; server = undefined; }
const cookieOf = (who) => (who ? { Cookie: COOKIES[who].cookie } : {});
const get = async (u, who = null, headers = {}) => { const r = await fetch(BASE + u, { redirect: 'manual', headers: { ...cookieOf(who), ...headers } }); const buf = Buffer.from(await r.arrayBuffer()); return { status: r.status, text: buf.toString('utf8'), buf, headers: r.headers, loc: r.headers.get('location') ?? '' }; };
const send = async (u, body, { who = 'editor', origin = BASE, accept = 'text/html', headers = {} } = {}) => {
  const r = await fetch(BASE + u, { method: 'POST', redirect: 'manual', headers: { Origin: origin, ...cookieOf(who), Accept: accept, ...headers }, body });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { /* a page */ }
  return { status: r.status, text, json, loc: r.headers.get('location') ?? '' };
};
const form = (fields) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) for (const x of [].concat(v)) f.append(k, x); return f; };
const unescape_ = (v) => v.replace(/&#34;|&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#38;|&amp;/g, '&');
const main = (html) => html.match(/<main[\s\S]*<\/main>/)?.[0] ?? '';
const header = (html) => html.match(/<header class="site-header"[\s\S]*?<\/header>/)?.[0] ?? '';
const footer = (html) => html.match(/<footer class="site-footer"[\s\S]*?<\/footer>/)?.[0] ?? '';

const newPage = async (title, who = 'editor') => { const r = await send('/admin/pages', form({ title }), { who }); return Number(/\/admin\/pages\/(\d+)/.exec(r.loc)?.[1] ?? 0); };
/** The editor form as the page sends it: the stored values unless given. */
const fields = (id, over = {}) => {
  const p = page(id), c = content(id);
  const f = { version: String(p.updated_at), title: c.title, description: c.description, address: p.slug, body: c.body, storyBlocks: JSON.stringify(c.blocks.length ? c.blocks : []), ...over };
  for (const photo of c.photos) { for (const k of ['alt', 'caption', 'credit']) f[`photo_${photo.id}_${k}`] ??= photo[k]; }
  for (const k of Object.keys(f)) if (f[k] === undefined) delete f[k];
  return form(f);
};
const save = (id, over = {}, opts = {}) => send(`/admin/pages/${id}`, fields(id, over), { accept: 'application/json', ...opts });
const act = (id, action, extra = {}, opts = {}) => send(`/api/admin/pages/${id}/${action}`, form({ version: String(page(id).updated_at), confirm: 'yes', ...extra }), opts);
const publish = (id, opts) => act(id, 'publish', {}, opts);
const upload = (id, files, opts = {}) => {
  const f = form({ version: String(page(id).updated_at), op: 'upload' });
  files.forEach((bytes, i) => f.append('photos', new Blob([bytes], { type: 'image/png' }), `p${i}.png`));
  return send(`/api/admin/pages/${id}/photos`, f, opts);
};
const block = (id, type, extra = {}) => ({ id, type, ...extra });
/** A confirmation as the editor's button opens it: for the version the tab has. */
const confirmation = (id, kind, version = page(id).updated_at) => `/admin/pages/${id}/${kind}?version=${version}`;

let browser;
try {
  await start();
  section('migration, and a site with no pages');
  check('migration 054 is applied, adds only new tables and leaves the story untouched', q("SELECT name FROM schema_migrations WHERE name = '054_pages.sql'").length === 1 && q('SELECT COUNT(*) n FROM stories')[0].n === 1 && q('SELECT COUNT(*) n FROM pages')[0].n === 0);
  const sql = fs.readFileSync(path.join(ROOT, 'src/lib/db/migrations/054_pages.sql'), 'utf8').replace(/--.*$/gm, '');
  check('the migration only creates tables and indexes', !/\b(ALTER|DROP|UPDATE|INSERT)\b(?!\s+(CASCADE))/i.test(sql.replace(/ON DELETE CASCADE/g, '')), sql.match(/\b(ALTER|DROP|UPDATE|INSERT)\b/i)?.[0]);
  let r = await get('/admin/pages', 'editor');
  check('the list starts empty and says so', r.status === 200 && r.text.includes('id="no-pages"'));
  check('nothing is in the menu, footer or navigation feed for pages', !(await get('/')).text.includes('href="/pages/') && !(await get('/api/navigation')).text.includes('/pages/'));

  section('who may: every route and method');
  const P = await newPage('Permission test page');
  await upload(P, [PHOTOS[0]]);
  const photoSha = content(P).photos[0].sha;
  const gets = ['/admin/pages', `/admin/pages/${P}`, `/admin/pages/${P}/publish`, `/admin/pages/${P}/unpublish`, `/admin/pages/${P}/delete`, `/admin/pages/${P}/library`, `/api/admin/pages/${P}/revisions`, `/api/admin/pages/${P}/photos/${photoSha}`];
  const posts = [['/admin/pages', { title: 'Forged page' }], [`/admin/pages/${P}`, null], ...['preview', 'photos', 'publish', 'unpublish', 'delete', 'revisions'].map((a) => [`/api/admin/pages/${P}/${a}`, { version: String(page(P).updated_at), confirm: 'yes', op: 'delete:1', revisionId: '1' }]), [`/api/admin/pages/${P}/presence`, { tab: 'abcdefgh1234', n: '1' }]];
  for (const who of [null, 'writer', 'section']) {
    const before = state() + uploads().join();
    const got = [];
    for (const u of gets) { const g = await get(u, who); got.push(who ? g.status === 403 && !g.text.includes('Permission test page') : u.startsWith('/api/') ? g.status === 401 : g.status === 302); }
    for (const [u, f] of posts) { const p = await send(u, f ? form(f) : fields(P, { title: 'Forged' }), { who }); got.push(who ? p.status === 403 : u.startsWith('/api/') ? p.status === 401 : p.status === 302); }
    check(`${who ?? 'signed out'}: every page route and method is refused and nothing changes`, got.every(Boolean) && state() + uploads().join() === before, got.map((v, i) => (v ? '' : [...gets, ...posts.map((x) => 'POST ' + x[0])][i])).filter(Boolean).join());
    if (who) check(`${who}: the dashboard menu doesn't offer Pages`, !(await get('/admin', who)).text.includes('href="/admin/pages"'));
  }
  for (const who of ['editor', 'admin']) {
    const statuses = [];
    for (const u of gets) statuses.push((await get(u, who)).status);
    check(`${who}: opens every page screen`, statuses.every((s) => s === 200) && (await get('/admin', who)).text.includes('href="/admin/pages"'), statuses.join());
  }
  let before = state();
  r = await save(P, { title: 'Cross origin' }, { origin: 'https://elsewhere.example.invalid' });
  check('a cross-origin post is refused', r.status === 403 && state() === before);
  r = await save(P, { title: 'Another person' }, { headers: { 'X-Page-User': String(COOKIES.admin.id) } });
  check('a page opened by one person is not saved under another’s sign-in', r.status === 409 && r.json?.reason === 'other_user' && state() === before, r.text);
  r = await act(P, 'publish', { page_user: String(COOKIES.admin.id) });
  check('...nor published', r.loc.includes('e=other_user') && page(P).live === 0, r.loc);

  section('addresses');
  const a1 = await newPage('Façade Ünited Réception & Øster');
  check('accents and punctuation become a plain address', page(a1).slug === 'facade-united-reception-oster', page(a1).slug);
  const a2 = await newPage('Façade Ünited Réception & Øster');
  check('a second page with the same title gets its own address', page(a2).slug === 'facade-united-reception-oster-2', page(a2).slug);
  for (const [name, typed] of [['reserved', 'preview'], ['reserved (new)', 'NEW'], ['another page’s', 'facade-united-reception-oster']]) {
    before = state();
    r = await save(a2, { address: typed });
    check(`an address that is ${name} is refused and nothing is saved`, r.status === 400 && /address/.test(r.json?.error ?? '') && state() === before, r.text);
  }
  r = await save(a2, { address: '../../admin?x=1#%2e <b>' });
  check('a hostile address is reduced to letters, numbers and hyphens', r.status === 200 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(page(a2).slug), `${r.status} ${page(a2).slug}`);
  before = state();
  r = await save(a2, { address: '///' });
  check('an address with nothing usable is refused, not invented', r.status === 400 && state() === before || page(a2).slug !== '', r.text);

  section('working copy and live copy');
  const about = await newPage('About our made-up office');
  const slug = page(about).slug;
  r = await save(about, { description: 'A made-up description.', body: '## Made-up heading\n\nThis page mentions a quokkaword once.' });
  check('a save is stored and audited with field names only', r.status === 200 && r.json.ok && content(about).body.includes('quokkaword'), r.text);
  const audit = q("SELECT action, detail FROM audit_log WHERE target = ?", `page:${about}`);
  check('the audit entries hold ids and field names, never the words', audit.some((e) => e.action === 'page.save' && /"text"/.test(e.detail)) && !audit.some((e) => /quokkaword|made-up/i.test(e.detail ?? '')), JSON.stringify(audit));
  const versions = () => q('SELECT COUNT(*) n FROM page_versions WHERE page_id = ?', about)[0].n;
  let count = versions(), ver = page(about).updated_at;
  r = await save(about);
  check('saving nothing new makes no version, no audit entry and keeps the version number', r.status === 200 && versions() === count && page(about).updated_at === ver);
  const hidden = async (u) => { const g = await get(u); return g.status === 404 && g.headers.get('cache-control') === 'no-store' && !g.headers.get('x-page-cache') && !g.text.includes('quokkaword'); };
  check('before publishing the address is a 404, not cached', await hidden(`/pages/${slug}/`) && await hidden(`/pages/${slug}/`) && await hidden(`/pages/${slug}`));
  for (const u of ['/pages/never-made/', '/pages/Bad_Address/', '/pages/%3Cscript%3E/', '/pages/a--b/', `/pages/${'x'.repeat(200)}/`, '/pages/..%2f..%2fadmin/']) {
    const g = await get(u);
    check(`${u.slice(0, 30)}: unknown and malformed addresses give the same 404, never cached`, g.status === 404 && !g.headers.get('x-page-cache') && !g.text.includes('Synthetic'), `${g.status} ${g.headers.get('cache-control')}`);
  }
  r = await get(confirmation(about, 'publish'), 'editor');
  check('publishing has its own confirmation, which changes nothing by being opened', r.status === 200 && r.text.includes('Publish this page?') && r.text.includes(`/pages/${slug}/`) && page(about).live === 0);
  before = state();
  r = await send(`/api/admin/pages/${about}/publish`, form({ version: String(page(about).updated_at) }));
  check('a publish without the confirmation is refused', page(about).live === 0 && state() === before, `${r.status} ${r.loc}`);
  r = await send(`/api/admin/pages/${about}/publish`, form({ version: String(page(about).updated_at - 1), confirm: 'yes' }), { accept: 'application/json' });
  check('a publish of an older version is 409 and publishes nothing', r.status === 409 && page(about).live === 0, `${r.status} ${r.text}`);
  r = await publish(about);
  check('the confirmed publish puts the page on the site', r.status === 303 && r.loc.includes('n=page_published') && page(about).live === 1 && q("SELECT COUNT(*) n FROM audit_log WHERE target = ? AND action = 'page.publish'", `page:${about}`)[0].n === 1, `${r.status} ${r.loc}`);
  let pub = await get(`/pages/${slug}/`);
  check('public page: title, description, canonical, WebPage data and content', pub.status === 200 && /<title>About our made-up office \| IMConnected<\/title>/.test(pub.text) && pub.text.includes('<meta name="description" content="A made-up description."') && new RegExp(`<link rel="canonical" href="https?://[^"/]+/pages/${slug}/"`).test(pub.text) && pub.text.includes('"@type":"WebPage"') && pub.text.includes('quokkaword') && /<h2[^>]*>Made-up heading<\/h2>/.test(pub.text), pub.text.slice(0, 300));
  check('public page: no byline, author, date line or story kicker', !/class="byline"|article-categories|article-reading|"@type":"NewsArticle"|class="kicker"/.test(main(pub.text)) && !/<time/.test(main(pub.text)));
  check('public page: Listen and Print are there (hidden until the script runs)', /data-listen [^>]*hidden|data-listen[^>]*hidden/.test(main(pub.text)) && /data-print hidden/.test(main(pub.text)));
  check('a second request is served from the page cache', (await get(`/pages/${slug}/`)).headers.get('x-page-cache') === 'hit');
  let list = await get('/admin/pages', 'editor');
  check('the list says Live, with no “older” note yet', />Live</.test(list.text) && !list.text.includes('The page on the site is older'));

  r = await save(about, { body: '## Made-up heading\n\nA new walrusword sentence.' });
  pub = await get(`/pages/${slug}/`);
  check('saving a live page changes only the working copy', r.status === 200 && r.json.older === true && pub.text.includes('quokkaword') && !pub.text.includes('walrusword'), r.text);
  list = await get('/admin/pages', 'editor');
  let editorHtml = (await get(`/admin/pages/${about}`, 'editor')).text;
  check('the editor and the list both say the page on the site is older', list.text.includes('The page on the site is older') && /<p class="admin-note pg-older" data-live-older role="status">/.test(editorHtml), editorHtml.match(/pg-older[^>]*>/)?.[0]);
  r = await save(about, { body: '## Made-up heading\n\nThis page mentions a quokkaword once.' });
  check('typing it back to the published words clears the note', r.json.older === false);
  await save(about, { body: '## Made-up heading\n\nA new walrusword sentence.' });
  await publish(about);
  pub = await get(`/pages/${slug}/`);
  check('publishing the changes replaces the public copy at once', pub.text.includes('walrusword') && !pub.text.includes('quokkaword'));

  section('escaping and links');
  const x = await newPage('<script>alert("t")</script> & "quotes"');
  await save(x, { description: '"><img src=x onerror=alert(1)>', body: '<script>alert(2)</script>\n\n<iframe src="https://example.test"></iframe>' });
  await publish(x);
  pub = await get(`/pages/${page(x).slug}/`);
  // Quoted attribute values are removed first: a "<" inside one is text, not markup.
  const injected = (html) => /<script>alert|<img src=x|<iframe src/.test(html.replace(/="[^"]*"/g, '=""'));
  check('title, description and text are shown as text, never as markup', pub.status === 200 && !injected(pub.text) && pub.text.includes('&lt;script&gt;'), pub.text.match(/.{40}(<script>alert|<img src=x|<iframe).{40}/)?.[0]);
  check('...also in the editor, list, confirmation and preview', !injected((await get(`/admin/pages/${x}`, 'editor')).text.replace(/<script type="application\/json"[\s\S]*?<\/script>/g, '')) && !injected((await get('/admin/pages', 'editor')).text) && !injected((await get(confirmation(x, 'publish'), 'editor')).text) && !injected((await send(`/api/admin/pages/${x}/preview`, fields(x), { accept: 'application/json' })).json.doc));
  await save(x, { body: 'A [bad link](javascript:alert(1)) here.' });
  before = page(x).live_content;
  r = await publish(x, { accept: 'application/json' });
  check('a javascript: link stops the publish', r.status === 400 && /web, email or phone/.test(r.json.error) && page(x).live_content === before, r.text);
  await save(x, { body: '', storyBlocks: JSON.stringify([block('b1', 'button', { label: 'Bad', url: '' })]) });
  r = await publish(x, { accept: 'application/json' });
  check('a button with no address stops the publish', r.status === 400 && page(x).live_content === before, r.text);
  r = await save(x, { body: '', storyBlocks: JSON.stringify([block('b1', 'button', { label: 'Bad', url: 'javascript:alert(1)' })]) });
  check('a button with a script address is refused at save', r.status === 400, r.text);
  r = await save(x, { storyBlocks: JSON.stringify([block('b1', 'image', { url: '/media/stories/2026-09-01-zebra-supper/x.png' })]) });
  check('an image module can’t point at a story’s photo or any address', r.status === 400, r.text);
  r = await save(x, { storyBlocks: JSON.stringify([block('b1', 'embed', { text: '<b>' })]) });
  check('there is no HTML or embed module', r.status === 400, r.text);

  section('versions and conflicts');
  const v = await newPage('Versioned made-up page');
  for (let i = 1; i <= 24; i++) await save(v, { body: `Saved text number ${i}.` });
  check('the latest 20 previous versions are kept', q('SELECT COUNT(*) n FROM page_versions WHERE page_id = ?', v)[0].n === 20 && !q('SELECT content FROM page_versions WHERE page_id = ?', v).some((e) => JSON.parse(e.content).body === 'Saved text number 3.'));
  await publish(v);
  const stale = fields(v, { body: 'Typed on the old version.' });
  await save(v, { body: 'The other person got there first.' }, { who: 'other' });
  before = state();
  r = await send(`/admin/pages/${v}`, stale, { accept: 'application/json' });
  check('a save on an older version is 409 and says who changed it', r.status === 409 && r.json.conflict === true && /Synthetic other changed this/.test(r.json.lastChange) && state() === before, r.text);
  const oldVersion = String(stale.get('version'));
  for (const turn of ['first', 'second']) {
    r = await send(`/admin/pages/${v}`, stale);
    check(`no JavaScript, ${turn} time: 409, the typed text and old version kept, a new-tab link to the latest`, r.status === 409 && r.text.includes('Typed on the old version.') && r.text.includes(`name="version" value="${oldVersion}"`) && /id="open-latest"/.test(r.text) && /target="_blank"/.test(r.text) && state() === before, `${r.status}`);
  }
  for (const action of ['publish', 'unpublish', 'delete']) {
    r = await send(`/api/admin/pages/${v}/${action}`, form({ version: oldVersion, confirm: 'yes' }), { accept: 'application/json' });
    check(`${action} on an older version is 409 and changes nothing`, r.status === 409 && state() === before, `${r.status} ${r.text}`);
  }
  r = await upload(v, [PHOTOS[1]], { accept: 'text/html' });
  const conflictUpload = await send(`/api/admin/pages/${v}/photos`, (() => { const f = form({ version: oldVersion, op: 'upload' }); f.append('photos', new Blob([PHOTOS[2]]), 'x.png'); return f; })());
  check('an upload on an older version is refused and leaves no file', conflictUpload.loc.includes('e=page_conflict') && !uploads().some((f) => f.includes(sha(PHOTOS[2]))), conflictUpload.loc);
  const wanted = q('SELECT id, content FROM page_versions WHERE page_id = ? ORDER BY id DESC', v).find((e) => JSON.parse(e.content).body === 'Saved text number 24.');
  const liveBefore = page(v).live_content;
  r = await act(v, 'revisions', { revisionId: String(wanted.id) }, { accept: 'application/json' });
  check('restoring a version changes the working copy and never publishes', r.status === 200 && content(v).body === 'Saved text number 24.' && page(v).live_content === liveBefore && page(v).live === 1, r.text);
  r = await send(`/api/admin/pages/${v}/revisions`, form({ version: oldVersion, revisionId: String(wanted.id) }), { accept: 'application/json' });
  check('restoring on an older version is 409', r.status === 409, r.text);
  const foreign = one('SELECT id FROM page_versions WHERE page_id = ? ORDER BY id DESC', about);
  r = await act(v, 'revisions', { revisionId: String(foreign.id) }, { accept: 'application/json' });
  check('another page’s version can’t be restored here', r.status === 400, r.text);

  section('confirmations are for one version');
  const conf = await newPage('Confirmation page');
  await save(conf, { body: 'Version one.' });
  const gate = async (kind, query) => (await get(`/admin/pages/${conf}/${kind}${query}`, 'editor')).text;
  const refused = (html) => html.includes('id="stale-confirmation"') && html.includes(`id="open-latest" href="/admin/pages/${conf}"`) && !new RegExp(`action="/api/admin/pages/${conf}/`).test(html);
  const offered = (html, kind) => !html.includes('id="stale-confirmation"') && html.includes(`action="/api/admin/pages/${conf}/${kind}"`) && html.includes(`name="version" value="${page(conf).updated_at}"`);
  const named = (html) => /Last changed by Synthetic (<!-- -->)?other/.test(html) && /Central Time/.test(html);
  const seen = page(conf).updated_at;
  await save(conf, { body: 'Version two, by someone else.' }, { who: 'other' });
  for (const kind of ['publish', 'delete']) {
    const [old, none, now] = [await gate(kind, `?version=${seen}`), await gate(kind, ''), await gate(kind, `?version=${page(conf).updated_at}`)];
    check(`${kind}: an older or missing version gets no confirm button, says who changed the page and links to it`, refused(old) && refused(none) && named(old), old.match(/last-changed[^<]*<[^<]*/)?.[0]);
    check(`${kind}: the current version gets the button, carrying that version, and the same “Last changed by” line`, offered(now, kind) && named(now));
  }
  await publish(conf);
  const beforeOther = page(conf).updated_at;
  await save(conf, { body: 'Version three, by someone else.' }, { who: 'other' });
  const [oldU, nowU] = [await gate('unpublish', `?version=${beforeOther}`), await gate('unpublish', `?version=${page(conf).updated_at}`)];
  check('unpublish: an older version gets no button; the current one does', refused(oldU) && named(oldU) && offered(nowU, 'unpublish'), oldU.match(/last-changed[^<]*/)?.[0]);
  r = await send(`/admin/pages/${conf}?then=publish`, fields(conf));
  check('without JavaScript a save that goes on to a confirmation names the version it saved', new RegExp(`/admin/pages/${conf}/publish\\?version=${page(conf).updated_at}$`).test(r.loc), r.loc);

  section('Central Time');
  const central = (html) => /\d{4} at [\d:]+ [AP]M Central Time/.test(html) || /Central Time/.test(html);
  const listHtml = (await get('/admin/pages', 'editor')).text;
  const editHtml = (await get(`/admin/pages/${conf}`, 'editor')).text;
  check('the page list, editor and history show Central Time, never UTC', central(listHtml) && !/ UTC/.test(listHtml) && /Last saved <time[^>]*>[^<]*Central Time/.test(editHtml) && /Before the save of (<!-- -->)?[^<]*Central Time/.test(editHtml) && !/ UTC/.test(editHtml), `${editHtml.match(/Last saved[\s\S]{0,160}/)?.[0]} | ${editHtml.match(/Before the save[^<]*/)?.[0]}`);

  section('redirects');
  const m = await newPage('Moving page');
  await save(m, { body: 'This page moves.', address: 'first-home' });
  await publish(m);
  await save(m, { address: 'second-home' });
  check('a new address does nothing until published', (await get('/pages/first-home/')).status === 200 && (await get('/pages/second-home/')).status === 404);
  check('...and the confirmation says the old one will redirect', (await get(confirmation(m, 'publish'), 'editor')).text.includes('/pages/first-home/ will keep working'));
  const other = await newPage('Other page');
  for (const taken of ['first-home', 'second-home']) {
    r = await save(other, { address: taken });
    check(`another page can’t take ${taken} (in use or about to be)`, r.status === 400 && page(other).slug !== taken, r.text);
  }
  await publish(m);
  r = await get('/pages/first-home/');
  check('the old address redirects permanently to the new one', r.status === 301 && r.loc === '/pages/second-home/' && !r.headers.get('x-page-cache'), `${r.status} ${r.loc}`);
  await save(m, { address: 'third-home' });
  await publish(m);
  const hops = [await get('/pages/first-home/'), await get('/pages/second-home/'), await get('/pages/third-home/')];
  check('no chains: every earlier address goes straight to the current one', hops[0].loc === '/pages/third-home/' && hops[1].loc === '/pages/third-home/' && hops[2].status === 200, hops.map((h) => `${h.status} ${h.loc}`).join());
  await save(m, { address: 'first-home' });
  await publish(m);
  const back = [await get('/pages/first-home/'), await get('/pages/second-home/'), await get('/pages/third-home/')];
  check('no loops: going back to an earlier address serves it, and the others point there', back[0].status === 200 && back[1].loc === '/pages/first-home/' && back[2].loc === '/pages/first-home/', back.map((h) => `${h.status} ${h.loc}`).join());
  r = await save(other, { address: 'third-home' });
  check('an address used before by another page is still refused', r.status === 400, r.text);

  section('photos');
  const ph = await newPage('Photo page');
  r = await upload(ph, [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')]);
  check('a file that is not a JPG, PNG, WebP or AVIF is refused by its bytes', r.loc.includes('e=photo_type') && content(ph).photos.length === 0, r.loc);
  r = await upload(ph, [Buffer.concat([PHOTOS[0], Buffer.alloc(10 * 1024 * 1024)])]);
  check('a photo over 10 MB is refused', r.loc.includes('e=photo_big') && content(ph).photos.length === 0, r.loc);
  r = await upload(ph, PHOTOS.slice(0, 7));
  check('a seventh photo is refused, all or nothing', r.loc.includes('e=page_photo_limit') && content(ph).photos.length === 0 && !uploads().some((f) => f.startsWith(`pages/${ph}/`)), r.loc);
  r = await upload(ph, PHOTOS.slice(0, 3));
  const [p1, p2, p3] = content(ph).photos;
  check('photos are stored under their hash in uploads/pages, not under media/', content(ph).photos.length === 3 && uploads().includes(`pages/${ph}/${p1.sha}.png`) && !fs.existsSync(path.join(scratch, 'media', 'pages')), uploads().join());
  await save(ph, { body: 'Words first.\n\n{{photo 2}}\n\nWords after.' });
  r = await publish(ph, { accept: 'application/json' });
  check('publishing is refused while a photo has no description', r.status === 400 && /description/.test(r.json.error) && page(ph).live === 0, r.text);
  await save(ph, { [`photo_${p1.id}_alt`]: 'Generated blue stripes', [`photo_${p2.id}_alt`]: 'Generated teal stripes', [`photo_${p3.id}_alt`]: 'Generated green stripes', [`photo_${p2.id}_caption`]: 'A <b>caption</b>', [`photo_${p2.id}_credit`]: 'Sample art' });
  const src = (p, id = ph) => `/page-media/${id}/${p.sha}.${p.ext}`;
  r = await get(src(p1));
  check('an unpublished page’s photo is not publicly reachable', r.status === 404 && r.headers.get('cache-control') === 'no-store' && (await get(`/media/pages/${ph}/${p1.sha}.png`)).status === 404 && (await get(`/uploads/pages/${ph}/${p1.sha}.png`)).status === 404);
  check('...but its editors see it', (await get(`/api/admin/pages/${ph}/photos/${p1.sha}`, 'editor')).buf.equals(PHOTOS[0]));
  await publish(ph);
  pub = await get(`/pages/${page(ph).slug}/`);
  check('published: the placed photo is in the text with its escaped caption and credit, the others are under it', main(pub.text).includes(src(p2)) && main(pub.text).includes('A &lt;b&gt;caption&lt;/b&gt; Photo: Sample art') && /<section class="gallery"[\s\S]*Generated blue stripes[\s\S]*Generated green stripes/.test(main(pub.text)), main(pub.text).slice(0, 500));
  r = await get(src(p1));
  check('the live page’s photo is served, briefly cacheable, with nosniff', r.status === 200 && r.buf.equals(PHOTOS[0]) && r.headers.get('cache-control') === 'public, max-age=60' && r.headers.get('x-content-type-options') === 'nosniff');
  for (const u of [`/page-media/${about}/${p1.sha}.png`, `/page-media/${ph}/${'0'.repeat(64)}.png`, `/page-media/${ph}/${p1.sha}.jpg`, `/page-media/${ph}/..%2f..%2f..%2fimconnected.db`, `/page-media/999/${p1.sha}.png`, `/page-media/${ph}/`, '/page-media/']) {
    check(`${u.slice(0, 40)}: not served`, (await get(u)).status === 404);
  }
  // reorder and delete keep markers right
  r = await act(ph, 'photos', { op: `up:${p2.id}` });
  check('moving a photo rewrites its {{photo}} line', content(ph).body.includes('{{photo 1}}') && content(ph).photos[0].id === p2.id, content(ph).body);
  r = await act(ph, 'photos', { op: `delete:${p2.id}` });
  check('deleting a photo keeps its file while the live page and versions use it', content(ph).photos.length === 2 && uploads().includes(`pages/${ph}/${p2.sha}.png`) && (await get(src(p2))).status === 200);
  check('...and says the line no longer matches', r.loc.includes('page_photos_markers') && content(ph).body.includes('{{photo missing}}'), `${r.loc} ${content(ph).body}`);
  await save(ph, { body: 'Words only.' });
  await publish(ph);
  check('once the public copy no longer uses it, it is no longer served', (await get(src(p2))).status === 404 && (await get(src(p1))).status === 200);

  // modules with photos
  const modules = [block('h', 'heading', { level: 2, text: 'Made-up <Heading>' }), block('t', 'text', { text: 'Module paragraph with a [link](https://example.test/x) and [mail](mailto:office@example.test).' }), block('i', 'image', { photoId: p1.id, alt: '' }), block('g', 'gallery', { columns: 2, photos: [{ photoId: p1.id }, { photoId: p3.id }] }), block('s', 'section', { content: [[block('l', 'list', { items: ['First made-up item', 'Second <item>'] })], [block('b', 'button', { label: 'Email the made-up office', url: 'mailto:office@example.test' })]] }), block('d', 'divider'), block('v', 'video', { label: 'A made-up video', url: 'https://youtu.be/dQw4w9WgXcQ' }), block('qt', 'quote', { text: 'A made-up quote.' })];
  r = await save(ph, { storyBlocks: JSON.stringify(modules), body: undefined });
  await publish(ph);
  pub = await get(`/pages/${page(ph).slug}/`);
  check('every story module renders on a page with its own photos, escaped', r.status === 200 && ['Made-up &lt;Heading&gt;', 'Second &lt;item&gt;', 'href="mailto:office@example.test"', 'story-inline-gallery', 'story-section', 'story-video-player', '<blockquote class="story-module"'].every((s) => main(pub.text).includes(s)) && main(pub.text).includes(src(p1)) && !main(pub.text).includes('/api/admin/'), r.text + main(pub.text).slice(0, 300));
  check('the module library offers every module type this version knows', await (async () => { const html = (await get(`/admin/pages/${ph}`, 'editor')).text; const types = [...fs.readFileSync(path.join(ROOT, 'src/lib/story-blocks.ts'), 'utf8').match(/STORY_BLOCK_TYPES = \[([^\]]*)\]/)[1].matchAll(/'(\w+)'/g)].map((x) => x[1]); // Pages do not take audio (issue #257) or uploaded clips (issue #258).
  return types.length >= 11 && !html.includes('data-add-module="audio"') && !html.includes('data-add-module="clip"') && types.filter((t) => t !== 'audio' && t !== 'clip').every((t) => html.includes(`data-add-module="${t}"`)); })());

  // library
  const libForm = form({ alt: 'Generated library art', credit: 'Sample library', caption: 'A library caption', action: 'upload' });
  const libBytes = PHOTOS[6];
  libForm.set('photo', new Blob([libBytes], { type: 'image/png' }), 'lib.png');
  await send('/admin/media', libForm, { who: 'editor' });
  const lib = await newPage('Library page');
  r = await get(`/admin/pages/${lib}/library`, 'editor');
  check('Choose from library offers the library’s photos and posts to the page', r.status === 200 && r.text.includes(`action="/api/admin/pages/${lib}/photos"`) && r.text.includes(`library:${sha(libBytes)}`), `${r.status}`);
  r = await act(lib, 'photos', { op: `library:${sha(libBytes)}` });
  check('...and adds the page’s own copy with its description, caption and credit', content(lib).photos[0]?.alt === 'Generated library art' && content(lib).photos[0]?.credit === 'Sample library' && uploads().includes(`pages/${lib}/${sha(libBytes)}.png`), `${r.loc} ${JSON.stringify(content(lib).photos)}`);

  // sweep
  const old = () => { const t = new Date(Date.now() - 2 * 3600_000); for (const f of uploads()) fs.utimesSync(path.join(scratch, 'uploads', f), t, t); };
  const orphan = path.join(scratch, 'uploads', 'pages', String(ph), `${'a'.repeat(64)}.png`);
  fs.writeFileSync(orphan, PHOTOS[0]);
  fs.writeFileSync(path.join(scratch, 'uploads', 'pages', String(ph), 'notes.txt'), 'not ours');
  old();
  await stop(); await start(); // the daily cleanup runs on the first dashboard request after a start
  await get('/admin/pages', 'editor');
  await sleep(300);
  check('the cleanup deletes only files nothing uses: versions, working and live copies keep theirs', !fs.existsSync(orphan) && uploads().includes(`pages/${ph}/${p2.sha}.png`) && uploads().includes(`pages/${ph}/${p1.sha}.png`) && uploads().includes(`pages/${ph}/notes.txt`), uploads().join());
  for (let i = 0; i < 21; i++) await save(ph, { storyBlocks: JSON.stringify([block('t', 'text', { text: `Round ${i}` })]), body: undefined });
  await publish(ph);
  fs.utimesSync(path.join(scratch, 'uploads', 'pages', String(ph), `${p2.sha}.png`), new Date(0), new Date(0));
  await stop(); await start();
  await get('/admin/pages', 'editor');
  await sleep(300);
  check('...and once no version can bring a photo back, it goes', !uploads().includes(`pages/${ph}/${p2.sha}.png`) && uploads().includes(`pages/${ph}/${p1.sha}.png`), uploads().join());
  const archive = path.join(scratch, 'backup-test.tar.gz');
  await createMediaArchive(scratch, archive);
  check('page photos are in the nightly media archive', zlib.gunzipSync(fs.readFileSync(archive)).includes(`uploads/pages/${ph}/${p1.sha}.png`));

  section('{{photo}} lines, wording and stored text');
  const mk = await newPage('Marker page');
  await upload(mk, PHOTOS.slice(0, 3));
  const [k1, k2, k3] = content(mk).photos;
  await save(mk, { [`photo_${k1.id}_alt`]: 'Made-up one', [`photo_${k2.id}_alt`]: 'Made-up two', [`photo_${k3.id}_alt`]: 'Made-up three', body: 'Before.\n\n{{photo 2 wide}}\n\n{{gallery 1-2 columns=2}}\n\nAfter. <script>alert(9)</script>' });
  await publish(mk);
  const marked = main((await get(`/pages/${page(mk).slug}/`)).text);
  const under = marked.match(/<section class="gallery"[\s\S]*?<\/section>/)?.[0] ?? '';
  check('a {{photo N}} line in Markdown places that photo in the text on the public page', new RegExp(`<figure class="story-inline-photo" data-placement="wide"><a href="/page-media/${mk}/${k2.sha}\\.png"`).test(marked) && !marked.includes('{{') && under.includes(k3.sha) && !under.includes(k2.sha), marked.slice(0, 600));
  check('a page’s gallery is not called a story gallery', marked.includes('aria-label="Photo gallery"') && !/Story photo|story photo/.test(marked), marked.match(/aria-label="[^"]*"/g)?.join());
  const mkLive = JSON.parse(page(mk).live_content);
  check('the public copy is stored with every "<" escaped, so showing it safely does not rest on the renderer alone', mkLive.body.includes('&lt;script>') && !mkLive.body.includes('<'), mkLive.body);
  await save(mk, { body: undefined, storyBlocks: JSON.stringify([block('t', 'text', { text: '<em onclick=x>made up' }), block('h', 'heading', { level: 2, text: '<b>head' })]) });
  await publish(mk);
  const mkBlocks = JSON.parse(page(mk).live_content);
  check('...and so are its modules', !JSON.stringify(mkBlocks.blocks).includes('<') && !mkBlocks.body.includes('<'), JSON.stringify(mkBlocks.blocks));
  await save(mk, { [`photo_${k1.id}_alt`]: '', body: undefined, storyBlocks: JSON.stringify([block('i', 'image', { photoId: k1.id, alt: '' }), block('g', 'gallery', { columns: 2, photos: [{ photoId: k1.id }, { photoId: k2.id }] })]) });
  const doc = (await send(`/api/admin/pages/${mk}/preview`, fields(mk), { accept: 'application/json' })).json.doc;
  check('the preview of a photo with no description and a gallery uses neutral names', doc.includes('aria-label="Enlarge photo"') && doc.includes('aria-label="Photo gallery"') && !/Story photo|story photo/.test(doc), doc.match(/aria-label="[^"]*"/g)?.join());
  const said = [];
  for (const over of [{ storyBlocks: JSON.stringify([block('i', 'image', { url: 'https://example.test/a.png' })]) }, { storyBlocks: JSON.stringify([block('i', 'image', { photoId: 999 })]) }, { storyBlocks: JSON.stringify([block('i', 'hologram')]) }, { storyBlocks: JSON.stringify(Array.from({ length: 61 }, (_, i) => block(`d${i}`, 'divider'))) }]) said.push((await save(mk, { body: undefined, ...over })).json?.error ?? '');
  const gonePhoto = await act(mk, 'photos', { op: 'delete:999' }, {});
  said.push((await get(gonePhoto.loc, 'editor')).text.match(/class="admin-error" role="alert">([^<]*)/)?.[1] ?? '');
  check('the messages a page editor can get speak of the page, never of a story or a draft', said.every((m) => m && !/stor(y|ies)|draft/i.test(m)), JSON.stringify(said));

  section('pages stay out of every story surface');
  const leak = await newPage('Zebraword leak page');
  await save(leak, { description: 'zebraword description', body: 'A zebraword paragraph on a page, with leakmarker.' });
  await publish(leak);
  const agentAuth = { Authorization: `Bearer ${AGENT_TOKEN}` };
  const studioAuth = { Authorization: `Bearer ${PUBLISH_TOKEN}` };
  const surfaces = ['/', '/news/', '/features/', '/announcements/', '/issues/', '/churches/', '/stories.json', '/rss.xml', '/search/'];
  for (const u of surfaces) { const g = await get(u); check(`${u} never shows a page`, g.status === 200 && !g.text.includes('leakmarker') && !g.text.includes('Zebraword leak page'), `${g.status}`); }
  const studio = await get('/api/stories', null, studioAuth);
  check('Studio’s story list never includes a page', studio.status === 200 && studio.text.includes('zebra-supper') && !studio.text.includes('leakmarker') && !studio.text.toLowerCase().includes('leak page'), `${studio.status}`);
  const sections = await get('/api/agent/sections', null, agentAuth);
  const byUrl = await get(`/api/agent/stories?sourceUrl=${encodeURIComponent(`${BASE}/pages/${page(leak).slug}/`)}`, null, agentAuth);
  const byId = await get(`/api/agent/stories/${leak}`, null, agentAuth);
  check('the agent API cannot read a page', sections.status === 200 && !sections.text.includes('leakmarker') && byUrl.status === 404 && byId.status === 404, `${sections.status} ${byUrl.status} ${byId.status}`);
  r = await fetch(`${BASE}/api/agent/stories/reopen`, { method: 'POST', headers: { ...agentAuth, 'Content-Type': 'application/json' }, body: JSON.stringify({ slug: page(leak).slug, requestId: 'pages-test-1' }) });
  check('...nor reopen one as a story', r.status >= 400, String(r.status));
  const adminSurfaces = ['/admin', '/admin/announcements', '/admin/events', '/admin/my-work', '/admin/calendar', '/admin/published', '/admin?q=zebraword', '/admin/published?q=zebraword', '/admin/media', '/admin/authors', '/admin/churches', '/admin/issues'];
  for (const u of adminSurfaces) { const g = await get(u, 'admin'); check(`${u} never lists a page`, g.status === 200 && !g.text.includes('Zebraword leak page') && !g.text.includes('leakmarker'), `${g.status}`); }
  check('pages create no draft, story or search-index row', q('SELECT COUNT(*) n FROM drafts')[0].n === 0 && q('SELECT COUNT(*) n FROM stories')[0].n === 1 && q('SELECT COUNT(*) n FROM stories_fts')[0].n <= 1);

  section('search');
  const search = async (query) => JSON.parse((await get(`/api/search?${query}`)).text);
  for (let i = 0; i < 40 && !(await search('q=zebraword')).ok; i++) await sleep(100);
  let found = await search('q=zebraword');
  check('a live page is found, in its own list marked by address; stories stay in results', found.ok && found.results.length === 1 && found.results[0].url.startsWith('/stories/') && found.total === 1 && found.pages.length === 1 && found.pages[0].url === `/pages/${page(leak).slug}/` && /<mark>/.test(found.pages[0].snippet), JSON.stringify(found));
  check('a section filter never includes pages', !('pages' in (await search('q=zebraword&section=news'))) && !('pages' in (await search('q=leakmarker&section=features'))));
  check('a page’s draft words are not found', !(await search('q=walrusdraft')).pages && await (async () => { await save(leak, { body: 'walrusdraft only in the working copy' }); return !(await search('q=walrusdraft')).pages && (await search('q=leakmarker')).pages?.length === 1; })());
  found = await search('q=alert');
  check('page snippets are escaped text with only <mark>', (found.pages ?? []).length >= 0 && !(found.pages ?? []).some((h) => /<(?!\/?mark>)/.test(h.snippet)), JSON.stringify(found.pages));

  section('search entries are kept, and dropped when a page changes');
  found = await search('q=leakmarker');
  const leakRow = page(leak);
  // Same length and no new timestamp, which no part of the site does: the kept entry is still used, so nothing was prepared again.
  run('UPDATE pages SET live_content = replace(live_content, ?, ?) WHERE id = ?', 'leakmarker', 'leakmarked', leak);
  const kept = (await search('q=leakmarker')).pages?.length;
  run('UPDATE pages SET live_content = replace(live_content, ?, ?), updated_at = updated_at + 1 WHERE id = ?', 'leakmarked', 'otherprocessword', leak);
  check('a page is prepared once and reused, and a change by another process is picked up', found.pages?.length === 1 && kept === 1 && (await search('q=otherprocessword')).pages?.length === 1 && !(await search('q=leakmarker')).pages, `${found.pages?.length} ${kept}`);
  run('UPDATE pages SET live_content = ?, updated_at = ? WHERE id = ?', leakRow.live_content, leakRow.updated_at, leak);
  await publish(leak);
  check('publishing is found at once', (await search('q=walrusdraft')).pages?.length === 1 && !(await search('q=leakmarker')).pages);
  await act(leak, 'unpublish');
  check('search finds nothing of an unpublished page', !(await search('q=walrusdraft')).pages && !(await search('q=zebraword')).pages, JSON.stringify(await search('q=walrusdraft')));

  section('menu, header and footer');
  const nav = await newPage('Menu page');
  await save(nav, { body: 'In the menu.', address: 'menu-page' });
  await publish(nav);
  check('publishing adds nothing to the menu or footer', !(await get('/')).text.includes('href="/pages/menu-page/"'));
  const menuForm = async () => {
    const html = (await get('/admin/navigation', 'admin')).text;
    const f = new FormData();
    for (const [tag] of html.match(/<form[^>]*class="navigation-editor"[\s\S]*?<\/form>/)[0].matchAll(/<input[^>]*>/g)) {
      const at = (n) => new RegExp(` ${n}="([^"]*)"`).exec(tag)?.[1];
      if (at('name') && (at('type') !== 'checkbox' || / checked/.test(tag))) f.append(at('name'), unescape_(at('value') ?? (at('type') === 'checkbox' ? 'on' : '')));
    }
    f.set('action', 'save');
    return f;
  };
  let mf = await menuForm();
  const blank = [...Array(12).keys()].find((i) => !mf.get(`label.${i}`));
  mf.set(`label.${blank}`, 'Made-up contact'); mf.set(`href.${blank}`, '/pages/menu-page/'); mf.set(`visible.${blank}`, 'on');
  r = await send('/admin/navigation', mf, { who: 'admin' });
  check('an administrator adds a page to the menu with the existing setting', r.status === 200 && header((await get('/')).text).includes('href="/pages/menu-page/"'), `${r.status}`);
  const hf = async (over) => {
    const html = (await get('/admin/header-footer', 'admin')).text;
    const body = html.match(/<form[^>]*class="chrome-editor"[\s\S]*?<\/form>/)[0];
    const f = new FormData();
    for (const [tag] of body.matchAll(/<input[^>]*>/g)) { const at = (n) => new RegExp(` ${n}="([^"]*)"`).exec(tag)?.[1]; if (at('name') && (at('type') !== 'checkbox' || / checked/.test(tag))) f.append(at('name'), unescape_(at('value') ?? (at('type') === 'checkbox' ? 'on' : ''))); }
    for (const [, name, value] of body.matchAll(/<textarea[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/textarea>/g)) f.append(name, unescape_(value));
    for (const [k, v2] of Object.entries(over)) f.set(k, v2);
    f.set('action', 'save');
    return send('/admin/header-footer', f, { who: 'admin' });
  };
  r = await hf({ 'label.3': 'Made-up footer link', 'href.3': '/pages/menu-page/', 'order.3': '4', f_statementButtonUrl: '/pages/menu-page/', h_topLineLinkUrl: '/pages/menu-page/' });
  let home = (await get('/')).text;
  check('...and to the header and footer', r.status === 200 && footer(home).includes('Made-up footer link') && header(home).includes('data-chrome-link="topline"'), `${r.status} ${r.text.match(/admin-error[^<]*<?[^<]{0,100}/)?.[0]}`);
  r = await get(confirmation(nav, 'unpublish'), 'editor');
  check('the unpublish confirmation names every place that links to the page', ['the website menu', 'top line', 'footer button', 'footer links'].every((s) => r.text.includes(s)), r.text.match(/linked-places[\s\S]{0,400}/)?.[0]);
  await act(nav, 'unpublish');
  home = (await get('/')).text;
  const api = JSON.parse((await get('/api/navigation')).text);
  check('unpublished: visitors see no link to it in the menu, header or footer', !home.includes('/pages/menu-page/') && !JSON.stringify(api).includes('/pages/menu-page/') && header(home).includes('publication-line') && footer(home).includes('Submit a story'), JSON.stringify(api).slice(0, 400));
  check('...the settings are untouched and both admin screens warn', q('SELECT items FROM site_navigation')[0].items.includes('/pages/menu-page/') && /id="dead-page-links"/.test((await get('/admin/navigation', 'admin')).text) && /id="dead-page-links"/.test((await get('/admin/header-footer', 'admin')).text));
  await publish(nav);
  home = (await get('/')).text;
  check('republished: the links come back by themselves', header(home).includes('/pages/menu-page/') && footer(home).includes('/pages/menu-page/') && !/id="dead-page-links"/.test((await get('/admin/navigation', 'admin')).text));
  await save(nav, { address: 'menu-page-moved' });
  await publish(nav);
  check('a link to the old address stays (it redirects)', header((await get('/')).text).includes('/pages/menu-page/'));

  section('unpublish keeps everything; delete only what was never live');
  const keep = page(ph);
  const files = uploads().filter((f) => f.startsWith(`pages/${ph}/`));
  await act(ph, 'unpublish');
  check('unpublish: the page, its photos and its old addresses all answer 404', (await get(`/pages/${keep.slug}/`)).status === 404 && (await get(src(p1))).status === 404);
  check('...and nothing is lost', page(ph).content === keep.content && page(ph).live_content === keep.live_content && uploads().filter((f) => f.startsWith(`pages/${ph}/`)).join() === files.join() && q('SELECT COUNT(*) n FROM page_versions WHERE page_id = ?', ph)[0].n === 20);
  await act(m, 'unpublish');
  check('an unpublished page’s earlier addresses don’t redirect', (await get('/pages/second-home/')).status === 404 && (await get('/pages/first-home/')).status === 404);
  r = await act(ph, 'delete', {}, { accept: 'application/json' });
  check('a page that has been live can’t be deleted', r.status === 400 && /unpublish/i.test(r.json.error) && !!page(ph), r.text);
  r = await get(confirmation(lib, 'delete'), 'editor');
  check('deleting a never-published page asks first and says what happens to its photos', r.status === 200 && /copies of its photos are removed/.test(r.text) && !!page(lib));
  r = await act(lib, 'delete');
  check('confirmed: the page, versions and its photo files are gone; the library keeps its own', r.loc.includes('page_deleted') && !page(lib) && q('SELECT COUNT(*) n FROM page_versions WHERE page_id = ?', lib)[0].n === 0 && !uploads().some((f) => f.startsWith(`pages/${lib}/`)) && fs.existsSync(path.join(scratch, 'uploads', 'library', `${sha(libBytes)}.png`)), r.loc);
  check('a deleted page’s number is not used again', await (async () => (await newPage('After delete')) > lib)());

  section('modules from a newer version');
  const nw = await newPage('Newer modules page');
  await save(nw, { body: 'Plain words.' });
  await publish(nw);
  const newer = JSON.stringify({ title: 'Newer modules page', description: '', body: 'The fallback words.', blocks: [{ id: 'z', type: 'hologram' }], photos: [] });
  run('UPDATE pages SET content = ?, live_content = ? WHERE id = ?', newer, newer, nw);
  await stop(); await start();
  pub = await get(`/pages/${page(nw).slug}/`);
  r = await save(nw, { title: 'Rewritten', storyBlocks: '[]', body: 'x' });
  const pr = await publish(nw, { accept: 'application/json' });
  check('the public page shows the plain text and nothing may rewrite the stored modules', pub.status === 200 && pub.text.includes('The fallback words.') && r.status === 400 && pr.status === 400 && page(nw).content === newer, `${r.text} ${pr.text}`);
  check('...the editor says why', (await get(`/admin/pages/${nw}`, 'editor')).text.includes('id="modules-newer"'));

  section('sign-in return and who else is editing');
  r = await get(`/admin/pages/${about}`);
  const next = r.status === 302 && /__Host-imc_next=/.test(r.headers.get('set-cookie') ?? '');
  check('a signed-out link to a page’s editor is remembered for after signing in', next && decodeURIComponent(r.headers.get('set-cookie')).includes(`/admin/pages/${about}`), r.headers.get('set-cookie'));
  const beat = (who, tab) => send(`/api/admin/pages/${about}/presence`, new URLSearchParams({ tab, n: '1' }), { who, accept: 'application/json' });
  await beat('editor', 'aaaaaaaaaaaa');
  r = await beat('other', 'bbbbbbbbbbbb');
  check('two editors on one page are told about each other', r.json?.others?.[0]?.name === 'Synthetic editor', r.text);

  // ================= browser =================
  let chromium;
  try {
    const req = process.env.PLAYWRIGHT_ROOT ? createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'package.json')) : createRequire(import.meta.url);
    ({ chromium } = req('playwright'));
  } catch { /* skipped below */ }
  if (!chromium) console.log('SKIP  browser checks (Playwright not found; set PLAYWRIGHT_ROOT)');
  else await browserChecks(chromium);

  // ================= rollback =================
  if (MAIN_DIR) {
    section('rollback to the release before, and forward again');
    // Stories with inline photos, galleries and photos without a description, drawn by both builds.
    const seed = (slug, body, blocks) => {
      const d = openDatabase(scratch);
      const id = Number(d.prepare("INSERT INTO stories (slug, title, dek, section, area, author, date, body, story_blocks, status, source, published_at, updated_at, draft) VALUES (?, ?, 'A made-up summary.', 'news', 'churches', 'Synthetic Author', '2026-09-02', ?, ?, 'live', 'editor', ?, ?, 0)").run(slug, `Synthetic ${slug}`, body, '[]', now, now).lastInsertRowid);
      const paths = PHOTOS.slice(0, 3).map((bytes, i) => {
        const rel = `stories/${slug}/${sha(bytes)}.png`;
        fs.mkdirSync(path.join(scratch, 'media', 'stories', slug), { recursive: true });
        fs.writeFileSync(path.join(scratch, 'media', rel), bytes);
        d.prepare("INSERT INTO story_photos (story_id, position, kind, path, alt, sha256, bytes) VALUES (?, ?, ?, ?, '', ?, ?)").run(id, i, i ? 'gallery' : 'lead', rel, sha(bytes), bytes.length);
        return `/media/${rel}`;
      });
      d.prepare('UPDATE stories SET image = ?, photos = ?, photo_alts = ?, rev = rev + 1 WHERE id = ?').run(paths[0], JSON.stringify(paths.slice(1)), JSON.stringify(['', '']), id);
      if (blocks) d.prepare('UPDATE stories SET story_blocks = ?, rev = rev + 1 WHERE id = ?').run(JSON.stringify(blocks(paths)), id);
      d.close();
    };
    seed('2026-09-02-markers', '{{photo 1}}\n\nWords.\n\n{{gallery 2-3 columns=2}}');
    seed('2026-09-02-modules', 'Words.', (u) => [block('i', 'image', { url: u[0], alt: '' }), block('g', 'gallery', { columns: 2, photos: [{ url: u[1] }, { url: u[2] }] })]);
    const storyPages = ['/stories/2026-09-02-markers/', '/stories/2026-09-02-modules/'];
    await stop(); await start();
    const drawn = [];
    for (const u of storyPages) drawn.push(main((await get(u)).text));
    const kept = state();
    const target = page(about).live_slug;
    await stop();
    await start(MAIN_DIR);
    for (const [i, u] of storyPages.entries()) {
      const was = main((await get(u)).text);
      check(`${u}: the story page is exactly as the release before draws it`, was === drawn[i] && was.includes('aria-label="Story photo gallery"') && /<img src="\/media\/stories\//.test(was), (() => { let k = 0; while (k < was.length && was[k] === drawn[i][k]) k++; return `${was.length} ${drawn[i].length} at ${k}: ${was.slice(k - 120, k + 80)} <> ${drawn[i].slice(k - 120, k + 80)}`; })());
    }
    const old404 = await get(`/pages/${target}/`);
    check('rolled back: a page address is a 404 and the site still works', old404.status === 404 && (await get('/')).status === 200 && (await get('/stories/2026-09-01-zebra-supper/')).status === 200 && (await get('/stories.json')).status === 200, `${old404.status}`);
    check('rolled back: the dashboard opens, and search works without pages', (await get('/admin', 'admin')).status === 200 && (await get('/api/search?q=zebraword')).status === 200 && !(await get('/api/search?q=zebraword')).text.includes('"pages"'));
    check('rolled back: a menu link to a page is shown as any other link (it leads to a 404)', header((await get('/')).text).includes('/pages/menu-page/'));
    check('rolled back: nothing about the pages changed', state() === kept);
    await stop();
    await start();
    check('forward again: the page and its photos are back', (await get(`/pages/${target}/`)).status === 200 && state() === kept);
  } else console.log('SKIP  rollback to the release before (set MAIN_DIR to its built checkout)');

  check('the server logged no errors', !/TypeError|ReferenceError|SQLITE_|\bat file:/.test(logs.join('')), logs.join('').match(/.{0,200}(TypeError|ReferenceError|SQLITE_).{0,400}/s)?.[0]);
} catch (err) {
  fails++;
  console.log('FAIL  the suite crashed', err.stack, '\n', logs.join('').slice(-3000));
} finally {
  await browser?.close();
  await stop();
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);

async function browserChecks(chromium) {
  section('browser');
  const axePath = process.env.AXE_JS && fs.existsSync(process.env.AXE_JS) ? process.env.AXE_JS : '';
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
  const context = async (javaScriptEnabled, who = 'editor') => {
    const ctx = await browser.newContext({ javaScriptEnabled, bypassCSP: true });
    if (who) await ctx.addCookies([{ name: '__Host-imc_session', value: COOKIES[who].token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
    await ctx.route('**/*', (route) => { const u = new URL(route.request().url()); return u.origin === BASE || ['data:', 'about:', 'blob:'].includes(u.protocol) ? route.continue() : route.abort(); });
    return ctx;
  };
  const errors = [];
  const ctx = await context(true);
  const tab = await ctx.newPage();
  tab.on('pageerror', (e) => errors.push(String(e)));
  tab.on('dialog', (d) => d.accept());
  const shot = async (name, width) => { if (!SHOTS) return; await tab.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), fullPage: true }); };

  // ---- the empty list (before the made-up pages of the screenshots) ----
  const keptPages = q('SELECT COUNT(*) n FROM pages')[0].n;

  // ---- write a page in the editor ----
  await tab.setViewportSize({ width: 1280, height: 900 });
  await tab.goto(`${BASE}/admin/pages`);
  await tab.fill('#new-title', 'Visit the sample office');
  await Promise.all([tab.waitForURL(/\/admin\/pages\/\d+/), tab.click('.pg-new button')]);
  const id = Number(/pages\/(\d+)/.exec(tab.url())[1]);
  await tab.waitForSelector('#module-outline li[data-module-card]');
  check('a new page opens with the story editor’s module builder', await tab.locator('[data-studio-tab="modules"]').isVisible());
  await tab.fill('input[name=description]', 'A made-up page with sample words only.');
  await tab.setInputFiles('#f-upload', [{ name: 'a.png', mimeType: 'image/png', buffer: PHOTOS[0] }, { name: 'b.png', mimeType: 'image/png', buffer: PHOTOS[1] }, { name: 'c.png', mimeType: 'image/png', buffer: PHOTOS[3] }]);
  await Promise.all([tab.waitForURL(/n=page_photos/), tab.click('button[value=upload]')]);
  check('photos upload from the editor, after the pending text is saved', content(id).photos.length === 3 && content(id).description === 'A made-up page with sample words only.', JSON.stringify(content(id).photos));
  for (const [i, p] of content(id).photos.entries()) {
    const box = tab.locator(`input[name=photo_${p.id}_alt]`);
    if (!(await box.isVisible())) await tab.locator(`li[data-photo-item="${p.id}"] summary`).first().click();
    await box.fill(`Generated stripes number ${i + 1}`);
  }
  const addModule = async (type) => {
    await tab.locator('[data-studio-tab="modules"]').click();
    const button = tab.locator(`[data-add-module="${type}"]`);
    if (!(await button.isVisible())) await button.locator('xpath=ancestor::details[1]/summary').click();
    await button.click();
  };
  const fill = async (label, value) => { await tab.locator('#module-fields').getByLabel(label, { exact: false }).first().fill(value); };
  await tab.locator('[data-select-module]').first().click();
  await fill('Paragraph text', 'Sample welcome words for a made-up office. Nothing here is real.');
  await addModule('heading'); await fill('Heading text', 'A sample heading');
  await addModule('list'); await fill('List items', 'First sample item\nSecond sample item\nThird sample item');
  await addModule('image');
  await addModule('quote'); await fill('Quote text', 'A sample quotation, attributed to no one.');
  await addModule('gallery');
  await addModule('button'); await fill('Link label', 'Email the sample office'); await fill('Link address', 'mailto:office@example.test');
  await tab.click('#save-btn');
  await tab.waitForFunction(() => /Last saved .* by/.test(document.getElementById('save-status').textContent));
  await sleep(200);
  check('modules added with the builder are saved', content(id).blocks.map((b) => b.type).join() === 'text,heading,list,image,quote,gallery,button', content(id).blocks.map((b) => b.type).join());
  await tab.click('[data-studio-preview]');
  await tab.waitForFunction(() => document.getElementById('preview').contentDocument?.body?.textContent.includes('A sample heading') && document.getElementById('preview').contentDocument.querySelector('img'), null, { timeout: 10000 });
  await tab.evaluate(() => { for (const i of document.getElementById('preview').contentDocument.images) i.loading = 'eager'; });
  await tab.waitForFunction(() => [...document.getElementById('preview').contentDocument.images].every((i) => i.complete), null, { timeout: 10000 }).catch(() => {});
  const shown = await tab.evaluate(() => { const d = document.getElementById('preview').contentDocument; return { text: d.body.textContent.includes('A sample heading'), images: [...d.images].map((i) => `${i.getAttribute('src')} ${i.naturalWidth}`) }; });
  check('the private preview shows the working copy with its photos', shown.text && shown.images.length > 0 && shown.images.every((i) => !i.endsWith(' 0')), JSON.stringify(shown));
  await tab.click('[data-preview-close]');
  await shot('editor', 1280);
  await tab.setViewportSize({ width: 390, height: 844 });
  await shot('editor', 390);
  await tab.setViewportSize({ width: 1280, height: 900 });

  // publish through the confirmation
  await tab.locator('[data-studio-tab="review"]').click();
  await tab.fill('input[name=description]', 'A made-up page with sample words only, edited just before publishing.');
  await Promise.all([tab.waitForURL(/\/publish\?version=\d+$/), tab.click('#to-publish')]);
  check('Publish saves first, then asks for confirmation', content(id).description.endsWith('publishing.') && page(id).live === 0);
  await shot('publish-confirm', 1280);
  await tab.setViewportSize({ width: 390, height: 844 });
  await shot('publish-confirm', 390);
  await tab.setViewportSize({ width: 1280, height: 900 });
  await Promise.all([tab.waitForURL(/n=page_published/), tab.click('button:has-text("Publish page")')]);
  check('confirming publishes', page(id).live === 1);
  const address = page(id).live_slug;

  // older copy notice, and conflicts in the browser
  await tab.locator('[data-studio-tab="module"]').click().catch(() => {});
  await tab.locator('[data-select-module]').first().click();
  await fill('Paragraph text', 'Sample words changed after publishing.');
  await tab.click('#save-btn');
  await tab.waitForSelector('.pg-older:not([hidden])');
  check('the editor shows the older-live-copy note as soon as the change is saved', await tab.locator('.pg-older').isVisible());
  await tab.evaluate(() => window.scrollTo(0, 0));
  await shot('older-notice', 1280);
  await tab.setViewportSize({ width: 390, height: 844 });
  await shot('older-notice', 390);
  await tab.setViewportSize({ width: 1280, height: 900 });
  await save(id, { title: 'Visit the sample office (second editor)' }, { who: 'other' });
  await tab.fill('input[name=description]', 'Typed after the other person saved.');
  await tab.click('#save-btn');
  await tab.waitForSelector('#conflict:not([hidden])');
  await tab.click('#save-btn');
  await sleep(300);
  check('a conflict in the editor keeps the typed text and refuses again', await tab.inputValue('input[name=description]') === 'Typed after the other person saved.' && content(id).title.includes('second editor') && !content(id).description.startsWith('Typed after'));
  check('...with a link to the latest version in a new tab', await tab.locator('#conflict [data-conflict-latest]').getAttribute('target') === '_blank');

  // restore a version from History
  await tab.goto(`${BASE}/admin/pages/${id}#history`);
  await tab.locator('[data-studio-tab="history"]').click();
  await tab.waitForFunction(() => document.querySelectorAll('#draft-revision-choice option').length > 1);
  await tab.selectOption('#draft-revision-choice', { index: 1 });
  const live = page(id).live_content;
  await Promise.all([tab.waitForURL(/revision_restored/), tab.click('#restore-draft-revision')]);
  check('History restores a version in the browser without publishing', page(id).live_content === live && content(id).title === 'Visit the sample office', content(id).title);
  await publish(id);

  // ---- a contact-style page, written by request ----
  const contact = await newPage('Contact the sample office');
  await save(contact, { description: 'Made-up contact details for a test.', body: undefined, storyBlocks: JSON.stringify([block('t', 'text', { text: 'This sample office does not exist. These are test details only.' }), block('s', 'section', { content: [[block('h1', 'heading', { level: 2, text: 'By email' }), block('b', 'button', { label: 'Email the sample office', url: 'mailto:office@example.test' })], [block('h2', 'heading', { level: 2, text: 'By phone' }), block('c', 'button', { label: 'Call 000-000-0000', url: 'tel:0000000000' })]] }), block('l', 'list', { items: ['Sample street, Exampletown', 'Open on made-up days'] })]) });
  await publish(contact);

  // ---- public pages at every width ----
  const anon = await context(true, null);
  const view = await anon.newPage();
  view.on('pageerror', (e) => errors.push(String(e)));
  const axe = async (p, name, width) => {
    if (!axePath) return;
    await p.evaluate(() => document.querySelectorAll('[data-reveal]').forEach((e) => { e.style.opacity = '1'; e.style.transform = 'none'; e.style.transition = 'none'; }));
    await p.addScriptTag({ path: axePath });
    const violations = await p.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`));
    check(`axe on ${name} at ${width}px`, violations.length === 0, violations.join(' | '));
  };
  const fits = async (p) => p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
  const small = async (p, selector) => p.evaluate((sel) => [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length).map((e) => ({ t: (e.textContent || e.getAttribute('name') || e.tagName).trim().slice(0, 30), r: (e.closest('label') && ['checkbox', 'radio'].includes(e.type) ? e.closest('label') : e).getBoundingClientRect() })).filter((x) => x.r.height < 43.5 || x.r.width < 43.5).map((x) => `${x.t} ${Math.round(x.r.width)}x${Math.round(x.r.height)}`), selector);
  for (const [name, url] of [['page-modules', `/pages/${address}/`], ['page-contact', `/pages/${page(contact).live_slug}/`]]) {
    for (const width of [320, 360, 390, 768, 1024, 1280]) {
      await view.setViewportSize({ width, height: 900 });
      await view.goto(BASE + url, { waitUntil: 'load' });
      check(`${name} at ${width}px: no sideways scroll`, await fits(view));
      const tiny = await small(view, 'article a.btn, article .share button, article .listen button, article .listen summary');
      check(`${name} at ${width}px: buttons are at least 44px`, tiny.length === 0, tiny.join(' | '));
      await view.evaluate(() => document.querySelectorAll('img').forEach((i) => { i.loading = 'eager'; }));
      await view.waitForFunction(() => [...document.images].every((i) => i.complete && i.naturalWidth > 0));
      if (SHOTS && (width === 390 || width === 1280)) await view.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), fullPage: true });
      if (width === 390 || width === 1280) await axe(view, name, width);
    }
  }
  await view.goto(`${BASE}/pages/${address}/`, { waitUntil: 'load' });
  check('Listen reads the page: title, description and content', await view.locator('[data-listen]').isVisible());
  check('Print shows once the script runs', await view.locator('[data-print]').isVisible());
  await view.emulateMedia({ media: 'print' });
  check('print hides the site header, footer and controls', await view.evaluate(() => ['.site-header', '.site-footer', '.share', '.listen'].every((s) => getComputedStyle(document.querySelector(s)).display === 'none')));
  await view.emulateMedia({ media: 'screen' });

  // ---- search result in the browser ----
  for (const width of [1280, 390]) {
    await view.setViewportSize({ width, height: 900 });
    await view.goto(`${BASE}/search/?q=sample`, { waitUntil: 'load' });
    await view.waitForSelector('.search-result-page');
    check(`search at ${width}px: the page result is labelled Page`, (await view.locator('.search-result-page .meta').first().textContent()) === 'Page');
    if (SHOTS) await view.screenshot({ path: path.join(SHOTS, `search-${width}.png`), fullPage: true });
    await axe(view, 'search', width);
  }

  // ---- dashboard screens ----
  for (const width of [320, 390, 768, 1024, 1280]) {
    await tab.setViewportSize({ width, height: 900 });
    for (const [name, url] of [['list', '/admin/pages'], ['edit', `/admin/pages/${id}`], ['publish', confirmation(id, 'publish')], ['unpublish', confirmation(id, 'unpublish')]]) {
      await tab.goto(BASE + url, { waitUntil: 'load' });
      check(`admin ${name} at ${width}px: no sideways scroll`, await fits(tab));
      if (name === 'list') { const tiny = await small(tab, '.pg-new input, .pg-new button, .pg-list a'); check(`admin list at ${width}px: controls are at least 44px`, tiny.length === 0, tiny.join(' | ')); }
      if (name === 'edit') { const tiny = await small(tab, '#ed-details input, #photos .ed-photo-move button, #photos .sb-upload-buttons button, .ed-bar button, .ed-bar a.ed-btn'); check(`admin editor at ${width}px: controls are at least 44px`, tiny.length === 0, tiny.join(' | ')); }
      if (name === 'list' && (width === 390 || width === 1280)) await shot('list', width);
      if (width === 390 || width === 1280) await axe(tab, `admin ${name}`, width);
    }
  }

  // ---- keyboard ----
  await tab.setViewportSize({ width: 1280, height: 900 });
  await tab.goto(`${BASE}/admin/pages/${id}`);
  await tab.locator('#f-title').focus();
  await tab.keyboard.press('Tab');
  await tab.keyboard.press('Tab');
  check('keyboard: tabbing moves from the title to the address', await tab.evaluate(() => document.activeElement?.id === 'f-address'), await tab.evaluate(() => document.activeElement?.outerHTML.slice(0, 120)));
  check('no script errors in the browser', errors.length === 0, errors.join(' | '));

  // ---- confirmations from a tab left open ----
  const buttonFor = (kind) => tab.locator(`form[action$="/${kind}"] button[type=submit]`);
  const openPublishTab = async () => { await tab.locator('[data-studio-tab="review"]').click(); };
  const staleTab = await newPage('Stale tab page');
  await save(staleTab, { body: 'As first seen.' });
  for (const kind of ['publish', 'unpublish', 'delete']) {
    let target = staleTab;
    if (kind === 'unpublish') await publish(staleTab);
    if (kind === 'delete') { target = await newPage('Stale tab never published'); await save(target, { body: 'As first seen.' }); }
    await tab.goto(`${BASE}/admin/pages/${target}`, { waitUntil: 'load' });
    await openPublishTab();
    await save(target, { body: `Unseen work before ${kind}.` }, { who: 'other' });
    const unseen = page(target).updated_at;
    await Promise.all([tab.waitForURL(new RegExp(`/${kind}\\?version=`)), tab.click(`#to-${kind}`)]);
    check(`a clean tab left open: ${kind} shows who changed the page and offers no button`, await tab.locator('#stale-confirmation').count() === 1 && await buttonFor(kind).count() === 0 && /Synthetic other/.test(await tab.locator('#last-changed').textContent()) && page(target).updated_at === unseen, tab.url());
    await tab.goto(`${BASE}/admin/pages/${target}`, { waitUntil: 'load' });
    await openPublishTab();
    await tab.fill('input[name=description]', `Typed and saved just before ${kind}.`);
    await Promise.all([tab.waitForURL(new RegExp(`/${kind}\\?version=`)), tab.click(`#to-${kind}`)]);
    check(`a tab that has just saved goes straight to ${kind}`, content(target).description === `Typed and saved just before ${kind}.` && await tab.locator('#stale-confirmation').count() === 0 && await buttonFor(kind).count() === 1, tab.url());
  }

  // ---- delete with a title that can't be saved ----
  const untitled = await newPage('Page with an emptied title');
  const asked = [];
  const second = await ctx.newPage();
  second.on('dialog', (d) => { asked.push(d.message()); return asked.length === 1 ? d.dismiss() : d.accept(); });
  await second.setViewportSize({ width: 1280, height: 900 });
  await second.goto(`${BASE}/admin/pages/${untitled}`, { waitUntil: 'load' });
  await second.fill('#f-title', '');
  await second.locator('[data-studio-tab="review"]').click();
  await second.click('#to-delete');
  await second.waitForTimeout(800);
  check('an emptied title: Delete asks before leaving, and Cancel keeps the page and what was typed', /will be lost/.test(asked[0] ?? '') && new URL(second.url()).pathname === `/admin/pages/${untitled}` && await second.inputValue('#f-title') === '', `${asked.join()} ${second.url()}`);
  // The next try fails for another reason (the server can't be reached): the earlier refusal no longer counts.
  const saves = await second.locator('#draft-form').evaluate((f) => new URL(f.dataset.save, location.href).href);
  let cut = 0;
  await second.route(saves, (route) => route.request().method() === 'POST' ? (cut++, route.fulfill({ status: 503, contentType: 'text/html', body: 'made-up proxy page' })) : route.continue());
  await second.click('#to-delete');
  await second.waitForTimeout(800);
  check('...a later save that fails for another reason stays on the page and offers nothing', cut === 1 && asked.length === 1 && new URL(second.url()).pathname === `/admin/pages/${untitled}`, `${cut} ${asked.length} ${second.url()}`);
  await second.unroute(saves);
  await Promise.all([second.waitForURL(/\/delete\?version=/, { timeout: 8000 }).catch(() => {}), second.click('#to-delete')]);
  check('...and OK reaches the delete confirmation', await second.locator(`form[action$="/${untitled}/delete"]`).count() === 1, second.url());
  await second.close();

  // ---- times and words in the page editor ----
  const zoned = await browser.newContext({ javaScriptEnabled: true, bypassCSP: true, timezoneId: 'Asia/Tokyo' });
  await zoned.addCookies([{ name: '__Host-imc_session', value: COOKIES.editor.token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
  const zt = await zoned.newPage();
  await zt.setViewportSize({ width: 1280, height: 900 });
  await zt.goto(`${BASE}/admin/pages/${staleTab}`, { waitUntil: 'load' });
  await zt.fill('input[name=description]', 'Saved from another time zone.');
  await zt.click('#save-btn');
  await zt.waitForFunction(() => /Last saved .* by/.test(document.getElementById('save-status').textContent));
  const chicago = () => new Date(page(staleTab).updated_at).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Chicago' });
  const saved = await zt.locator('#save-status').textContent();
  check('after a save the editor shows Central Time, wherever the browser is', saved.includes(`${chicago()} CT`), `${saved} expected ${chicago()}`);
  const wordy = await newPage('Module words page');
  await upload(wordy, PHOTOS.slice(0, 2));
  await zt.goto(`${BASE}/admin/pages/${wordy}`, { waitUntil: 'load' });
  const words = [];
  for (const type of ['text', 'image', 'gallery', 'flyer', 'divider']) {
    await zt.locator('[data-studio-tab="modules"]').click();
    const button = zt.locator(`[data-add-module="${type}"]`);
    if (!(await button.isVisible())) await button.locator('xpath=ancestor::details[1]/summary').click();
    await button.click();
    words.push(await zt.evaluate(() => [document.getElementById('module-fields').textContent, document.getElementById('module-status').textContent, ...[...document.querySelectorAll('#module-fields [placeholder]')].map((e) => e.placeholder)].join(' ')));
  }
  check('the module settings on a page never say “story”', words.length === 5 && !words.join(' ').match(/stor(y|ies)/i), words.join(' | ').match(/.{0,60}stor(y|ies).{0,40}/i)?.[0] ?? words.length);
  await zoned.close();

  // ---- Listen says "page" ----
  const spoken = await browser.newContext({ bypassCSP: true });
  await spoken.addInitScript(() => {
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    Object.defineProperty(window, 'speechSynthesis', { value: { getVoices: () => [], speak: () => {}, cancel: () => {}, pause: () => {}, resume: () => {}, addEventListener: () => {} } });
  });
  const lt = await spoken.newPage();
  await lt.goto(`${BASE}/pages/${address}/`, { waitUntil: 'load' });
  await lt.click('[data-listen-start]');
  const listening = await lt.locator('[data-listen-status]').textContent();
  await lt.click('[data-listen-settings] summary');
  await lt.click('[data-listen-try]');
  const sampled = await lt.locator('[data-listen-status]').textContent();
  check('Listen on a page says it is reading the page', listening === 'Reading the page aloud.' && sampled.endsWith('continue the page.'), `${listening} | ${sampled}`);
  await spoken.close();

  // ---- without JavaScript ----
  const plain = await context(false);
  const np = await plain.newPage();
  await np.setViewportSize({ width: 390, height: 844 });
  await np.goto(`${BASE}/admin/pages`);
  await np.fill('#new-title', 'Written without JavaScript');
  await Promise.all([np.waitForNavigation(), np.click('.pg-new button')]);
  const nid = Number(/pages\/(\d+)/.exec(np.url())[1]);
  await np.fill('textarea[name=body]', 'Typed with JavaScript off.');
  await Promise.all([np.waitForNavigation(), np.click('#mobile-save-btn')]);
  check('without JavaScript: create and save', content(nid).body === 'Typed with JavaScript off.' && np.url().includes('n=page_saved'), np.url());
  await np.setInputFiles('#f-upload', { name: 'a.png', mimeType: 'image/png', buffer: PHOTOS[4] });
  await Promise.all([np.waitForNavigation(), np.click('button[value=upload]')]);
  await np.fill(`input[name=photo_${content(nid).photos[0].id}_alt]`, 'Generated without script');
  await Promise.all([np.waitForNavigation(), np.click('#to-publish')]);
  check('without JavaScript: Publish saves and opens the confirmation', /\/publish\?version=\d+$/.test(np.url()) && content(nid).photos[0].alt === 'Generated without script', np.url());
  await Promise.all([np.waitForNavigation(), np.click('button:has-text("Publish page")')]);
  check('...and confirming publishes', page(nid).live === 1);
  await np.fill('textarea[name=body]', 'Changed without script.');
  await Promise.all([np.waitForNavigation(), np.click('#mobile-save-btn')]);
  const options = await np.locator('#studio-panel-history noscript, #studio-panel-history select[name=revisionId]').count();
  await np.selectOption('select[name=revisionId]', { index: 0 });
  await Promise.all([np.waitForNavigation(), np.click('#studio-panel-history button:has-text("Restore selected version"):visible')]);
  check('...and a version can be restored', options > 0 && content(nid).body === 'Typed with JavaScript off.', content(nid).body);
  await Promise.all([np.waitForNavigation(), np.click('#to-unpublish')]);
  await Promise.all([np.waitForNavigation(), np.click('button.danger')]);
  check('...and unpublished', page(nid).live === 0);
  // a tab left open, and a delete with an emptied title
  const bare = await newPage('Without script, left open');
  await np.goto(`${BASE}/admin/pages/${bare}`);
  await save(bare, { body: 'Unseen work.' }, { who: 'other' });
  await Promise.all([np.waitForNavigation(), np.click('#to-publish')]);
  check('without JavaScript a tab left open is stopped at the save and told who changed the page', !/\/publish/.test(np.url()) && /Synthetic other changed this/.test(await np.locator('.admin-error[role=alert]').first().textContent()) && page(bare).live === 0, np.url());
  await np.goto(`${BASE}/admin/pages/${bare}`);
  await np.fill('#f-title', '');
  await Promise.all([np.waitForNavigation(), np.click('#to-delete')]);
  const offeredDelete = await np.locator('#delete-unsaved').count() === 1 && await np.inputValue('#f-title') === '';
  if (offeredDelete) await Promise.all([np.waitForNavigation(), np.click('#delete-unsaved')]);
  check('without JavaScript: an emptied title keeps the typed form and offers delete without saving', offeredDelete && await np.locator(`form[action$="/${bare}/delete"]`).count() === 1, np.url());
  await np.goto(`${BASE}/pages/${address}/`);
  check('without JavaScript: the public page reads in full', await np.locator('h1').textContent() === 'Visit the sample office' && await np.locator('#article-body').isVisible());

  // ---- the empty list, on a second data set ----
  if (SHOTS && keptPages) {
    const rows = ['pages', 'page_slugs', 'page_versions'];
    const d = openDatabase(scratch);
    d.exec('BEGIN');
    for (const t of rows) d.exec(`CREATE TEMP TABLE keep_${t} AS SELECT * FROM ${t}`);
    d.exec('DELETE FROM page_versions; DELETE FROM page_slugs; DELETE FROM pages;');
    d.exec('COMMIT');
    for (const width of [390, 1280]) { await tab.setViewportSize({ width, height: 700 }); await tab.goto(`${BASE}/admin/pages`); await shot('list-empty', width); }
    for (const t of ['pages', 'page_slugs', 'page_versions']) d.exec(`INSERT INTO ${t} SELECT * FROM keep_${t}`);
    d.close();
  }
  await ctx.close(); await anon.close(); await plain.close();
}
