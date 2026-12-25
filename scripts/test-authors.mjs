#!/usr/bin/env node
// Issue #184: author profiles and author pages. Starts the BUILT server against a throwaway DATA_DIR with invented people and
// stories (no real names, no email sent, no network). With MAIN_DIR=<a built checkout of the release before this one> it also
// proves an unlinked story renders the same <main> as that release, and rolls back to it and forward again.
//   npm run build
//   PORT=5902 [MAIN_DIR=<folder>] [SHOTS=<folder>] [PLAYWRIGHT_ROOT=<folder>] [CHROMIUM_PATH=<browser>] [CHROMIUM_NO_SANDBOX=1] [AXE_JS=<axe.min.js>] node scripts/test-authors.mjs
// Without Playwright the browser checks are skipped; without MAIN_DIR the comparison and rollback are skipped (both say so).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { createMediaArchive } from '../src/lib/db/backup-core.mjs';
import { bylineKey, profileSlugBase, sameByline, validProfileSlug } from '../src/lib/byline.ts';
import * as P from '../src/lib/permissions.ts';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 5902);
const BASE = `http://localhost:${PORT}`;
/** The public address baked into the build (canonical links, structured data). */
const SITE = 'https://stories.imadventist.org';
const MAIN_DIR = process.env.MAIN_DIR ? path.resolve(process.env.MAIN_DIR) : '';
const SHOTS = process.env.SHOTS ? path.resolve(process.env.SHOTS) : '';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-authors-'));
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
const TALL = png(240, 320, [11, 57, 84]);
const WIDE = png(320, 200, [8, 126, 139]);

// ================= pure rules =================
{
  check('bylines: spaces at the ends and composed accents are the same name; case and anything else are not', sameByline('  Zoë Quill ', ['Zoë Quill']) && sameByline('Zoe\u0308 Quill', ['Zo\u00eb Quill']) && !sameByline('zoë quill', ['Zoë Quill']) && !sameByline('Zoë Quill Jr.', ['Zoë Quill']) && !sameByline('', ['']) && bylineKey(' a ') === 'a');
  const slug = (n) => profileSlugBase(n, 'author');
  check('addresses: accents and special letters become plain, apostrophes vanish', slug('Zoë Ångström-Test') === 'zoe-angstrom-test' && slug('Bjørn Łukasz Æ') === 'bjorn-lukasz-ae' && slug("Dana O’Mallow") === 'dana-omallow');
  check('addresses: a name with no latin letters still gets a safe one; long names are cut at 60', slug('Ωμέγα') === 'author' && slug('!!!') === 'author' && slug('a '.repeat(80)).length <= 60 && validProfileSlug(slug('a '.repeat(80))));
  check('only canonical addresses are valid', validProfileSlug('a-b-2') && !['', 'A', 'a--b', '-a', 'a-', 'a.b', '../x', 'a%20', 'x'.repeat(81)].some(validProfileSlug));
  const admin = { id: 1, role: 'admin' }, editor = { id: 2, role: 'editor', access: 'full' }, section = { id: 3, role: 'editor', access: 'section', sections: ['news'] }, writer = { id: 4, role: 'editor', access: 'contributor' };
  check('who: administrators and Editors manage profiles, nobody else', P.can(admin, 'author.manage') && P.can(editor, 'author.manage') && !P.can(section, 'author.manage') && !P.can(writer, 'author.manage'));
  check('who: only administrators link existing stories', P.can(admin, 'author.link') && !P.can(editor, 'author.link') && !P.can(section, 'author.link') && !P.can(writer, 'author.link'));
}

// ================= data: seeded before any server opens it =================
const open = () => openDatabase(scratch);
const q = (sql, ...a) => { const d = open(); try { return d.prepare(sql).all(...a); } finally { d.close(); } };
const one = (sql, ...a) => q(sql, ...a)[0];
const run = (sql, ...a) => { const d = open(); try { return d.prepare(sql).run(...a); } finally { d.close(); } };
const now = Date.now() - 100_000;
const COOKIES = {};
let tick = 0;
const TITLES = { '2026-09-01-picnic': 'Church picnic brings three generations together', '2026-09-02-bake-sale': 'Bake sale helps send children to camp', '2026-09-03-choir': 'Choir sings at the harvest supper', '2026-09-04-garden': 'Neighbors share a community garden', 'link-exact': 'Sabbath afternoon nature walk', 'link-spaces': 'Youth paint the fellowship hall', 'link-taken': 'A quilt for every newcomer', 'link-off': 'Plans for the spring retreat', 'link-open': 'Volunteers pack winter coats' };
const story = (slug, over = {}) => {
  const o = { title: TITLES[slug] ?? 'Synthetic ' + slug, author: 'Jordan Avery', section: 'news', area: 'churches', status: 'live', date: '2026-09-01', body: 'A made-up paragraph about a made-up picnic.', ...over };
  run("INSERT INTO stories (slug, title, dek, section, area, author, author_title, date, body, status, source, published_at, updated_at, draft, featured) VALUES (?, ?, 'A made-up summary.', ?, ?, ?, 'Volunteer', ?, ?, ?, 'editor', ?, ?, 0, 0)",
    slug, o.title, o.section, o.area, o.author, o.date, o.body, o.status, now + tick, now + tick++);
};
{
  // The release before this one builds the database when it is here, so migration 050 meets real rows.
  const d = open();
  runMigrations(d, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')).filter((m) => m.name < '050'));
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
story('2026-09-03-choir', { date: '2026-09-03', author: 'Morgan Vale' });
story('2026-09-04-garden', { date: '2026-09-04', author: 'Riley Stone' });

// ---- servers ----
const logs = [];
let server;
async function start(dir = ROOT) {
  server = spawn(process.execPath, [path.join(dir, 'dist/server/entry.mjs')], { cwd: dir, env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: scratch, SITE_URL: BASE, AUTH_SECRET: 'synthetic-authors-secret-' + 'x'.repeat(40), TRUST_PROXY: 'true', RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', PUBLISH_TOKEN, AGENT_API_TOKEN: AGENT_TOKEN, TURNSTILE_SECRET_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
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
  for (const [, name, value] of body.matchAll(/<textarea name="([^"]+)"[^>]*>([\s\S]*?)<\/textarea>/g)) f.append(name, un(value));
  f.append('action', 'save');
  return f;
};
const main = (html) => html.match(/<main[\s\S]*<\/main>/)?.[0] ?? '';
const feed = (text) => text.replace(/"generated": "[^"]*"/, '').replace(/<lastBuildDate>[^<]*<\/lastBuildDate>/, '');

const author = (id) => one('SELECT * FROM authors WHERE id = ?', id);
const addAuthor = async (name, who = 'admin') => { const r = await send('/admin/authors', form({ name }), { who }); return Number(/authors\/(\d+)/.exec(r.loc)?.[1] ?? 0); };
/** Save a profile as the form would: the stored values unless given. */
const saveAuthor = (id, fields = {}, file, who = 'admin') => {
  const a = author(id);
  const all = { version: String(a.updated_at), action: 'save', name: a.name, title: a.title, bio: a.bio, otherNames: JSON.parse(a.other_names).join('\n'), photoAlt: a.photo_alt, ...(a.visible ? { visible: '1' } : {}), ...fields };
  for (const k of Object.keys(all)) if (all[k] === undefined) delete all[k];
  const f = form(all);
  if (file) f.set('photo', new Blob([file.bytes], { type: file.type ?? 'image/png' }), file.name ?? 'face.png');
  return send(`/admin/authors/${id}`, f, { who });
};
const draftRow = (id) => one('SELECT * FROM drafts WHERE id = ?', id);
const storyRow = (slug) => one('SELECT * FROM stories WHERE slug = ?', slug);
/** The editor form of a draft, as the page would send it. */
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
  const saved = await saveDraft(id, { title, author: 'Jordan Avery', section: 'news', area: 'churches', body: 'A made-up paragraph about a made-up picnic.', ...over }, who);
  if (saved.status !== 200) throw new Error(`could not prepare a draft: ${saved.status} ${saved.text}`);
  return id;
}
/** "Edit" a live story in the dashboard: its open draft. */
async function editLive(slug, who = 'editor') {
  const r = await send('/api/admin/stories/edit', form({ slug }), { who });
  const id = Number(/drafts\/(\d+)/.exec(r.loc)?.[1] ?? 0);
  if (!id) throw new Error(`could not open ${slug} for editing: ${r.status} ${r.loc}`);
  return id;
}
const bylineLink = (html) => main(html).match(/<a class="byline-author" href="([^"]+)"/)?.[1] ?? '';
const picker = (html) => html.match(/<div class="ed-author"[\s\S]*?<\/div>/)?.[0] ?? '';
const cardSlugs = (html) => [...main(html).matchAll(/class="card[^"]*" href="\/stories\/([^"/]+)\/"/g)].map((m) => m[1]);
const linkPage = async (id) => { const r = await get(`/admin/authors/${id}/link`, 'admin'); return { ...r, version: /name="version" value="(\d+)"/.exec(r.text)?.[1], items: [...r.text.matchAll(/name="story" value="([^"]+)"/g)].map((m) => m[1]) }; };
const apply = (id, items, version, who = 'admin') => send(`/admin/authors/${id}/link`, form({ action: 'apply', version, story: items }), { who });
const setStory = (slug, id) => run('UPDATE stories SET author_id = ?, rev = rev + 1 WHERE slug = ?', id, slug);

let browser;
try {
  // ================= the release before: what an unlinked story looks like =================
  const COMPARE = ['/stories/2026-09-01-picnic/', '/stories/2026-09-04-garden/', '/', '/news/', '/issues/'];
  const before = {};
  if (MAIN_DIR) {
    await start(MAIN_DIR);
    for (const u of COMPARE) before[u] = main((await get(u)).text);
    before.json = (await get('/stories.json')).text;
    before.rss = (await get('/rss.xml')).text;
    await stop();
    check('main build: the pages to compare with were read', COMPARE.every((u) => before[u].length > 100));
  } else console.log('SKIP  comparison with and rollback to the release before (set MAIN_DIR to its built checkout)');

  await start();
  const applied = q("SELECT name FROM schema_migrations WHERE name LIKE '050%'").map((r) => r.name);
  check('migration 050 applied to a database with stories, and rewrote none of them', applied.join() === '050_authors.sql' && q('SELECT COUNT(*) n FROM stories WHERE author_id IS NULL')[0].n === 4 && q('SELECT COUNT(*) n FROM stories')[0].n === 4, applied.join());

  // ================= unlinked stories are exactly as before =================
  if (MAIN_DIR) {
    for (const u of COMPARE) { const after = main((await get(u)).text); check(`<main> of ${u} is byte for byte the release before`, after === before[u], `${after.length} ${before[u].length}`); }
    const [j, x] = [(await get('/stories.json')).text, (await get('/rss.xml')).text];
    const diff = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return `${a.length}/${b.length} at ${i}: ${a.slice(i - 40, i + 80)} <> ${b.slice(i - 40, i + 80)}`; };
    check('stories.json and rss.xml are byte for byte the release before', feed(j) === feed(before.json) && feed(x) === feed(before.rss), feed(j) !== feed(before.json) ? diff(feed(j), feed(before.json)) : diff(feed(x), feed(before.rss)));
  }

  // ================= profiles (criteria 1 and 2) =================
  const users = () => JSON.stringify(q('SELECT * FROM users ORDER BY id')) + q('SELECT COUNT(*) n FROM invites')[0].n;
  const usersBefore = users();
  const jordan = await addAuthor('  Jordan   Avery ', 'editor');
  check('an editor creates a profile from a name alone; it starts hidden', author(jordan)?.name === 'Jordan Avery' && author(jordan).visible === 0 && author(jordan).slug === 'jordan-avery', JSON.stringify(author(jordan)));
  const zoe = await addAuthor('Zoë Ångström-Test');
  const twin1 = await addAuthor('Sam Lin'), twin2 = await addAuthor('Sam Lin');
  const greek = await addAuthor('Ωμέγα Δοκιμή');
  check('addresses: accents, two people with one name, and a name with no latin letters', author(zoe).slug === 'zoe-angstrom-test' && author(twin1).slug === 'sam-lin' && author(twin2).slug === 'sam-lin-2' && author(greek).slug === 'author', `${author(zoe).slug} ${author(twin2).slug} ${author(greek).slug}`);
  check('creating profiles made no account and no invitation', users() === usersBefore);
  for (const who of ['writer', 'section']) {
    const n = q('SELECT COUNT(*) n FROM authors')[0].n;
    const statuses = [(await get('/admin/authors', who)).status, (await get(`/admin/authors/${jordan}`, who)).status, (await send('/admin/authors', form({ name: 'Forged' }), { who })).status, (await saveAuthor(jordan, { visible: '1' }, null, who)).status, (await get(`/admin/authors/${jordan}/photo`, who)).status];
    check(`${who}: cannot list, open, create or change profiles`, statuses.every((s) => s === 403) && q('SELECT COUNT(*) n FROM authors')[0].n === n && author(jordan).visible === 0, statuses.join());
  }
  check('signed out: profile pages go to sign-in', (await get('/admin/authors')).status === 302);
  check('a cross-origin post is refused', (await send('/admin/authors', form({ name: 'Cross' }), { origin: 'https://elsewhere.example.invalid' })).status === 403 && !one("SELECT 1 x FROM authors WHERE name = 'Cross'"));
  check('an editor may not link existing stories', (await get(`/admin/authors/${jordan}/link`, 'editor')).status === 403 && (await apply(jordan, ['0:2026-09-01-picnic'], '0', 'editor')).status === 403 && !(await get(`/admin/authors/${jordan}`, 'editor')).text.includes('Link existing stories'));
  const list = await get('/admin/authors', 'admin');
  check('the list names every profile and says they are not logins; no account email appears', list.status === 200 && list.text.includes('Zoë Ångström-Test') && list.text.includes('not a login') && !/example\.test/.test(main(list.text)));

  // ---- validation and photos ----
  const unchanged = JSON.stringify(author(jordan));
  const refused = async (name, fields, file, pattern, status = 400) => {
    const r = await saveAuthor(jordan, fields, file);
    check(name, r.status === status && pattern.test(r.text) && JSON.stringify(author(jordan)) === unchanged, `${r.status} ${r.text.match(/admin-error[^>]*>([^<]*)/)?.[1]}`);
    return r;
  };
  let r = await refused('a bio over 1,000 characters is refused, not cut, and stays in the form', { bio: 'b'.repeat(1001), title: 'Typed title' }, null, /up to 1000 characters/);
  check('...with the typed values kept', r.text.includes('value="Typed title"') && r.text.includes('b'.repeat(1001)));
  await refused('an empty name is refused', { name: '   ' }, null, /Enter the name/);
  await refused('a photo without a description is refused', {}, { bytes: TALL }, /Describe the photo/);
  await refused('a file that is not an image is refused', { photoAlt: 'x' }, { bytes: Buffer.from('<svg/>'), name: 'x.png' }, /JPG, PNG, WebP or AVIF/);
  await refused('a photo over 10 MB is refused', { photoAlt: 'x' }, { bytes: Buffer.concat([TALL, Buffer.alloc(10 * 1024 * 1024)]) }, /larger than 10 MB/);
  await refused('a small file claiming enormous dimensions is refused (the library’s limits)', { photoAlt: 'x' }, { bytes: png(2, 2, [0, 0, 0], [40000, 10]) }, /too large to use/);
  const portraits = () => { const d = path.join(scratch, 'uploads', 'authors'); return fs.existsSync(d) ? fs.readdirSync(d).sort() : []; };
  check('none of the refused files was kept', portraits().length === 0, portraits().join());
  r = await saveAuthor(jordan, { title: 'Youth volunteer', bio: 'Jordan is made up.\nThe <b>second</b> line & more.', photoAlt: 'A made-up portrait' }, { bytes: TALL });
  check('title, bio and photo are saved; the profile is still hidden', r.status === 200 && author(jordan).photo_file === `${sha(TALL)}.png` && author(jordan).visible === 0 && author(jordan).bio.includes('<b>second</b>'));
  check('the photo is stored outside media/, so /media cannot serve it', portraits().join() === `${sha(TALL)}.png` && (await get(`/media/authors/${sha(TALL)}.png`)).status === 404 && (await get(`/media/../uploads/authors/${sha(TALL)}.png`)).status === 404);
  const editPage = await get(`/admin/authors/${jordan}`, 'admin');
  check('the editor is told what will be public and that only a name is needed', /Hidden\. Readers see nothing/.test(editPage.text) && /Only the name is needed/.test(editPage.text) && /No account or email address is ever shown/.test(editPage.text) && /Location and camera details are removed/.test(editPage.text));
  check('the dashboard shows the hidden photo only to a signed-in manager', (await get(`/admin/authors/${jordan}/photo`, 'admin')).buf.equals(TALL) && (await get(`/admin/authors/${jordan}/photo`)).status === 302);

  // ================= privacy: hidden, unknown, empty and malformed are one 404 =================
  await saveAuthor(zoe, { visible: '1' }); // visible, no story
  setStory('2026-09-01-picnic', jordan); // linked, but hidden
  const miss = await get('/authors/nobody-at-all/');
  check('an unknown address is 404, not stored', miss.status === 404 && miss.headers.get('cache-control') === 'no-store', `${miss.status} ${miss.headers.get('cache-control')}`);
  const hiddenPaths = ['/authors/jordan-avery/', '/authors/jordan-avery', '/authors/jordan-avery/page/1/', '/authors/jordan-avery/page/2/', '/authors/jordan-avery/photo', '/authors/zoe-angstrom-test/', '/authors/zoe-angstrom-test/page/1/', '/authors/zoe-angstrom-test/photo',
    '/authors/nobody-at-all/page/1/', '/authors/Jordan-Avery/', '/authors/jordan_avery/', '/authors/a--b/', '/authors/%2e%2e%2f/', `/authors/${'x'.repeat(120)}/`, '/authors/jordan-avery/page/0/', '/authors/jordan-avery/page/x/', '/authors/jordan-avery/page/02/'];
  const missPhoto = await get('/authors/nobody-at-all/photo');
  for (const u of hiddenPaths) {
    const a = await get(u), b = await get(u);
    // The photo address is a file route: it answers like the photo of an unknown profile, the pages like an unknown page.
    check(`${u.slice(0, 50)}: the same 404 as an unknown address, no-store, never cached`, a.status === 404 && a.buf.equals(u.endsWith('/photo') ? missPhoto.buf : miss.buf) && a.headers.get('cache-control') === 'no-store' && !b.headers.get('x-page-cache'), `${a.status} ${a.headers.get('cache-control')} ${b.headers.get('x-page-cache')} ${a.buf.length}/${miss.buf.length}`);
  }
  for (const u of ['/authors/', '/authors/a/b/']) { const x = await get(u); check(`${u}: nothing there`, x.status === 404); }
  let page = await get('/stories/2026-09-01-picnic/');
  check('a story linked to a hidden profile shows a plain byline, no block and no address', !bylineLink(page.text) && !main(page.text).includes('about-author') && !main(page.text).includes('/authors/'));

  // ================= visible: page, byline, block (criteria 5, 6, 8) =================
  await saveAuthor(jordan, { visible: '1' });
  page = await get('/stories/2026-09-01-picnic/');
  check('shown: the byline links to the author page on the very next request', bylineLink(page.text) === '/authors/jordan-avery/' && main(page.text).includes('<strong>Jordan Avery</strong>'), bylineLink(page.text));
  const block = main(page.text).match(/<section class="about-author"[\s\S]*?<\/section>/)?.[0] ?? '';
  check('"About the author" shows name, title, bio paragraphs and photo, escaped', block.includes('About the author') && block.includes('Youth volunteer') && block.includes('<p>Jordan is made up.</p>') && block.includes('&lt;b&gt;second&lt;/b&gt;') && !block.includes('<b>second') && block.includes('alt="A made-up portrait"') && block.includes('/authors/jordan-avery/photo?v='), block.slice(0, 300));
  check('the block sits after the story text and before the share row, outside what Listen reads', main(page.text).indexOf('id="article-body"') < main(page.text).indexOf('about-author') && main(page.text).indexOf('about-author') < main(page.text).indexOf('class="share"'));
  const ld = JSON.parse(page.text.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  check('structured data names the author’s page', ld.author.name === 'Jordan Avery' && ld.author.url === `${SITE}/authors/jordan-avery/`, JSON.stringify(ld.author));
  const other = await get('/stories/2026-09-04-garden/');
  check('an unlinked story has no author url, link or block', !main(other.text).includes('/authors/') && !main(other.text).includes('about-author') && JSON.parse(other.text.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]).author.url === undefined);
  if (MAIN_DIR) check('...and its <main> is still byte for byte the release before', main(other.text) === before['/stories/2026-09-04-garden/']);

  let ap = await get('/authors/jordan-avery/');
  check('the author page lists the linked live story with a title, canonical address and structured data', ap.status === 200 && ap.headers.get('x-page-cache') === 'miss' && cardSlugs(ap.text).join() === '2026-09-01-picnic' && /<title>Jordan Avery \| IMConnected<\/title>/.test(ap.text) && ap.text.includes(`<link rel="canonical" href="${SITE}/authors/jordan-avery/">`) && ap.text.includes('"ProfilePage"') && /<h1>Jordan Avery<\/h1>/.test(ap.text), `${ap.status} ${cardSlugs(ap.text)}`);
  check('it comes from the public page cache', (await get('/authors/jordan-avery/')).headers.get('x-page-cache') === 'hit');
  const photo = await get('/authors/jordan-avery/photo');
  check('the photo is served, with its type and a short cache', photo.status === 200 && photo.buf.equals(TALL) && photo.headers.get('content-type') === 'image/png' && photo.headers.get('x-content-type-options') === 'nosniff' && /max-age=60/.test(photo.headers.get('cache-control')));
  const everyPublic = [page.text, ap.text, (await get('/stories.json')).text, (await get('/rss.xml')).text, (await get('/')).text].join();
  check('no account email or other name appears on any public page or feed', !/@example\.test/.test(everyPublic));
  const json = JSON.parse((await get('/stories.json')).text);
  check('stories.json gains nothing: same version, no profile field', !JSON.stringify(json).includes('jordan-avery') && !Object.keys((json.stories ?? json.items ?? [])[0] ?? {}).some((k) => /authorPage|authorUrl|authorId|profile/i.test(k)), Object.keys((json.stories ?? json.items ?? [])[0] ?? {}).join());
  if (MAIN_DIR) check('...it is byte for byte the release before even with a linked story', feed((await get('/stories.json')).text) === feed(before.json) && feed((await get('/rss.xml')).text) === feed(before.rss));
  const studioList = await (await fetch(BASE + '/api/stories', { headers: { Authorization: `Bearer ${PUBLISH_TOKEN}` } })).text();
  check('the Studio list gains nothing either', studioList.includes('2026-09-01-picnic') && !/authorPage|authorId|author_id|jordan-avery/.test(studioList));

  // ---- a bio is needed for the block; names that no longer match do not link ----
  await saveAuthor(jordan, { bio: '' });
  page = await get('/stories/2026-09-01-picnic/');
  check('no bio: the byline still links and there is no block', bylineLink(page.text) !== '' && !main(page.text).includes('about-author'));
  await saveAuthor(jordan, { bio: 'Jordan is made up.' });

  await saveAuthor(jordan, { name: 'Jordan Avery-Brooks' });
  check('renamed: the address stays, and a byline with the old name stops linking', author(jordan).slug === 'jordan-avery' && !bylineLink((await get('/stories/2026-09-01-picnic/')).text) && (await get('/authors/jordan-avery/')).status === 404);
  r = await get(`/admin/authors/${jordan}`, 'admin');
  check('...and the editor is told a linked story no longer shows the link', /1 more is linked but signed with a different name/.test(r.text));
  r = await saveAuthor(jordan, { name: 'Jordan Avery', keepOldName: '1' });
  await saveAuthor(jordan, { name: 'Jordan Brooks', keepOldName: '1' });
  check('renamed with “keep linking”: the old name is remembered and the byline links again', JSON.parse(author(jordan).other_names).includes('Jordan Avery') && bylineLink((await get('/stories/2026-09-01-picnic/')).text) === '/authors/jordan-avery/' && /<h1>Jordan Brooks<\/h1>/.test((await get('/authors/jordan-avery/')).text));
  await saveAuthor(jordan, { name: 'Jordan Avery', otherNames: '' });
  run("UPDATE stories SET author = 'Somebody Else', rev = rev + 1 WHERE slug = '2026-09-01-picnic'");
  await saveAuthor(jordan, { title: 'Volunteer writer' });
  check('a byline edited after linking never links to that profile', !bylineLink((await get('/stories/2026-09-01-picnic/')).text));
  run("UPDATE stories SET author = 'Jordan Avery', rev = rev + 1 WHERE slug = '2026-09-01-picnic'");
  await saveAuthor(jordan, { title: 'Youth volunteer' });

  // ---- a new address ----
  const temp = await addAuthor('Temp Person');
  await saveAuthor(temp, { name: 'Initials Only', newAddress: '1' });
  const second = await addAuthor('Temp Person');
  check('a new address can be made, and an old one is never given to anyone else', author(temp).slug === 'initials-only' && author(second).slug === 'temp-person-2', `${author(temp).slug} ${author(second).slug}`);

  // ---- conflicts and deleting ----
  r = await send(`/admin/authors/${jordan}`, form({ version: '1', action: 'save', name: 'Overwrite', title: '', bio: '', otherNames: '', photoAlt: 'x' }));
  check('a stale profile save is 409 and changes nothing', r.status === 409 && author(jordan).name === 'Jordan Avery', `${r.status} ${author(jordan).name} ${r.text.match(/admin-(?:error|ok)[^>]*>([^<]*)/)?.[1]}`);
  // M1: two people editing. The loser's form must never overwrite, however often it is sent.
  const clash = await addAuthor('Taylor Brook');
  await saveAuthor(clash, { visible: '1', bio: 'The old made-up bio.' });
  const staleVersion = String(author(clash).updated_at);
  await saveAuthor(clash, { visible: undefined, bio: 'A corrected made-up bio.' }); // someone else hides it
  const stale = () => form({ version: staleVersion, action: 'save', name: 'Taylor Brook', title: 'Typed by the loser', bio: 'The old made-up bio.', otherNames: '', photoAlt: '', visible: '1' });
  r = await send(`/admin/authors/${clash}`, stale());
  check('a 409 keeps what was typed and offers the latest version in a new tab', r.status === 409 && r.text.includes('value="Typed by the loser"') && /What you typed is still in the form below/.test(r.text) && new RegExp(`href="/admin/authors/${clash}" target="_blank" rel="noopener"`).test(r.text), String(r.status));
  check('...and keeps the old version in the form and the delete form', (r.text.match(new RegExp(`name="version" value="${staleVersion}"`, 'g')) ?? []).length >= 1 && !r.text.includes(`name="version" value="${author(clash).updated_at}"`), r.text.match(/name="version" value="\d+"/g)?.join());
  const again1 = await send(`/admin/authors/${clash}`, resubmit(r.text));
  const again2 = await send(`/admin/authors/${clash}`, resubmit(again1.text));
  check('pressing Save again on the returned form is refused again: the hidden profile and its new bio stand', again1.status === 409 && again2.status === 409 && author(clash).visible === 0 && author(clash).bio === 'A corrected made-up bio.' && author(clash).title === '', `${again1.status} ${again2.status} ${author(clash).visible} ${author(clash).bio}`);

  // M2: the advice about other names
  r = await get(`/admin/authors/${clash}`, 'admin');
  check('other names: the field says readers can tell, and not to add a private pen name', /A story signed this way will link to this profile, so readers can tell it is the same person/.test(r.text) && /pen name or initials that should stay private/.test(r.text) && !/Not shown to readers/.test(r.text));

  // L5: invisible characters
  const count = () => q('SELECT COUNT(*) n FROM authors')[0].n;
  for (const [label, value] of [['zero-width space', '\u200B'], ['direction marks', '\u200E\u200F'], ['word joiner and BOM', '\u2060\uFEFF'], ['joiners alone', '\u200C\u200D']]) {
    const n = count();
    const x = await send('/admin/authors', form({ name: value }));
    check(`a name of only ${label} is refused`, x.status === 400 && count() === n && /Enter the name/.test(x.text), String(x.status));
  }
  const inv = await addAuthor('\uFEFFAri\u200Bel\u200E \u2060Penn\u200F');
  check('invisible characters are stripped from a name, and its address is clean', author(inv).name === 'Ariel Penn' && author(inv).slug === 'ariel-penn', JSON.stringify([author(inv).name, author(inv).slug]));
  const joined = await addAuthor('Nima\u200Cyan \u200D Test');
  check('the joiners real words need are kept', author(joined).name.includes('\u200C') && author(joined).name.includes('\u200D'));
  await saveAuthor(inv, { otherNames: 'A\u200B. Penn\n\u200B\n' });
  check('...and from other names, where an empty one is dropped', author(inv).other_names === '["A. Penn"]', author(inv).other_names);

  // the limit on other names
  const names = (n) => Array.from({ length: n }, (_, i) => `Pen Name ${i}`).join('\n');
  r = await saveAuthor(inv, { otherNames: names(11) });
  check('eleven other names are refused, not cut', r.status === 400 && /up to 10 other names/.test(r.text) && author(inv).other_names === '["A. Penn"]', String(r.status));
  r = await saveAuthor(inv, { otherNames: 'x'.repeat(121) });
  check('an other name over 120 characters is refused', r.status === 400 && author(inv).other_names === '["A. Penn"]');
  r = await saveAuthor(inv, { otherNames: names(10) });
  check('ten are accepted', r.status === 200 && JSON.parse(author(inv).other_names).length === 10);
  r = await saveAuthor(inv, { name: 'Ariel Penn Gray', keepOldName: '1' });
  check('keeping an old name respects the same limit', r.status === 400 && author(inv).name === 'Ariel Penn');

  // L6: a new address with the same name
  const addr = await addAuthor('Robin Vale');
  await saveAuthor(addr, { visible: '1' });
  setStory('2026-09-03-choir', addr);
  run("UPDATE stories SET author = 'Robin Vale', rev = rev + 1 WHERE slug = '2026-09-03-choir'");
  check('(the profile has a page)', (await get('/authors/robin-vale/')).status === 200);
  r = await saveAuthor(addr, { newAddress: '1' });
  check('a new address with an unchanged name really makes one, and says so', author(addr).slug === 'robin-vale-2' && /web address is now \/authors\/robin-vale-2\//.test(r.text), `${author(addr).slug} ${r.status}`);
  check('...and the old one stops working at once', (await get('/authors/robin-vale/')).status === 404 && (await get('/authors/robin-vale-2/')).status === 200);
  await saveAuthor(addr, { newAddress: '1' });
  check('...never going back to an earlier one', author(addr).slug === 'robin-vale-3');
  run("UPDATE stories SET author_id = NULL, author = 'Morgan Vale', rev = rev + 1 WHERE slug = '2026-09-03-choir'");

  r = await send(`/admin/authors/${jordan}`, form({ version: String(author(jordan).updated_at), action: 'delete' }));
  check('a profile in use cannot be deleted', r.status === 409 && !!author(jordan) && /can’t be deleted/.test(r.text), String(r.status));
  r = await send(`/admin/authors/${second}`, form({ version: String(author(second).updated_at), action: 'delete' }));
  check('an unused profile can be', r.status === 303 && !author(second));
  check('profile changes are audited by id, without names', q("SELECT action, target, detail FROM audit_log WHERE action LIKE 'author.%'").length > 5 && !q("SELECT detail FROM audit_log WHERE action LIKE 'author.%'").some((a) => /Jordan|Temp/.test(a.detail ?? '')));

  // ================= the story editor (criteria 3 and 4) =================
  await saveAuthor(twin1, { visible: '1', title: 'Gardener' });
  const d1 = await newDraft('Synthetic linked story');
  let ed = await get(`/admin/drafts/${d1}`, 'editor');
  check('the editor offers profiles under the Author box, hidden ones marked for those who manage them', picker(ed.text).includes('name="authorProfile"') && picker(ed.text).includes('form="draft-form"') && /Sam Lin, Gardener \(\/authors\/sam-lin\/\)/.test(picker(ed.text)) && /\(hidden\)/.test(picker(ed.text)));
  check('free text still works: a draft with no choice keeps none', draftRow(d1).author_id === null);
  r = await saveDraft(d1, { authorProfile: '' });
  check('saving the untouched “No profile” stores no choice', r.status === 200 && draftRow(d1).author_id === null, `${r.status} ${r.text}`);
  r = await saveDraft(d1, { authorProfile: String(jordan) });
  check('choosing a profile links the draft; the typed name is what is stored', draftRow(d1).author_id === jordan && draftRow(d1).author === 'Jordan Avery');
  await saveDraft(d1, { title: 'Synthetic linked story, retitled' });
  check('a form without the field (an older tab) keeps the link', draftRow(d1).author_id === jordan);
  await publish(d1);
  const s1 = () => one("SELECT * FROM stories WHERE draft_id = ?", d1);
  check('publishing puts the link on the story; the draft then follows the story', s1()?.author_id === jordan && draftRow(d1).author_id === null && draftRow(d1).status === 'published', JSON.stringify([s1()?.author_id, draftRow(d1).author_id]));
  const linked = s1().slug;
  check('the published byline links', bylineLink((await get(`/stories/${linked}/`)).text) === '/authors/jordan-avery/');

  const reopened = await editLive(linked);
  ed = await get(`/admin/drafts/${reopened}`, 'editor');
  check('reopened: the editor shows the story’s profile selected', new RegExp(`<option value="${jordan}" selected`).test(ed.text));
  await saveDraft(reopened, { authorProfile: String(jordan), title: 'Pathfinders plant fruit trees' });
  await publish(reopened);
  check('publish changes keeps the link', storyRow(linked).author_id === jordan && storyRow(linked).title === 'Pathfinders plant fruit trees');
  await send('/api/admin/stories/unpublish', form({ slug: linked }), { who: 'editor' });
  check('unpublished: the author page no longer lists it', !cardSlugs((await get('/authors/jordan-avery/')).text).includes(linked));
  await publish(d1);
  check('unpublish and publish again keeps the link', storyRow(linked).author_id === jordan && storyRow(linked).status === 'live');

  const again = await editLive(linked);
  await saveDraft(again, { authorProfile: '' });
  check('choosing “No profile” over a shown link is an explicit removal', draftRow(again).author_id === 0, String(draftRow(again).author_id));
  await publish(again);
  check('...and publishing it unlinks the story', storyRow(linked).author_id === null && !bylineLink((await get(`/stories/${linked}/`)).text));

  // ---- revisions ----
  const d2 = await newDraft('Synthetic revision story');
  await saveDraft(d2, { authorProfile: String(jordan) });
  const revs = () => q('SELECT id, payload FROM draft_revisions WHERE draft_id = ? ORDER BY id', d2);
  const old = revs()[0];
  run('UPDATE draft_revisions SET payload = ? WHERE id = ?', (() => { const p = JSON.parse(old.payload); delete p.fields.authorId; p.fields.title = 'From before profiles'; return JSON.stringify(p); })(), old.id);
  const restore = (rev) => fetch(`${BASE}/api/admin/drafts/${d2}/revisions`, { method: 'POST', headers: { Origin: BASE, ...cookieOf('editor'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ version: String(draftRow(d2).updated_at), revisionId: String(rev) }) }).then(async (x) => ({ status: x.status, text: await x.text() }));
  r = await restore(old.id);
  check('restoring a revision saved before profiles keeps the current link', r.status === 200 && draftRow(d2).title === 'From before profiles' && draftRow(d2).author_id === jordan, `${r.status} ${r.text.slice(0, 200)} ${draftRow(d2).author_id}`);
  await saveDraft(d2, { authorProfile: String(twin1), author: 'Sam Lin' });
  const withJordan = revs().reverse().find((x) => JSON.parse(x.payload).fields.authorId === jordan);
  r = await restore(withJordan.id);
  check('restoring a newer revision brings its link back', r.status === 200 && draftRow(d2).author_id === jordan, `${r.status} ${draftRow(d2).author_id}`);

  // ---- Contributors never learn of hidden profiles ----
  const secret = await addAuthor('Quietly Hidden');
  const mine = await newDraft('Synthetic contributor story', { author: 'Jordan Avery' }, 'writer');
  let w = await get(`/admin/drafts/${mine}`, 'writer');
  check('a contributor is offered visible profiles only', picker(w.text).includes('Jordan Avery') && !w.text.includes('Quietly Hidden') && !w.text.includes('(hidden)') && !w.text.includes('quietly-hidden'));
  const attempt = async (value) => { const x = await saveDraft(mine, { authorProfile: value }, 'writer'); const body = JSON.parse(x.text); delete body.updatedAt; delete body.savedAt; return { status: x.status, body: JSON.stringify(body), stored: draftRow(mine).author_id }; };
  const forgedHidden = await attempt(String(secret)), forgedMissing = await attempt('999999'), forgedText = await attempt('1 OR 1=1');
  check('a forged hidden id, a missing one and nonsense are answered alike and change nothing', forgedHidden.stored === null && forgedMissing.stored === null && forgedText.stored === null && forgedHidden.status === forgedMissing.status && forgedHidden.body === forgedMissing.body, JSON.stringify([forgedHidden, forgedMissing]));
  run('UPDATE drafts SET author_id = ? WHERE id = ?', secret, mine);
  w = await get(`/admin/drafts/${mine}`, 'writer');
  check('a draft an editor linked to a hidden profile says nothing about it to the contributor', !w.text.includes('Quietly Hidden') && !w.text.includes('quietly-hidden') && !picker(w.text).includes(`value="${secret}"`) && !/hidden, so readers/.test(w.text));
  await saveDraft(mine, { authorProfile: '' }, 'writer');
  check('...and their save keeps it', draftRow(mine).author_id === secret);
  await saveDraft(mine, { authorProfile: String(jordan) }, 'writer');
  check('...and so does choosing another one: they never saw the link they would replace', draftRow(mine).author_id === secret, String(draftRow(mine).author_id));
  run('UPDATE drafts SET author_id = NULL WHERE id = ?', mine);
  await saveDraft(mine, { authorProfile: String(jordan) }, 'writer');
  check('a contributor may choose a visible profile', draftRow(mine).author_id === jordan);
  const empty = await newDraft('Synthetic empty byline', { author: '' });
  await saveDraft(empty, { authorProfile: String(jordan) });
  check('choosing with an empty Author box fills the name (and title) in', draftRow(empty).author === 'Jordan Avery' && draftRow(empty).author_title === 'Youth volunteer');
  const typed = await newDraft('Synthetic other byline', { author: 'J. A.' });
  await saveDraft(typed, { authorProfile: String(jordan) });
  ed = await get(`/admin/drafts/${typed}`, 'editor');
  check('typed text is never replaced, and the editor is told it will not link', draftRow(typed).author === 'J. A.' && /does not match “Jordan Avery”/.test(picker(ed.text)));

  // ---- M2: other names reach only people who manage profiles ----
  await saveAuthor(jordan, { otherNames: 'J. Q. Private-Name' });
  for (const who of ['writer', 'section']) {
    const own = await newDraft(`Synthetic ${who} other-name story`, { author: 'J. Q. Private-Name', authorProfile: String(jordan) }, who);
    const view = await get(`/admin/drafts/${own}`, who);
    check(`${who}: the editor page carries no other name (except the byline they typed)`, !view.text.includes('data-names') && !picker(view.text).includes('Private-Name'), picker(view.text));
    const x = JSON.parse((await saveDraft(own, {}, who)).text);
    check(`${who}: the server decides the note: an other name links, so there is none, and no name is sent`, x.author?.note === '' && x.author.offered === String(jordan) && !JSON.stringify(x).includes('Private-Name'), JSON.stringify(x.author));
    const y = JSON.parse((await saveDraft(own, { author: 'Someone Different' }, who)).text);
    check(`${who}: ...and a name that does not link gets the mismatch note`, /does not match “Jordan Avery”/.test(y.author?.note ?? '') && !JSON.stringify(y).includes('Private-Name'), JSON.stringify(y.author));
  }
  const forEditor = await get(`/admin/drafts/${mine}`, 'editor');
  check('a person who manages profiles gets them for the live note', forEditor.text.includes('data-names') && picker(forEditor.text).includes('J. Q. Private-Name'));
  await saveAuthor(jordan, { otherNames: '' });

  // ---- L2: an unchanged menu changes nothing ----
  const staleDraft = await newDraft('Synthetic stale tab story', {}, 'writer');
  run('UPDATE drafts SET author_id = ? WHERE id = ?', secret, staleDraft); // linked to a hidden profile: the tab shows none
  const tab = await get(`/admin/drafts/${staleDraft}`, 'writer');
  const hidden = /<input[^>]*name="authorProfileWas"[^>]*>/.exec(tab.text)?.[0] ?? '';
  const offered = hidden ? / value="(\d*)"/.exec(hidden)?.[1] ?? '' : undefined;
  await saveAuthor(secret, { visible: '1' }); // ...and then it becomes visible
  await saveDraft(staleDraft, { authorProfile: '', authorProfileWas: offered }, 'writer');
  check('a stale tab does not remove a link its user was never shown', offered === '' && draftRow(staleDraft).author_id === secret, `${offered} ${draftRow(staleDraft).author_id}`);
  await saveDraft(staleDraft, { authorProfile: '', authorProfileWas: String(secret) }, 'writer');
  check('...while removing a link that was shown still works', draftRow(staleDraft).author_id === 0);
  await saveAuthor(secret, { visible: undefined });
  check('a byline that only looks the same because of an invisible character is the same name', sameByline('Ann\u200b Reed', ['Ann Reed']) && sameByline('Ann Reed\ufeff', ['Ann Reed']) && !sameByline('Ann Reeds', ['Ann Reed']) && !sameByline('\u200b', ['']));

  // ---- L3: restoring "no profile" removes a later link ----
  story('2026-09-05-restore', { date: '2026-09-05' });
  const rd = await editLive('2026-09-05-restore');
  await saveDraft(rd, { title: 'Before any profile' });
  await saveDraft(rd, { title: 'With a profile', authorProfile: String(jordan) });
  const noProfile = q('SELECT id, payload FROM draft_revisions WHERE draft_id = ? ORDER BY id DESC', rd)[0];
  check('a revision records the choice in effect, including none', JSON.parse(noProfile.payload).fields.authorId === 0, JSON.parse(noProfile.payload).fields.authorId);
  const rr = await fetch(`${BASE}/api/admin/drafts/${rd}/revisions`, { method: 'POST', headers: { Origin: BASE, ...cookieOf('editor'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ version: String(draftRow(rd).updated_at), revisionId: String(noProfile.id) }) });
  check('restoring it removes the profile chosen since', rr.status === 200 && draftRow(rd).author_id === 0, `${rr.status} ${draftRow(rd).author_id}`);
  // A draft that follows its story keeps following it when the choice restored is the one in effect.
  story('2026-09-06-follow', { date: '2026-09-06' });
  setStory('2026-09-06-follow', jordan);
  const fd = await editLive('2026-09-06-follow');
  run('UPDATE drafts SET author_id = NULL WHERE id = ?', fd);
  await saveDraft(fd, { title: 'Follows' });
  await saveDraft(fd, { title: 'Follows still' });
  const same = q('SELECT id FROM draft_revisions WHERE draft_id = ? ORDER BY id DESC', fd)[0];
  await fetch(`${BASE}/api/admin/drafts/${fd}/revisions`, { method: 'POST', headers: { Origin: BASE, ...cookieOf('editor'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ version: String(draftRow(fd).updated_at), revisionId: String(same.id) }) });
  check('restoring the same choice writes none of its own', draftRow(fd).title === 'Follows' && draftRow(fd).author_id === null, `${draftRow(fd).title} ${draftRow(fd).author_id}`);
  run("UPDATE drafts SET status = 'rejected' WHERE id IN (?, ?)", rd, fd);
  run("UPDATE stories SET status = 'unpublished', rev = rev + 1 WHERE slug IN ('2026-09-05-restore', '2026-09-06-follow')");

  // ---- a hidden link reads like no link, and a Contributor cannot write over it ----
  const openW = await addAuthor('Open Writer'), shutW = await addAuthor('Shut Writer');
  await saveAuthor(openW, { visible: '1' });
  const twinPlain = await newDraft('Synthetic unlinked twin', { author: 'Open Writer' }, 'writer');
  const twinHidden = await newDraft('Synthetic hidden-linked twin', { author: 'Open Writer' }, 'writer');
  run('UPDATE drafts SET author_id = ? WHERE id = ?', shutW, twinHidden);
  const seen = async (id) => picker((await get(`/admin/drafts/${id}`, 'writer')).text);
  check('a contributor sees the same author menu and note whether or not there is a hidden link', (await seen(twinHidden)) === (await seen(twinPlain)) && !!(await seen(twinPlain)), await seen(twinHidden));
  await saveDraft(twinHidden, { authorProfile: String(openW), authorProfileWas: '' }, 'writer');
  check('choosing a profile there does not write over the hidden link', draftRow(twinHidden).author_id === shutW, String(draftRow(twinHidden).author_id));
  await saveDraft(twinPlain, { authorProfile: String(openW), authorProfileWas: '' }, 'writer');
  check('...while it does link a draft with none', draftRow(twinPlain).author_id === openW);
  await saveDraft(twinHidden, { authorProfile: String(openW), authorProfileWas: String(shutW) }, 'editor');
  check('an editor, who sees it, can change it', draftRow(twinHidden).author_id === openW);

  // ---- the draft gives its choice to the story, and takes it back when reopened ----
  const round = await newDraft('Synthetic reopened story', { author: 'Open Writer' });
  await saveDraft(round, { authorProfile: String(openW) });
  await publish(round);
  const roundSlug = draftRow(round).slug;
  check('publishing clears the draft’s own choice: the story holds it', storyRow(roundSlug).author_id === openW && draftRow(round).author_id === null, String(draftRow(round).author_id));
  const again4 = await editLive(roundSlug);
  check('editing the story again gives the draft the story’s link', again4 === round && draftRow(round).author_id === openW, `${again4} ${draftRow(round).author_id}`);
  run("UPDATE drafts SET status = 'rejected', rejected_at = ? WHERE id IN (?, ?, ?)", Date.now(), round, twinPlain, twinHidden);
  run("UPDATE stories SET status = 'unpublished', rev = rev + 1 WHERE slug = ?", roundSlug);

  // ---- every other writer keeps the link ----
  const keep = '2026-09-02-bake-sale';
  setStory(keep, jordan);
  await send('/admin/bulk', form({ action: 'editstory', step: 'run', slug: keep, tick_date: '1', e_date: '2026-09-02', tick_featured: '1', e_featured: 'on' }), { who: 'admin' });
  check('bulk edit keeps it', storyRow(keep).featured === 1 && storyRow(keep).author_id === jordan, JSON.stringify([storyRow(keep).featured, storyRow(keep).author_id]));
  const studio = (author) => fetch(BASE + '/api/publish', { method: 'POST', headers: { Authorization: `Bearer ${PUBLISH_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ newsletter: { name: 'N', issueDate: '2026-10-19' }, stories: [{ ref: 'a', title: 'Studio Profile Story', section: 'news', area: 'conference', author, authorPage: 'jordan-avery', authorId: jordan, body: 'Made-up Studio text, plain.' }] }) }).then((x) => x.json());
  const made = await studio('Jordan Avery');
  const studioSlug = one("SELECT slug FROM stories WHERE title = 'Studio Profile Story'")?.slug;
  check('Studio cannot set a link', made.ok === true && storyRow(studioSlug).author_id === null, JSON.stringify(made));
  setStory(studioSlug, jordan);
  await studio('Jordan Avery');
  check('a Studio republish keeps it', storyRow(studioSlug).author_id === jordan);
  await studio('Another Name');
  check('...and with another byline it simply does not show', storyRow(studioSlug).author_id === jordan && !bylineLink((await get(`/stories/${studioSlug}/`)).text));

  const agent = (endpoint, body) => fetch(BASE + endpoint, { method: 'POST', headers: { Authorization: `Bearer ${AGENT_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (x) => ({ status: x.status, data: await x.json().catch(() => ({})) }));
  let a = await agent('/api/agent/stories', { title: 'Agent made-up story', section: 'news', area: 'conference', author: 'Jordan Avery', body: 'A made-up paragraph from a pretend agent, long enough to pass.'.repeat(2), sourceUrl: 'https://example.test/post/1', authorId: jordan, authorProfile: String(jordan) });
  const agentDraft = one("SELECT * FROM drafts WHERE title = 'Agent made-up story'");
  check('the agent cannot set a link when creating', !agentDraft || agentDraft.author_id === null, `${a.status} ${JSON.stringify(a.data)}`);
  a = await agent('/api/agent/stories/reopen', { slug: keep, requestId: 'authors-reopen-0001', changes: { authorId: jordan } });
  check('...nor through reopen changes (refused as an unknown field)', a.status === 400 && a.data.error === 'bad_field', JSON.stringify(a.data));
  a = await agent('/api/agent/stories/reopen', { slug: keep, requestId: 'authors-reopen-0002', changes: { title: 'Bake sale raises money for camp' } });
  const agentCopy = one('SELECT * FROM drafts WHERE slug = ?', keep);
  check('a reopened draft carries the story’s link, and publishing keeps it', a.status === 201 && agentCopy.author_id === jordan, `${a.status} ${JSON.stringify(a.data)} ${agentCopy?.author_id}`);
  await publish(agentCopy.id);
  check('...published', storyRow(keep).author_id === jordan && storyRow(keep).title === 'Bake sale raises money for camp');
  check('the agent’s read-back says nothing about profiles', !JSON.stringify((await fetch(`${BASE}/api/agent/stories/${agentDraft.id}`, { headers: { Authorization: `Bearer ${AGENT_TOKEN}` } }).then((x) => x.json()))).match(/authorId|author_id|authorPage|jordan-avery/));

  // ---- the import script ----
  const imp = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-authors-import-'));
  fs.writeFileSync(path.join(imp, '2026-08-01-archive.md'), '---\ntitle: "Looking back at the spring workday"\ndek: "x"\nsection: news\narea: churches\nauthor: "Jordan Avery"\ndate: 2026-08-01\n---\nMade-up archive text.\n');
  const runImport = (...extra) => new Promise((resolve) => { const c = spawn(process.execPath, ['scripts/import-git-stories.mjs', '--dir', imp, '--public', imp, '--apply', ...extra], { env: { ...process.env, DATA_DIR: scratch }, stdio: ['ignore', 'pipe', 'pipe'] }); let out = ''; c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (out += d)); c.on('exit', (code) => resolve({ code, out })); });
  await runImport();
  setStory('2026-08-01-archive', jordan);
  fs.appendFileSync(path.join(imp, '2026-08-01-archive.md'), 'One more made-up line.\n');
  const second_run = await runImport();
  check('the import script keeps the link when it updates a story', second_run.code === 0 && storyRow('2026-08-01-archive').body.includes('One more') && storyRow('2026-08-01-archive').author_id === jordan, second_run.out);
  fs.rmSync(imp, { recursive: true, force: true });

  // ================= linking existing stories (criterion 7) =================
  const casey = await addAuthor('Casey Rowan');
  await saveAuthor(casey, { visible: '1' });
  story('link-exact', { author: 'Casey Rowan', date: '2026-07-05' });
  story('link-spaces', { author: '  Casey Rowan ', date: '2026-07-04' });
  story('link-jr', { author: 'Casey Rowan Jr.' });
  story('link-case', { author: 'casey rowan' });
  story('link-and', { author: 'Casey Rowan and Friends' });
  story('link-off', { author: 'Casey Rowan', status: 'unpublished' });
  story('link-taken', { author: 'Casey Rowan' });
  setStory('link-taken', jordan);
  story('link-open', { author: 'Casey Rowan' });
  const openOne = await editLive('link-open');
  check('nothing is linked automatically', q("SELECT COUNT(*) n FROM stories WHERE author_id = ?", casey)[0].n === 0 && (await get('/authors/casey-rowan/')).status === 404);
  let lp = await linkPage(casey);
  check('preview: exactly the two exact names, ticked; near misses are not there', lp.items.map((v) => v.split(':')[1]).join() === 'link-exact,link-spaces' && /checked/.test(lp.text) && !/link-jr|link-case|link-and/.test(main(lp.text)), lp.items.join());
  check('preview: says what is skipped and why', /Skipped \(3\)/.test(lp.text) && /Not on the site/.test(lp.text) && /another profile/.test(lp.text) && /open draft/.test(lp.text));
  check('a preview changes nothing', q('SELECT COUNT(*) n FROM stories WHERE author_id = ?', casey)[0].n === 0);
  const freeze = () => JSON.stringify(q('SELECT slug, title, author, date, body, updated_at, edited_at, published_at, featured, status FROM stories ORDER BY slug'));
  const order = async () => cardSlugs((await get('/news/')).text).join();
  const frozen = freeze(), ordered = await order(), revBefore = storyRow('link-exact').rev;
  run('UPDATE stories SET rev = rev + 1 WHERE slug = ?', 'link-spaces'); // changed after the preview
  r = await apply(casey, lp.items, lp.version);
  check('apply: each story is checked again at its revision; a changed one is skipped', r.status === 200 && /Linked 1 story\./.test(r.text) && /link-spaces/.test(r.text) && /Changed since the preview/.test(r.text) && storyRow('link-exact').author_id === casey && storyRow('link-spaces').author_id === null, r.text.match(/admin-ok[^>]*>([^<]*)/)?.[1]);
  check('linking bumps rev, and changes no text, name, date, order, updated_at or edited_at', storyRow('link-exact').rev === revBefore + 1 && freeze() === frozen && (await order()) === ordered);
  check('the linked story shows at once on the author page', cardSlugs((await get('/authors/casey-rowan/')).text).join() === 'link-exact');
  lp = await linkPage(casey);
  await saveAuthor(casey, { title: 'Changed meanwhile' });
  r = await apply(casey, lp.items, lp.version);
  check('a profile changed since the preview links nothing', r.status === 409 && storyRow('link-spaces').author_id === null);
  lp = await linkPage(casey);
  r = await apply(casey, lp.items, lp.version);
  check('repeatable: the second run links the rest and says what is already linked', /Linked 1 story\./.test(r.text) && storyRow('link-spaces').author_id === casey && /2 stories are already linked/.test(r.text));
  r = await apply(casey, ['0:link-exact', '0:link-jr', 'x:link-case'], lp.version);
  check('forged items (wrong revision, a name that does not match) link nothing', storyRow('link-jr').author_id === null && storyRow('link-case').author_id === null);
  // A closed draft follows the story, so publishing it again keeps the link.
  run("UPDATE drafts SET status = 'rejected', rejected_at = ? WHERE id = ?", Date.now(), openOne);
  lp = await linkPage(casey);
  r = await apply(casey, lp.items, lp.version);
  check('once the draft is closed its story links', storyRow('link-open').author_id === casey && draftRow(openOne).author_id === null);
  const batches = q('SELECT id FROM profile_link_batches WHERE profile_id = ? ORDER BY id', casey).map((b) => b.id);
  r = await send(`/admin/authors/${casey}/link`, form({ action: 'undo', batch: String(batches[0]) }), { who: 'editor' });
  check('an editor cannot undo', r.status === 403 && storyRow('link-exact').author_id === casey);
  r = await send(`/admin/authors/${casey}/link`, form({ action: 'undo', batch: String(batches[0]) }));
  check('undo takes back that step only, and nothing else about the story', /Unlinked 1 story\./.test(r.text) && storyRow('link-exact').author_id === null && storyRow('link-spaces').author_id === casey && freeze() === JSON.stringify(q('SELECT slug, title, author, date, body, updated_at, edited_at, published_at, featured, status FROM stories ORDER BY slug')));
  r = await send(`/admin/authors/${casey}/link`, form({ action: 'undo', batch: String(batches[0]) }));
  check('a step cannot be undone twice', r.status === 409);
  check('linking and undo are audited with counts, not names', q("SELECT detail FROM audit_log WHERE action IN ('author.link','author.link_undo')").every((x) => !/Casey/.test(x.detail ?? '')) && q("SELECT COUNT(*) n FROM audit_log WHERE action = 'author.link'")[0].n >= 3 && q("SELECT COUNT(*) n FROM audit_log WHERE action = 'author.link_undo'")[0].n === 1);
  check('earlier linking is shown in Central Time', /linked \w{3}, \w{3} \d+, \d{4}, [\d:]+\s[AP]M C[SD]T/.test((await linkPage(casey)).text) && !/UTC/.test(main((await linkPage(casey)).text)));
  // L1: undo leaves what changed since, and says so.
  const nico = await addAuthor('Nico Field');
  await saveAuthor(nico, { visible: '1' });
  for (const n of [1, 2, 3, 4]) story(`nico-${n}`, { author: 'Nico Field', date: `2026-06-0${n}` });
  lp = await linkPage(nico);
  await apply(nico, lp.items, lp.version);
  const step = q('SELECT MAX(id) id FROM profile_link_batches WHERE profile_id = ?', nico)[0].id;
  const byHand = await editLive('nico-1'); // unlinked by hand, then linked again by hand
  await saveDraft(byHand, { authorProfile: '' });
  await publish(byHand);
  const relink = await editLive('nico-1');
  await saveDraft(relink, { authorProfile: String(nico) });
  await publish(relink);
  const inDraft = await editLive('nico-2'); // open draft
  run('UPDATE profile_link_items SET rev = (SELECT rev FROM stories WHERE slug = ?) WHERE batch_id = ? AND slug = ?', 'nico-2', step, 'nico-2'); // unchanged since, so only the open draft holds it back
  r = await send(`/admin/authors/${nico}/link`, form({ action: 'undo', batch: String(step) }));
  check('undo keeps a link someone made by hand later, and counts it', storyRow('nico-1').author_id === nico && /1 story was changed since that step/.test(r.text), r.text.match(/admin-ok[^>]*>([^<]*)/)?.[1]);
  check('undo leaves a story with an open draft, and counts it', storyRow('nico-2').author_id === nico && /1 has an open draft/.test(r.text), `${storyRow('nico-2').author_id}`);
  check('...and unlinks the untouched ones', storyRow('nico-3').author_id === null && storyRow('nico-4').author_id === null && /Unlinked 2 stories\./.test(r.text));
  check('...the step stays open for the draft one', q('SELECT undone_at FROM profile_link_batches WHERE id = ?', step)[0].undone_at === null);
  run("UPDATE drafts SET status = 'rejected' WHERE id = ?", inDraft);
  await send(`/admin/authors/${nico}/link`, form({ action: 'undo', batch: String(step) }));
  check('once the draft is closed it can be undone', storyRow('nico-2').author_id === null && storyRow('nico-1').author_id === nico && q('SELECT undone_at FROM profile_link_batches WHERE id = ?', step)[0].undone_at !== null);
  // Ticks survive a submit: an unticked story never becomes ticked again by itself.
  lp = await linkPage(nico);
  const slugOf = (v) => v.split(':')[1];
  const shown = lp.items.map(slugOf);
  const send2 = (version) => send(`/admin/authors/${nico}/link`, form({ action: 'apply', version, shown, story: lp.items.filter((v) => slugOf(v) === 'nico-3') }));
  const ticksIn = (html) => [...html.matchAll(/name="story" value="\d+:([^"]+)"( checked)?/g)].filter((m) => m[2]).map((m) => m[1]);
  r = await send2('1'); // refused: the profile "changed"
  check('a refused apply keeps the ticks as they were', r.status === 409 && ticksIn(r.text).join() === 'nico-3', `${r.status} ${ticksIn(r.text)}`);
  r = await send2(lp.version);
  check('after linking, the ones left unticked stay unticked', /Linked 1 story\./.test(r.text) && ticksIn(r.text).length === 0 && r.text.includes('nico-4'), ticksIn(r.text).join());

  const twinA = await addAuthor('Lee Marsh'), twinB = await addAuthor('Lee Marsh');
  story('lee-one', { author: 'Lee Marsh' });
  lp = await linkPage(twinA);
  check('two profiles with one name: a warning, and nothing ticked', /Another profile uses one of these names/.test(lp.text) && lp.items.length === 1 && !/name="story"[^>]*checked/.test(lp.text) && !!twinB);
  // bounded batches and paging on the author page
  const many = await addAuthor('Drew Fennel');
  await saveAuthor(many, { visible: '1' });
  for (let i = 1; i <= 55; i++) story(`drew-${String(i).padStart(2, '0')}`, { author: 'Drew Fennel', date: `2026-0${1 + Math.floor((i - 1) / 28)}-${String(((i - 1) % 28) + 1).padStart(2, '0')}` });
  lp = await linkPage(many);
  check('the preview lists at most 50 and says how many there are', lp.items.length === 50 && /Will be linked \(55\)/.test(lp.text));
  r = await apply(many, lp.items.concat(Array.from({ length: 1 }, () => '1:drew-01')), lp.version);
  check('more than 50 in one request is refused', r.status === 409 && q('SELECT COUNT(*) n FROM stories WHERE author_id = ?', many)[0].n === 0);
  await apply(many, lp.items, lp.version);
  lp = await linkPage(many);
  await apply(many, lp.items, lp.version);
  check('two batches link all 55', q('SELECT COUNT(*) n FROM stories WHERE author_id = ?', many)[0].n === 55);
  const p1 = await get('/authors/drew-fennel/'), p2 = await get('/authors/drew-fennel/page/2/'), p3 = await get('/authors/drew-fennel/page/3/');
  const all = [...cardSlugs(p1.text), ...cardSlugs(p2.text), ...cardSlugs(p3.text)];
  const want = q('SELECT slug FROM stories WHERE author_id = ? ORDER BY date DESC, published_at DESC, slug', many).map((x) => x.slug);
  check('the author page is 20 a page, newest first', cardSlugs(p1.text).length === 20 && cardSlugs(p2.text).length === 20 && cardSlugs(p3.text).length === 15 && all.join() === want.join(), `${cardSlugs(p1.text).length} ${cardSlugs(p3.text).length}`);
  check('paging: titles, canonical and prev/next agree; page 1 and beyond the end behave', p2.text.includes('<title>Drew Fennel — page 2 | IMConnected</title>') && p2.text.includes(`<link rel="canonical" href="${SITE}/authors/drew-fennel/page/2/">`) && p2.text.includes('rel="prev"') && (await get('/authors/drew-fennel/page/1/')).status === 301 && (await get('/authors/drew-fennel/page/4/')).status === 404);

  // ================= the cache follows every change (criterion 8) =================
  const warm = async (u) => { await get(u); return (await get(u)).headers.get('x-page-cache') === 'hit'; };
  const urls = ['/authors/jordan-avery/', '/stories/2026-09-01-picnic/'];
  check('warm caches', (await warm(urls[0])) && (await warm(urls[1])));
  await saveAuthor(jordan, { bio: 'Jordan writes about church life and youth events.' });
  check('a changed profile shows on the next request everywhere', (await get(urls[0])).text.includes('Jordan writes about church life and youth events.') && (await get(urls[1])).text.includes('Jordan writes about church life and youth events.'));
  await warm(urls[0]); await warm(urls[1]);
  const newStory = await newDraft('Youth choir visits a care home', { authorProfile: String(jordan) });
  await publish(newStory);
  check('a published story shows on the author page at once', cardSlugs((await get(urls[0])).text).includes(storyRow(q('SELECT slug FROM stories WHERE draft_id = ?', newStory)[0].slug).slug));
  await warm(urls[0]); await warm(urls[1]);
  await saveAuthor(jordan, { visible: undefined });
  const gone = await get(urls[0]), goneStory = await get(urls[1]), gonePhoto = await get('/authors/jordan-avery/photo');
  check('hidden: page and photo are the same 404 at once, and the story loses link and block', gone.status === 404 && gone.buf.equals(miss.buf) && gonePhoto.status === 404 && gonePhoto.buf.equals((await get('/authors/nobody-at-all/photo')).buf) && !bylineLink(goneStory.text) && !main(goneStory.text).includes('about-author'), `${gone.status} ${gonePhoto.status}`);
  check('hidden again: the stories keep their link in the database, so showing restores it', storyRow('2026-09-01-picnic').author_id === jordan);
  await saveAuthor(jordan, { visible: '1' });
  check('shown again at once', (await get(urls[0])).status === 200);

  // ---- replacing and removing the photo, backups ----
  await saveAuthor(jordan, { photoAlt: 'A wider made-up portrait' }, { bytes: WIDE });
  check('a replaced photo is what the address serves; the old file waits an hour', (await get('/authors/jordan-avery/photo')).buf.equals(WIDE) && portraits().includes(`${sha(TALL)}.png`) && portraits().includes(`${sha(WIDE)}.png`));
  const aged = new Date(Date.now() - 2 * 3600_000);
  fs.utimesSync(path.join(scratch, 'uploads', 'authors', `${sha(TALL)}.png`), aged, aged);
  fs.utimesSync(path.join(scratch, 'uploads', 'authors', `${sha(WIDE)}.png`), aged, aged);
  await saveAuthor(zoe, { title: 'sweep' });
  check('...then it is deleted; the one in use stays', portraits().join() === `${sha(WIDE)}.png`, portraits().join());
  const archive = path.join(os.tmpdir(), `imc-authors-${process.pid}.tar.gz`);
  await createMediaArchive(scratch, archive);
  check('the photo is in the nightly media archive', zlib.gunzipSync(fs.readFileSync(archive)).includes(Buffer.from(`uploads/authors/${sha(WIDE)}.png`)));
  fs.rmSync(archive, { force: true });
  await saveAuthor(jordan, { removePhoto: '1' });
  check('a removed photo is gone from the address at once', (await get('/authors/jordan-avery/photo')).status === 404 && author(jordan).photo_alt === '' && !main((await get(urls[0])).text).includes('author-photo'));
  await saveAuthor(jordan, { photoAlt: 'A made-up portrait' }, { bytes: TALL });
  const file = path.join(scratch, 'uploads', 'authors', `${sha(TALL)}.png`);
  const outside = path.join(scratch, 'outside-secret.png');
  fs.writeFileSync(outside, 'made-up secret outside the folder');
  fs.rmSync(file);
  fs.symlinkSync(outside, file);
  const linkedPhoto = await get('/authors/jordan-avery/photo');
  check('a symlink in the photo folder is never served, publicly or in the dashboard', linkedPhoto.status === 404 && !linkedPhoto.text.includes('made-up secret') && (await get(`/admin/authors/${jordan}/photo`, 'admin')).status === 404, String(linkedPhoto.status));
  fs.rmSync(file);
  run('UPDATE authors SET updated_at = updated_at + 1 WHERE id = ?', jordan);
  await saveAuthor(jordan, { title: 'Youth volunteer ' }); // any save clears the page cache
  await saveAuthor(jordan, { title: 'Youth volunteer', bio: 'Jordan writes about church life and youth events.\n' });
  await saveAuthor(zoe, { visible: undefined }); await saveAuthor(zoe, { visible: '1' });
  const bare = await get(urls[0]), bareStory = await get(urls[1]);
  check('a missing photo file: the pages render without the picture, not with a broken one', bare.status === 200 && bareStory.status === 200 && !main(bare.text).includes('author-photo') && !main(bareStory.text).includes('author-photo') && main(bareStory.text).includes('about-author') && !/og:image[^>]*authors/.test(bare.text) && !bare.text.includes('/photo?v='), `${main(bare.text).includes('author-photo')} ${main(bareStory.text).includes('author-photo')}`);
  check('...and the dashboard says it is missing', /photo file is missing/.test((await get(`/admin/authors/${jordan}`, 'admin')).text));
  await saveAuthor(jordan, { photoAlt: 'A made-up portrait' }, { bytes: TALL });
  check('choosing it again restores it', (await get('/authors/jordan-avery/photo')).status === 200);

  // ================= browser =================
  let chromium;
  try {
    const req = process.env.PLAYWRIGHT_ROOT ? createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'package.json')) : createRequire(import.meta.url);
    ({ chromium } = req('playwright'));
  } catch { /* optional */ }
  const axePath = process.env.AXE_JS && fs.existsSync(process.env.AXE_JS) ? process.env.AXE_JS : '';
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
    const bd = await newDraft('Synthetic keyboard story', { author: '', authorTitle: '' });
    const c = await context('editor');
    const pg = await c.newPage();
    const errors = [];
    pg.on('pageerror', (e) => errors.push(e.message));
    await pg.goto(`${BASE}/admin/drafts/${bd}`);
    await pg.evaluate(() => document.querySelector('[data-open-panel="settings"]')?.click());
    await pg.evaluate(() => { const d = document.querySelector('#f-author').closest('details'); d.open = true; });
    const author$ = pg.locator('#f-author');
    await author$.click();
    await author$.pressSequentially('jor', { delay: 30 });
    const suggestion = pg.getByRole('button', { name: /^Use profile: Jordan Avery/ });
    await suggestion.waitFor({ timeout: 5000 });
    check('typing suggests matching profiles as named buttons, announced politely', (await pg.locator('.ed-author-wrap [role=status]').textContent()).includes('matching') && (await pg.locator('.ed-author-suggest button').count()) >= 1);
    check('each suggestion is at least 44px tall', (await suggestion.boundingBox()).height >= 44);
    await pg.keyboard.press('Escape');
    check('Escape closes the suggestions and leaves the text', !(await suggestion.isVisible()) && (await author$.inputValue()) === 'jor');
    await author$.pressSequentially('d');
    await suggestion.waitFor();
    await pg.keyboard.press('ArrowDown');
    check('ArrowDown moves to the first suggestion', await suggestion.evaluate((el) => el === document.activeElement));
    await pg.keyboard.press('Enter');
    check('Enter chooses it: name and title filled, profile selected, focus back, list closed, announced', (await author$.inputValue()) === 'Jordan Avery' && (await pg.locator('input[name=authorTitle]').inputValue()) === 'Youth volunteer' && (await pg.locator('#f-author-profile').inputValue()) === String(jordan)
      && (await author$.evaluate((el) => el === document.activeElement)) && (await pg.locator('.ed-author-suggest button').count()) === 0 && (await pg.locator('.ed-author-wrap [role=status]').textContent()).includes('Linked to the profile'));
    for (let i = 0; i < 300 && draftRow(bd).author_id !== jordan; i++) await sleep(100); // autosave runs every 20 s
    check('...and it is autosaved', draftRow(bd).author_id === jordan && draftRow(bd).author === 'Jordan Avery', JSON.stringify([draftRow(bd).author_id, draftRow(bd).author]));
    await author$.fill('Somebody Else');
    await pg.waitForTimeout(1200);
    check('typing another name keeps the choice and says the byline will not link', (await pg.locator('#f-author-profile').inputValue()) === String(jordan) && (await pg.locator('[data-author-note]').textContent()).includes('does not match'));
    await pg.locator('#f-author-profile').selectOption('');
    for (let i = 0; i < 300 && draftRow(bd).author_id !== 0; i++) await sleep(100);
    check('choosing “No profile” in the menu removes it', draftRow(bd).author_id === 0, String(draftRow(bd).author_id));
    await author$.fill('');
    await pg.locator('#f-author-profile').selectOption(String(jordan));
    check('choosing from the menu fills an empty box', (await author$.inputValue()) === 'Jordan Avery');
    // L7: the note is tied to the box, and said once per change.
    check('the mismatch note is tied to the Author box and is a polite status', (await author$.getAttribute('aria-describedby')) === 'author-profile-note' && await pg.locator('#author-profile-note[role=status][aria-live=polite]').count() === 1);
    await pg.evaluate(() => { window.__notes = []; new MutationObserver(() => window.__notes.push(document.getElementById('author-profile-note').textContent)).observe(document.getElementById('author-profile-note'), { childList: true, subtree: true, characterData: true }); });
    // M3: a byline naming two people is never replaced from the menu.
    await author$.fill('');
    await author$.pressSequentially('Ann Reed and Bo Hart', { delay: 20 });
    await pg.waitForTimeout(1200);
    const notes = await pg.evaluate(() => window.__notes);
    check('typing announces the mismatch once, after a pause, not on every key', notes.length === 1 && /does not match/.test(notes[0]), JSON.stringify(notes));
    await pg.locator('#f-author-profile').selectOption('');
    await pg.locator('#f-author-profile').selectOption(String(jordan));
    check('choosing from the menu keeps a two-person byline and shows the note', (await author$.inputValue()) === 'Ann Reed and Bo Hart' && /does not match “Jordan Avery”/.test(await pg.locator('#author-profile-note').textContent()), await author$.inputValue());
    for (let i = 0; i < 300 && !(draftRow(bd).author === 'Ann Reed and Bo Hart' && draftRow(bd).author_id === jordan); i++) await sleep(100);
    check('...and autosave stores both names as typed', draftRow(bd).author === 'Ann Reed and Bo Hart' && draftRow(bd).author_id === jordan, JSON.stringify([draftRow(bd).author, draftRow(bd).author_id]));
    // A page opened while the linked profile was hidden, saved several times after it is shown.
    {
      const open$ = await newDraft('Synthetic page left open', {}, 'writer');
      run('UPDATE drafts SET author_id = ? WHERE id = ?', secret, open$);
      const wc = await context('writer'), wp = await wc.newPage();
      await wp.goto(`${BASE}/admin/drafts/${open$}`);
      await saveAuthor(secret, { visible: '1' });
      const kept = [];
      for (const title of ['once', 'twice', 'three times']) {
        await wp.locator('#f-title').fill(`Synthetic page left open, saved ${title}`);
        const answered = wp.waitForResponse((r) => r.url().endsWith('/save'));
        await wp.locator('#save-btn').click();
        await (await answered).finished();
        await sleep(150);
        kept.push(draftRow(open$).author_id);
      }
      check('a page left open keeps a link it never showed, however often it is saved', kept.every((v) => v === secret), kept.join());
      await wp.evaluate((v) => { const s = document.getElementById('f-author-profile'); s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); }, String(jordan));
      let answered = wp.waitForResponse((r) => r.url().endsWith('/save'));
      await wp.locator('#save-btn').click(); await (await answered).finished(); await sleep(150);
      const chosen = draftRow(open$).author_id;
      await wp.evaluate(() => { const s = document.getElementById('f-author-profile'); s.value = ''; s.dispatchEvent(new Event('change', { bubbles: true })); });
      answered = wp.waitForResponse((r) => r.url().endsWith('/save'));
      await wp.locator('#save-btn').click(); await (await answered).finished(); await sleep(150);
      check('...while choosing a profile, and then No profile, still work on that page', chosen === jordan && draftRow(open$).author_id === 0, `${chosen} ${draftRow(open$).author_id}`);
      await wc.close();
      await saveAuthor(secret, { visible: undefined });
    }
    await author$.fill('Jord');
    await pg.getByRole('button', { name: /^Use profile: Jordan Avery/ }).click();
    check('the suggestion button may replace the typed text', (await author$.inputValue()) === 'Jordan Avery');
    await author$.fill('Sam');
    const buttons = pg.locator('.ed-author-suggest button');
    await buttons.first().waitFor();
    const texts = await buttons.evaluateAll((all) => all.map((b) => ({ name: b.querySelector('strong').textContent, rest: b.querySelector('strong + span')?.textContent ?? '', all: b.textContent })));
    check('suggestions read name first, then title, with the address only to tell namesakes apart, and no dash', texts.every((t) => t.name === 'Sam Lin' && !t.all.includes('—')) && texts.some((t) => t.rest.includes('Gardener') && t.rest.includes('/authors/sam-lin/')), JSON.stringify(texts));
    await author$.fill('Zo');
    await buttons.first().waitFor();
    check('...no address for a name only one person has', !(await buttons.first().textContent()).includes('/authors/'));
    await author$.fill('Jordan Avery');
    check('no script errors in the editor', errors.length === 0, errors.join());
    await c.close();

    // a contributor gets no other names, and the server has the last word after saving
    await saveAuthor(jordan, { otherNames: 'J. Q. Private-Name' });
    const cd = await newDraft('Synthetic contributor browser story', { author: 'Jordan Avery', authorProfile: String(jordan) }, 'writer');
    const wc = await context('writer');
    const wp = await wc.newPage();
    await wp.goto(`${BASE}/admin/drafts/${cd}`);
    await wp.evaluate(() => { document.querySelector('[data-open-panel="settings"]')?.click(); document.querySelector('#f-author').closest('details').open = true; });
    await wp.locator('#f-author').fill('J. Q. Private-Name');
    await wp.waitForTimeout(1200);
    check('contributor: until saved, the note only says it links if the profile signs so', /only if the name typed is one that profile signs as/.test(await wp.locator('#author-profile-note').textContent()) && !(await wp.content()).includes('data-names'));
    await wp.locator('#save-btn').click();
    await wp.waitForFunction(() => document.getElementById('author-profile-note').textContent === '', null, { timeout: 15000 }).catch(() => {});
    check('contributor: after saving, the server’s answer clears it', (await wp.locator('#author-profile-note').textContent()) === '' && draftRow(cd).author === 'J. Q. Private-Name', await wp.locator('#author-profile-note').textContent());
    await wc.close();
    await saveAuthor(jordan, { otherNames: '' });

    // without JavaScript
    const nd = await newDraft('Synthetic no-script story', { author: '' });
    const nojs = await context('editor', { javaScriptEnabled: false });
    const np = await nojs.newPage();
    await np.goto(`${BASE}/admin/drafts/${nd}`);
    await np.locator('#f-author-profile').selectOption(String(jordan));
    await np.locator('#save-btn').click();
    await np.waitForLoadState('load');
    check('without JavaScript the menu chooses a profile and Save keeps it', draftRow(nd).author_id === jordan && draftRow(nd).author === 'Jordan Avery', JSON.stringify([draftRow(nd).author_id, draftRow(nd).author, np.url()]));
    await np.goto(`${BASE}/admin/authors`);
    await np.getByLabel('Name of the new author').fill('Nojs Person');
    await np.getByRole('button', { name: 'Add author' }).click();
    await np.getByLabel('Show this profile to readers').check();
    await np.getByRole('button', { name: 'Save profile' }).click();
    check('without JavaScript a profile can be added and shown', one("SELECT visible FROM authors WHERE name = 'Nojs Person'")?.visible === 1);
    await np.goto(`${BASE}/authors/jordan-avery/`);
    check('the author page reads without JavaScript', await np.getByRole('heading', { level: 1, name: 'Jordan Avery' }).isVisible());
    await nojs.close();

    // Listen and print
    const lc = await context(null);
    await lc.addInitScript(() => {
      window.__said = [];
      window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
      Object.defineProperty(window, 'speechSynthesis', { value: { getVoices: () => [], speak: (u) => { window.__said.push(u.text); setTimeout(() => u.onend?.({}), 5); }, cancel() {}, pause() {}, resume() {}, addEventListener() {} } });
    });
    const lp2 = await lc.newPage();
    await lp2.goto(`${BASE}/stories/2026-09-01-picnic/`);
    await lp2.getByRole('button', { name: 'Listen to this story' }).click();
    await lp2.waitForTimeout(1500);
    const said = await lp2.evaluate(() => window.__said.join(' '));
    check('Listen reads the story and not the “About the author” block', said.includes('made-up picnic') && !said.includes('writes about church life') && !said.includes('About the author'), said);
    await lp2.emulateMedia({ media: 'print' });
    check('the block prints with the story', await lp2.locator('.about-author').isVisible() && await lp2.locator('.about-author').getByText('Jordan writes about church life and youth events.').isVisible() && !(await lp2.locator('.share').isVisible()));
    await lc.close();

    // widths, tap targets, contrast and axe
    const views = [
      ['author page', null, '/authors/jordan-avery/', 'main'], ['author page 2', null, '/authors/drew-fennel/page/2/', 'main'], ['story', null, '/stories/2026-09-01-picnic/', 'main'],
      ['authors list', 'admin', '/admin/authors', 'main'], ['profile editor', 'admin', `/admin/authors/${jordan}`, 'main'], ['link preview', 'admin', `/admin/authors/${casey}/link`, 'main'],
    ];
    for (const [name, who, url, root] of views) {
      const vc = await context(who, { reducedMotion: 'reduce' });
      const vp = await vc.newPage();
      for (const width of [360, 390, 768, 1024, 1280]) {
        await vp.setViewportSize({ width, height: 900 });
        await vp.goto(BASE + url);
        const m = await vp.evaluate((sel) => {
          const small = Array.from(document.querySelectorAll(sel === 'main' ? '.byline a, .about-author a, .au-link, .au-form input:not([type=hidden]), .au-form textarea, .au-form button, .au-pick label, .au-list button, .au-pick + button' : sel))
            .filter((el) => el.getClientRects().length).map((el) => el.matches('input[type=checkbox]') ? el.closest('label') : el)
            .map((el) => ({ t: (el.textContent || el.getAttribute('name') || el.tagName).trim().slice(0, 30), h: el.getBoundingClientRect().height })).filter((x) => x.h < 43.5);
          return { overflow: document.documentElement.scrollWidth - window.innerWidth, small };
        }, root);
        if (name === 'authors list') { const gap = await vp.evaluate(() => { const b = document.querySelector('.au-form button').getBoundingClientRect(), h = document.querySelector('.au-form + h2').getBoundingClientRect(); return h.top - b.bottom; }); check(`authors list at ${width}px: space between “Add author” and “Profiles”`, gap >= 24, String(gap)); }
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
    // the story editor's author field
    const ec = await context('editor', { reducedMotion: 'reduce' });
    const ep = await ec.newPage();
    for (const width of [390, 1280]) {
      await ep.setViewportSize({ width, height: 900 });
      await ep.goto(`${BASE}/admin/drafts/${nd}`);
      await ep.evaluate(() => { document.querySelector('[data-open-panel="settings"]')?.click(); document.querySelector('#f-author').closest('details').open = true; });
      await ep.locator('#f-author').fill('Sam');
      await ep.locator('.ed-author-suggest button').first().waitFor();
      const m = await ep.evaluate(() => ({ overflow: document.documentElement.scrollWidth - window.innerWidth, small: ['#f-author-profile', '.ed-author-suggest button', '#f-author'].map((s) => document.querySelector(s).getBoundingClientRect().height).filter((h) => h < 43.5) }));
      check(`story editor at ${width}px: the author field fits and its targets are 44px`, m.overflow <= 0 && m.small.length === 0, JSON.stringify(m));
      if (axePath) {
        await ep.addScriptTag({ path: axePath });
        const found = await ep.evaluate(async () => (await window.axe.run({ include: [['[data-group="byline"]']] }, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`));
        check(`axe on the story editor’s byline group at ${width}px`, found.length === 0, found.join(' | '));
      }
      if (SHOTS) await ep.locator('[data-group="byline"]').screenshot({ path: path.join(SHOTS, `editor-author-field-${width}.png`) });
    }
    await ec.close();
  }

  // ================= back to the release before, and forward again =================
  if (MAIN_DIR) {
    await stop();
    const links = () => JSON.stringify(q('SELECT slug, author_id FROM stories ORDER BY slug'));
    const kept = links();
    const oldDraft = one('SELECT id FROM drafts WHERE title = ?', 'Synthetic linked story, retitled');
    const roll = one("SELECT slug FROM stories WHERE slug = 'link-spaces'").slug;
    await start(MAIN_DIR);
    let old = await get('/stories/2026-09-01-picnic/');
    const article = (html) => html.match(/<article[\s\S]*<\/article>/)?.[0] ?? '';
    check('rolled back: the story renders with a plain byline, its article exactly as that release draws it', old.status === 200 && article(old.text) !== '' && article(old.text) === article(before['/stories/2026-09-01-picnic/']), `${old.status}`);
    if (SHOTS && browser) {
      // "Before" pictures: the release before this one on the same data.
      for (const width of [390, 1280]) {
        const bc = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
        await bc.addCookies([{ name: '__Host-imc_session', value: COOKIES.editor.cookie.split('=')[1], domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
        await bc.route((u) => !String(u).startsWith(BASE), (route) => route.abort());
        const bp = await bc.newPage();
        await bp.goto(`${BASE}/stories/2026-09-01-picnic/`);
        await bp.screenshot({ path: path.join(SHOTS, `before-story-${width}.png`), fullPage: true });
        await bp.goto(`${BASE}/admin/drafts/${one('SELECT id FROM drafts WHERE title = ?', 'Synthetic no-script story').id}`);
        await bp.evaluate(() => { document.querySelector('[data-open-panel="settings"]')?.click(); document.querySelector('#f-author').closest('details').open = true; });
        await bp.locator('[data-group="byline"]').screenshot({ path: path.join(SHOTS, `before-editor-author-field-${width}.png`) });
        await bc.close();
      }
    }
    const oldEdit = await editLive(roll);
    await saveDraft(oldEdit, { title: 'Edited by the older release' });
    await publish(oldEdit);
    check('rolled back: editing and publishing a linked story leaves the link untouched', storyRow(roll).title === 'Edited by the older release' && links() === kept, `${storyRow(roll).title}`);
    const removal = await editLive('drew-54');
    run('UPDATE drafts SET author_id = 0 WHERE id = ?', removal); // "No profile" chosen with this release
    await publish(removal);
    check('rolled back: publishing a "No profile" choice there leaves the link, as STORAGE.md says', storyRow('drew-54').author_id === many);
    const oldOpen = await editLive('drew-55');
    await saveDraft(oldOpen, { title: 'Opened by the older release' });
    await stop();
    await start();
    check('forward again: the pages link as before', bylineLink((await get('/stories/2026-09-01-picnic/')).text) === '/authors/jordan-avery/' && links() === kept);
    await publish(oldOpen);
    check('forward again: publishing a draft the older release made keeps the story’s link', storyRow('drew-55').title === 'Opened by the older release' && storyRow('drew-55').author_id === many, String(storyRow('drew-55').author_id));
    void oldDraft;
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
