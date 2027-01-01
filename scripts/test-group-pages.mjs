#!/usr/bin/env node
// Issue #268: the group pages and the section filter. The BUILT server on a throwaway DATA_DIR with synthetic names only.
// (1) With the feature off every page is byte for byte that of the release before (BASE_ROOT=<its built checkout>),
// (2) addresses and 404s as a table, order and paging, (3) cards, story pages, the filter and its caching, (4) menu
// links, the sitemap, hostile names, renamed and retired groups, an added section that already has /groups/, (5) 20,000
// stories, and (6) a browser at 360, 390, 768 and 1280px.
//   npm run build && node scripts/test-group-pages.mjs     # from the repo root; PORT (default 31500)
// BASE_ROOT to compare with the release before (skipped, and said, without it). SHOTS=<folder> saves screenshots.
// PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1. SKIP_BIG=1 leaves out the 20,000 stories.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { findPlaywright } from './test-browser.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 31500);
const BASE = `http://localhost:${PORT}`;
const BASE_ROOT = process.env.BASE_ROOT ? path.resolve(process.env.BASE_ROOT) : '';
const SHOTS = process.env.SHOTS || '';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-group-pages-'));
let passes = 0, fails = 0, server, browser;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const withDb = (fn) => { const d = openDatabase(dataDir); try { return fn(d); } finally { d.close(); } };
const q = (sql, ...a) => withDb((d) => d.prepare(sql).all(...a));
const one = (sql, ...a) => q(sql, ...a)[0];
const run = (sql, ...a) => withDb((d) => d.prepare(sql).run(...a));

async function start(dir = ROOT) {
  server = spawn(process.execPath, [path.join(dir, 'dist/server/entry.mjs')], {
    cwd: dir,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: dataDir, SITE_URL: BASE, AUTH_SECRET: 'synthetic-group-pages-' + 's'.repeat(40), RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => logs.push(String(d)));
  server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { if ((await fetch(BASE + '/admin/login')).status === 200) return; } catch { /* starting */ } await sleep(100); }
  throw new Error('the server did not start: ' + logs.join('').slice(-2000));
}
async function stop() {
  if (!server || server.exitCode !== null) return;
  const gone = new Promise((r) => server.once('exit', r));
  server.kill();
  await gone;
}
const restart = async () => { await stop(); await start(); };
let cookie = '', adminId = 0;
const get = async (url, admin = false) => {
  const r = await fetch(BASE + url, { redirect: 'manual', headers: admin ? { Cookie: cookie } : {} });
  return { status: r.status, text: await r.text(), loc: r.headers.get('location') ?? '', headers: r.headers };
};
const post = async (url, fields) => {
  const r = await fetch(BASE + url, { method: 'POST', redirect: 'manual', headers: { Origin: BASE, Cookie: cookie }, body: new URLSearchParams(fields) });
  return { status: r.status, text: await r.text(), loc: r.headers.get('location') ?? '' };
};
const groupsPost = (extra) => post('/admin/groups', { version: String(one('SELECT version v FROM group_settings')?.v ?? 0), page_user: String(adminId), word: 'Conference', plural: 'Conferences', ...extra });

// ================= data =================
const now = Date.now() - 1_000_000;
let tick = 0;
const INSERT = "INSERT INTO stories (slug, title, dek, section, area, author, date, body, status, source, published_at, updated_at, draft, featured, announcement, group_key) VALUES (?, ?, 'A made-up summary.', ?, ?, 'Jordan Avery', ?, 'A made-up paragraph about a made-up day.', ?, 'editor', ?, ?, 0, 0, ?, ?)";
const row = (slug, o = {}) => [slug, o.title ?? `Synthetic ${slug}`, o.section ?? 'news', o.area ?? 'churches', o.date ?? '2026-09-01', o.status ?? 'live', now + tick, now + tick++, o.event ? JSON.stringify({ kind: 'event', eventDate: o.event, links: [] }) : null, o.group ?? ''];
const story = (slug, o) => run(INSERT, ...row(slug, o));
const day = (n) => new Date(Date.UTC(2026, 0, 1) + n * 86400000).toISOString().slice(0, 10);
const addGroup = (key, name, position, over = {}) => run('INSERT INTO site_groups (key, name, short_name, position, retired_at, removed_at) VALUES (?, ?, ?, ?, ?, ?)', key, name, over.short ?? '', position, over.retired ?? null, over.removed ?? null);
const feature = (on) => run('INSERT INTO feature_settings (id, version, config, updated_at) VALUES (1, 1, ?1, 1) ON CONFLICT (id) DO UPDATE SET config = ?1, version = version + 1', JSON.stringify(on ? { on: ['groups'] } : { on: [] }));

function seedAccounts() {
  withDb((d) => {
    // The database as the release before leaves it, so migration 079 meets real rows.
    runMigrations(d, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')).filter((m) => m.name < '079'));
    d.prepare("INSERT INTO app_state(key,value,updated_at) VALUES('git_adopted_at','synthetic',?) ON CONFLICT DO NOTHING").run(now);
    adminId = Number(d.prepare("INSERT INTO users (email, name, role, status, created_at, updated_at, activated_at, access) VALUES ('group-pages@synthetic.invalid', 'Synthetic admin', 'admin', 'active', ?, ?, ?, 'full')").run(now, now, now).lastInsertRowid);
    const token = randomBytes(32).toString('base64url');
    d.prepare('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)').run(createHash('sha256').update(token).digest('hex'), adminId, Date.now(), Date.now(), Date.now() + 3600_000, Date.now());
    cookie = `__Host-imc_session=${token}`;
  });
}

// North: 21 plain stories, two coming events and one past one. South: two, one in youth. Old: retired, one story.
const FUTURE_LATE = '2031-06-01', FUTURE_SOON = '2031-02-01';
function seedStories() {
  for (let i = 1; i <= 21; i++) story(`north-${String(i).padStart(2, '0')}`, { group: 'north', date: day(i) });
  story('north-event-late', { group: 'north', event: FUTURE_LATE, date: day(2) });
  story('north-event-soon', { group: 'north', event: FUTURE_SOON, date: day(1) });
  story('north-event-past', { group: 'north', event: '2026-01-05', date: day(30) });
  story('south-one', { group: 'south', date: day(40) });
  story('south-youth', { group: 'south', section: 'youth', area: 'pathfinders', date: day(41) });
  story('old-one', { group: 'old', section: 'kids', area: '', date: day(3) });
  story('plain-one', { date: day(42) });
  story('plain-youth', { section: 'youth', area: 'pathfinders', date: day(4) });
  story('hidden-one', { group: 'empty', status: 'unpublished', date: day(5) });
}
function seedGroups() {
  addGroup('south', 'Synthetic South', 1, { short: 'South' });
  addGroup('north', 'Synthetic North', 2);
  addGroup('old', 'Synthetic Old', 3, { retired: 1 });
  addGroup('empty', 'Synthetic Empty', 4);
  addGroup('gone', 'Synthetic Gone', 5, { removed: 1 });
  addGroup('old-empty', 'Synthetic Old Empty', 6, { retired: 1 });
}

// Every link on the page holds no other link.
function nested(html) {
  let depth = 0;
  for (const [tag] of html.matchAll(/<a[\s>]|<\/a>/g)) {
    depth += tag === '</a>' ? -1 : 1;
    if (depth > 1) return true;
  }
  return false;
}
const cardSlugs = (html) => [...html.split('<main')[1].split('</main>')[0].matchAll(/href="\/stories\/([^"/]+)\/"/g)].map((m) => m[1]);
const chips = (html) => [...(html.match(/<nav class="chips" aria-label="[^"]*" data-group-filter>[\s\S]*?<\/nav>/)?.[0] ?? '').matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
const meta = (html, name) => html.match(new RegExp(`<meta name="${name}" content="([^"]*)"`))?.[1] ?? '';
const canonical = (html) => { const href = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1]; return href ? new URL(href).pathname : ''; };

const PUBLIC = ['/', '/news/', '/news/churches/', '/news/page/2/', '/youth/', '/stories/north-01/', '/stories/plain-one/', '/search/', '/submit/', '/stories.json', '/rss.xml', '/sitemap.xml', '/api/navigation',
  '/groups/', '/groups', '/groups/north/', '/groups/north/page/2/', '/groups/page/2/', '/news/?group=north', '/nothing/', '/nothing/here/'];
const snapshot = async () => {
  const out = {};
  for (const u of PUBLIC) {
    const r = await get(u);
    out[u] = [r.status, r.loc, r.headers.get('cache-control') ?? '', r.text.replace(/"generated": "[^"]*"/, '').replace(/<lastBuildDate>[^<]*<\/lastBuildDate>/, '')].join('\n');
  }
  return out;
};

async function off() {
  section('feature off');
  if (BASE_ROOT) {
    await start(BASE_ROOT);
    const before = await snapshot();
    check('the release before answers the pages to compare', before['/'].startsWith('200') && before['/groups/'].startsWith('404'));
    await stop();
    await start();
    const after = await snapshot();
    if (process.env.DUMP) for (const u of PUBLIC) { fs.writeFileSync(`${process.env.DUMP}/${encodeURIComponent(u)}.a`, before[u].replaceAll('><', '>\n<')); fs.writeFileSync(`${process.env.DUMP}/${encodeURIComponent(u)}.b`, after[u].replaceAll('><', '>\n<')); }
    for (const u of PUBLIC) check(`off: ${u} is byte for byte the release before`, after[u] === before[u], `${after[u].slice(0, 60)} / ${before[u].slice(0, 60)} ${after[u].length} ${before[u].length}`);
  } else {
    console.log('SKIP  comparison with the release before (set BASE_ROOT to its built checkout)');
    await start();
  }
  for (const u of ['/groups/', '/groups/north/', '/groups/north/page/2/']) check(`off: ${u} is 404`, (await get(u)).status === 404);
  check('off: no name and no filter', !(await get('/news/')).text.includes('Synthetic North') && !(await get('/stories/north-01/')).text.includes('/groups/'));
}

async function addresses() {
  section('addresses');
  const table = [
    ['/groups/', 200], ['/groups', 200], ['/groups/north/', 200], ['/groups/north', 200], ['/groups/south/', 200], ['/groups/old/', 200], ['/groups/north/page/2/', 200],
    ['/groups/north/page/1/', 301], ['/groups/north/page/3/', 404], ['/groups/north/page/0/', 404], ['/groups/north/page/02/', 404], ['/groups/north/page/x/', 404],
    ['/groups/empty/', 404], ['/groups/gone/', 404], ['/groups/old-empty/', 404], ['/groups/unknown/', 404], ['/groups/NORTH/', 404], ['/groups/north/extra/', 404],
    ['/groups/page/2/', 404], ['/groups/page/', 404], ['/groups/a--b/', 404], ['/groups/%3Cscript%3E/', 404], ['/groups/north%2F/', 404], ['/groups/constructor/', 404], ['/groups/empty/page/1/', 404],
  ];
  for (const [u, status] of table) {
    const r = await get(u);
    check(`${u} is ${status}`, r.status === status, `got ${r.status}`);
    if (status === 404) check(`...${u} is never kept`, !r.headers.get('x-page-cache') && !(r.headers.get('cache-control') ?? '').includes('max-age'), r.headers.get('cache-control'));
  }
  check('page 1 lives at the plain address', (await get('/groups/north/page/1/')).loc === '/groups/north/');
  check('a page is kept by its canonical address', (await get('/groups/south/')).headers.get('x-page-cache') === 'hit' && (await get('/groups/south')).headers.get('x-page-cache') === 'hit');
}

async function pages() {
  section('order, paging and the pages');
  const [a, b] = [await get('/groups/north/'), await get('/groups/north/page/2/')];
  const slugs = [...cardSlugs(a.text), ...cardSlugs(b.text)];
  const plain = [...Array.from({ length: 21 }, (_, i) => [`north-${String(i + 1).padStart(2, '0')}`, day(i + 1)]), ['north-event-past', day(30)]].sort((x, y) => y[1].localeCompare(x[1])).map((x) => x[0]);
  const want = ['north-event-soon', 'north-event-late', ...plain];
  check('upcoming events soonest first, then the rest newest first, over two pages', slugs.join() === want.join(), slugs.join());
  check('...20 a page, nothing twice', cardSlugs(a.text).length === 20 && new Set(slugs).size === slugs.length);
  check('the heading, title and description', a.text.includes('<h1>Synthetic North</h1>') && /<title>Synthetic North \| /.test(a.text) && meta(a.text, 'description') === 'Stories and upcoming events from Synthetic North.' && /<title>Synthetic North — page 2 \| /.test(b.text));
  const data = JSON.parse(a.text.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  check('breadcrumb data: Home, the list, the group', data['@graph'][1].itemListElement.map((x) => x.name).join() === 'Home,Conferences,Synthetic North');
  check('previous and next are linked', /rel="next" href="https:\/\/[^/]+\/groups\/north\/page\/2\/"/.test(a.text) && /rel="prev" href="https:\/\/[^/]+\/groups\/north\/"/.test(b.text) && canonical(b.text) === '/groups/north/page/2/');
  check('its own cards do not repeat its name', !a.text.split('</main>')[0].split('class="card ').slice(1).join('').includes('Synthetic North'));
  const index = await get('/groups/');
  const entries = [...index.text.matchAll(/<li><a href="\/groups\/([^"/]+)\/"><strong>([^<]*)<\/strong><span>([^<]*)<\/span>/g)].map((m) => `${m[1]}:${m[3]}`);
  check('the list: groups with stories, in their order, with counts; retired too', entries.join() === 'south:2 stories,north:24 stories,old:1 story', entries.join());
  check('...headed by the plural word', index.text.includes('<h1>Conferences</h1>') && !index.text.includes('Synthetic Empty') && !index.text.includes('Synthetic Gone'));

  const news = await get('/news/');
  const card = news.text.match(/<a class="card [^"]*" href="\/stories\/south-one\/"[\s\S]*?<\/a>/)?.[0] ?? '';
  check('a card is one link that names its group as text', card.includes('Synthetic South') && !news.text.split('<main')[1].split('</main>')[0].includes('href="/groups/') && !nested(news.text));
  check('a card without a group is one link as before', /<a class="card [^"]*" href="\/stories\/plain-one\/"/.test(news.text));
  const home = await get('/');
  check('the home page has no link inside a link', !nested(home.text));
  const s = await get('/stories/north-01/');
  check('the story page links the name', /<a class="kicker" href="\/groups\/north\/"[^>]*>Synthetic North<\/a>/.test(s.text) && !nested(s.text));
  const feed = (await get('/stories.json')).text;
  check('feeds are unchanged in shape: key and name only', feed.includes('Synthetic North') && !feed.includes('groupPage') && !feed.includes('/groups/') && !(await get('/rss.xml')).text.includes('/groups/'));
}

async function filter() {
  section('the section filter');
  let r = await get('/news/');
  check('off until ticked: no filter, and ?group is not one', !r.text.includes('data-group-filter') && !meta((await get('/news/?group=south')).text, 'robots') && cardSlugs((await get('/news/?group=south')).text).length === cardSlugs(r.text).length);
  r = await get('/admin/groups', true);
  check('the screen offers it, unticked, with a View page link for each live group', r.status === 200 && r.text.includes('Let readers filter section pages') && !/name="section_filter" checked/.test(r.text) && r.text.includes('href="/groups/north/"') && !r.text.includes('href="/groups/empty/"') && r.text.includes('</html>'));
  r = await groupsPost({ do: 'save', filter_shown: '1', section_filter: 'on' });
  check('saved by a plain form post', r.status === 303 && r.loc.endsWith('n=saved') && one('SELECT section_filter f FROM group_settings').f === 1, `${r.status} ${r.loc}`);
  check('...audited by field name', one("SELECT detail FROM audit_log WHERE action = 'groups.update' ORDER BY id DESC").detail.includes('sectionFilter'));
  r = await groupsPost({ do: 'save' });
  check('a form without the box keeps it', one('SELECT section_filter f FROM group_settings').f === 1);

  r = await get('/news/');
  check('the section offers the groups with stories there, in order', chips(r.text).join() === '/news/,/news/?group=south,/news/?group=north' && !r.text.includes('Synthetic Empty'), chips(r.text).join());
  check('...and stays an ordinary cached, indexed page', !meta(r.text, 'robots') && (await get('/news/')).headers.get('x-page-cache') === 'hit');
  check('...youth offers only its own', chips((await get('/youth/')).text).join() === '/youth/,/youth/?group=south');
  {
    const x = await get('/youth/pathfinders/');
    check('...an area too', chips(x.text).join() === '/youth/pathfinders/,/youth/pathfinders/?group=south', `${x.status} ${chips(x.text).join()}`);
  }
  check('a section with none has no filter', !(await get('/features/')).text.includes('data-group-filter'));

  const f = await get('/news/?group=south');
  check('filtered: only that group', cardSlugs(f.text).join() === 'south-one', cardSlugs(f.text).join());
  check('...noindex, follow, canonical the whole list', meta(f.text, 'robots') === 'noindex, follow' && canonical(f.text) === '/news/');
  check('...never kept', f.headers.get('cache-control') === 'no-store' && !f.headers.get('x-page-cache') && !(await get('/news/?group=south')).headers.get('x-page-cache'));
  check('...the chosen one is marked', /href="\/news\/\?group=south" aria-current="true"/.test(f.text));
  check('...and the plain page is untouched by it', cardSlugs((await get('/news/')).text).length === 20);
  for (const bad of ['unknown', 'old', 'empty', '%22%3E%3Cx%3E', '']) {
    const x = await get(`/news/?group=${bad}`);
    check(`?group=${bad} is not a choice: the whole list, not kept, no echo`, x.status === 200 && cardSlugs(x.text).length === 20 && !x.headers.get('x-page-cache') && !x.text.includes('"><x>') && !meta(x.text, 'robots'));
  }
  check('the category links lead to the whole category, so no choice is dropped unsaid', f.text.includes('href="/news/churches/"') && !f.text.includes('href="/news/churches/?group='));
  for (const u of ['/', '/stories/south-one/', '/groups/south/', '/stories.json']) {
    await get(u);
    const x = await get(`${u}?group=south`);
    check(`${u}?group= is the ordinary kept page`, x.headers.get('x-page-cache') === 'hit' && (x.headers.get('cache-control') ?? '').includes('max-age'), `${x.headers.get('cache-control')}`);
  }
  const gone404 = await get('/news/page/99/?group=south');
  check('a filtered address that is not there: 404, not kept', gone404.status === 404 && gone404.headers.get('cache-control') === 'no-store');
  run('ALTER TABLE site_groups RENAME TO site_groups_away');
  const broken = [await get('/news/?group=south'), await get('/groups/south/page/2/')];
  run('ALTER TABLE site_groups_away RENAME TO site_groups');
  check('groups that cannot be read: 503, not kept', broken.every((x) => x.status === 503 && x.headers.get('cache-control') === 'no-store'), broken.map((x) => x.status).join());
  run('ALTER TABLE group_settings RENAME TO group_settings_away');
  const wordless = await get('/groups/north/page/2/');
  run('ALTER TABLE group_settings_away RENAME TO group_settings');
  check('...nor their word', wordless.status === 503 && wordless.headers.get('cache-control') === 'no-store', `${wordless.status}`);
  const p1 = await get('/news/?group=north');
  const p2 = await get('/news/page/2/?group=north');
  check('paging keeps the filter', p1.text.includes('href="/news/page/2/?group=north"') && p2.status === 200 && p2.text.includes('href="/news/?group=north"') && cardSlugs(p1.text).length === 20 && cardSlugs(p2.text).length === 4, `${p2.status} ${cardSlugs(p2.text).length}`);
  check('...page 2 is noindex too, canonical the whole list', meta(p2.text, 'robots') === 'noindex, follow' && canonical(p2.text) === '/news/');
  check('a page past the filtered end is 404', (await get('/news/page/2/?group=south')).status === 404 && (await get('/news/churches/page/2/?group=south')).status === 404);
  check('an area filters and pages', cardSlugs((await get('/news/churches/?group=south')).text).join() === 'south-one' && (await get('/news/churches/page/2/?group=north')).status === 200);
  const area2 = (await get('/news/churches/page/2/?group=north')).text;
  check('...its page 2 is whole and keeps the filter', area2.includes('</html>') && cardSlugs(area2).length === 4 && area2.includes('href="/news/churches/?group=north"'), `${cardSlugs(area2).length}`);
}

async function menusAndSitemap() {
  section('menu and sitemap');
  const items = [['North', '/groups/north/'], ['All conferences', '/groups/'], ['Empty one', '/groups/empty/'], ['Nobody', '/groups/unknown/'], ['News', '/news/']];
  const fields = { version: String(one('SELECT version v FROM site_navigation')?.v ?? 0), action: 'save' };
  items.forEach(([label, href], i) => Object.assign(fields, { [`id.${i}`]: `l${i}`, [`order.${i}`]: String(i + 1), [`label.${i}`]: label, [`href.${i}`]: href, [`visible.${i}`]: 'on' }));
  const r = await post('/admin/navigation', fields);
  check('the menu screen takes a group and the list', r.status === 200 && r.text.includes('Website menu saved'), `${r.status}`);
  check('...and says which are not there', r.text.includes('“Empty one” (/groups/empty/)') && r.text.includes('“Nobody”') && !r.text.includes('“North” (/groups/north/)') && r.text.includes('once it has a published story'));
  const nav = JSON.parse((await get('/api/navigation')).text);
  check('visitors get only the live ones', nav.items.map((i) => i.label).join() === 'North,All conferences,News', JSON.stringify(nav.items));
  const header = (await get('/news/')).text;
  check('...in the header too', header.includes('href="/groups/north/"') && !header.includes('href="/groups/empty/"'));
  const xml = (await get('/sitemap.xml')).text;
  const listed = [...xml.matchAll(/<url><loc>[^<]*?(\/groups\/[^<]*)<\/loc>(<lastmod>[^<]+<\/lastmod>)?/g)].map((m) => `${m[1]}${m[2] ? '+' : ''}`);
  check('the sitemap lists the pages that exist, with lastmod', listed.join() === '/groups/+,/groups/north/+,/groups/old/+,/groups/south/+', listed.join());
  feature(false);
  await sleep(1300);
  const off = JSON.parse((await get('/api/navigation')).text);
  check('turned off: the links are left out, the saved menu unchanged', off.items.map((i) => i.label).join() === 'News' && one('SELECT COUNT(*) n FROM site_navigation') !== undefined, JSON.stringify(off.items));
  check('...and the sitemap has none', !(await get('/sitemap.xml')).text.includes('/groups/'));
  check('...and no page is left in the cache', (await get('/groups/north/')).status === 404 && (await get('/news/?group=south')).status === 200 && !(await get('/news/')).text.includes('Synthetic North'));
  feature(true);
  await sleep(1300);
  check('turned on again: back', (await get('/groups/north/')).status === 200 && (await get('/sitemap.xml')).text.includes('/groups/north/'));
}

const HOSTILE = `<script>alert(1)</script> "&'`;
/** The page without its attribute values: a < inside one is text. */
const outside = (html) => html.replace(/="[^"]*"/g, '');
async function names() {
  section('renamed, retired and hostile names');
  let r = await groupsPost({ do: 'save', name_north: HOSTILE, short_north: '<b>N</b>' });
  check('a hostile name saves', r.status === 303, `${r.status}`);
  for (const u of ['/groups/north/', '/groups/', '/news/', '/stories/north-01/', '/news/?group=north']) {
    const x = await get(u);
    check(`${u}: escaped everywhere`, x.status === 200 && !outside(x.text).includes('<script>alert') && !outside(x.text).includes('<b>N</b>'));
  }
  check('...and says it', (await get('/groups/north/')).text.includes('&lt;script&gt;'));
  r = await groupsPost({ do: 'save', name_north: 'Synthetic Northern Renamed', short_north: '' });
  const page = await get('/groups/north/');
  check('a renamed group keeps its address and shows the new name at once', r.status === 303 && page.status === 200 && page.text.includes('<h1>Synthetic Northern Renamed</h1>') && (await get('/stories/north-01/')).text.includes('Synthetic Northern Renamed'));
  r = await post('/admin/groups', { version: String(one('SELECT version v FROM group_settings').v), page_user: String(adminId), word: 'Region', plural: 'Regions', do: 'retire:south' });
  const index = await get('/groups/');
  check('the word can change; the address does not', r.status === 303 && index.text.includes('<h1>Regions</h1>'));
  check('a group retired with stories keeps its page, its links and its place', (await get('/groups/south/')).status === 200 && index.text.includes('href="/groups/south/"') && (await get('/stories/south-one/')).text.includes('href="/groups/south/"'));
  await groupsPost({ do: 'restore:south' });
}

async function sectionWithTheAddress() {
  section('an added section that already has /groups/');
  run("INSERT INTO added_sections (key, data, position, created_at) VALUES ('groups', ?, 9, 1)", JSON.stringify({ label: 'Small groups', short: 'Groups', blurb: 'A made-up section.', submittable: false, areaRequired: false, areas: [] }));
  await restart();
  const r = await get('/groups/');
  check('it keeps its address', r.status === 200 && r.text.includes('Small groups') && !r.text.includes('<h1>Conferences</h1>'));
  const [gp, st] = [await get('/groups/north/'), await get('/stories/north-01/')];
  check('...no group page or link to one', gp.status === 404 && !/<a class="kicker" href="\/groups/.test(st.text) && st.text.includes('Synthetic North'), `${gp.status} ${st.status} ${st.text.includes('Synthetic North')}`);
  run("DELETE FROM added_sections WHERE key = 'groups'");
  await restart();
  // ...and one that was retired still leads to what replaced it (issue #268 review).
  run("INSERT INTO added_sections (key, data, position, created_at, retired_at, replaced_by) VALUES ('groups', ?, 9, 1, 2, 'features')", JSON.stringify({ label: 'Small groups', short: 'Groups', blurb: 'A made-up section.', submittable: false, areaRequired: false, areas: [] }));
  await restart();
  const [old, stale, map] = [await get('/groups/north/'), await get('/stories/north-01/'), await get('/sitemap.xml')];
  check('a retired one still leads on, and nothing links to a group page', old.status === 301 && old.loc.endsWith('/features/') && !/<a class="kicker" href="\/groups/.test(stale.text) && stale.text.includes('Synthetic North') && !map.text.includes('/groups/'), `${old.status} ${old.loc}`);
  feature(false);
  await restart();
  check('...with the feature off too, and a menu link to it stays', (await get('/groups/')).status === 301 && JSON.parse((await get('/api/navigation')).text).items.some((i) => i.href === '/groups/'));
  feature(true);
  run("DELETE FROM added_sections WHERE key = 'groups'");
  await restart();
  const made = await post('/admin/sections/new', { version: '0', page_user: String(adminId), label: 'Groups', short: 'Groups', blurb: 'x', key: 'groups', action: 'review' });
  check('a new section cannot take the address now', /is already used by the site/.test(made.text), `${made.status}`);
}

async function big() {
  if (process.env.SKIP_BIG) { console.log('SKIP  20,000 stories (SKIP_BIG)'); return; }
  section('20,000 stories');
  await stop();
  withDb((d) => {
    const insert = d.prepare(INSERT);
    d.exec('BEGIN');
    for (let i = 0; i < 20000; i++) insert.run(...row(`big-${i}`, { group: i % 2 ? 'north' : 'south', date: day(i % 250) }));
    d.exec('COMMIT');
  });
  await start();
  const time = async (u) => { const t = Date.now(); const r = await get(u); return [r.status, Date.now() - t]; };
  await time('/'); // reads the whole list once
  for (const u of ['/groups/', '/groups/north/', '/groups/north/page/400/', '/news/?group=south', '/news/page/300/?group=south', '/sitemap.xml']) {
    const [status, ms] = await time(u);
    console.log(`      ${u}: ${ms} ms`);
    check(`${u} answers in good time`, status === 200 && ms < 5000, `${status} ${ms} ms`);
  }
}

async function screens() {
  if (!process.env.PLAYWRIGHT_ROOT) { console.log('SKIP  browser checks (set PLAYWRIGHT_ROOT)'); return; }
  if (!findPlaywright()) return;
  section('browser');
  const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'node_modules', 'x.js'));
  const { chromium } = await import(pathToFileURL(require.resolve('playwright')).href).then((m) => m.default ?? m);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const open = async (width, opts = {}) => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce', ...opts });
    await context.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
    return { context, page: await context.newPage() };
  };
  for (const width of [360, 390, 768, 1280]) {
    const { context, page } = await open(width);
    for (const [name, url] of [['group', '/groups/north/'], ['index', '/groups/'], ['filtered', '/news/?group=south'], ['cards', '/news/'], ['story', '/stories/north-01/']]) {
      await page.goto(BASE + url, { waitUntil: 'load' });
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      check(`${url} at ${width}: no sideways scroll`, over <= 0, `${over}px`);
      if (SHOTS && (width === 1280 || width === 390)) await page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), fullPage: name !== 'cards' && name !== 'group' });
    }
    const small = async (selector) => page.$$eval(selector, (els) => els.filter((e) => e.getClientRects().length).map((e) => [e.className, e.textContent.trim(), Math.round(e.getBoundingClientRect().width), e.getBoundingClientRect().height]).filter((r) => r[3] < 43.5 || r[2] < 43.5));
    await page.goto(BASE + '/news/', { waitUntil: 'load' });
    const tiny = await small('[data-group-filter] a');
    check(`at ${width}: the filter is 44px`, !tiny.length, JSON.stringify(tiny));
    await page.goto(BASE + '/stories/south-one/', { waitUntil: 'load' });
    check(`at ${width}: the name on the story page is 44px`, !(await small('a.kicker[href^="/groups/"]')).length);
    // A long name wraps; it must not lie over the links beside it.
    const covered = await page.evaluate(() => {
      document.querySelector('a.kicker[href^="/groups/"]').textContent = 'Synthetic Northern Conference of Everything';
      return [...document.querySelectorAll('.article-categories a, .article h1')].filter((el) => [...el.getClientRects()].some((b) => [0.1, 0.5, 0.9].some((x) => [2, b.height / 2, b.height - 2].some((y) => {
        const top = document.elementFromPoint(b.left + b.width * x, b.top + y);
        return top && !el.contains(top) && !top.contains(el);
      })))).map((el) => el.textContent.trim());
    });
    check(`at ${width}: the name covers no other link and not the headline`, !covered.length, covered.join());
    await page.goto(BASE + '/groups/north/', { waitUntil: 'load' });
    check(`at ${width}: the breadcrumb links are 44px`, !(await small('.article-breadcrumb a')).length);
    await context.close();
  }
  const { context, page } = await open(1280, { javaScriptEnabled: false });
  await page.goto(BASE + '/news/');
  await page.click('[data-group-filter] a:has-text("South")');
  check('the filter works without JavaScript', new URL(page.url()).search === '?group=south');
  await page.goto(BASE + '/stories/south-one/');
  await page.click('a.kicker[href="/groups/south/"]');
  await page.waitForURL('**/groups/south/');
  check('the name on a story leads to the group', true);
  await context.close();
}

try {
  seedAccounts(); // the database, at this release's schema
  seedGroups();
  seedStories();
  await off();
  await stop();
  feature(true);
  await start();
  await addresses();
  await pages();
  await filter();
  await menusAndSitemap();
  await names();
  await screens();
  await sectionWithTheAddress();
  await big();
  check('the server logged no error', !/\[stories\]|TypeError|ReferenceError/.test(logs.join('').replace(/\[stories\] could not read the stories table: no such table: (site_groups|group_settings)/g, '')), logs.join('').slice(-1500));
} finally {
  await browser?.close();
  await stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
