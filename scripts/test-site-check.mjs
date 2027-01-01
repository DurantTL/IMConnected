#!/usr/bin/env node
// Site check (issue #265), against the BUILT server: the link rules as a table, each check found and not found, who sees
// what, a fixed item leaving the list, paging, 20,000 stories, an upgraded database, the release before on the newer
// one, and the screen in a browser. Throwaway DATA_DIR, synthetic data only, no network, no email.
//   npm run build
//   node scripts/test-site-check.mjs      # from the repo root; PORT (default 30650, also PORT+1)
// BASE_REF (default 48f69f5, the commit this was built on) is the release compared with; BASE_ROOT uses an already built
// checkout. SKIP_LARGE=1 leaves out 20,000 stories. Browser parts need playwright (PLAYWRIGHT_ROOT, CHROMIUM_PATH);
// SHOTS=<folder> saves screenshots.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase } from '../src/lib/db/db-core.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 30650), OLD_PORT = PORT + 1;
const BASE = `http://localhost:${PORT}`;
const PAGE = '/admin/site-check';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-sitecheck-'));
const dataDir = path.join(scratch, 'data');
const SHOTS = process.env.SHOTS || '';
let passes = 0, fails = 0, db, browser;
const logs = [], servers = new Map();
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } return ok; };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const unescape = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

async function start(root, port, dir) {
  await stop(port);
  const s = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dir, SITE_URL: `http://localhost:${port}`, AUTH_SECRET: 'synthetic-sitecheck-' + 's'.repeat(40), RESEND_API_KEY: '', EMAIL_API_URL: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', SCHEDULE_CHECK_MS: '3600000', NO_PROXY: 'localhost,127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  servers.set(port, s);
  s.stdout.on('data', (d) => logs.push(String(d))); s.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { await fetch(`http://localhost:${port}/admin/login`); return true; } catch { await sleep(200); } }
  return false;
}
async function stop(port) {
  const s = servers.get(port);
  if (!s) return;
  servers.delete(port);
  const done = new Promise((r) => s.once('exit', r)); s.kill(); await done;
}
function release() {
  if (process.env.BASE_ROOT) return process.env.BASE_ROOT;
  const ref = process.env.BASE_REF || '48f69f5';
  const dir = path.join(scratch, 'release'); fs.mkdirSync(dir);
  execFileSync('sh', ['-c', 'git archive "$1" -o "$2/r.tar" && tar -x -f "$2/r.tar" -C "$2"', 'sh', ref, dir], { cwd: ROOT, stdio: 'ignore' });
  let m = ROOT; while (!fs.existsSync(path.join(m, 'node_modules/astro')) && path.dirname(m) !== m) m = path.dirname(m);
  fs.symlinkSync(path.join(m, 'node_modules'), path.join(dir, 'node_modules'));
  execFileSync(process.execPath, [path.join(m, 'node_modules/astro/bin/astro.mjs'), 'build'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

// ---------- people, data and requests ----------
const P = {};
function person(key, { role = 'editor', access = 'full', roleId = null, sections = [] } = {}) {
  const now = Date.now(), token = randomBytes(32).toString('base64url');
  const id = Number(run("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)", `${key}@synthetic.invalid`, `Synthetic ${key}`, role, access, now, now, now).lastInsertRowid);
  if (roleId) run('UPDATE users SET role_id = ? WHERE id = ?', roleId, id);
  for (const s of sections) run('INSERT INTO user_sections (user_id, section) VALUES (?, ?)', id, s);
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', createHash('sha256').update(token).digest('hex'), id, now, now, now + 10 * 86_400_000, now);
  P[key] = { id, token };
}
async function req(who, method, url, fields, port = PORT) {
  const h = who ? { Cookie: `__Host-imc_session=${P[who].token}` } : {};
  if (method !== 'GET') h.Origin = `http://localhost:${port}`;
  let body;
  if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(`http://localhost:${port}${url}`, { method, headers: h, body, redirect: 'manual' });
  return { status: res.status, text: unescape(await res.text()), loc: res.headers.get('location') ?? '', headers: res.headers };
}
function story(slug, o = {}) {
  const now = o.at ?? Date.now();
  const id = Number(run(`INSERT INTO stories (slug, title, dek, section, area, author, date, body, story_blocks, status, source, published_at, updated_at, draft, featured, announcement, image_alt)
    VALUES (?, ?, 'A made-up summary.', ?, ?, ?, '2026-09-01', ?, ?, ?, 'editor', ?, ?, ?, ?, ?, ?)`,
    slug, o.title ?? `Synthetic ${slug}`, o.section ?? 'news', o.area === undefined ? 'churches' : o.area, o.author ?? 'Synthetic Author', o.body ?? 'A made-up paragraph about a lantern supper.',
    o.blocks ? JSON.stringify(o.blocks) : '[]', o.status ?? 'live', now, now, o.draft ?? 0, o.featured ?? 0, o.announcement ? JSON.stringify(o.announcement) : null, o.imageAlt ?? null).lastInsertRowid);
  for (const [i, ph] of (o.photos ?? []).entries()) {
    run('INSERT INTO story_photos (story_id, position, kind, path, alt, sha256, bytes) VALUES (?, ?, ?, ?, ?, ?, ?)', id, i, i ? 'gallery' : 'lead', `media/stories/${slug}/${String(i).repeat(64).slice(0, 64)}.jpg`, ph.alt ?? '', 'a'.repeat(64), ph.bytes ?? 1000);
  }
  return id;
}
const blockText = (text) => ({ id: 'b' + randomBytes(4).toString('hex'), type: 'text', text });
function livePage(slug, content, { live = 1 } = {}) {
  const now = Date.now();
  const json = JSON.stringify({ title: `Synthetic ${slug}`, description: '', body: '', blocks: [], photos: [], ...content });
  return Number(run(`INSERT INTO pages (slug, content, live, live_slug, live_content, created_at, updated_at, published_at, first_published_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    slug, json, live, live ? slug : null, live ? json : null, now, now, live ? now : null, live ? now : null).lastInsertRowid);
}
/** The listed rows of one kind: what the screen shows under its heading. */
function kind(html, key) {
  const part = new RegExp(`<section[^>]*id="${key}"[^>]*>([\\s\\S]*?)</section>`).exec(html)?.[1];
  if (part === undefined) return null;
  const total = Number(/\(([\d,]+)\)<\/h2>/.exec(part)?.[1].replace(/,/g, '') ?? -1);
  const rows = [...part.matchAll(/<li[^>]*>\s*<span class="sc-what"[^>]*><strong[^>]*>([\s\S]*?)<\/strong><small[^>]*>([\s\S]*?)<\/small>/g)].map((m) => `${m[1]} | ${m[2]}`);
  return { total, rows, html: part };
}
const titles = (html, key) => (kind(html, key)?.rows ?? []).map((r) => r.split(' | ')[0]).sort();
const screen = (who = 'admin', query = '') => req(who, 'GET', PAGE + query);
const restart = () => start(ROOT, PORT, dataDir);

// ---------- the link rules alone ----------
async function rules() {
  section('the link rules');
  const vite = await (await import('vite')).createServer({ configFile: false, logLevel: 'error', server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  try {
    const L = await vite.ssrLoadModule('/src/lib/site-check-links.ts');
    const k = {
      hosts: new Set(['stories.example.org']),
      off: (p) => p.startsWith('/issues'),
      moved: (p) => (p.startsWith('/oldsection/') ? p.replace('/oldsection/', '/news/') : p === '/gonesection/' ? '/nowhere-at-all/' : null),
      unread: new Set(['churches']),
      forward: (read) => { const to = ({ '/was-here': '/stories/live-one', '/to-nothing': '/stories/gone', '/to-outside': 'https://elsewhere.example/x', '/news/forwarded': '/stories/live-one', '/oldsection/own-forward': '/stories/live-one' })[read.key]; return to ? { location: to, id: 7 } : null; },
      stories: new Map([['live-one', ''], ['café', ''], ['doc', 'a'.repeat(64) + '.pdf']]),
      sections: new Map([['news', new Set(['churches'])], ['kids', new Set()]]),
      sectionCounts: new Map([['news', 41], ['news/churches', 2]]),
      pages: new Set(['about']), authors: new Map([['pat', 1]]), churches: new Map(), topics: new Map([['prayer', 21]]), series: new Map(),
      groups: new Map([['north', 21]]), languages: new Map([['es', 21], ['zh-hans', 1]]), mergedTopics: new Set(['praying']), issues: new Set([3]), pageMedia: new Set(['1/' + 'b'.repeat(64) + '.jpg']), podcast: false, styleGuide: false,
    };
    const fine = ['/', '/stories/live-one/', '/stories/live-one', '/stories/live-one?x=1#top', 'https://stories.example.org/stories/live-one/', 'http://STORIES.example.org./stories/live-one',
      '//stories.example.org/stories/live-one', '/stories/caf%C3%A9/', '/stories/cafe%CC%81', '../stories/live-one', './', '#part', '?q=1', '', 'mailto:a@b.example', 'tel:+15550100',
      'https://elsewhere.example/stories/gone', '//elsewhere.example/x', 'ftp://stories.example.org/x', 'javascript:alert(1)', '/news/', '/news/churches/', '/news/page/3/', '/news/churches/page/1', '/kids', '/submit/index.html', '/404.html', '/stories/live-one.html', '/news.html', '/news/churches.html', '/pages/about.html', '/authors/pat.html', '/churches/could-not-be-read', '/oldsection/forwarded',
      '/rss.xml', '/stories.json', '/sitemap.xml', '/news-sitemap.xml', '/robots.txt', '/search?q=x', '/submit/', '/announcements', '/churches/?q=a', '/favicon.svg', '/pages/about/',
      '/language/es/', '/language/zh-hans', '/language/es/page/2', '/groups/', '/groups/north', '/groups/north/page/2/', '/authors/pat/', '/topics/prayer/page/2', '/topics/praying/', '/oldsection/', '/oldsection/churches', '/was-here', '/WAS-HERE/', '/to-outside',
      '/admin/nothing', '/api/agent/x', '/_astro/x.js', '/sitemaps/stories-9.xml', '/images/brand/nope.png', '/media/issues/3/x.jpg', '/images/stories/live-one/a.jpg', '/media/stories/live-one/a.jpg',
      '/media/stories/gone/a.jpg', '/images/stories/gone/a.jpg', '/media/stories/doc/' + 'a'.repeat(64) + '.pdf', '/page-media/1/' + 'b'.repeat(64) + '.jpg',
      '/a%2fb', '/a%5cb', '/a//b', '/%zz', '/' + 'a'.repeat(600), 'http://[bad', 'https://%/x', '/a%00b'];
    for (const href of fine) check(`fine or not judged: ${JSON.stringify(href).slice(0, 60)}`, L.deadEnd(k, href) === '', L.deadEnd(k, href));
    const dead = ['/language/', '/language/fr/', '/language/zh-Hans/', '/language/es/page/3', '/groups/south/', '/groups/north/page/3', '/groups/north/x', '/stories/gone/', '/stories/live-one/extra', '/stories', 'https://stories.example.org/stories/gone?utm=1', '/nothing', 'nothing', '/pages/nothing', '/pages', '/news/page/4', '/news/page/0', '/news/page/x',
      '/news/nope', '/news/churches/page/2', '/authors/hidden/', '/authors/pat/page/2', '/authors', '/topics/prayer/page/3', '/topics/none', '/series/none', '/issues', '/issues/3',
      '/gonesection', '/to-nothing', '/podcast.xml', '/style-guide', '/media/stories/doc/' + 'c'.repeat(64) + '.pdf', '/media/podcast/x.jpg', '/media/other/a.jpg', '/page-media/2/' + 'b'.repeat(64) + '.jpg',
      '/%3Cscript%3E', '/stories/LIVE-ONE', '/stories/gone.html', '/nothing.html', '/oldsection/own-forward'];
    for (const href of dead) check(`dead: ${href.slice(0, 60)}`, L.deadEnd(k, href) !== '');
    check('a forward is offered for the address the site stops at', JSON.stringify([L.repair(k, '/oldsection/x'), L.repair(k, '/to-nothing'), L.repair(k, '/nothing'), L.repair(k, '/api/x')]) === JSON.stringify([{ from: '/news/x' }, { forward: 7 }, { from: '/nothing' }, {}]));
    check('no language pages while that is off', L.deadEnd({ ...k, languages: null }, '/language/es/') !== '');
    const noGroups = { ...k, groups: null }, own = { ...noGroups, sections: new Map([...k.sections, ['groups', new Set()]]) };
    check('no conference pages: their addresses are dead, unless a section has them', L.deadEnd(noGroups, '/groups/') !== '' && L.deadEnd(noGroups, '/groups/north/') !== '' && L.deadEnd(own, '/groups/') === '' && L.deadEnd({ ...k, groups: new Map() }, '/groups/') !== '');
    check('a relative link is read from its own page', L.deadEnd(k, 'live-one', '/stories/x/') !== '' && L.deadEnd(k, '../live-one', '/stories/x/') === '' && L.deadEnd(k, '../pages/about', '/stories/x/') !== '');
    check('a photo of a story that is not live is a dead link in the menu only', L.deadEnd(k, '/media/stories/gone/a.jpg', '/', 'menu') !== '' && L.deadEnd(k, '/media/stories/gone/a.jpg', '/', 'text') === '');
    check('the path named is the one the reader is stopped at', L.deadEnd(k, 'https://stories.example.org/stories/gone/?a=1#b') === '/stories/gone');
    const hostile = [`/${'a/'.repeat(100000)}`, `${'%'.repeat(100000)}`, `https://${'a.'.repeat(100000)}`, `/${'%20'.repeat(100000)}`];
    const from = performance.now();
    for (const h of hostile) L.deadEnd(k, h);
    check('hostile addresses are quick', performance.now() - from < 500, `${performance.now() - from} ms`);
  } finally { await vite.close(); }
}

// ---------- each check ----------
const DAY = 86_400_000;
const past = () => new Date(Date.now() - 3 * DAY).toISOString().slice(0, 10);
const future = () => new Date(Date.now() + 3 * DAY).toISOString().slice(0, 10);
const link = (to) => `A made-up line with [a link](${to}) in it.`;
function seed() {
  story('fine', { photos: [{ alt: 'A made-up lantern' }], body: link('/stories/fine/') });
  story('silent', { photos: [{ alt: '  ' }, { alt: '' }] });
  story('titled-lead', { title: 'Synthetic titled lead', photos: [{}], imageAlt: 'Synthetic titled lead' });
  story('worded-lead', { photos: [{}], imageAlt: 'Words of its own' });
  story('module-words', { photos: [{}], blocks: [{ id: 'img1', type: 'image', photoIndex: 0, url: '/media/stories/module-words/x.jpg', alt: 'Words in the module' }] });
  story('nobody', { author: '  ' });
  story('notice-nobody', { author: '', announcement: { kind: 'announcement', links: [{ label: 'More', url: 'https://stories.example.org/x' }] } });
  story('over', { featured: 1, announcement: { kind: 'event', eventDate: past(), links: [] } });
  story('coming', { featured: 1, announcement: { kind: 'event', eventDate: future(), links: [] } });
  story('over-unfeatured', { featured: 0, announcement: { kind: 'event', eventDate: past(), links: [] } });
  story('heavy', { photos: [{ alt: 'x', bytes: 3 * 1024 * 1024 + 1 }] });
  story('limit', { photos: [{ alt: 'x', bytes: 3 * 1024 * 1024 }] });
  story('broken-body', { body: `${link('/stories/not-there/')}\n\n[ref][1]\n\n[1]: /pages/not-there\n\n\`[code](/code-not-a-link)\`` });
  story('broken-module', { body: link('/body-unused'), blocks: [blockText(link('/in-module')), { id: 'btn1', type: 'button', label: 'Go', url: `${BASE}/button-nowhere` }, { id: 'col1', type: 'section', content: [[blockText(link('/in-column'))], []] }] });
  story('broken-notice', { announcement: { kind: 'announcement', links: [{ label: 'Sign up', url: `${BASE}/signup-nowhere` }] } });
  story('hidden-author-link', { body: link('/authors/synthetic-hidden/') });
  story('forwarded', { body: link('/old-address') });
  story('retired', { body: link('/columns/') });
  story('unpublished', { status: 'unpublished', author: '', photos: [{}], body: link('/nowhere-hidden') });
  story('is-draft', { draft: 1, author: '', photos: [{}], body: link('/nowhere-hidden-too') });
  story('links-to-unpublished', { body: link('/stories/unpublished/') });
  story('kid', { section: 'kids', area: null, author: '' });
  run("INSERT INTO redirects (source, source_key, folder, target, permanent, created_at, updated_at) VALUES ('/old-address', '/old-address', 0, '/stories/fine/', 1, 1, 1)");
  run("INSERT INTO authors (slug, name, visible, created_at, updated_at) VALUES ('synthetic-hidden', 'Synthetic Hidden', 0, 1, 1)");
  livePage('about', { body: link('/stories/page-link-gone') });
  livePage('draft-page', { body: link('/from-a-draft-page') }, { live: 0 });
  run('INSERT INTO site_navigation (id, version, items, newsletter_signup, updated_at) VALUES (1, 1, ?, ?, 1)', JSON.stringify([
    { id: 'custom-1', label: 'Home', href: '/', visible: true },
    { id: 'custom-2', label: 'Gone place', href: '/menu-nowhere', visible: true },
    { id: 'custom-3', label: 'Hidden place', href: '/menu-hidden-nowhere', visible: false },
    { id: 'custom-4', label: 'Draft page', href: '/pages/draft-page/', visible: true },
  ]), '');
}

async function checks() {
  section('each check');
  let r = await screen();
  check('the screen answers', r.status === 200 && r.text.includes('Things that could trip up a reader') && r.text.includes('Links to other websites, and photos on pages, are not checked'), `${r.status}`);
  check('the whole page is sent', r.text.trim().endsWith('</html>'));
  check('photos with no description: the silent ones only', titles(r.text, 'alt').join() === 'Synthetic silent,Synthetic titled lead', titles(r.text, 'alt').join());
  check('a count of photos is said', kind(r.text, 'alt').rows.some((x) => x === 'Synthetic silent | 2 photos have no description'), kind(r.text, 'alt').rows.join(' / '));
  check('no author: stories only, live only', titles(r.text, 'author').join() === 'Synthetic kid,Synthetic nobody', titles(r.text, 'author').join());
  check('past and featured only', titles(r.text, 'event').join() === 'Synthetic over', titles(r.text, 'event').join());
  check('over the limit only', titles(r.text, 'large').join() === 'Synthetic heavy', titles(r.text, 'large').join());
  const dead = kind(r.text, 'links').rows.map((x) => x.replace(/ \| (?:“[^”]*” links to|Links to) (\S+?), which goes nowhere$/, ' $1')).sort();
  const wanted = [
    'Synthetic about /stories/page-link-gone', 'Synthetic broken-body /pages/not-there', 'Synthetic broken-body /stories/not-there',
    'Synthetic broken-module /button-nowhere', 'Synthetic broken-module /in-column', 'Synthetic broken-module /in-module',
    'Synthetic broken-notice /signup-nowhere', 'Synthetic hidden-author-link /authors/synthetic-hidden', 'Synthetic links-to-unpublished /stories/unpublished', 'Website menu /menu-nowhere',
  ].sort();
  check('broken links: exactly the dead ones', dead.join('\n') === wanted.join('\n'), `\n${dead.join('\n')}`);
  check('nothing is said of items that are not live', !/nowhere-hidden|from-a-draft-page|Synthetic unpublished \||Synthetic is-draft/.test(r.text));
  check('backups off is listed with its way to set up', kind(r.text, 'backups').total === 1 && kind(r.text, 'backups').html.includes('href="/admin/backups"') && kind(r.text, 'backups').html.includes('>Set up<'));
  check('a story row is a form that opens an editable draft', /<form method="post" action="\/api\/admin\/stories\/edit"[\s\S]*?name="slug" value="nobody"/.test(kind(r.text, 'author').html));
  check('menu and page rows go to their screens', kind(r.text, 'links').html.includes('href="/admin/navigation"') && /href="\/admin\/pages\/\d+"/.test(kind(r.text, 'links').html));
  check('a dead link offers a forward', kind(r.text, 'links').html.includes('/admin/redirects?from=%2Fin-module#add'));
  check('counts by kind at the top', /href="#links"[^>]*>Broken links: <strong[^>]*>10</.test(r.text), (/Broken links:[^<]*<strong[^>]*>\d+/.exec(r.text) ?? [''])[0]);
  check('looking changes nothing', one('SELECT COUNT(*) n FROM drafts').n === 0 && one('SELECT COUNT(*) n FROM audit_log').n === 0);
}

async function scopes() {
  section('who sees what');
  let r = await screen('editor');
  check('an editor sees stories and the backup row only with the right', r.status === 200 && titles(r.text, 'author').length === 2 && kind(r.text, 'backups') === null);
  check('an editor sees no menu rows, but page rows', !/Website menu|\/admin\/navigation"[^>]*aria-label="Open/.test(kind(r.text, 'links').html) && kind(r.text, 'links').rows.some((x) => x.startsWith('Synthetic about')) && !kind(r.text, 'links').html.includes('Forward it'));
  r = await screen('sectioned');
  check('a section editor with the right sees only their section', r.status === 200 && titles(r.text, 'author').join() === 'Synthetic kid' && kind(r.text, 'alt').total === 0 && kind(r.text, 'event').total === 0 && kind(r.text, 'links').total === 0, `${r.status} ${titles(r.text, 'author')}`);
  r = await screen('only');
  check('a role with only the site check sees nothing it cannot fix', r.status === 200 && r.text.includes('Nothing to fix.') && !/Synthetic (silent|kid|about)/.test(r.text), `${r.status}`);
  r = await screen('writer');
  check('a Contributor is refused', r.status === 403 && !r.text.includes('Synthetic silent'), `${r.status}`);
  r = await screen('section');
  check('a section editor without the permission is refused', r.status === 403, `${r.status}`);
  r = await req(null, 'GET', PAGE);
  check('signed out goes to sign-in', r.status === 302 && r.loc.includes('/admin/login'), `${r.status} ${r.loc}`);
  run('UPDATE users SET new_dashboard = 1 WHERE id = ?', P.admin.id);
  r = await req('admin', 'GET', '/admin/settings');
  check('it is under Settings, with Backups and upkeep', /Backups and upkeep[\s\S]*?href="\/admin\/site-check"/.test(r.text));
  r = await req('writer', 'GET', '/admin/settings');
  check('and not offered to a Contributor', !r.text.includes('/admin/site-check'));
  run('UPDATE users SET new_dashboard = 0 WHERE id = ?', P.admin.id);

  // A communicator with the right sees what is theirs by its conference or group (issue #267).
  run("INSERT INTO site_groups (key, name, short_name, position) VALUES ('north', 'Synthetic North', '', 1)");
  run("INSERT INTO feature_settings (id, version, config, updated_at) VALUES (1, 1, ?, 1)", JSON.stringify({ on: ['groups'] }));
  person('north', { access: 'contributor', roleId: 'communicator' });
  run("INSERT INTO user_groups (user_id, group_key) VALUES (?, 'north')", P.north.id);
  run("INSERT INTO user_permissions (user_id, permission, scope, effect, created_at) VALUES (?, 'sitecheck.view', 'all', 'grant', 1)", P.north.id);
  run("UPDATE stories SET group_key = 'north', rev = rev + 1 WHERE slug = 'nobody'");
  story('group-links', { body: `${link('/groups/north/')}\n\n${link('/groups/')}\n\n${link('/groups/not-there/')}` });
  await restart();
  r = await screen('north');
  check('a communicator with the right sees only their conference', r.status === 200 && titles(r.text, 'author').join() === 'Synthetic nobody' && kind(r.text, 'links').total === 0, `${r.status} ${titles(r.text, 'author')}`);
  const toGroups = kind((await screen('admin')).text, 'links').html;
  check('a link to a conference page is judged by its live stories (issue #268)', toGroups.includes('/groups/not-there') && !/to \/groups(\/north)?,/.test(toGroups));
  run('DELETE FROM feature_settings');
  run("DELETE FROM stories WHERE slug = 'group-links'");
  run("UPDATE stories SET group_key = '', rev = rev + 1 WHERE slug = 'nobody'");
  await restart();
}

async function fixed() {
  section('fixed items leave the list');
  let r = await req('editor', 'POST', '/api/admin/stories/edit', { slug: 'nobody' });
  const id = Number(/\/admin\/drafts\/(\d+)/.exec(r.loc)?.[1]);
  check('“Open” makes an editable draft', !!id, `${r.status} ${r.loc}`);
  check('a draft alone changes nothing on the list', titles((await screen()).text, 'author').includes('Synthetic nobody'));
  run("UPDATE drafts SET author = 'Synthetic Author' WHERE id = ?", id);
  r = await req('editor', 'POST', `/api/admin/drafts/${id}/publish`, { version: String(one('SELECT updated_at FROM drafts WHERE id = ?', id).updated_at), confirmed: '1' });
  check('published', one("SELECT author FROM stories WHERE slug = 'nobody'").author === 'Synthetic Author', `${r.status} ${r.loc}`);
  r = await screen();
  check('it has left the list at once', titles(r.text, 'author').join() === 'Synthetic kid', titles(r.text, 'author').join());
  // A lead photo with only the title for words stays on the list when its story is published again unchanged.
  run("DELETE FROM drafts WHERE slug = 'titled-lead'"); // the browser part opened it before it had a picture
  const file = path.join(dataDir, 'media', one("SELECT p.path FROM story_photos p JOIN stories s ON s.id = p.story_id WHERE s.slug = 'titled-lead'").path);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==', 'base64'));
  run("UPDATE stories SET image = '/' || (SELECT path FROM story_photos WHERE story_id = stories.id), rev = rev + 1 WHERE slug = 'titled-lead'");
  r = await req('editor', 'POST', '/api/admin/stories/edit', { slug: 'titled-lead' });
  const lead = Number(/\/admin\/drafts\/(\d+)/.exec(r.loc)?.[1]);
  check('its photo opens with an empty description', one('SELECT alt FROM draft_photos WHERE draft_id = ?', lead)?.alt === '', JSON.stringify(one('SELECT alt FROM draft_photos WHERE draft_id = ?', lead)));
  run("UPDATE draft_photos SET alt = 'Synthetic titled lead' WHERE draft_id = ?", lead); // as earlier releases left it
  r = await req('editor', 'POST', `/api/admin/drafts/${lead}/publish`, { version: String(one('SELECT updated_at FROM drafts WHERE id = ?', lead).updated_at), confirmed: '1' });
  check('the title typed as its description is still no description', one("SELECT p.alt FROM story_photos p JOIN stories s ON s.id = p.story_id WHERE s.slug = 'titled-lead'").alt === 'Synthetic titled lead' && titles((await screen()).text, 'alt').includes('Synthetic titled lead'), `${r.status} ${r.loc}`);
  // Forwards: the line goes and comes back at once, and one that leads nowhere says so.
  const add = (from, to) => { const v = one('SELECT version FROM redirect_settings WHERE id = 1')?.version ?? 0; return req('admin', 'POST', '/admin/redirects', { action: 'save', id: '0', version: String(v), from, to, permanent: '1', page_user: String(P.admin.id) }); };
  r = await add('/in-module', '/stories/fine/');
  check('a forward is saved', !!one("SELECT 1 x FROM redirects WHERE source_key = '/in-module'"), `${r.status} ${r.loc}`);
  check('“Forward it” takes the line away at once', !kind((await screen()).text, 'links').html.includes('/in-module'));
  run("INSERT INTO redirects (source, source_key, folder, target, permanent, created_at, updated_at) VALUES ('/in-column', '/in-column', 0, '/stories/never-there/', 1, 1, 1)");
  run('UPDATE redirect_settings SET revision = revision + 1');
  const line = kind((await screen()).text, 'links').html;
  check('a forward to nowhere is changed, not added again', line.includes('/in-column, which is forwarded to an address that is not there') && /\/admin\/redirects\?edit=\d+#add/.test(line) && !line.includes('from=%2Fin-column'));
  story('many-dead', { body: Array.from({ length: 30 }, (_, i) => link(`/dead-${i}`)).join('\n\n') });
  run("UPDATE stories SET featured = 0, rev = rev + 1 WHERE slug = 'over'");
  run("UPDATE stories SET body = 'No link now.', rev = rev + 1 WHERE slug = 'broken-notice'");
  run("UPDATE stories SET announcement = NULL, rev = rev + 1 WHERE slug = 'broken-notice'");
  await restart();
  r = await screen();
  check('links past the limit are counted out loud', kind(r.text, 'links').rows.filter((x) => x.startsWith('Synthetic many-dead')).length === 20 && r.text.includes('10 more like it are not listed'));
  check('unfeatured and unlinked stories have left', kind(r.text, 'event').total === 0 && !titles(r.text, 'links').includes('Synthetic broken-notice'), titles(r.text, 'event').join());
}

async function broken() {
  section('a part that cannot be read');
  for (const [table, gone] of [['authors', 'links'], ['story_photos', 'alt'], ['redirects', 'links']]) {
    db.exec(`ALTER TABLE ${table} RENAME TO ${table}_away`);
    await restart();
    const r = await screen();
    check(`without ${table} the rest is shown`, r.status === 200 && kind(r.text, 'author')?.total === 1 && /could not be checked just now/.test(r.text) && /could( not)? be checked/.test(kind(r.text, gone).html), `${r.status}`);
    check(`...and the server's log says which`, logs.join('').includes('[site-check]') && logs.join('').includes(table));
    db.exec(`ALTER TABLE ${table}_away RENAME TO ${table}`);
  }
  await restart();
  check('and it is all back', !/could not be checked/.test((await screen()).text));
}

async function paging() {
  section('at most 50 rows of a kind');
  db.exec('BEGIN');
  for (let i = 0; i < 120; i++) story(`page-${i}`, { author: '' });
  db.exec('COMMIT');
  await restart();
  let r = await screen();
  const all = kind(r.text, 'author');
  check('50 rows, the whole count', all.rows.length === 50 && all.total === 121 && all.html.includes('Page 1 of 3'), `${all.rows.length} ${all.total}`);
  check('the next page is a plain link', all.html.includes(`href="${PAGE}?author=2#author"`));
  r = await screen('admin', '?author=3');
  check('the last page', kind(r.text, 'author').rows.length === 21 && kind(r.text, 'author').html.includes('Previous'));
  for (const bad of ['?author=999', '?author=0', '?author=-1', '?author=x', '?author=%3Cscript%3E', '?alt=2']) check(`odd page ${bad} still answers`, (await screen('admin', bad)).status === 200);
}

async function large() {
  if (process.env.SKIP_LARGE) return;
  section('20,000 stories');
  const now = Date.now();
  const filler = 'A made-up paragraph about a supper, a choir and a garden in an example town. '.repeat(20);
  db.exec('BEGIN');
  for (let i = 0; i < 20_000; i++) {
    const withLink = i % 5 === 0 ? `\n\n[More](/stories/big-${i % 7 === 0 ? 'gone' : i}-x)` : '';
    story(`big-${i}`, { at: now - i, body: filler + withLink, author: i % 50 ? 'Synthetic Author' : '', photos: [{ alt: i % 40 ? 'A made-up picture' : '' }], ...(i % 100 === 0 ? { blocks: [blockText(filler + link('/block-nowhere'))] } : {}) });
  }
  db.exec('COMMIT');
  await restart();
  await req('admin', 'GET', '/admin/settings'); // sign-in and the first read of the database are not the check
  let slowest = 0, going = true;
  const other = (async () => { while (going) { const from = performance.now(); await fetch(`${BASE}/admin/login`); slowest = Math.max(slowest, performance.now() - from); await sleep(10); } })();
  await sleep(100);
  slowest = 0;
  let from = performance.now();
  const [a, b] = await Promise.all([screen(), screen('editor')]);
  const cold = performance.now() - from;
  going = false; await other;
  from = performance.now();
  await screen();
  const warm = performance.now() - from;
  console.log(`   first look ${Math.round(cold)} ms (two people at once), again ${Math.round(warm)} ms, longest wait of another request ${Math.round(slowest)} ms`);
  check('both are answered in full', a.status === 200 && b.status === 200 && kind(a.text, 'author').total > 400, `${a.status} ${b.status}`);
  check('the whole check is quick', cold < 5000, `${Math.round(cold)} ms`);
  check('other requests are not held up', slowest < 400, `${Math.round(slowest)} ms`);
  check('the kept result is quicker', warm < 500, `${Math.round(warm)} ms`);
}

/** A new database adopts the built archive on its first story page: take those out, so only synthetic stories are counted. */
async function fresh(port, open) {
  await req(null, 'GET', '/', undefined, port);
  db = open();
  for (let i = 0; i < 100 && !one("SELECT 1 x FROM app_state WHERE key = 'git_adopted_at'"); i++) await sleep(200);
  run("DELETE FROM story_photos WHERE story_id IN (SELECT id FROM stories WHERE source = 'git')");
  run("DELETE FROM stories WHERE source = 'git'");
}

async function upgrade() {
  section('an earlier release and back');
  const old = release(), dir = path.join(scratch, 'data-old');
  check('the release before starts', await start(old, OLD_PORT, dir));
  const kept = db;
  await fresh(OLD_PORT, () => openDatabase(dir));
  person('oldadmin', { role: 'admin' });
  person('oldeditor');
  story('before-upgrade', { author: '' });
  check('the release before has no such screen', (await req('oldadmin', 'GET', PAGE, undefined, OLD_PORT)).status !== 200);
  const before = q('SELECT role_id, permission, scope FROM role_permissions ORDER BY 1, 2').map((r) => Object.values(r).join(' '));
  db.close();
  await stop(OLD_PORT);
  check('this release starts on its database', await start(ROOT, OLD_PORT, dir));
  db = openDatabase(dir);
  let r = await req('oldeditor', 'GET', PAGE, undefined, OLD_PORT);
  check('an existing editor can open it, and sees the existing story', r.status === 200 && r.text.includes('Synthetic before-upgrade'), `${r.status}`);
  const after = q('SELECT role_id, permission, scope FROM role_permissions ORDER BY 1, 2').map((x) => Object.values(x).join(' '));
  check('only its two rows are added for it', after.filter((x) => !before.includes(x) && x.includes('sitecheck')).join() === 'admin sitecheck.view all,editor sitecheck.view all' && before.every((x) => after.includes(x)), after.filter((x) => !before.includes(x)).join());
  db.close();
  await stop(OLD_PORT);
  check('the release before starts again on the newer database', await start(old, OLD_PORT, dir));
  for (const url of ['/admin/account', '/admin/content', '/admin/roles', '/admin/editors']) {
    r = await req('oldadmin', 'GET', url, undefined, OLD_PORT);
    check(`the release before: ${url}`, r.status === 200 && r.text.includes('</html>'), `${r.status}`);
  }
  r = await req('oldadmin', 'GET', '/admin/roles?role=editor', undefined, OLD_PORT);
  check('the release before says it does not know one of the Editor role’s permissions', /data-unknown/.test(r.text));
  check('the release before: an editor still works', (await req('oldeditor', 'GET', '/admin/content', undefined, OLD_PORT)).status === 200);
  await stop(OLD_PORT);
  db = kept;
}

async function ui() {
  section('in a browser');
  const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || ROOT, 'node_modules') + '/');
  let chromium;
  try { ({ chromium } = require('playwright')); } catch { check('playwright is available', false, 'set PLAYWRIGHT_ROOT'); return; }
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  for (const [width, scheme, js] of [[1280, 'light', true], [390, 'light', true], [360, 'dark', false], [1280, 'dark', true]]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme, javaScriptEnabled: js, ignoreHTTPSErrors: true });
    await context.addCookies([{ name: '__Host-imc_session', value: P.admin.token, domain: 'localhost', path: '/', secure: true, httpOnly: true }]);
    // The dark look follows the person's own choice in the new dashboard (issue #256).
    run('UPDATE users SET new_dashboard = ?, color_scheme = ? WHERE id = ?', scheme === 'dark' ? 1 : 0, scheme === 'dark' ? 'device' : 'light', P.admin.id);
    const page = await context.newPage();
    const res = await page.goto(BASE + PAGE);
    const name = `${width}${scheme === 'dark' ? '-dark' : ''}${js ? '' : '-nojs'}`;
    check(`${name}: opens`, res.status() === 200);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`${name}: no sideways scroll`, wide <= 0, `${wide}px`);
  // A mouse on a wide window gets the smaller scale of issue #349 (32px); touch, phones and narrow windows keep 44px.
    const small = await page.evaluate(() => [...document.querySelectorAll('.sc-counts a, .sc-list a, .sc-list button, .sc-pager a')].map((e) => ({ e, b: e.getBoundingClientRect() })).filter(({ b }) => b.width && (b.height < (document.body.classList.contains('nd') && matchMedia('(min-width: 1024px) and (pointer: fine)').matches ? 31.5 : 43.5) || b.width < (document.body.classList.contains('nd') && matchMedia('(min-width: 1024px) and (pointer: fine)').matches ? 31.5 : 43.5))).map(({ e, b }) => e.outerHTML.slice(0, 60) + ' ' + b.width + 'x' + b.height + ' ' + getComputedStyle(e).display));
    check(`${name}: targets are large enough`, small.length === 0, small.join(' / '));
    if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `site-check-${name}.png`), fullPage: true }); }
    if (width === 390) {
      await page.focus('.sc-list button');
      await Promise.all([page.waitForURL(/\/admin\/drafts\/\d+/), page.keyboard.press('Enter')]);
      check('“Open” works from the keyboard', /\/admin\/drafts\/\d+/.test(page.url()), page.url());
    }
    await context.close();
  }
  run("UPDATE users SET new_dashboard = 0, color_scheme = 'light' WHERE id = ?", P.admin.id);
}

try {
  await rules();
  check('the server starts', await restart());
  await fresh(PORT, () => openDatabase(dataDir));
  person('admin', { role: 'admin' });
  person('editor');
  person('writer', { access: 'contributor' });
  person('section', { access: 'section', sections: ['kids'] });
  person('sectioned', { access: 'section', sections: ['kids'] });
  run("INSERT INTO user_permissions (user_id, permission, scope, effect, created_at) VALUES (?, 'sitecheck.view', 'all', 'grant', 1)", P.sectioned.id);
  run("INSERT INTO roles (id, name, builtin, created_at, updated_at) VALUES ('r_synthetic', 'Synthetic checker', 0, 1, 1)");
  run("INSERT INTO role_permissions (role_id, permission, scope) VALUES ('r_synthetic', 'sitecheck.view', 'all')");
  person('only', { access: 'contributor', roleId: 'r_synthetic' });
  seed();
  await checks();
  await scopes();
  await ui();
  await fixed();
  await broken();
  await paging();
  await large();
  await upgrade();
  check('nothing about people is logged', !logs.join('').includes('@synthetic.invalid'));
} catch (err) {
  fails++;
  console.log('FAIL  the run stopped:', err);
  console.log(logs.join('').slice(-3000));
} finally {
  await browser?.close();
  for (const port of [...servers.keys()]) await stop(port);
  db?.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
