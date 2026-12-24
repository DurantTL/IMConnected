#!/usr/bin/env node
// Issue #185: church and school pages. Starts the BUILT server against a throwaway DATA_DIR with invented churches, schools
// and stories (no real names or places, no email sent, no network). With MAIN_DIR=<a built checkout of the release before
// this one> it also proves an unlinked story renders the same <main> as that release, and rolls back to it and forward again.
//   npm run build
//   PORT=5912 [MAIN_DIR=<folder>] [SHOTS=<folder>] [PLAYWRIGHT_ROOT=<folder>] [CHROMIUM_PATH=<browser>] [CHROMIUM_NO_SANDBOX=1] [AXE_JS=<axe.min.js>] node scripts/test-churches.mjs
// Without Playwright the browser checks are skipped; without MAIN_DIR the comparison and rollback are skipped (both say so).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import * as P from '../src/lib/permissions.ts';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 5912);
const BASE = `http://localhost:${PORT}`;
/** The public address baked into the build (canonical links, structured data). */
const SITE = 'https://stories.imadventist.org';
const MAIN_DIR = process.env.MAIN_DIR ? path.resolve(process.env.MAIN_DIR) : '';
const SHOTS = process.env.SHOTS ? path.resolve(process.env.SHOTS) : '';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-churches-'));
const AGENT_TOKEN = 'synthetic-agent-token-' + 'z'.repeat(32);
const PUBLISH_TOKEN = 'synthetic-publish-' + 'p'.repeat(40);
let fails = 0, passes = 0;
const check = (name, ok, extra = '') => { if (ok) passes++; else fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + String(extra).slice(0, 600)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => createHash('sha256').update(b).digest('hex');

// ---- synthetic images ----
const png = (w, h, rgb, claimed) => {
  const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return (~c) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(claimed?.[0] ?? w, 0); head.writeUInt32BE(claimed?.[1] ?? h, 4); head.writeUInt8(8, 8); head.writeUInt8(2, 9);
  // A drawn head and shoulders, so screenshots show the photo is whole.
  const paper = [224, 245, 247];
  const at = (x, y) => (Math.hypot(x - w / 2, y - h * 0.34) < w * 0.22 || Math.hypot((x - w / 2) / 1.5, y - h) < h * 0.4 ? rgb : paper);
  const rows = Array.from({ length: h }, (_, y) => Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, (_, x) => at(x, y)).flat())]));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
};

/** A tall made-up flyer: a navy border that a crop would cut off. */
const FLYER = png(300, 480, [11, 57, 84]);

// ================= data: seeded before any server opens it =================
const open = () => openDatabase(scratch);
const q = (sql, ...a) => { const d = open(); try { return d.prepare(sql).all(...a); } finally { d.close(); } };
const one = (sql, ...a) => q(sql, ...a)[0];
const run = (sql, ...a) => { const d = open(); try { return d.prepare(sql).run(...a); } finally { d.close(); } };
const now = Date.now() - 100_000;
const COOKIES = {};
let tick = 0;
const TITLES = {
  '2026-09-01-picnic': 'Church picnic brings three generations together', '2026-09-02-bake-sale': 'Bake sale helps send children to camp',
  '2026-09-03-choir': 'Choir sings at the harvest supper', '2026-09-04-garden': 'Neighbors share a community garden',
};
const story = (slug, over = {}) => {
  const o = { title: TITLES[slug] ?? 'Synthetic ' + slug, church: 'Example Hills Church', section: 'news', area: 'churches', status: 'live', date: '2026-09-01', body: 'A made-up paragraph about a made-up picnic.', announcement: null, image: null, author: 'Jordan Avery', ...over };
  run("INSERT INTO stories (slug, title, dek, section, area, author, church, date, body, status, source, published_at, updated_at, draft, featured, announcement, image, image_alt) VALUES (?, ?, 'A made-up summary.', ?, ?, ?, ?, ?, ?, ?, 'editor', ?, ?, 0, 0, ?, ?, ?)",
    slug, o.title, o.section, o.area, o.author, o.church, o.date, o.body, o.status, now + tick, now + tick++, o.announcement && JSON.stringify(o.announcement), o.image, o.image ? 'A made-up flyer' : null);
};
const event = (slug, eventDate, over = {}) => story(slug, { announcement: { kind: 'event', ...(eventDate ? { eventDate } : {}), links: [], ...(over.location ? { location: over.location } : {}) }, ...over });
{
  // The database as the release before this one leaves it, so migration 051 meets real rows.
  const d = open();
  runMigrations(d, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')).filter((m) => m.name < '051'));
  d.prepare("INSERT INTO app_state(key,value,updated_at) VALUES('git_adopted_at','synthetic',?)").run(now);
  for (const [who, role, access] of [['admin', 'admin', 'full'], ['editor', 'editor', 'full'], ['section', 'editor', 'section'], ['writer', 'editor', 'contributor']]) {
    const id = Number(d.prepare("INSERT INTO users (email, name, role, status, created_at, updated_at, activated_at, access) VALUES (?, ?, ?, 'active', ?, ?, ?, ?)").run(`${who}-account@example.test`, `Synthetic ${who}`, role, now, now, now, access).lastInsertRowid);
    const token = randomBytes(32).toString('base64url');
    d.prepare('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)').run(sha(token), id, Date.now(), Date.now(), Date.now() + 3600_000, Date.now());
    if (access === 'section') d.prepare("INSERT INTO user_sections (user_id, section) VALUES (?, 'news')").run(id);
    COOKIES[who] = { cookie: `__Host-imc_session=${token}`, id };
  }
  d.close();
}
story('2026-09-01-picnic');
story('2026-09-02-bake-sale', { date: '2026-09-02' });
story('2026-09-03-choir', { date: '2026-09-03', church: 'Sample Valley School' });
story('2026-09-04-garden', { date: '2026-09-04', church: 'Testfield Fellowship' });
// ---- servers ----
const logs = [];
let server;
async function start(dir = ROOT) {
  server = spawn(process.execPath, [path.join(dir, 'dist/server/entry.mjs')], { cwd: dir, env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: scratch, SITE_URL: BASE, AUTH_SECRET: 'synthetic-churches-secret-' + 'x'.repeat(40), TRUST_PROXY: 'true', RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', PUBLISH_TOKEN, AGENT_API_TOKEN: AGENT_TOKEN, TURNSTILE_SECRET_KEY: '', SUBMIT_RATE_LIMIT: '50', NODE_OPTIONS: '--require ' + path.resolve(ROOT, 'scripts/test-dns-preload.cjs') }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => logs.push(String(d)));
  server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { if ((await fetch(BASE + '/admin/login')).status === 200) return; } catch { /* starting */ } await sleep(100); }
  throw new Error('the server did not start: ' + logs.join('').slice(-2000));
}
async function stop() { if (!server) return; const done = new Promise((r) => server.once('exit', r)); server.kill(); await done; server = undefined; }
const cookieOf = (who) => (who ? { Cookie: COOKIES[who].cookie } : {});
const get = async (u, who = null) => { const r = await fetch(BASE + u, { redirect: 'manual', headers: cookieOf(who) }); const buf = Buffer.from(await r.arrayBuffer()); return { status: r.status, text: buf.toString('utf8'), buf, headers: r.headers }; };
const send = async (u, body, { who = 'admin', origin = BASE, accept } = {}) => {
  const r = await fetch(BASE + u, { method: 'POST', redirect: 'manual', headers: { Origin: origin, ...cookieOf(who), ...(accept ? { Accept: accept } : {}) }, body });
  return { status: r.status, text: await r.text(), loc: r.headers.get('location') ?? '' };
};
const form = (fields) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) for (const x of [].concat(v)) f.append(k, x); return f; };
/** What a browser would send if the person just pressed Save again on the returned profile form. */
const resubmit = (html) => {
  const body = html.match(/<form[^>]*class="au-form"[\s\S]*?<\/form>/)[0];
  const f = new FormData();
  const un = (v) => v.replace(/&#34;|&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  for (const [tag] of body.matchAll(/<input[^>]*>/g)) {
    const at = (n) => new RegExp(` ${n}="([^"]*)"`).exec(tag)?.[1];
    if (!at('name') || at('type') === 'file' || (at('type') === 'checkbox' && !/ checked(?=[ />=])/.test(tag))) continue;
    f.append(at('name'), un(at('value') ?? ''));
  }
  for (const [, name, options] of body.matchAll(/<select name="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) f.append(name, un((/<option value="([^"]*)"[^>]* selected/.exec(options) ?? /<option value="([^"]*)"/.exec(options))?.[1] ?? ''));
  for (const [, name, value] of body.matchAll(/<textarea name="([^"]+)"[^>]*>([\s\S]*?)<\/textarea>/g)) f.append(name, un(value));
  f.append('action', 'save');
  return f;
};
const main = (html) => html.match(/<main[\s\S]*<\/main>/)?.[0] ?? '';
const feed = (text) => text.replace(/"generated": "[^"]*"/, '').replace(/<lastBuildDate>[^<]*<\/lastBuildDate>/, '');


const church = (id) => one('SELECT * FROM churches WHERE id = ?', id);
const addChurch = async (name, type = 'church', who = 'admin') => { const r = await send('/admin/churches', form({ name, type }), { who }); return Number(/churches\/(\d+)/.exec(r.loc)?.[1] ?? 0); };
/** Save an entry as the form would: the stored values unless given. */
const saveChurch = (id, fields = {}, who = 'admin') => {
  const c = church(id);
  const all = { version: String(c.updated_at), action: 'save', name: c.name, type: c.type, city: c.city, state: c.state, website: c.website, otherNames: JSON.parse(c.other_names).join('\n'), ...(c.visible ? { visible: '1' } : {}), ...fields };
  for (const k of Object.keys(all)) if (all[k] === undefined) delete all[k];
  return send(`/admin/churches/${id}`, form(all), { who });
};
const draftRow = (id) => one('SELECT * FROM drafts WHERE id = ?', id);
const storyRow = (slug) => one('SELECT * FROM stories WHERE slug = ?', slug);
const editorFields = (id, over = {}) => {
  const d = draftRow(id);
  const f = { version: String(d.updated_at), title: d.title, dek: d.dek, section: d.section, area: d.area, author: d.author, authorTitle: d.author_title, church: d.church, date: d.date, photoCredit: d.photo_credit, body: d.body, ...over };
  for (const k of Object.keys(f)) if (f[k] === undefined) delete f[k];
  return form(f);
};
const saveDraft = (id, over, who = 'editor') => send(`/api/admin/drafts/${id}/save`, editorFields(id, over), { who, accept: 'application/json' });
const publish = (id, who = 'editor') => send(`/api/admin/drafts/${id}/publish`, form({ version: String(draftRow(id).updated_at) }), { who });
async function newDraft(title, over = {}, who = 'editor') {
  const r = await send('/api/admin/drafts/new', form({ kind: 'story' }), { who });
  const id = Number(/drafts\/(\d+)/.exec(r.loc)?.[1] ?? 0);
  const saved = await saveDraft(id, { title, author: 'Jordan Avery', church: 'Example Hills Church', section: 'news', area: 'churches', body: 'A made-up paragraph about a made-up picnic.', ...over }, who);
  if (saved.status !== 200) throw new Error(`could not prepare a draft: ${saved.status} ${saved.text}`);
  return id;
}
async function editLive(slug, who = 'editor') {
  const r = await send('/api/admin/stories/edit', form({ slug }), { who });
  const id = Number(/drafts\/(\d+)/.exec(r.loc)?.[1] ?? 0);
  if (!id) throw new Error(`could not open ${slug} for editing: ${r.status} ${r.loc}`);
  return id;
}
const churchLink = (html) => main(html).match(/<a class="byline-church" href="([^"]+)"/)?.[1] ?? '';
const picker = (html) => html.match(/<div class="ed-church"[\s\S]*?<\/div>/)?.[0] ?? '';
const note = (html) => html.match(/id="church-profile-note"[^>]*>([^<]*)</)?.[1] ?? '';
const cardSlugs = (html) => [...main(html).matchAll(/class="card[^"]*" href="\/stories\/([^"/]+)\/"/g)].map((m) => m[1]);
const linkPage = async (id) => { const r = await get(`/admin/churches/${id}/link`, 'admin'); return { ...r, version: /name="version" value="(\d+)"/.exec(r.text)?.[1], items: [...r.text.matchAll(/name="story" value="([^"]+)"/g)].map((m) => m[1]) }; };
const apply = (id, items, version, who = 'admin') => send(`/admin/churches/${id}/link`, form({ action: 'apply', version, story: items }), { who });
const setStory = (slug, id) => run('UPDATE stories SET church_id = ?, rev = rev + 1 WHERE slug = ?', id, slug);
const listPage = async (query = '') => get('/churches/' + query);
const names = (html) => [...main(html).matchAll(/<li><a href="\/churches\/([^"/]+)\/">/g)].map((m) => m[1]);

let browser;
try {
  // ================= pure rules =================
  {
    const admin = { id: 1, role: 'admin' }, editor = { id: 2, role: 'editor', access: 'full' }, section = { id: 3, role: 'editor', access: 'section', sections: ['news'] }, writer = { id: 4, role: 'editor', access: 'contributor' };
    check('who: administrators and Editors manage entries, nobody else', P.can(admin, 'church.manage') && P.can(editor, 'church.manage') && !P.can(section, 'church.manage') && !P.can(writer, 'church.manage'));
    check('who: only administrators link existing stories', P.can(admin, 'church.link') && !P.can(editor, 'church.link') && !P.can(section, 'church.link') && !P.can(writer, 'church.link'));
    for (const p of ['/admin/churches', '/admin/churches/1', '/admin/churches/1/link']) check(`who: a contributor and a section editor cannot reach ${p}`, !P.mayReachPath(writer, p) && !P.mayReachPath(section, p) && P.mayReachPath(editor, p));
  }

  // ================= the release before: what an unlinked story looks like =================
  const COMPARE = ['/stories/2026-09-01-picnic/', '/stories/2026-09-04-garden/', '/', '/news/', '/news/churches/', '/issues/'];
  const before = {};
  const beforeHtml = {};
  if (MAIN_DIR) {
    await start(MAIN_DIR);
    for (const u of COMPARE) before[u] = main((await get(u)).text);
    before.json = (await get('/stories.json')).text;
    before.rss = (await get('/rss.xml')).text;
    await stop();
    check('main build: the pages to compare with were read', COMPARE.every((u) => before[u].length > 100));
  } else console.log('SKIP  comparison with and rollback to the release before (set MAIN_DIR to its built checkout)');

  const stored = () => JSON.stringify(q('SELECT slug, title, author, church, date, body, updated_at, edited_at, published_at, featured, status, rev FROM stories ORDER BY slug'));
  const untouched = stored();
  await start();
  const applied = q("SELECT name FROM schema_migrations WHERE name >= '051'").map((r) => r.name);
  check('migration 051 applied to a database with stories, and rewrote none of them', applied.join() === '051_churches.sql' && q('SELECT COUNT(*) n FROM stories WHERE church_id IS NULL')[0].n === 4 && stored() === untouched, applied.join());
  check('the list starts empty: no church is seeded or imported', q('SELECT COUNT(*) n FROM churches')[0].n === 0);

  // ================= unlinked stories are exactly as before =================
  if (MAIN_DIR) {
    for (const u of COMPARE) { const after = main((await get(u)).text); check(`<main> of ${u} is byte for byte the release before`, after === before[u], `${after.length} ${before[u].length}`); }
    const [j, x] = [(await get('/stories.json')).text, (await get('/rss.xml')).text];
    check('stories.json and rss.xml are byte for byte the release before', feed(j) === feed(before.json) && feed(x) === feed(before.rss));
  }
  let r = await listPage();
  check('empty list: a useful message, not indexed, with ways onward', r.status === 200 && /No churches or schools are listed yet/.test(r.text) && /href="\/news\/churches\/"/.test(main(r.text)) && /<meta name="robots" content="noindex"/.test(r.text) && !/role="search"/.test(r.text));
  r = await get('/api/churches');
  check('suggestions start empty', r.status === 200 && r.text === '{"entries":[]}', r.text);

  // ================= entries (criterion 1) =================
  const hills = await addChurch('  Example   Hills Church ', 'church', 'editor');
  check('an editor adds an entry from a name and type; it starts hidden with nothing filled in', church(hills)?.name === 'Example Hills Church' && church(hills).visible === 0 && church(hills).slug === 'example-hills-church' && church(hills).city === '' && church(hills).state === '' && church(hills).website === '', JSON.stringify(church(hills)));
  const school = await addChurch('Sample Valley School', 'school'), club = await addChurch('Placeholder Trail Club', 'club');
  const twin1 = await addChurch('Central Sample Church'), twin2 = await addChurch('Central Sample Church');
  const greek = await addChurch('Ωμέγα Δοκιμή');
  check('addresses: two with one name, and a name with no latin letters', church(twin1).slug === 'central-sample-church' && church(twin2).slug === 'central-sample-church-2' && church(greek).slug === 'church', `${church(twin2).slug} ${church(greek).slug}`);
  const count = () => q('SELECT COUNT(*) n FROM churches')[0].n;
  for (const [what, fields] of [['no name', { name: ' \u200b ', type: 'church' }], ['an unknown type', { name: 'Nope', type: 'cathedral' }]]) {
    const n = count();
    const x = await send('/admin/churches', form(fields));
    check(`creating with ${what} is refused`, x.status === 400 && count() === n, `${x.status}`);
  }
  for (const who of ['writer', 'section']) {
    const n = count();
    const statuses = [(await get('/admin/churches', who)).status, (await get(`/admin/churches/${hills}`, who)).status, (await send('/admin/churches', form({ name: 'Forged', type: 'church' }), { who })).status, (await saveChurch(hills, { visible: '1' }, who)).status, (await get(`/admin/churches/${hills}/link`, who)).status];
    check(`${who}: cannot list, open, create, change or link entries`, statuses.every((s) => s === 403) && count() === n && church(hills).visible === 0, statuses.join());
  }
  check('an editor cannot open or use "link existing stories"', (await get(`/admin/churches/${hills}/link`, 'editor')).status === 403 && (await send(`/admin/churches/${hills}/link`, form({ action: 'apply', version: '1', story: '0:x' }), { who: 'editor' })).status === 403);
  check('signed out: entry pages go to sign-in', (await get('/admin/churches')).status === 302);
  check('a cross-origin post is refused', (await send('/admin/churches', form({ name: 'Cross', type: 'church' }), { origin: 'https://elsewhere.example.invalid' })).status === 403 && !one("SELECT 1 x FROM churches WHERE name = 'Cross'"));

  r = await saveChurch(hills, { city: 'Sample City', state: 'IA', website: 'https://example-hills.example.org/' }, 'editor');
  check('details are saved', r.status === 200 && church(hills).city === 'Sample City' && church(hills).state === 'IA' && church(hills).website === 'https://example-hills.example.org/', `${r.status}`);
  for (const [what, fields] of [['an http website', { website: 'http://example.org/' }], ['a website with a password', { website: 'https://a:b@example.org/' }], ['a website with a port', { website: 'https://example.org:444/' }], ['a state not on the list', { state: 'ZZ' }], ['a name over 160 characters', { name: 'n'.repeat(161) }], ['a city over 80', { city: 'c'.repeat(81) }]]) {
    const was = JSON.stringify(church(hills));
    r = await saveChurch(hills, fields);
    check(`${what} is refused, and what was typed stays on screen`, r.status === 400 && JSON.stringify(church(hills)) === was && r.text.includes('admin-error'), `${r.status}`);
  }
  const bad = ['http://example.org/', 'ftp://example.org/', 'javascript:alert(1)', '//example.org/', '/news/', 'example.org', 'https://user:pw@example.org/', 'https://user@example.org/', 'https://example.org:8443/', 'https://192.0.2.7/', 'https://[2001:db8::1]/', 'https://localhost/', 'https://ex\u0430mple.org/', 'https://xn--exmple-cua.org/', 'https://example.org\\@evil.test/', 'https://exa%6Dple.org/', 'https://example.org./', 'https://exam ple.org/', 'https://example.org/"><script>', 'https://2130706433/', 'https://' + 'a'.repeat(300) + '.org/'];
  const accepted = [];
  const keptSite = church(hills).website;
  for (const website of bad) { const x = await saveChurch(hills, { website }); if (x.status !== 400 || church(hills).website !== keptSite) accepted.push(website); }
  check('websites: http, scripts, user names, ports, IP addresses, one-word hosts, look-alike and encoded hosts are all refused', accepted.length === 0, accepted.join(' | '));
  await saveChurch(hills, { website: ' HTTPS://Sample-Valley.example.org/about ' });
  check('websites: a plain https address is kept, and empty clears it', church(hills).website === 'https://sample-valley.example.org/about' && (await saveChurch(hills, { website: '' })).status === 200 && church(hills).website === '', church(hills).website);
  await saveChurch(hills, { website: 'https://example-hills.example.org/' });
  const form1 = (await get(`/admin/churches/${hills}`, 'admin')).text;
  check('types are church, school and club; states start with Iowa and Missouri', [...form1.match(/<select name="type"[\s\S]*?<\/select>/)[0].matchAll(/value="(\w+)"/g)].map((m) => m[1]).join() === 'church,school,club' && /<option value="">Not given<\/option><option value="IA"[^>]*>Iowa<\/option><option value="MO"[^>]*>Missouri</.test(form1));

  // 409: the old version and the typed text stay, and sending it again is refused again.
  const old = church(hills).updated_at;
  await saveChurch(hills, { city: 'Sample City' , website: 'https://example-hills.example.org/welcome' });
  r = await send(`/admin/churches/${hills}`, form({ version: String(old), action: 'save', name: 'Typed Over Name', type: 'church', city: 'Typed Town', state: 'MO', website: '', otherNames: '' }));
  check('a save over someone else’s is a 409 that keeps the old version and the typed text', r.status === 409 && r.text.includes(`name="version" value="${old}"`) && r.text.includes('value="Typed Town"') && r.text.includes('value="Typed Over Name"') && /target="_blank" rel="noopener">Open the latest version/.test(r.text) && church(hills).city === 'Sample City', `${r.status}`);
  const again = await send(`/admin/churches/${hills}`, resubmit(r.text));
  check('pressing Save again on the returned form is refused again', again.status === 409 && church(hills).name === 'Example Hills Church' && church(hills).city === 'Sample City', `${again.status}`);

  // ================= nothing public yet (criterion 3) =================
  const notFound = async (u) => { const x = await get(u); return x.status === 404 && (x.headers.get('cache-control') ?? '').includes('no-store'); };
  check('hidden, unknown and malformed addresses are 404 and never kept', (await Promise.all(['/churches/example-hills-church/', '/churches/nobody-here/', '/churches/A--b/', '/churches/example-hills-church/page/2/', '/churches/example-hills-church/page/02/'].map(notFound))).every(Boolean));
  await saveChurch(hills, { visible: '1' });
  check('shown but with no linked story: still 404, and not on the list', (await notFound('/churches/example-hills-church/')) && !names((await listPage()).text).length);

  // ================= the story editor (criterion 2) =================
  const d1 = await newDraft('Synthetic linked story');
  let ed = await get(`/admin/drafts/${d1}`, 'editor');
  check('a typed church that is an entry’s name is pointed out, and nothing links by itself', /matches “Example Hills Church”/.test(note(ed.text)) && draftRow(d1).church_id === null, note(ed.text));
  check('the church box is tied to its note, which is announced', /id="f-church"[^>]*aria-describedby="church-profile-note"|aria-describedby="church-profile-note"[^>]*id="f-church"/.test(ed.text) && /id="church-profile-note" role="status" aria-live="polite"/.test(ed.text));
  await saveDraft(d1, { churchPage: String(hills), churchPageWas: '' });
  check('choosing an entry links it, and the typed church stays', draftRow(d1).church_id === hills && draftRow(d1).church === 'Example Hills Church');
  await publish(d1);
  const s1 = draftRow(d1).slug;
  check('publishing stores the link on the story', storyRow(s1).church_id === hills && storyRow(s1).church === 'Example Hills Church');
  let page = await get(`/stories/${s1}/`);
  check('the story links its church to the page, and says so in its structured data', churchLink(page.text) === '/churches/example-hills-church/' && page.text.includes(`"sourceOrganization":{"@type":"Organization","name":"Example Hills Church","url":"${SITE}/churches/example-hills-church/"}`), churchLink(page.text));
  r = await get('/churches/example-hills-church/');
  check('the church page is live at once, with its details', r.status === 200 && cardSlugs(r.text).join() === s1 && /<h1>Example Hills Church<\/h1>/.test(main(r.text).replace(/ data-astro-cid-\w+/g, '')) && main(r.text).includes('Church · Sample City, Iowa') && /<a class="church-link" href="https:\/\/example-hills\.example\.org\/welcome" rel="noopener">[^]*?example-hills\.example\.org<\/a>/.test(main(r.text)), main(r.text).slice(0, 600));
  check('title, canonical address and structured data agree', /<title>Example Hills Church \| IMConnected<\/title>/.test(r.text) && r.text.includes(`<link rel="canonical" href="${SITE}/churches/example-hills-church/">`) && r.text.includes('"@type":"ProfilePage"') && r.text.includes('"@type":"Church"') && r.text.includes('"addressLocality":"Sample City"') && r.text.includes('"addressRegion":"IA"'));
  const feeds = (await get('/stories.json')).text + (await get('/rss.xml')).text + (await get('/api/search?q=picnic')).text;
  check('feeds and search say nothing about entries', !/church_id|churchId|churchPage|\/churches\/example/.test(feeds));

  const typed = await newDraft('Synthetic two places story', { church: 'Example Hills and Sample Valley' });
  await saveDraft(typed, { churchPage: String(hills) });
  ed = await get(`/admin/drafts/${typed}`, 'editor');
  check('typed text is never replaced by choosing from the menu, and the editor is told it will not link', draftRow(typed).church === 'Example Hills and Sample Valley' && /does not match “Example Hills Church”/.test(note(ed.text)), note(ed.text));
  await publish(typed);
  check('...and it does not link', !churchLink((await get(`/stories/${draftRow(typed).slug}/`)).text) && !cardSlugs((await get('/churches/example-hills-church/')).text).includes(draftRow(typed).slug));
  const empty = await newDraft('Synthetic empty church box', { church: '' });
  await saveDraft(empty, { churchPage: String(hills) });
  check('choosing with an empty Church box fills the name in', draftRow(empty).church === 'Example Hills Church');
  const spaced = await newDraft('Synthetic invisible character', { church: '  Example Hills\u200b Church ' });
  await saveDraft(spaced, { churchPage: String(hills) });
  await publish(spaced);
  check('spaces and invisible characters do not make another name', churchLink((await get(`/stories/${draftRow(spaced).slug}/`)).text) === '/churches/example-hills-church/');

  // ---- hidden entries and contributors ----
  const secret = await addChurch('Quiet Secret Church');
  await saveChurch(secret, { city: 'Hiddenville' });
  const mine = await newDraft('Synthetic contributor story', { church: 'Quiet Secret Church' }, 'writer');
  let w = await get(`/admin/drafts/${mine}`, 'writer');
  check('a contributor is offered visible entries only, and no hint about a hidden one with the typed name', picker(w.text).includes('Example Hills Church') && note(w.text) === '' && !w.text.includes('quiet-secret') && !w.text.includes('Hiddenville') && !picker(w.text).includes(`value="${secret}"`), note(w.text));
  const attempt = async (value) => { const x = await saveDraft(mine, { churchPage: value }, 'writer'); const body = JSON.parse(x.text); delete body.updatedAt; delete body.savedAt; return { status: x.status, body: JSON.stringify(body), stored: draftRow(mine).church_id }; };
  const forgedHidden = await attempt(String(secret)), forgedMissing = await attempt('999999'), forgedText = await attempt('1 OR 1=1');
  check('a forged hidden id, a missing one and nonsense are answered alike and change nothing', forgedHidden.stored === null && forgedMissing.stored === null && forgedText.stored === null && forgedHidden.status === forgedMissing.status && forgedHidden.body === forgedMissing.body, JSON.stringify([forgedHidden, forgedMissing]));
  run('UPDATE drafts SET church_id = ? WHERE id = ?', secret, mine);
  w = await get(`/admin/drafts/${mine}`, 'writer');
  check('a draft an editor linked to a hidden entry says nothing about it to the contributor', note(w.text) === '' && !w.text.includes('Hiddenville') && !picker(w.text).includes(`value="${secret}"`) && !/hidden, so readers/.test(w.text), note(w.text));
  await saveDraft(mine, { churchPage: '' }, 'writer');
  await saveDraft(mine, { churchPage: '', churchPageWas: '' }, 'writer');
  check('...and their saves keep it', draftRow(mine).church_id === secret);
  const forEditor = await get(`/admin/drafts/${mine}`, 'editor');
  check('an editor is told the entry is hidden', /This entry is hidden, so readers see no link/.test(note(forEditor.text)), note(forEditor.text));

  // ---- a tab opened before someone else linked or showed an entry ----
  const staleDraft = await newDraft('Synthetic stale tab', { church: 'Quiet Secret Church' }, 'writer');
  // (An empty value is written as a bare `value`.)
  const offered = /name="churchPageWas" value(?:="(\d*)")?/.exec((await get(`/admin/drafts/${staleDraft}`, 'writer')).text)?.map((m) => m ?? '')[1];
  run('UPDATE drafts SET church_id = ? WHERE id = ?', secret, staleDraft);
  await saveChurch(secret, { visible: '1' });
  await saveDraft(staleDraft, { churchPage: '', churchPageWas: offered }, 'writer');
  await saveDraft(staleDraft, { churchPage: '', churchPageWas: offered, title: 'Saved twice' }, 'writer');
  check('a stale tab never removes a link its user was not shown, on the first save or a later one', offered === '' && draftRow(staleDraft).church_id === secret && draftRow(staleDraft).title === 'Saved twice', `${offered} ${draftRow(staleDraft).church_id}`);
  const before409 = draftRow(staleDraft).updated_at;
  await saveDraft(staleDraft, { title: 'Someone else saved' });
  r = await saveDraft(staleDraft, { version: String(before409), churchPage: String(hills), churchPageWas: '' }, 'writer');
  check('a save over a newer version sets no link', r.status === 409 && draftRow(staleDraft).church_id === secret, `${r.status}`);
  await saveDraft(staleDraft, { churchPage: '', churchPageWas: String(secret) }, 'writer');
  check('...while removing a link that was shown works', draftRow(staleDraft).church_id === 0);
  const oldForm = await newDraft('Synthetic older tab', {});
  await saveDraft(oldForm, { churchPage: String(hills) });
  await saveDraft(oldForm, { title: 'No church menu in this form' });
  check('a form without the menu keeps the link', draftRow(oldForm).church_id === hills);
  await saveChurch(secret, { visible: undefined });

  // ---- other names reach only people who manage entries ----
  await saveChurch(hills, { otherNames: 'Hills Private-Nickname' });
  for (const who of ['writer', 'section']) {
    const own = await newDraft(`Synthetic ${who} nickname story`, { church: 'Hills Private-Nickname', churchPage: String(hills) }, who);
    const view = await get(`/admin/drafts/${own}`, who);
    check(`${who}: the editor page carries no other name (except the church they typed)`, !view.text.includes('data-names') && !picker(view.text).includes('Private-Nickname'), picker(view.text));
    const x = JSON.parse((await saveDraft(own, {}, who)).text);
    check(`${who}: the server decides the note, and no name is sent`, x.church?.note === '' && x.church.offered === String(hills) && !JSON.stringify(x).includes('Private-Nickname'), JSON.stringify(x.church));
  }
  check('the public page does not list other names', !(await get('/churches/example-hills-church/')).text.includes('Private-Nickname'));
  await saveChurch(hills, { otherNames: '' });

  // ---- revisions ----
  const d2 = await newDraft('Synthetic revision story');
  const revs = () => q('SELECT id, payload FROM draft_revisions WHERE draft_id = ? ORDER BY id', d2);
  await saveDraft(d2, { title: 'With a link', churchPage: String(hills) });
  await saveDraft(d2, { title: 'Later' });
  const noLink = revs().reverse().find((x) => JSON.parse(x.payload).fields.churchId === 0);
  const withLink = revs().reverse().find((x) => JSON.parse(x.payload).fields.churchId === hills);
  const restore = (rev) => fetch(`${BASE}/api/admin/drafts/${d2}/revisions`, { method: 'POST', headers: { Origin: BASE, ...cookieOf('editor'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ version: String(draftRow(d2).updated_at), revisionId: String(rev) }) }).then(async (x) => ({ status: x.status, text: await x.text() }));
  r = await restore(noLink.id);
  check('restoring a revision with no church page removes a later one', r.status === 200 && draftRow(d2).church_id === 0, `${r.status} ${draftRow(d2).church_id}`);
  await restore(withLink.id);
  check('restoring a revision with one brings it back', draftRow(d2).church_id === hills, String(draftRow(d2).church_id));
  const aged = revs()[0];
  run('UPDATE draft_revisions SET payload = ? WHERE id = ?', (() => { const p = JSON.parse(aged.payload); delete p.fields.churchId; p.fields.title = 'From before church pages'; return JSON.stringify(p); })(), aged.id);
  r = await restore(aged.id);
  check('restoring a revision saved before church pages keeps the current link', r.status === 200 && draftRow(d2).title === 'From before church pages' && draftRow(d2).church_id === hills, `${r.status} ${draftRow(d2).church_id}`);

  // ---- every other writer keeps the link and none can set it ----
  const keep = '2026-09-02-bake-sale';
  setStory(keep, hills);
  await send('/admin/bulk', form({ action: 'editstory', step: 'run', slug: keep, tick_date: '1', e_date: '2026-09-02', tick_featured: '1', e_featured: 'on' }), { who: 'admin' });
  check('bulk edit keeps it', storyRow(keep).featured === 1 && storyRow(keep).church_id === hills, JSON.stringify([storyRow(keep).featured, storyRow(keep).church_id]));
  const studio = (title) => fetch(BASE + '/api/publish', { method: 'POST', headers: { Authorization: `Bearer ${PUBLISH_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ newsletter: { name: 'N', issueDate: '2026-10-19' }, stories: [{ ref: 'a', title, section: 'news', area: 'conference', author: 'Jordan Avery', church: 'Example Hills Church', churchId: hills, churchPage: String(hills), body: 'Made-up Studio text, plain.' }] }) }).then((x) => x.json());
  const made = await studio('Studio Church Story');
  const studioSlug = one("SELECT slug FROM stories WHERE title = 'Studio Church Story'")?.slug;
  check('Studio cannot set a link', made.ok === true && storyRow(studioSlug).church_id === null, JSON.stringify(made));
  setStory(studioSlug, hills);
  await studio('Studio Church Story');
  check('a Studio republish keeps it (it shows only while the church still matches)', storyRow(studioSlug).church_id === hills && !!churchLink((await get(`/stories/${studioSlug}/`)).text) === (storyRow(studioSlug).church === 'Example Hills Church'), `${storyRow(studioSlug).church}`);

  const agent = (endpoint, body) => fetch(BASE + endpoint, { method: 'POST', headers: { Authorization: `Bearer ${AGENT_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (x) => ({ status: x.status, data: await x.json().catch(() => ({})) }));
  const agentBody = { title: 'Agent made-up story', section: 'news', area: 'conference', author: 'Jordan Avery', church: 'Example Hills Church', body: 'A made-up paragraph from a pretend agent, long enough to pass.'.repeat(2), sourceUrl: 'https://example.test/post/1' };
  let a = await agent('/api/agent/stories', { ...agentBody, churchId: hills, churchPage: String(hills) });
  const agentDraft = one("SELECT * FROM drafts WHERE title = 'Agent made-up story'");
  check('the agent cannot set a link when creating or updating', !agentDraft || agentDraft.church_id === null, `${a.status} ${JSON.stringify(a.data)}`);
  a = await agent('/api/agent/stories', agentBody);
  check('...even when the church it types is an entry’s name', one("SELECT church_id FROM drafts WHERE title = 'Agent made-up story'")?.church_id === null, `${a.status}`);
  const agentId = one("SELECT id FROM drafts WHERE title = 'Agent made-up story'")?.id;
  check('the agent’s read-back says nothing about entries', !JSON.stringify(await fetch(`${BASE}/api/agent/stories/${agentId}`, { headers: { Authorization: `Bearer ${AGENT_TOKEN}` } }).then((x) => x.json())).match(/churchId|church_id|churchPage|example-hills-church/));
  a = await agent('/api/agent/stories/reopen', { slug: keep, requestId: 'churches-reopen-0001', changes: { churchId: hills } });
  check('...nor through reopen changes (refused as an unknown field)', a.status === 400 && a.data.error === 'bad_field', JSON.stringify(a.data));
  a = await agent('/api/agent/stories/reopen', { slug: keep, requestId: 'churches-reopen-0002', changes: { title: 'Bake sale raises money for camp' } });
  const copy = one('SELECT * FROM drafts WHERE slug = ?', keep);
  check('a reopened draft carries the story’s link', a.status === 201 && copy.church_id === hills, `${a.status} ${copy?.church_id}`);
  await publish(copy.id);
  check('...and publishing keeps it', storyRow(keep).church_id === hills && storyRow(keep).title === 'Bake sale raises money for camp');
  const imp = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-churches-import-'));
  fs.writeFileSync(path.join(imp, '2026-08-01-archive.md'), '---\ntitle: "Looking back at the spring workday"\ndek: "x"\nsection: news\narea: churches\nauthor: "Jordan Avery"\nchurch: "Example Hills Church"\ndate: 2026-08-01\n---\nMade-up archive text.\n');
  const runImport = () => new Promise((resolve) => { const c = spawn(process.execPath, ['scripts/import-git-stories.mjs', '--dir', imp, '--public', imp, '--apply'], { env: { ...process.env, DATA_DIR: scratch }, stdio: ['ignore', 'pipe', 'pipe'] }); let out = ''; c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (out += d)); c.on('exit', (code) => resolve({ code, out })); });
  await runImport();
  check('the import script links nothing', storyRow('2026-08-01-archive')?.church_id === null);
  setStory('2026-08-01-archive', hills);
  fs.appendFileSync(path.join(imp, '2026-08-01-archive.md'), 'One more made-up line.\n');
  const second = await runImport();
  check('...and keeps a link when it updates a story', second.code === 0 && storyRow('2026-08-01-archive').body.includes('One more') && storyRow('2026-08-01-archive').church_id === hills, second.out);
  fs.rmSync(imp, { recursive: true, force: true });

  // ================= linking existing stories (criterion 5) =================
  const casey = await addChurch('Rowan Test Church');
  await saveChurch(casey, { visible: '1', otherNames: 'Rowan SDA' });
  story('link-exact', { church: 'Rowan Test Church', date: '2026-07-05' });
  story('link-spaces', { church: '  Rowan Test Church ', date: '2026-07-04' });
  story('link-other', { church: 'Rowan SDA', date: '2026-07-03' });
  story('link-longer', { church: 'Rowan Test Church Annex' });
  story('link-case', { church: 'rowan test church' });
  story('link-two', { church: 'Rowan Test Church and Friends' });
  story('link-off', { church: 'Rowan Test Church', status: 'unpublished' });
  story('link-taken', { church: 'Rowan Test Church' });
  setStory('link-taken', hills);
  story('link-open', { church: 'Rowan Test Church' });
  const openOne = await editLive('link-open');
  // The private contact church is another thing: a match there is never used.
  story('link-private', { church: 'Somewhere Else' });
  const privateDraft = await newDraft('Synthetic private contact', { church: 'Somewhere Else' });
  run("UPDATE drafts SET submitter_church = 'Rowan Test Church', slug = 'link-private', status = 'published' WHERE id = ?", privateDraft);
  check('nothing is linked automatically', q('SELECT COUNT(*) n FROM stories WHERE church_id = ?', casey)[0].n === 0 && (await get('/churches/rowan-test-church/')).status === 404);
  let lp = await linkPage(casey);
  check('preview: exactly the names, ticked; near misses and the submitter’s church are not used', lp.items.map((v) => v.split(':')[1]).join() === 'link-exact,link-spaces,link-other' && /checked/.test(lp.text) && !/link-longer|link-case|link-two|link-private/.test(main(lp.text)), lp.items.join());
  check('preview: says what is skipped and why', /Skipped \(3\)/.test(lp.text) && /Not on the site/.test(lp.text) && /another church or school/.test(lp.text) && /open draft/.test(lp.text));
  check('a preview changes nothing', q('SELECT COUNT(*) n FROM stories WHERE church_id = ?', casey)[0].n === 0);
  const freeze = () => JSON.stringify(q('SELECT slug, title, author, church, date, body, updated_at, edited_at, published_at, featured, status FROM stories ORDER BY slug'));
  const order = async () => cardSlugs((await get('/news/')).text).join();
  const frozen = freeze(), ordered = await order(), revBefore = storyRow('link-exact').rev;
  run('UPDATE stories SET rev = rev + 1 WHERE slug = ?', 'link-spaces');
  r = await apply(casey, lp.items, lp.version);
  check('apply: each story is checked again at its revision; a changed one is skipped', r.status === 200 && /Linked 2 stories\./.test(r.text) && /Changed since the preview/.test(r.text) && storyRow('link-exact').church_id === casey && storyRow('link-spaces').church_id === null, r.text.match(/admin-ok[^>]*>([^<]*)/)?.[1]);
  check('linking bumps rev, and changes no text, church, date, order, updated_at or edited_at', storyRow('link-exact').rev === revBefore + 1 && freeze() === frozen && (await order()) === ordered);
  check('linked stories show at once on the page', cardSlugs((await get('/churches/rowan-test-church/')).text).join() === 'link-exact,link-other', cardSlugs((await get('/churches/rowan-test-church/')).text).join());
  lp = await linkPage(casey);
  await saveChurch(casey, { city: 'Changed meanwhile' });
  r = await apply(casey, lp.items, lp.version);
  check('an entry changed since the preview links nothing', r.status === 409 && storyRow('link-spaces').church_id === null);
  lp = await linkPage(casey);
  await apply(casey, lp.items, lp.version);
  r = await apply(casey, ['0:link-exact', '0:link-longer', 'x:link-case'], (await linkPage(casey)).version);
  check('forged items link nothing', storyRow('link-longer').church_id === null && storyRow('link-case').church_id === null && storyRow('link-spaces').church_id === casey);
  run("UPDATE drafts SET status = 'rejected', rejected_at = ? WHERE id = ?", Date.now(), openOne);
  const batches = () => q("SELECT id FROM profile_link_batches WHERE kind = 'church' AND profile_id = ? ORDER BY id", casey).map((b) => b.id);
  const first = batches()[0];
  r = await send(`/admin/churches/${casey}/link`, form({ action: 'undo', batch: String(first) }), { who: 'editor' });
  check('an editor cannot undo', r.status === 403 && storyRow('link-exact').church_id === casey);
  run('UPDATE stories SET rev = rev + 1 WHERE slug = ?', 'link-other'); // changed since that step
  r = await send(`/admin/churches/${casey}/link`, form({ action: 'undo', batch: String(first) }));
  check('undo takes back that step, leaves a story changed since and says how many', /Unlinked 1 story\./.test(r.text) && /1 story was changed since that step/.test(r.text) && storyRow('link-exact').church_id === null && storyRow('link-other').church_id === casey && storyRow('link-spaces').church_id === casey && freeze() === JSON.stringify(q('SELECT slug, title, author, church, date, body, updated_at, edited_at, published_at, featured, status FROM stories ORDER BY slug')), r.text.match(/admin-ok[^>]*>([^<]*)/)?.[1]);
  check('a step cannot be undone twice', (await send(`/admin/churches/${casey}/link`, form({ action: 'undo', batch: String(first) }))).status === 409);
  check('linking and undo are audited with counts, not names', q("SELECT detail FROM audit_log WHERE action IN ('church.link','church.link_undo')").every((x) => !/Rowan/.test(x.detail ?? '')) && q("SELECT COUNT(*) n FROM audit_log WHERE action = 'church.link_undo'")[0].n === 1);
  check('earlier linking is shown in Central Time', /linked \w{3}, \w{3} \d+, \d{4}, [\d:]+\s[AP]M C[SD]T/.test((await linkPage(casey)).text));
  story('twin-story', { church: 'Central Sample Church' });
  await saveChurch(twin1, { city: 'North Testburg', state: 'IA', visible: '1' });
  await saveChurch(twin2, { city: 'South Testburg', state: 'MO', visible: '1' });
  lp = await linkPage(twin1);
  check('two entries with one name: the page says so and ticks nothing', /Another entry uses one of these names/.test(lp.text) && /South Testburg, Missouri/.test(lp.text) && !/name="story"[^>]*checked/.test(lp.text) && lp.items.length === 1);

  // ================= deleting and hiding (criterion 7) =================
  r = await saveChurch(hills, { action: 'delete' });
  check('an entry in use cannot be deleted', r.status === 409 && !!church(hills) && /can’t be deleted/.test(r.text), `${r.status}`);
  r = await saveChurch(greek, { action: 'delete' }, 'editor');
  check('an unused one can', r.status === 303 && !church(greek), `${r.status}`);
  const greek2 = await addChurch('Ωμέγα Δοκιμή');
  check('its address is not given to another entry', church(greek2).slug === 'church-2', church(greek2).slug);
  await get('/churches/example-hills-church/');
  check('pages are cached', (await get('/churches/example-hills-church/')).headers.get('x-page-cache') === 'hit' && (await listPage()).headers.get('x-page-cache') !== null && (await listPage()).headers.get('x-page-cache') === 'hit');
  await saveChurch(hills, { visible: undefined });
  check('hiding clears the cache: page 404, link gone, not listed, not suggested', (await notFound('/churches/example-hills-church/')) && !churchLink((await get(`/stories/${s1}/`)).text) && !names((await listPage()).text).includes('example-hills-church') && !(await get('/api/churches')).text.includes('Example Hills'));
  await saveChurch(hills, { visible: '1' });
  check('showing it again brings all of that back', (await get('/churches/example-hills-church/')).status === 200 && !!churchLink((await get(`/stories/${s1}/`)).text));
  await saveChurch(hills, { name: 'Example Hills Congregation' });
  check('a rename without keeping the old name unlinks the stories until it is added', (await notFound('/churches/example-hills-church/')) && !churchLink((await get(`/stories/${s1}/`)).text));
  await saveChurch(hills, { name: 'Example Hills Church' });

  // ================= events, paging and flyers (criterion 3) =================
  const many = await addChurch('Paging Sample Church');
  await saveChurch(many, { visible: '1', state: 'IL', city: 'Borderton' });
  const chicago = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
  const today = chicago();
  const yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
  fs.mkdirSync(path.join(scratch, 'media', 'stories', 'flyer'), { recursive: true });
  fs.writeFileSync(path.join(scratch, 'media', 'stories', 'flyer', `${sha(FLYER)}.png`), FLYER);
  const flyerUrl = `/media/stories/flyer/${sha(FLYER)}.png`;
  event('ev-far', '2031-05-02', { church: 'Paging Sample Church', title: 'Spring weekend far ahead', image: flyerUrl, location: 'Sample Hall' });
  event('ev-today', today, { church: 'Paging Sample Church', title: 'Supper this evening' });
  event('ev-soon', '2031-01-09', { church: 'Paging Sample Church', title: 'Winter concert' });
  event('ev-past', yesterday, { church: 'Paging Sample Church', title: 'Yesterday’s workday', date: '2024-03-01' });
  event('ev-undated', '', { church: 'Paging Sample Church', title: 'Fellowship meal, date to follow' });
  for (let i = 1; i <= 41; i++) story(`page-${String(i).padStart(2, '0')}`, { church: 'Paging Sample Church', date: `2025-${String(Math.ceil(i / 28)).padStart(2, '0')}-${String(((i - 1) % 28) + 1).padStart(2, '0')}` });
  run("UPDATE stories SET church_id = ?, rev = rev + 1 WHERE church = 'Paging Sample Church'", many);
  await saveChurch(many, { city: 'Border Town' }); // clears the page cache
  const p1 = await get('/churches/paging-sample-church/'), p2 = await get('/churches/paging-sample-church/page/2/'), p3 = await get('/churches/paging-sample-church/page/3/');
  const all = [p1, p2, p3].flatMap((x) => cardSlugs(x.text));
  check('20 a page, every item exactly once, nothing past the last page', cardSlugs(p1.text).length === 20 && cardSlugs(p2.text).length === 20 && cardSlugs(p3.text).length === 6 && new Set(all).size === 46 && (await notFound('/churches/paging-sample-church/page/4/')), `${all.length} ${new Set(all).size}`);
  check('upcoming events come first, soonest first, today included, undated last', cardSlugs(p1.text).slice(0, 4).join() === 'ev-today,ev-soon,ev-far,ev-undated' && /Coming up/.test(main(p1.text)), cardSlugs(p1.text).slice(0, 5).join());
  check('a past event is an ordinary story, in date order', !cardSlugs(p1.text).includes('ev-past') && all.includes('ev-past') && !/Coming up/.test(main(p2.text)));
  check('an event shows its date and place', main(p1.text).includes('May 2, 2031 · Sample Hall') && main(p1.text).includes('Event date to be announced') && main(p1.text).includes('Event date: May 2, 2031'));
  const flyerCard = main(p1.text).match(/href="\/stories\/ev-far\/"[\s\S]*?<\/a>/)?.[0] ?? '';
  check('a flyer is shown whole, never cropped', /data-fit="contain"/.test(flyerCard), flyerCard.slice(0, 300));
  check('page 1 lives at the plain address; numbering is canonical; rel links are set', (await get('/churches/paging-sample-church/page/1/')).status === 301 && p2.text.includes(`<link rel="canonical" href="${SITE}/churches/paging-sample-church/page/2/">`) && p2.text.includes(`rel="prev" href="${SITE}/churches/paging-sample-church/"`) && /<title>Paging Sample Church — page 2 \| IMConnected<\/title>/.test(p2.text) && />Previous<\/a>/.test(p2.text) && />Next<\/a>/.test(p2.text));
  check('a neighbouring state does not break the page', p1.status === 200 && main(p1.text).includes('Church · Border Town, Illinois'));

  // ================= /churches/ (criterion 4) =================
  await saveChurch(school, { visible: '1', city: 'Sample Valley', state: 'MO' });
  setStory('2026-09-03-choir', school);
  await saveChurch(club, { visible: '1' });
  story('club-story', { church: 'Placeholder Trail Club' });
  setStory('club-story', club);
  await saveChurch(school, { city: 'Sample Valley' });
  await saveChurch(school, { website: 'https://sample-valley.example.org/' });
  r = await listPage();
  const states = [...main(r.text).matchAll(/<h2 id="state-[^"]*">([^<]*)<\/h2>/g)].map((m) => m[1]);
  check('grouped by state: Iowa, Missouri, other states, then none given', states.join() === 'Iowa,Missouri,Illinois,Other places', states.join());
  check('only visible entries with stories are listed', ['example-hills-church', 'sample-valley-school', 'placeholder-trail-club', 'paging-sample-church'].every((s) => names(r.text).includes(s)) && !names(r.text).includes('quiet-secret-church') && !names(r.text).includes('central-sample-church') && !r.text.includes('Hiddenville'), names(r.text).join());
  check('the list is indexable, cached, and shows no counts', !/noindex/.test(r.text) && r.headers.get('cache-control').includes('public') && !/\d+ (live )?stor(y|ies)/.test(main(r.text)));
  const search = async (text) => listPage('?q=' + encodeURIComponent(text));
  r = await search('sample valley');
  check('search by name or city, without JavaScript (a plain GET)', /<form[^>]*method="get" action="\/churches\/"/.test(r.text) && names(r.text).join() === 'sample-valley-school' && /1 match for/.test(r.text), names(r.text).join());
  check('search by state and type', names((await search('missouri school')).text).join() === 'sample-valley-school' && names((await search('BORDER town')).text).join() === 'paging-sample-church');
  check('a search is never cached or indexed, and its canonical address is the list', r.headers.get('cache-control') === 'no-store' && !r.headers.get('x-page-cache') && /noindex/.test(r.text) && r.text.includes(`<link rel="canonical" href="${SITE}/churches/">`));
  const again2 = await search('sample valley');
  const plain = await listPage();
  check('...and never fills the cache or changes the plain list', !again2.headers.get('x-page-cache') && plain.headers.get('x-page-cache') === 'hit' && names(plain.text).length === 5);
  r = await search('<script>alert(1)</script>" onfocus="x');
  check('a hostile search is escaped and finds nothing', r.status === 200 && /value="<script>alert\(1\)<\/script>&quot; onfocus=&quot;x"/.test(r.text) && !r.text.replace(/ value="[^"]*"/g, '').includes('<script>alert(1)') && !r.text.includes('" onfocus="x') && /Nothing matches/.test(r.text) && /Show all/.test(r.text), `${r.status} ${main(r.text).slice(0, 700)}`);
  r = await search('z'.repeat(5000));
  check('a very long search is bounded', r.status === 200 && !r.text.includes('z'.repeat(81)));
  r = await search('quiet secret');
  check('hidden entries are not found', !names(r.text).length && /Nothing matches/.test(r.text));

  // ================= suggestions and the submit form (criterion 6) =================
  r = await get('/api/churches');
  let entries = JSON.parse(r.text).entries;
  check('suggestions: visible names only, with a place only to tell two apart', JSON.stringify(entries) === JSON.stringify([{ name: 'Central Sample Church', detail: 'North Testburg, IA' }, { name: 'Central Sample Church', detail: 'South Testburg, MO' }, { name: 'Example Hills Church' }, { name: 'Paging Sample Church' }, { name: 'Placeholder Trail Club' }, { name: 'Rowan Test Church' }, { name: 'Sample Valley School' }]), r.text);
  check('suggestions carry no ids, addresses, counts, hidden entries or people', !/"id"|slug|count|Quiet|Hiddenville|Jordan|account@|Nickname|Rowan SDA/.test(r.text) && Object.keys(JSON.parse(r.text)).join() === 'entries');
  check('suggestions are cached like a page', (await get('/api/churches')).headers.get('x-page-cache') === 'hit' && r.headers.get('cache-control').includes('public') && (await send('/api/churches', form({}), {})).status === 405);
  const submit = async (churchName, title) => {
    const f = form({ kind: 'story', name: 'Pat Synthetic', email: 'pat.synthetic@e2e-mail.com', church: churchName, section: 'news', area: 'churches', title, body: 'A made-up report about a made-up gathering. '.repeat(8), consent: 'yes', website: '', t: String(Date.now() - 10_000), churchPage: String(hills), churchId: String(hills) });
    const x = await fetch(BASE + '/api/submit', { method: 'POST', headers: { Origin: BASE, Accept: 'application/json' }, body: f });
    return x.status;
  };
  const okExact = await submit('Example Hills Church', 'Synthetic form story'), okFree = await submit('A place nobody listed', 'Synthetic free text story');
  const sub = one("SELECT * FROM drafts WHERE title = 'Synthetic form story'");
  check('the public form takes a listed name or any text, and never links by itself', okExact === 200 && okFree === 200 && sub.church === 'Example Hills Church' && sub.church_id === null && one("SELECT church, church_id FROM drafts WHERE title = 'Synthetic free text story'").church_id === null, `${okExact} ${okFree}`);
  ed = await get(`/admin/drafts/${sub.id}`, 'editor');
  check('the editor is asked to confirm the match', /matches “Example Hills Church”/.test(note(ed.text)), note(ed.text));
  run("UPDATE drafts SET church = 'Somewhere Unlisted', submitter_church = 'Example Hills Church' WHERE id = ?", sub.id);
  check('the submitter’s church is never matched', note((await get(`/admin/drafts/${sub.id}`, 'editor')).text) === '');

  // ================= linking churches and authors never spoils each other's undo =================
  const addAuthor = async (name) => { const x = await send('/admin/authors', form({ name })); return Number(/authors\/(\d+)/.exec(x.loc)?.[1] ?? 0); };
  const linkAll = async (kind, id) => { const page = (await get(`/admin/${kind}/${id}/link`, 'admin')).text; return send(`/admin/${kind}/${id}/link`, form({ action: 'apply', version: /name="version" value="(\d+)"/.exec(page)?.[1], story: [...page.matchAll(/name="story" value="([^"]+)"/g)].map((m) => m[1]) })); };
  const lastStep = (kind, id) => q('SELECT MAX(id) AS id FROM profile_link_batches WHERE kind = ? AND profile_id = ?', kind === 'authors' ? 'author' : 'church', id)[0].id;
  const undoStep = async (kind, id, batch) => (await send(`/admin/${kind}/${id}/link`, form({ action: 'undo', batch: String(batch) }))).text.match(/admin-(?:ok|error)"[^>]*>([^<]*)/)?.[1] ?? '';
  const linksOf = (slugs) => slugs.map((slug) => { const x = storyRow(slug); return `${x.author_id ? 'a' : '-'}${x.church_id ? 'c' : '-'}`; }).join(' ');
  /** A writer and a church of their own, with four stories by the writer, the first `both` of them at that church. */
  const pair = async (name, both = 2) => {
    const writerId = await addAuthor(`${name} Writer`), churchId = await addChurch(`${name} Undo Church`);
    const slugs = [1, 2, 3, 4].map((n) => `undo-${name.toLowerCase()}-${n}`);
    slugs.forEach((slug, i) => story(slug, { author: `${name} Writer`, church: i < both ? `${name} Undo Church` : 'Elsewhere', date: `2024-02-0${i + 1}` }));
    return { writerId, churchId, slugs };
  };
  const clean = (message, n) => message === `Unlinked ${n} ${n === 1 ? 'story' : 'stories'}.`;

  let t = await pair('Alpha');
  await linkAll('authors', t.writerId); await linkAll('churches', t.churchId);
  let said = await undoStep('authors', t.writerId, lastStep('authors', t.writerId));
  check('authors then churches: the author step undoes completely', clean(said, 4) && linksOf(t.slugs) === '-c -c -- --', `${said} ${linksOf(t.slugs)}`);
  said = await undoStep('churches', t.churchId, lastStep('churches', t.churchId));
  check('...and then the church step too', clean(said, 2) && linksOf(t.slugs) === '-- -- -- --', `${said} ${linksOf(t.slugs)}`);
  t = await pair('Bravo');
  await linkAll('churches', t.churchId); await linkAll('authors', t.writerId);
  said = await undoStep('churches', t.churchId, lastStep('churches', t.churchId));
  check('churches then authors: the church step undoes completely', clean(said, 2) && linksOf(t.slugs) === 'a- a- a- a-', `${said} ${linksOf(t.slugs)}`);
  said = await undoStep('authors', t.writerId, lastStep('authors', t.writerId));
  check('...and then the author step too', clean(said, 4) && linksOf(t.slugs) === '-- -- -- --', `${said} ${linksOf(t.slugs)}`);

  t = await pair('Charlie');
  await linkAll('authors', t.writerId);
  const a1 = lastStep('authors', t.writerId);
  for (let round = 1; round <= 2; round++) {
    await linkAll('churches', t.churchId);
    said = await undoStep('churches', t.churchId, lastStep('churches', t.churchId));
    check(`link and undo churches again and again (round ${round})`, clean(said, 2), said);
  }
  await linkAll('churches', t.churchId);
  said = await undoStep('authors', t.writerId, a1);
  check('...the earlier author step still undoes completely after all that', clean(said, 4) && linksOf(t.slugs) === '-c -c -- --', `${said} ${linksOf(t.slugs)}`);
  said = await undoStep('churches', t.churchId, lastStep('churches', t.churchId));
  check('...and so does the church step left standing', clean(said, 2), said);

  // Three steps, with a link removed by hand and made again by a later step of the same kind.
  t = await pair('Delta');
  await linkAll('authors', t.writerId);
  const first1 = lastStep('authors', t.writerId);
  const removal = await editLive(t.slugs[0]);
  await saveDraft(removal, { authorProfile: '' });
  await publish(removal);
  await linkAll('authors', t.writerId);
  const second1 = lastStep('authors', t.writerId);
  await linkAll('churches', t.churchId);
  said = await undoStep('authors', t.writerId, first1);
  check('a later author step and a church step never let the first author step undo over a real change', second1 !== first1 && /Unlinked 3 stories\. 1 story was changed since that step/.test(said) && linksOf(t.slugs) === 'ac -c -- --', `${said} ${linksOf(t.slugs)}`);
  said = await undoStep('authors', t.writerId, second1);
  check('...the step that made the newer link undoes it', clean(said, 1) && linksOf(t.slugs) === '-c -c -- --', `${said} ${linksOf(t.slugs)}`);
  said = await undoStep('churches', t.churchId, lastStep('churches', t.churchId));
  check('...and the church step undoes as well', clean(said, 2) && linksOf(t.slugs) === '-- -- -- --', `${said} ${linksOf(t.slugs)}`);

  // A real edit between the two kinds still counts as a change.
  t = await pair('Echo');
  await linkAll('authors', t.writerId);
  const edited = await editLive(t.slugs[0]);
  await saveDraft(edited, { title: 'Really changed by a person' });
  await publish(edited);
  await linkAll('churches', t.churchId);
  const edited2 = await editLive(t.slugs[1]);
  await saveDraft(edited2, { title: 'Also changed, after both' });
  await publish(edited2);
  said = await undoStep('authors', t.writerId, lastStep('authors', t.writerId));
  check('a real edit before or after the other kind’s step still counts as changed', /Unlinked 2 stories\. 2 stories were changed since that step/.test(said) && linksOf(t.slugs) === 'ac ac -- --', `${said} ${linksOf(t.slugs)}`);
  said = await undoStep('churches', t.churchId, lastStep('churches', t.churchId));
  check('...for the church step too', /Unlinked 1 story\. 1 story was changed since that step/.test(said) && linksOf(t.slugs) === 'a- ac -- --', `${said} ${linksOf(t.slugs)}`);

  // A step held open by one story's open draft must not take back what a later step of the same kind linked.
  t = await pair('Foxtrot');
  await linkAll('authors', t.writerId);
  const held = lastStep('authors', t.writerId);
  const holding = await editLive(t.slugs[3]);
  said = await undoStep('authors', t.writerId, held);
  check('an undo leaves the story with an open draft and keeps the step open', /Unlinked 3 stories\. 1 has an open draft/.test(said), said);
  await linkAll('authors', t.writerId);
  await linkAll('churches', t.churchId);
  run("UPDATE drafts SET status = 'rejected', rejected_at = ? WHERE id = ?", Date.now(), holding);
  said = await undoStep('authors', t.writerId, held);
  check('...and finishing it later leaves what a later step of the same kind linked', /Unlinked 1 story\. 3 stories were changed since that step/.test(said) && linksOf(t.slugs) === 'ac ac a- --', `${said} ${linksOf(t.slugs)}`);

  // ================= websites: one length rule, on the address as stored =================
  const site = await addChurch('Website Length Church');
  const exact = 'https://example.org/' + 'a'.repeat(300 - 'https://example.org/'.length);
  let x = await saveChurch(site, { website: exact });
  check('an address of exactly 300 characters is kept', x.status === 200 && church(site).website === exact, `${x.status}`);
  for (const [what, website] of [['one of 301 characters', exact + 'a'], ['one that is short to type and long once encoded', 'https://example.org/' + 'é'.repeat(200)]]) {
    x = await saveChurch(site, { website });
    check(`${what} is refused with a reason, and nothing is stored`, x.status === 400 && church(site).website === exact && /too long/.test(x.text), `${x.status} ${church(site).website.length}`);
  }
  x = await saveChurch(site, { website: 'https://example.org/' + 'é'.repeat(20) });
  const encoded = church(site).website;
  const again3 = await saveChurch(site, { city: 'Sample City' });
  check('an encoded address within the limit is stored, saves again unchanged', x.status === 200 && encoded.includes('%C3%A9') && again3.status === 200 && church(site).website === encoded && church(site).city === 'Sample City', `${x.status} ${again3.status} ${encoded.length}`);
  await saveChurch(site, { visible: '1' });
  story('website-story', { church: 'Website Length Church' });
  setStory('website-story', site);
  await saveChurch(site, { city: 'Sample Town' });
  check('...and is shown', main((await get('/churches/website-length-church/')).text).includes(`href="${encoded}"`));

  // ================= a hidden link reads like no link, and a Contributor cannot write over it =================
  const open1 = await addChurch('Open Door Test Church'), shut = await addChurch('Shut Door Test Church');
  await saveChurch(open1, { visible: '1' });
  const plainDraft = await newDraft('Synthetic unlinked twin', { church: 'Open Door Test Church' }, 'writer');
  const linkedDraft = await newDraft('Synthetic hidden-linked twin', { church: 'Open Door Test Church' }, 'writer');
  run('UPDATE drafts SET church_id = ? WHERE id = ?', shut, linkedDraft);
  const seen = async (id) => { const html = (await get(`/admin/drafts/${id}`, 'writer')).text; return JSON.stringify([note(html), picker(html).replace(/>[^<]*<\/p>/g, ''), /data-group="church"[^>]*data-group-auto-open/.test(html)]); };
  check('a contributor sees the same match note, menu and open group whether or not there is a hidden link', (await seen(linkedDraft)) === (await seen(plainDraft)) && /matches “Open Door Test Church”/.test(await seen(linkedDraft)), `${await seen(linkedDraft)} ${await seen(plainDraft)}`);
  await saveDraft(linkedDraft, { churchPage: String(open1), churchPageWas: '' }, 'writer');
  check('following the note does not write over the hidden link', draftRow(linkedDraft).church_id === shut, String(draftRow(linkedDraft).church_id));
  await saveDraft(plainDraft, { churchPage: String(open1), churchPageWas: '' }, 'writer');
  check('...while it does link a draft with none', draftRow(plainDraft).church_id === open1);
  // A History version from before the editor's link does not take it away either.
  const older = q('SELECT id, payload FROM draft_revisions WHERE draft_id = ? ORDER BY id', linkedDraft).find((rev) => JSON.parse(rev.payload).fields.churchId === 0);
  await saveDraft(linkedDraft, { title: 'Synthetic hidden-linked twin, again' }, 'writer');
  const restored = older && await fetch(`${BASE}/api/admin/drafts/${linkedDraft}/revisions`, { method: 'POST', headers: { Origin: BASE, ...cookieOf('writer'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ version: String(draftRow(linkedDraft).updated_at), revisionId: String(older.id) }) });
  check('...nor does restoring a History version', restored?.status === 200 && draftRow(linkedDraft).church_id === shut, `${restored?.status} ${draftRow(linkedDraft).church_id}`);
  await saveDraft(linkedDraft, { churchPage: String(open1), churchPageWas: String(shut) }, 'editor');
  check('an editor, who sees it, can change it', draftRow(linkedDraft).church_id === open1);

  // ================= the draft gives its choice to the story, and takes it back when reopened =================
  const round = await newDraft('Synthetic reopened story', { church: 'Open Door Test Church' });
  await saveDraft(round, { churchPage: String(open1) });
  await publish(round);
  const roundSlug = draftRow(round).slug;
  check('publishing clears the draft’s own choice: the story holds it', storyRow(roundSlug).church_id === open1 && draftRow(round).church_id === null, String(draftRow(round).church_id));
  const reopened = await editLive(roundSlug);
  check('editing the story again gives the draft the story’s link', reopened === round && draftRow(round).church_id === open1, `${reopened} ${draftRow(round).church_id}`);

  // ================= a choice that is kept out is said, never reported as saved =================
  const ASK = { church: 'Your choice of church page was not saved. Ask an Editor to set it.', author: 'Your choice of author profile was not saved. Ask an Editor to set it.' };
  const openA = await addAuthor('Visible Teller'), shutA = await addAuthor('Unseen Teller');
  run('UPDATE authors SET visible = 1, updated_at = updated_at + 1 WHERE id = ?', openA);
  const openC = await addChurch('Visible Teller Church'), shutC = await addChurch('Unseen Teller Church');
  await saveChurch(openC, { visible: '1' });
  const tell = async (title, hidden = false, who = 'writer') => {
    const id = await newDraft(title, { author: 'Visible Teller', church: 'Visible Teller Church' }, who);
    if (hidden) run('UPDATE drafts SET church_id = ?, author_id = ? WHERE id = ?', shutC, shutA, id);
    return id;
  };
  const answer = async (id, over, who = 'writer') => { const x = await saveDraft(id, over, who); const body = JSON.parse(x.text); delete body.updatedAt; delete body.savedAt; return { status: x.status, body }; };
  const both = (value) => ({ churchPage: value.church, churchPageWas: '', authorProfile: value.author, authorProfileWas: '' });
  const hiddenOne = await tell('Synthetic tell hidden', true);
  const viaHidden = await answer(hiddenOne, { title: 'Synthetic tell hidden, saved', ...both({ church: String(openC), author: String(openA) }) });
  const viaMissing = await answer(await tell('Synthetic tell missing'), { title: 'Synthetic tell hidden, saved', ...both({ church: '999999', author: '999999' }) });
  const viaForged = await answer(await tell('Synthetic tell forged'), { title: 'Synthetic tell hidden, saved', ...both({ church: String(shutC), author: String(shutA) }) });
  const viaNonsense = await answer(await tell('Synthetic tell nonsense'), { title: 'Synthetic tell hidden, saved', ...both({ church: '1 OR 1=1', author: '-4' }) });
  check('a hidden link, a missing id, a forged id and nonsense give byte for byte the same answer', new Set([viaHidden, viaMissing, viaForged, viaNonsense].map((x) => JSON.stringify(x))).size === 1, [viaHidden, viaMissing, viaForged].map((x) => JSON.stringify([x.body.church, x.body.author])).join(' | '));
  check('...which says the choice was not saved, for both at once, and nothing else about why', viaHidden.status === 200 && viaHidden.body.church.note === ASK.church && viaHidden.body.church.refused === true && viaHidden.body.church.offered === '' && viaHidden.body.author.note === ASK.author && viaHidden.body.author.refused === true, JSON.stringify(viaHidden.body));
  check('...while the rest of the save counts and the hidden links stay', draftRow(hiddenOne).title === 'Synthetic tell hidden, saved' && draftRow(hiddenOne).church_id === shutC && draftRow(hiddenOne).author_id === shutA);
  let quiet = await answer(hiddenOne, { title: 'Untouched menus', ...both({ church: '', author: '' }) });
  check('a blank menu that was never touched says nothing (church)', !quiet.body.church.refused && !quiet.body.author.refused, JSON.stringify(quiet.body));
  const plainOne = await tell('Synthetic tell accepted');
  quiet = await answer(plainOne, both({ church: String(openC), author: String(openA) }));
  check('an accepted choice says nothing', !quiet.body.church.refused && !quiet.body.author.refused && draftRow(plainOne).church_id === openC);
  quiet = await answer(plainOne, { churchPage: 'nonsense', churchPageWas: String(openC) });
  check('nonsense never removes a link', draftRow(plainOne).church_id === openC && quiet.body.church.note === ASK.church && quiet.body.church.offered === String(openC), JSON.stringify([draftRow(plainOne).church_id, quiet.body.church]));
  await saveChurch(openC, { visible: undefined });
  quiet = await answer(plainOne, { churchPage: String(openC), churchPageWas: String(openC) });
  check('an entry hidden since the page was opened: the same words', quiet.body.church.note === ASK.church && quiet.body.church.offered === '' && draftRow(plainOne).church_id === openC, JSON.stringify(quiet.body.church));
  await saveChurch(openC, { visible: '1' });
  const forManager = await answer(await tell('Synthetic tell manager', false, 'editor'), { churchPage: '999999', churchPageWas: '', authorProfile: '999999', authorProfileWas: '' }, 'editor');
  check('someone who may see every entry is told what really happened', forManager.body.church.note === 'Your choice of church page was not saved: that entry no longer exists.' && forManager.body.author.note === 'Your choice of author profile was not saved: that profile no longer exists.', JSON.stringify(forManager.body));

  // Without JavaScript: a plain form post, a redirect and the page it lands on.
  const native = (id, action, over, who = 'writer') => send(`/api/admin/drafts/${id}/${action}`, editorFields(id, over), { who, accept: 'text/html' });
  const nojsDraft = await tell('Synthetic tell no script', true);
  let n = await native(nojsDraft, 'save', both({ church: String(openC), author: String(openA) }));
  check('without JavaScript the redirect names both, not a plain "saved"', n.status === 303 && n.loc === `/admin/drafts/${nojsDraft}?n=saved_choice_dropped&dropped=author%2Cchurch`, `${n.status} ${n.loc}`);
  let landed = (await get(n.loc, 'writer')).text;
  check('...and the page says it once as an alert, tied to each field, with the field open', landed.split('role="alert" data-choice-dropped').length === 3 && landed.includes(`>${ASK.church}</p>`) && note(landed) === ASK.church && landed.includes(`id="author-profile-note" role="status" aria-live="polite" data-author-note="true">${ASK.author}<`) && /data-group="church"[^>]*data-group-auto-open="true"/.test(landed) && /data-group="byline"[^>]*data-group-auto-open="true"/.test(landed) && /Your other changes were saved\./.test(landed) && !/>Changes saved\.</.test(landed), note(landed));
  n = await native(nojsDraft, 'save', { churchPage: String(openC), churchPageWas: '' });
  check('...one kind alone names only that one', n.loc.endsWith('dropped=church'), n.loc);
  n = await native(nojsDraft, 'save', both({ church: '', author: '' }));
  check('...and an untouched menu is a plain "saved"', n.loc === `/admin/drafts/${nojsDraft}?n=saved`, n.loc);
  n = await native(nojsDraft, 'submit', both({ church: String(openC), author: '' }));
  check('Submit for review keeps the message through its redirect', /n=review_submitted/.test(n.loc) && /dropped=church/.test(n.loc), n.loc);
  check('...and the page it lands on shows it', (await get(n.loc, 'writer')).text.includes(`>${ASK.church}</p>`));
  const short = await tell('Synthetic tell incomplete', true);
  n = await native(short, 'submit', { body: '', ...both({ church: String(openC), author: '' }) });
  check('...also when the submit is refused for something missing', /e=review_incomplete/.test(n.loc) && /dropped=church/.test(n.loc), n.loc);
  n = await native(short, 'library', both({ church: String(openC), author: '' }));
  check('"Choose from library" stays in the editor to say it', n.loc === `/admin/drafts/${short}?n=saved_choice_dropped&dropped=church`, n.loc);
  check('a made-up `dropped` value shows nothing', !(await get(`/admin/drafts/${short}?dropped=%3Cscript%3E,everything`, 'writer')).text.includes('data-choice-dropped'));
  const longOne = await addChurch('Very Long Website Church');
  const tooLong = await saveChurch(longOne, { website: 'https://example.org/' + 'a'.repeat(3000) });
  check('a website over 2,048 characters is refused as too long', tooLong.status === 400 && /role="alert">That web address is too long/.test(tooLong.text), tooLong.text.match(/role="alert">([^<]*)/)?.[1]);

  // ================= browsers =================
  let chromium = null;
  try { chromium = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || ROOT, 'node_modules', 'x.js'))('playwright').chromium; } catch { /* not here */ }
  const axePath = process.env.AXE_JS;
  if (!chromium) console.log('SKIP  browser checks (Playwright not found; set PLAYWRIGHT_ROOT)');
  else {
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
    const context = async (who, opts = {}) => {
      const c = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...opts });
      if (who) await c.addCookies([{ name: '__Host-imc_session', value: COOKIES[who].cookie.split('=')[1], domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
      // Other hosts (web fonts) are not part of this test.
      await c.route((u) => !String(u).startsWith(BASE), (route) => route.abort());
      return c;
    };
    const openChurchGroup = (pg) => pg.evaluate(() => { document.querySelector('[data-open-panel="settings"]')?.click(); document.querySelector('#f-church').closest('details').open = true; });
    const errors = [];

    // ---- the story editor ----
    const bd = await newDraft('Synthetic keyboard story', { church: '' });
    const c = await context('editor');
    const pg = await c.newPage();
    pg.on('pageerror', (e) => errors.push(e.message));
    await pg.goto(`${BASE}/admin/drafts/${bd}`);
    await openChurchGroup(pg);
    const box = pg.locator('#f-church');
    await box.click();
    await box.pressSequentially('hil', { delay: 30 });
    const suggestion = pg.getByRole('button', { name: /^Use church page: Example Hills Church/ });
    await suggestion.waitFor({ timeout: 5000 });
    check('typing suggests matching churches as named buttons, announced politely', (await pg.locator('.ed-church-wrap [role=status]').textContent()).includes('matching') && (await suggestion.boundingBox()).height >= 44);
    await pg.keyboard.press('Escape');
    check('Escape closes the suggestions and leaves the text', !(await suggestion.isVisible()) && (await box.inputValue()) === 'hil');
    await box.pressSequentially('l');
    await suggestion.waitFor();
    await pg.keyboard.press('ArrowDown');
    await pg.keyboard.press('Enter');
    check('the keyboard chooses one: name filled, entry selected, focus back, announced', (await box.inputValue()) === 'Example Hills Church' && (await pg.locator('#f-church-profile').inputValue()) === String(hills) && (await box.evaluate((el) => el === document.activeElement)) && (await pg.locator('.ed-church-wrap [role=status]').textContent()).includes('Linked to the church page'));
    for (let i = 0; i < 300 && draftRow(bd).church_id !== hills; i++) await sleep(100); // autosave runs every 20 s
    check('...and it is autosaved', draftRow(bd).church_id === hills && draftRow(bd).church === 'Example Hills Church', JSON.stringify([draftRow(bd).church_id, draftRow(bd).church]));
    await box.fill('Example Hills and Sample Valley');
    await pg.waitForTimeout(1200);
    check('typing something else keeps the choice and says it will not link', (await pg.locator('#f-church-profile').inputValue()) === String(hills) && (await pg.locator('#church-profile-note').textContent()).includes('does not match'));
    await pg.locator('#f-church-profile').selectOption(String(school));
    check('choosing from the menu never replaces typed text', (await box.inputValue()) === 'Example Hills and Sample Valley');
    await pg.locator('#f-church-profile').selectOption('');
    await box.fill('');
    await pg.locator('#f-church-profile').selectOption(String(school));
    check('choosing from the menu fills an empty box', (await box.inputValue()) === 'Sample Valley School');
    await c.close();

    // a stale tab, in a real browser: an entry is shown and linked while the page is open
    await saveChurch(secret, { visible: undefined });
    const sd = await newDraft('Synthetic open tab story', { church: 'Quiet Secret Church' }, 'writer');
    const sc = await context('writer');
    const sp = await sc.newPage();
    await sp.goto(`${BASE}/admin/drafts/${sd}`);
    run('UPDATE drafts SET church_id = ? WHERE id = ?', secret, sd);
    await saveChurch(secret, { visible: '1' });
    await openChurchGroup(sp);
    for (const title of ['First save in this tab', 'Second save in this tab']) {
      await sp.locator('#f-title, input[name="title"]').first().fill(title);
      await sp.locator('#save-btn').click();
      for (let i = 0; i < 100 && draftRow(sd).title !== title; i++) await sleep(100);
      await sp.waitForTimeout(300);
    }
    check('a page left open never drops a link it did not show, over two saves', draftRow(sd).title === 'Second save in this tab' && draftRow(sd).church_id === secret, `${draftRow(sd).title} ${draftRow(sd).church_id}`);
    await sc.close();
    await saveChurch(secret, { visible: undefined });

    // ---- a choice that is kept out, in a real browser ----
    {
      const sc = await context('section');
      const sp = await sc.newPage();
      sp.on('pageerror', (e) => errors.push(e.message));
      const choose = async (church, author) => { await openChurchGroup(sp); await sp.evaluate(() => { document.querySelector('#f-author').closest('details').open = true; }); if (church !== null) await sp.locator('#f-church-profile').selectOption(church); if (author !== null) await sp.locator('#f-author-profile').selectOption(author); };
      const state = () => sp.evaluate(() => ({ church: document.querySelector('#f-church-profile').value, author: document.querySelector('#f-author-profile').value, churchNote: document.querySelector('#church-profile-note').textContent, authorNote: document.querySelector('#author-profile-note').textContent, status: document.getElementById('save-status').textContent }));
      const sent = [];
      sp.on('request', (req) => { if (req.url().endsWith('/save')) { const body = req.postData() ?? ''; sent.push(Object.fromEntries([...body.matchAll(/name="(churchPage|churchPageWas|authorProfile|authorProfileWas)"\r\n\r\n([^\r]*)/g)].map((m) => [m[1], m[2]]))); } });
      const saveNow = async () => { const done = sp.waitForResponse((res) => res.url().endsWith('/save')); await sp.locator('#save-btn').click(); await done; await sp.waitForTimeout(300); };

      const one1 = await tell('Synthetic browser tell', true, 'section');
      await sp.goto(`${BASE}/admin/drafts/${one1}`);
      await choose(String(openC), String(openA));
      await sp.evaluate(() => { window.__said = []; for (const kind of ['church', 'author']) { const el = document.querySelector(`[data-${kind}-note]`); new MutationObserver(() => window.__said.push(el.textContent)).observe(el, { childList: true, characterData: true, subtree: true }); } });
      await saveNow();
      let now1 = await state();
      check('with JavaScript: the menus go back to what is stored and each field says its choice was not saved', now1.church === '' && now1.author === '' && now1.churchNote === ASK.church && now1.authorNote === ASK.author, JSON.stringify(now1));
      check('...the status still says the rest was saved, and does not say it a second time', /^Last saved .* by Synthetic section$/.test(now1.status), now1.status);
      await sp.locator('input[name="title"]').first().fill('Synthetic browser tell, typed on');
      const auto = sp.waitForResponse((res) => res.url().endsWith('/save'), { timeout: 45000 });
      await auto;
      await sp.waitForTimeout(300);
      now1 = await state();
      const said = await sp.evaluate(() => window.__said);
      check('...autosave does not send the choice again, repeat the message or replace it', sent.length === 2 && ['churchPage', 'churchPageWas', 'authorProfile', 'authorProfileWas'].every((key) => sent[1][key] === '') && now1.churchNote === ASK.church && said.filter((t) => t === ASK.church).length === 1 && said.filter((t) => t === ASK.author).length === 1 && draftRow(one1).title === 'Synthetic browser tell, typed on', JSON.stringify([sent.at(-1), said, now1]));

      // The note is out of sight (another tab of the sidebar): the save status says it.
      const two = await tell('Synthetic browser tell unseen', true, 'section');
      await sp.goto(`${BASE}/admin/drafts/${two}`);
      await choose(String(openC), null);
      await sp.evaluate(() => document.querySelector('[data-open-panel="review"]').click());
      await saveNow();
      now1 = await state();
      check('with its field out of sight, the save status says it', now1.status.includes(ASK.church) && /^Last saved /.test(now1.status), now1.status);

      // A choice changed while the save is on its way is left alone.
      const slow = await tell('Synthetic browser slow save', true, 'section');
      await sp.goto(`${BASE}/admin/drafts/${slow}`);
      await choose(String(openC), null);
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      await sp.route('**/save', async (route) => { await gate; await route.continue(); });
      sent.length = 0;
      await sp.locator('#save-btn').click();
      await sp.waitForTimeout(300);
      await sp.locator('#f-church-profile').selectOption(String(school));
      release();
      // The Save button's flush sends what changed meanwhile straight after the first answer.
      for (let i = 0; i < 100 && sent.length < 2; i++) await sleep(100);
      await sp.unroute('**/save');
      await sp.waitForTimeout(800);
      check('a choice made while the save was on its way is not wiped by its answer: the next save sends it', sent.length === 2 && sent[0].churchPage === String(openC) && sent[1].churchPage === String(school) && sent[1].churchPageWas === '', JSON.stringify(sent));
      now1 = await state();
      check('...and when that one is kept out too, that is said and the menu goes back', now1.church === '' && now1.churchNote === ASK.church, JSON.stringify(now1));

      // Publish: the save before it keeps the choice out, so nothing is published until the person has seen that.
      const pubOne = await tell('Synthetic browser tell publish', true, 'section');
      await sp.goto(`${BASE}/admin/drafts/${pubOne}`);
      await choose(String(openC), null);
      await sp.evaluate(() => document.querySelector('[data-open-panel="review"]').click());
      sp.on('dialog', (dialog) => dialog.accept());
      const publishButton = sp.locator('#publish-form button[type="submit"]');
      await sp.evaluate(() => { const c = document.querySelector('#publish-form input[type="checkbox"]'); if (c) c.checked = true; });
      await publishButton.click();
      await sp.waitForTimeout(2500);
      check('Publish stops and says the choice was not saved', draftRow(pubOne).status !== 'published' && (await state()).status.includes(ASK.church) && new URL(sp.url()).pathname === `/admin/drafts/${pubOne}` && !sp.url().includes('n='), `${draftRow(pubOne).status} ${(await state()).status} ${sp.url()}`);
      check('...and that nothing else happened yet, so nobody leaves thinking it did', /Last saved .*\. Your choice .*Nothing else was done yet\. Press the button again to go on\.$/.test((await state()).status), (await state()).status);
      await publishButton.click();
      await sp.waitForURL(/n=published/, { timeout: 15000 }).catch(() => {});
      check('...and pressing again publishes, with the hidden link as it was', draftRow(pubOne).status === 'published' && storyRow(draftRow(pubOne).slug).church_id === shutC, `${draftRow(pubOne).status} ${sp.url()}`);

      // Submit for review, the same.
      const wc2 = await context('writer');
      const wp2 = await wc2.newPage();
      const review = await tell('Synthetic browser tell review', true);
      await wp2.goto(`${BASE}/admin/drafts/${review}`);
      await wp2.evaluate(() => { document.querySelector('[data-open-panel="settings"]')?.click(); document.querySelector('#f-church').closest('details').open = true; });
      await wp2.locator('#f-church-profile').selectOption(String(openC));
      const submitButton = wp2.locator('[data-review-action="submit"]').first();
      const openSubmit = () => wp2.evaluate(() => { const box = document.querySelector('[data-review-confirm]'); if (box) box.open = true; });
      await openSubmit();
      await submitButton.click();
      await wp2.waitForTimeout(2500);
      check('Submit for review stops the same way', draftRow(review).review_state !== 'submitted' && (await wp2.locator('#church-profile-note').textContent()) === ASK.church && !/dropped|n=review/.test(wp2.url()), `${draftRow(review).review_state} ${wp2.url()}`);
      check('...with the same words', /Nothing else was done yet\. Press the button again to go on\.$/.test(await wp2.locator('#save-status').textContent()), await wp2.locator('#save-status').textContent());
      await openSubmit();
      await submitButton.click();
      await wp2.waitForURL(/n=review_submitted/, { timeout: 15000 }).catch(() => {});
      check('...and then submits', draftRow(review).review_state === 'submitted', `${draftRow(review).review_state} ${wp2.url()}`);
      await wc2.close();
      await sc.close();

      // Without JavaScript, pressed in a browser.
      const nc = await context('writer', { javaScriptEnabled: false, reducedMotion: 'reduce' });
      const np2 = await nc.newPage();
      const plain = await tell('Synthetic browser tell no script', true);
      await np2.goto(`${BASE}/admin/drafts/${plain}`);
      await np2.locator('#f-church-profile').selectOption(String(openC));
      await np2.locator('#f-author-profile').selectOption(String(openA));
      await np2.locator('#save-btn').click();
      await np2.waitForURL(/dropped=/);
      check('without JavaScript: both messages show, and the menus show what is stored', (await np2.getByRole('alert').filter({ hasText: 'was not saved' }).count()) === 2 && (await np2.locator('#f-church-profile').inputValue()) === '' && (await np2.locator('#f-author-profile').inputValue()) === '');
      await nc.close();
    }

    // ---- without JavaScript ----
    const nd = await newDraft('Synthetic no-script story', { church: '' });
    const nojs = await context('admin', { javaScriptEnabled: false, reducedMotion: 'reduce' });
    const np = await nojs.newPage();
    await np.goto(`${BASE}/admin/drafts/${nd}`);
    await np.locator('#f-church-profile').selectOption(String(school));
    await np.locator('#save-btn').click();
    await np.waitForLoadState('load');
    check('without JavaScript the menu chooses an entry and Save keeps it', draftRow(nd).church_id === school && draftRow(nd).church === 'Sample Valley School', JSON.stringify([draftRow(nd).church_id, draftRow(nd).church]));
    await np.goto(`${BASE}/admin/churches`);
    await np.getByLabel('Name of the new church or school').fill('Nojs Meeting House');
    await np.getByRole('button', { name: 'Add entry' }).click();
    await np.getByLabel('City').fill('Scriptless');
    await np.getByLabel('State').selectOption('IA');
    await np.getByLabel('Show this entry to readers').check();
    await np.getByRole('button', { name: 'Save entry' }).click();
    check('without JavaScript an entry can be added, filled in and shown', one("SELECT visible, city, state FROM churches WHERE name = 'Nojs Meeting House'")?.visible === 1 && one("SELECT city FROM churches WHERE name = 'Nojs Meeting House'").city === 'Scriptless');
    await np.goto(`${BASE}/churches/`);
    await np.getByLabel('Search by name or city').fill('Sample Valley');
    await np.keyboard.press('Enter');
    await np.waitForURL(/\?q=/);
    check('without JavaScript the list searches and the result opens', (await np.getByRole('link', { name: /Sample Valley School/ }).count()) === 1);
    await np.getByRole('link', { name: /Sample Valley School/ }).click();
    check('...and the church page reads', await np.getByRole('heading', { level: 1, name: 'Sample Valley School' }).isVisible());
    await np.goto(`${BASE}/submit/`);
    check('without JavaScript the submit form’s church field is a plain box', (await np.locator('#church').getAttribute('list')) === null && await np.locator('#church').isEditable());
    await nojs.close();

    // ---- the submit form's suggestions ----
    const pc = await context(null);
    const pp = await pc.newPage();
    pp.on('pageerror', (e) => errors.push(e.message));
    let asked = 0;
    pp.on('request', (q) => { if (q.url().endsWith('/api/churches')) asked++; });
    await pp.goto(`${BASE}/submit/`);
    await pp.waitForTimeout(300);
    check('the submit form asks for nothing until the church field is used', asked === 0);
    await pp.locator('#church').click();
    await pp.locator('#church-options option').first().waitFor({ state: 'attached', timeout: 5000 });
    const options = await pp.locator('#church-options option').evaluateAll((list) => list.map((o) => [o.value, o.label]));
    check('then it offers the visible names, with a place only for the shared one', (await pp.locator('#church').getAttribute('list')) === 'church-options' && options.some(([v]) => v === 'Example Hills Church') && options.filter(([v, l]) => v === 'Central Sample Church' && /Testburg/.test(l)).length === 2 && !options.some(([v]) => /Secret/.test(v)), JSON.stringify(options));
    await pp.locator('#church').fill('My own words');
    await pp.locator('#name').click();
    await pp.locator('#church').click();
    check('any text is accepted, and the list is asked for once', (await pp.locator('#church').inputValue()) === 'My own words' && asked === 1 && await pp.locator('#church').evaluate((el) => el.checkValidity()), String(asked));
    await pc.close();
    for (const [what, handle] of [['fails', (route) => route.fulfill({ status: 503, body: 'no' })], ['never answers', () => {}], ['answers nonsense', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"entries":' })]]) {
      const fc = await context(null);
      const fp = await fc.newPage();
      const broke = [];
      fp.on('pageerror', (e) => broke.push(e.message));
      await fp.route('**/api/churches', handle);
      await fp.goto(`${BASE}/submit/`);
      await fp.locator('#church').click();
      await fp.locator('#church').fill('Typed anyway');
      await fp.waitForTimeout(300);
      await fp.locator('#name').fill('Pat Synthetic');
      await fp.locator('#email').fill('pat.synthetic@e2e-mail.com');
      await fp.locator('#section').selectOption('news');
      await fp.locator('#area').selectOption('churches');
      await fp.locator('#title').fill(`Synthetic form when the list ${what}`);
      await fp.locator('#body').fill('A made-up report about a made-up gathering. '.repeat(8));
      await fp.locator('input[name=consent]').check();
      await fp.waitForTimeout(4200); // the bot trap wants a few seconds
      await fp.locator('#submit-btn').click();
      await fp.waitForURL(/\/submit\/thanks\//, { timeout: 15000 }).catch(() => {});
      check(`the form still sends when the list ${what}`, fp.url().includes('/submit/thanks/') && one('SELECT church FROM drafts WHERE title = ?', `Synthetic form when the list ${what}`)?.church === 'Typed anyway' && broke.length === 0, `${fp.url()} ${broke}`);
      await fc.close();
    }

    // ---- print, then widths, tap targets, contrast and axe ----
    const prc = await context(null);
    const prp = await prc.newPage();
    await prp.goto(`${BASE}/churches/paging-sample-church/`);
    await prp.emulateMedia({ media: 'print' });
    check('the church page prints its stories', await prp.getByRole('heading', { level: 1 }).isVisible() && (await prp.locator('.church-block .card').count()) === 20);
    await prc.close();

    const views = [
      ['church page', null, '/churches/paging-sample-church/'], ['church page without events', null, '/churches/sample-valley-school/'], ['church page 2', null, '/churches/paging-sample-church/page/2/'],
      ['churches list', null, '/churches/'], ['churches search', null, '/churches/?q=sample'], ['churches search none', null, '/churches/?q=zzz'], ['linked story', null, `/stories/${s1}/`], ['submit form', null, '/submit/'],
      ['entries list', 'admin', '/admin/churches'], ['entry editor', 'admin', `/admin/churches/${hills}`], ['link preview', 'admin', `/admin/churches/${casey}/link`],
    ];
    for (const [name, who, url] of views) {
      const vc = await context(who, { reducedMotion: 'reduce' });
      const vp = await vc.newPage();
      for (const width of [360, 390, 768, 1024, 1280]) {
        await vp.setViewportSize({ width, height: 900 });
        await vp.goto(BASE + url);
        const m = await vp.evaluate(() => {
          const small = Array.from(document.querySelectorAll('.byline a, .church-link, .church-list a, .church-search input, .church-search button, .church-block .card, .pager a, .au-link, .au-form input:not([type=hidden]), .au-form select, .au-form textarea, .au-form button, .au-pick label, .au-list button, .au-pick + button'))
            .filter((el) => el.getClientRects().length).map((el) => (el.matches('input[type=checkbox]') ? el.closest('label') : el))
            .map((el) => ({ t: (el.textContent || el.getAttribute('name') || el.tagName).trim().slice(0, 30), h: el.getBoundingClientRect().height })).filter((x) => x.h < 43.5);
          return { overflow: document.documentElement.scrollWidth - window.innerWidth, small };
        });
        check(`${name} at ${width}px: no sideways scroll, targets at least 44px`, m.overflow <= 0 && m.small.length === 0, JSON.stringify(m));
        if (axePath && (width === 390 || width === 1280)) {
          await vp.addScriptTag({ path: axePath });
          const found = await vp.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`));
          check(`axe on ${name} at ${width}px`, found.length === 0, found.join(' | '));
        }
        if (SHOTS && (width === 390 || width === 1280)) { fs.mkdirSync(SHOTS, { recursive: true }); await vp.screenshot({ path: path.join(SHOTS, `${name.replace(/ /g, '-')}-${width}.png`), fullPage: true }); }
      }
      await vc.close();
    }
    // the story editor's church field, and the empty state
    const ec = await context('editor', { reducedMotion: 'reduce' });
    const ep = await ec.newPage();
    const fd = await newDraft('Synthetic editor picture', { church: '' });
    for (const width of [390, 1280]) {
      await ep.setViewportSize({ width, height: 900 });
      await ep.goto(`${BASE}/admin/drafts/${fd}`);
      await openChurchGroup(ep);
      await ep.locator('#f-church').fill('Sample');
      await ep.locator('.ed-church-suggest button').first().waitFor();
      const m = await ep.evaluate(() => ({ overflow: document.documentElement.scrollWidth - window.innerWidth, small: ['#f-church-profile', '.ed-church-suggest button', '#f-church'].map((s) => document.querySelector(s).getBoundingClientRect().height).filter((h) => h < 43.5) }));
      check(`story editor at ${width}px: the church field fits and its targets are 44px`, m.overflow <= 0 && m.small.length === 0, JSON.stringify(m));
      if (axePath) {
        await ep.addScriptTag({ path: axePath });
        const found = await ep.evaluate(async () => (await window.axe.run({ include: [['[data-group="church"]']] }, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`));
        check(`axe on the story editor’s church group at ${width}px`, found.length === 0, found.join(' | '));
      }
      if (SHOTS) await ep.locator('[data-group="church"]').screenshot({ path: path.join(SHOTS, `editor-church-field-${width}.png`) });
    }
    await ec.close();
    if (SHOTS) {
      run('UPDATE churches SET visible = 0, updated_at = updated_at + 1 WHERE visible = 1');
      await saveChurch(hills, { city: 'Sample City ' }); // clears the page cache
      for (const width of [390, 1280]) {
        const xc = await context(null, { reducedMotion: 'reduce', viewport: { width, height: 900 } });
        const xp = await xc.newPage();
        await xp.goto(`${BASE}/churches/`);
        await xp.screenshot({ path: path.join(SHOTS, `churches-empty-${width}.png`), fullPage: true });
        await xc.close();
      }
    }
    check('no browser errors', errors.length === 0, errors.join(' | '));
  }

  // ================= back to the release before, and forward again =================
  if (MAIN_DIR) {
    await stop();
    const links = () => JSON.stringify(q('SELECT slug, church_id FROM stories ORDER BY slug'));
    const kept = links();
    await start(MAIN_DIR);
    let old = await get(`/stories/${s1}/`);
    check('rolled back: a linked story renders its church as plain text', old.status === 200 && main(old.text).includes('Example Hills Church') && !churchLink(old.text) && !main(old.text).includes('href="/churches/'), `${old.status}`);
    old = await get('/stories/2026-09-01-picnic/');
    const article = (html) => html.match(/<article[\s\S]*<\/article>/)?.[0] ?? '';
    check('rolled back: an unlinked story’s article is exactly as that release drew it', article(old.text) !== '' && article(old.text) === article(before['/stories/2026-09-01-picnic/']));
    check('rolled back: there are no church pages or suggestions', (await get('/churches/')).status === 404 && (await get('/api/churches')).status === 404);
    if (SHOTS && browser) {
      const oldDraft = one('SELECT id FROM drafts WHERE title = ?', 'Synthetic editor picture')?.id;
      for (const width of [390, 1280]) {
        const bc = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
        await bc.addCookies([{ name: '__Host-imc_session', value: COOKIES.editor.cookie.split('=')[1], domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
        await bc.route((u) => !String(u).startsWith(BASE), (route) => route.abort());
        const bp = await bc.newPage();
        await bp.goto(`${BASE}/stories/${s1}/`);
        await bp.screenshot({ path: path.join(SHOTS, `before-linked-story-${width}.png`), fullPage: true });
        await bp.goto(`${BASE}/submit/`);
        await bp.screenshot({ path: path.join(SHOTS, `before-submit-form-${width}.png`), fullPage: true });
        if (oldDraft) {
          await bp.goto(`${BASE}/admin/drafts/${oldDraft}`);
          await bp.evaluate(() => { document.querySelector('[data-open-panel="settings"]')?.click(); document.querySelector('input[name=church]').closest('details').open = true; });
          await bp.locator('[data-group="church"]').screenshot({ path: path.join(SHOTS, `before-editor-church-field-${width}.png`) });
        }
        await bc.close();
      }
    }
    const oldEdit = await editLive('link-spaces');
    await saveDraft(oldEdit, { title: 'Edited by the older release' });
    await publish(oldEdit);
    check('rolled back: editing and publishing a linked story leaves the link', storyRow('link-spaces').title === 'Edited by the older release' && links() === kept, storyRow('link-spaces').title);
    const oldOpen = await editLive('link-other');
    await saveDraft(oldOpen, { title: 'Opened by the older release' });
    await stop();
    await start();
    check('forward again: the links are as before', links() === kept && !!churchLink((await get(`/stories/link-spaces/`)).text) === (church(casey).visible === 1));
    await publish(oldOpen);
    check('forward again: publishing a draft the older release made keeps the story’s link', storyRow('link-other').title === 'Opened by the older release' && storyRow('link-other').church_id === casey, String(storyRow('link-other').church_id));
  }
  check('no server errors were logged', !/Error:|\bat .*\.mjs:\d/.test(logs.join('')), logs.join('').match(/.*Error.*/)?.[0]);
} catch (err) {
  fails++;
  console.log('FAIL  test crashed', err);
  console.log(logs.join('').slice(-3000));
} finally {
  if (browser) await browser.close();
  server?.kill();
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
