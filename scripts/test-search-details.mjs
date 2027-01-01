#!/usr/bin/env node
// Sitemaps, search details and structured data (issue #264), against the BUILT server: what is listed and what never is,
// escaping, robots.txt and its settings, the three story fields through every writer and revisions, structured data and
// link previews, the editor and settings screens in a browser, and upgrading from and rolling back to the release before.
// Throwaway DATA_DIR, synthetic data only, no network, no email.
//   npm run build
//   node scripts/test-search-details.mjs     # from the repo root; PORT (default 38120, also PORT+1)
// BASE_REF (default 9194404) is the release before; BASE_ROOT uses an already built checkout of it.
// Browser parts need playwright (PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1); SHOTS=<folder> saves screenshots.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { splitEntries, urlEntry, urlSet, xmlText } from '../src/lib/sitemap-xml.ts';
import { robotsTxt, readRobotsChoice, TRAINING_CRAWLERS, AI_SEARCH_CRAWLERS } from '../src/lib/robots.ts';
import { findPlaywright } from './test-browser.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 38120), OLD_PORT = PORT + 1;
const BASE = `http://localhost:${PORT}`, OLD = `http://localhost:${OLD_PORT}`;
// Addresses in pages and feeds use the address the site was built with (SITE_URL at build), like canonical links.
const SITE = (process.env.SITE_URL || 'https://stories.imadventist.org').replace(/\/+$/, '');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-search-details-'));
const dataDir = path.join(scratch, 'data');
const SHOTS = process.env.SHOTS || '';
const AGENT = 'synthetic-agent-' + 'a'.repeat(32), PUBLISH = 'synthetic-publish-' + 'p'.repeat(32);
let passes = 0, fails = 0, db, browser;
const logs = [], servers = new Map();
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } return ok; };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);

async function start(root, port, dir) {
  await stop(port);
  const s = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dir, SITE_URL: BASE, AUTH_SECRET: 'synthetic-search-details-' + 's'.repeat(40), RESEND_API_KEY: '', EMAIL_API_URL: '', PUBLISH_TOKEN: PUBLISH, AGENT_API_TOKEN: AGENT, TURNSTILE_SECRET_KEY: '', DISCORD_WEBHOOK_URL: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', SCHEDULE_CHECK_MS: '3600000', NO_PROXY: 'localhost,127.0.0.1' },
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
function release(ref) {
  if (process.env.BASE_ROOT) return process.env.BASE_ROOT;
  const dir = path.join(scratch, 'release'); fs.mkdirSync(dir);
  try { execFileSync('sh', ['-c', 'git archive "$1" -o "$2/r.tar" && tar -x -f "$2/r.tar" -C "$2"', 'sh', ref, dir], { cwd: ROOT, stdio: 'ignore' }); } catch { return null; }
  let m = ROOT; while (!fs.existsSync(path.join(m, 'node_modules/astro')) && path.dirname(m) !== m) m = path.dirname(m);
  fs.symlinkSync(path.join(m, 'node_modules'), path.join(dir, 'node_modules'));
  execFileSync(process.execPath, [path.join(m, 'node_modules/astro/bin/astro.mjs'), 'build'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

// ---------- people and requests ----------
const P = {};
function person(key, role = 'editor') {
  const now = Date.now(), token = randomBytes(32).toString('base64url');
  const id = Number(run("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, 'full', 'active', ?, ?, ?)", `${key}@example.test`, `Synthetic ${key}`, role, now, now, now).lastInsertRowid);
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', createHash('sha256').update(token).digest('hex'), id, now, now, now + 10 * 86_400_000, now);
  P[key] = { id, token };
}
async function req(who, method, url, fields, { base = BASE, headers = {}, json } = {}) {
  const h = { ...headers, ...(who ? { Cookie: `__Host-imc_session=${P[who].token}` } : {}) };
  if (method !== 'GET') h.Origin = BASE;
  let body;
  if (json) { body = JSON.stringify(json); h['Content-Type'] = 'application/json'; delete h.Origin; }
  else if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(base + url, { method, headers: h, body, redirect: 'manual' });
  const text = await res.text();
  let data = null; try { data = JSON.parse(text); } catch { /* a page */ }
  return { status: res.status, text, data, loc: res.headers.get('location') ?? '', headers: res.headers };
}
const get = (url, who, o) => req(who, 'GET', url, undefined, o);
const post = (url, fields, who = 'admin', o) => req(who, 'POST', url, fields, o);
const saveJson = (url, fields, who = 'admin', o = {}) => req(who, 'POST', url, fields, { ...o, headers: { Accept: 'application/json' } });
const agent = (method, url, json) => req(null, method, url, undefined, { headers: { Authorization: `Bearer ${AGENT}` }, json });

/** A small well-formedness check: every tag closes in order and no bare & or < is left in text. */
function wellFormed(xml) {
  if (!xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')) return false;
  const stack = [];
  const tags = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>/g;
  const rest = xml.replace(/^<\?xml[^>]*\?>/, '').replace(tags, (all, close, name, attrs, self) => {
    if (close) { if (stack.pop() !== name) stack.push('!broken'); } else if (!self) stack.push(name);
    return '';
  });
  return stack.length === 0 && !/[<>]/.test(rest) && !/&(?!(amp|lt|gt|quot|apos|#\d+);)/.test(rest) && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(xml);
}
const locs = (xml) => [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1].replace(SITE, ''));
const ldOf = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
const meta = (html, name) => html.match(new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)"`))?.[1];

// ---------- synthetic data ----------
const IMG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082', 'hex');
const SHA = createHash('sha256').update(IMG).digest('hex');
const HOSTILE = 'Synthetic </script><script>alert(1)</script> & "quoted" <b>';
const BODY = 'The synthetic school garden grew beans this year, and neighbours came to help pick them. '.repeat(6);
const day = (back) => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
const DRAFTS = {};

function story(slug, o = {}) {
  const now = Date.now(), date = o.date ?? day(0), firstLive = o.firstLive === undefined ? now : o.firstLive;
  fs.mkdirSync(path.join(dataDir, 'media/stories', slug), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'media/stories', slug, `${SHA}.png`), IMG);
  const image = `/media/stories/${slug}/${SHA}.png`;
  const id = Number(run("INSERT INTO stories (slug, title, dek, section, area, author, date, body, status, source, published_at, updated_at, draft, announcement, image, image_alt) VALUES (?, ?, 'A synthetic summary.', 'news', 'churches', 'Pat Example', ?, ?, ?, 'editor', ?, ?, ?, ?, ?, 'A made-up picture')", slug, o.title ?? `Synthetic ${slug}`, date, BODY, o.status ?? 'live', now, now, o.draft ?? 0, o.announcement ? JSON.stringify(o.announcement) : null, image).lastInsertRowid);
  if (firstLive !== null) run('UPDATE stories SET first_live_at = ?, rev = rev + 1 WHERE id = ?', firstLive, id);
  run("INSERT INTO story_photos (story_id, position, kind, path, sha256, alt, bytes) VALUES (?, 0, 'lead', ?, ?, 'A made-up picture', ?)", id, `stories/${slug}/${SHA}.png`, SHA, IMG.length);
  return id;
}
function draft(key, title, extra = {}) {
  const now = Date.now();
  DRAFTS[key] = Number(run("INSERT INTO drafts (status, source, title, dek, section, area, author, date, body, created_at, updated_at, announcement) VALUES ('new', 'editor', ?, 'A synthetic summary.', 'news', 'churches', 'Pat Example', ?, ?, ?, ?, ?)", title, day(0), BODY, now, now, extra.announcement ? JSON.stringify(extra.announcement) : null).lastInsertRowid);
  return DRAFTS[key];
}
const draftRow = (id) => one('SELECT * FROM drafts WHERE id = ?', id);
const storyRow = (slug) => one('SELECT * FROM stories WHERE slug = ?', slug);
/** What the editor's form posts for a draft, as stored. `search` adds the three fields with their marker. */
const formFor = (id, over = {}, search = null) => {
  const d = draftRow(id);
  return { version: String(d.updated_at), title: d.title, dek: d.dek, section: d.section, area: d.area, author: d.author, date: d.date, body: d.body, ...(search ? { searchPresent: '1', ...search } : {}), ...over };
};
const save = (id, over, search, who) => saveJson(`/api/admin/drafts/${id}/save`, formFor(id, over, search), who);
const publish = (id, o) => post(`/api/admin/drafts/${id}/publish`, { version: String(draftRow(id).updated_at) }, 'admin', o);
const SEARCH = { searchTitle: 'Synthetic search title', searchDescription: 'A synthetic summary written for search results, long enough to be useful to a reader.', focusWords: 'zebrafocus garden' };
const kept = (row) => row.search_title === SEARCH.searchTitle && row.search_description === SEARCH.searchDescription && row.focus_words === SEARCH.focusWords;

// ---------- unit ----------
function unit() {
  section('pure rules');
  check('xml: text is escaped and control characters dropped', xmlText('a<b>&"\'\u0001\ud800z') === 'a&lt;b&gt;&amp;&quot;&apos;z', xmlText('a<b>&"\'\u0001\ud800z'));
  const many = Array.from({ length: 120_001 }, (_, i) => ({ loc: `https://example.test/${i}` }));
  const parts = splitEntries(many.map(urlEntry));
  check('sitemap: at most 50,000 addresses a file, none lost', parts.length === 3 && parts.every((p) => p.length <= 50_000) && parts.flat().length === many.length);
  const big = splitEntries(many.slice(0, 40).map(urlEntry), { urls: 50_000, bytes: 1000 });
  check('sitemap: a byte limit splits too', big.length > 1 && big.every((p) => Buffer.byteLength(urlSet(p)) <= 1000) && big.flat().length === 40);
  check('robots: the default allows everything', robotsTxt(readRobotsChoice(null), []) === 'User-agent: *\nDisallow:\n', JSON.stringify(robotsTxt(readRobotsChoice(null), [])));
  const off = robotsTxt({ training: false, aiSearch: true }, []);
  check('robots: training off names only the training crawlers', TRAINING_CRAWLERS.every((c) => off.includes(`User-agent: ${c.name}\n`)) && AI_SEARCH_CRAWLERS.every((c) => !off.includes(c.name)) && off.includes('Disallow: /\n'));
  check('robots: Googlebot and Bingbot are never named', !/Googlebot|Bingbot/i.test(robotsTxt({ training: false, aiSearch: false }, [])));
}

// The advice reads what the editors store: a Markdown body, or modules (whose words are in 'text' modules).
async function advice() {
  section('search check');
  const { createServer } = await import('vite');
  const vite = await createServer({ root: ROOT, configFile: false, logLevel: 'silent', server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', optimizeDeps: { noDiscovery: true } });
  const { searchChecks } = await vite.ssrLoadModule('/src/lib/search-details.ts').finally(() => vite.close());
  const base = { title: 'Garden notice', dek: 'A synthetic summary', fallback: '', searchTitle: '', searchDescription: '', focusWords: 'zebra garden', photoAlt: null, body: '', blocks: null };
  const line = (key, over) => searchChecks({ ...base, ...over }).find((c) => c.key === key);
  const words = 'The zebra garden opened with a made-up picnic.';
  check('the first paragraph counts in Markdown', line('start', { body: `# Heading\n\n${words}` }).ok);
  const text = (id, t) => ({ id, type: 'text', text: t });
  check('...and in a story made of modules', line('start', { blocks: [{ id: 'h', type: 'heading', level: 2, text: 'Heading' }, text('a', `## Another\n\n${words}`)] }).ok);
  check('...inside a section too, but never the second paragraph', line('start', { blocks: [{ id: 's', type: 'section', content: [[text('a', words)], []] }] }).ok && !line('start', { blocks: [text('a', `First words.\n\n${words}`)] }).ok && !line('start', { body: `First words.\n\n${words}` }).ok);
  check('it says which title has the words', line('headline', { focusWords: 'garden' }).text.includes('in the headline') && line('headline', { focusWords: 'bean', searchTitle: 'Garden bean' }).text.includes('in the search title'));
  check('a link button on an announcement is a link', !line('links', {}).ok && line('links', { linkButton: true }).ok);
}

// ---------- sitemaps, robots, head ----------
async function listings() {
  section('sitemaps list only what readers see');
  const event = { kind: 'event', eventDate: '2099-03-09', location: 'Synthetic Hall', links: [] };
  story('garden-story', { title: HOSTILE });
  story('old-story', { date: day(30), firstLive: Date.now() - 30 * 86_400_000 });
  story('backdated-story', { date: day(30) });
  story('supper-event', { announcement: event });
  story('online-event', { announcement: { ...event, location: 'Zoom' } });
  for (const [i, place] of ['Via Zoom', 'Facebook Live', 'To be announced', 'TBA', 'Hall and online at example.org', 'Livestreamed from Synthetic Church', 'Details to come'].entries()) story(`noplace-${i}`, { announcement: { ...event, location: place } });
  story('onlineton', { announcement: { ...event, location: 'Onlineton Community Hall' } });
  story('plain-notice', { announcement: { kind: 'announcement', links: [] } });
  story('gone-story', { status: 'unpublished' });
  story('draft-flag-story', { draft: 1 });
  run("INSERT INTO churches (id, slug, name, type, visible, created_at, updated_at) VALUES (1, 'synthetic-hill', 'Synthetic Hill', 'church', 1, 1, 1), (2, 'hidden-hill', 'Hidden Hill', 'church', 0, 1, 1)");
  run("UPDATE stories SET church = 'Synthetic Hill', church_id = 1, rev = rev + 1 WHERE slug = 'garden-story'");
  run("UPDATE stories SET church = 'Hidden Hill', church_id = 2, rev = rev + 1 WHERE slug = 'old-story'");
  run("INSERT INTO authors (id, slug, name, visible, created_at, updated_at) VALUES (1, 'pat-example', 'Pat Example', 1, 1, 1)");
  run("UPDATE stories SET author_id = 1, rev = rev + 1 WHERE slug = 'garden-story'");
  run("INSERT INTO topics (id, slug, name, name_key, created_at, updated_at) VALUES (1, 'shown-topic', 'Shown', 'shown', 1, 1), (2, 'unused-topic', 'Unused', 'unused', 1, 1)");
  run("UPDATE stories SET topics = '[1]', rev = rev + 1 WHERE slug = 'garden-story'");
  run("INSERT INTO authors (id, slug, name, visible, created_at, updated_at) VALUES (2, 'hidden-writer', 'Sam Example', 0, 1, 1)");
  run("UPDATE stories SET author = 'Sam Example', author_id = 2, rev = rev + 1 WHERE slug = 'backdated-story'");
  run("INSERT INTO topics (id, slug, name, name_key, hidden, created_at, updated_at) VALUES (3, 'hidden-topic', 'Hidden', 'hidden', 1, 1, 1)");
  run("INSERT INTO series (id, slug, name, name_key, hidden, created_at, updated_at) VALUES (1, 'shown-series', 'Shown series', 'shown series', 0, 1, 1), (2, 'hidden-series', 'Hidden series', 'hidden series', 1, 1, 1)");
  run("UPDATE stories SET series_id = 1, series_part = 1, topics = '[1,3]', rev = rev + 1 WHERE slug = 'garden-story'");
  run("UPDATE stories SET series_id = 2, series_part = 1, rev = rev + 1 WHERE slug = 'backdated-story'");
  run("INSERT INTO pages (slug, content, live, live_slug, live_content, published_at, first_published_at, created_at, updated_at) VALUES ('live-page', '{}', 1, 'live-page', '{}', 1000000000000, 1, 1, 1), ('off-page', '{}', 0, 'off-page', '{}', 1000000000000, 1, 1, 1)");
  let r = await get('/sitemap.xml');
  check('sitemap: a live simple page and a shown series, never an unpublished page or anything hidden', locs(r.text).includes('/pages/live-page/') && locs(r.text).includes('/series/shown-series/') && !locs(r.text).some((u) => /off-page|hidden-/.test(u)), locs(r.text).join(' '));
  run("DELETE FROM pages");
  run("UPDATE stories SET series_id = NULL, series_part = NULL, topics = '[1]', rev = rev + 1 WHERE slug IN ('garden-story')");
  r = await get('/sitemap.xml');
  // (The synthetic simple page has no content to show; its row is gone again and only the cached list still names it.)
  const list = locs(r.text).filter((u) => u !== '/pages/live-page/');
  check('sitemap: 200, XML, well formed', r.status === 200 && /xml/.test(r.headers.get('content-type')) && wellFormed(r.text), `${r.status} ${r.text.slice(0, 200)}`);
  for (const u of ['/', '/news/', '/stories/garden-story/', '/stories/supper-event/', '/authors/pat-example/', '/churches/', '/churches/synthetic-hill/', '/topics/shown-topic/', '/announcements/', '/submit/']) check(`sitemap lists ${u}`, list.includes(u), list.join(' '));
  for (const u of ['/stories/gone-story/', '/stories/draft-flag-story/', '/churches/hidden-hill/', '/topics/unused-topic/']) check(`sitemap never lists ${u}`, !list.includes(u));
  for (const u of list) if (u !== '/sitemap.xml') { const page = await get(u); check(`every listed address answers 200: ${u}`, page.status === 200, String(page.status)); }
  check('sitemap: addresses once each, with lastmod', new Set(list).size === list.length && r.text.includes('<lastmod>'));

  r = await get('/news-sitemap.xml');
  const news = locs(r.text);
  check('news sitemap: well formed, hostile title escaped', r.status === 200 && wellFormed(r.text) && r.text.includes('&lt;/script&gt;') && !r.text.includes('<script'), r.text.slice(0, 600));
  check('news sitemap: stories first published in the last two days, no notices or back-dated ones', news.includes('/stories/garden-story/') && !news.some((u) => /old-story|backdated|supper|notice|gone|draft-flag/.test(u)), news.join(' '));
  check('news sitemap: names the publication and date', /<news:name>[^<]+<\/news:name>/.test(r.text) && /<news:publication_date>\d{4}-\d\d-\d\dT/.test(r.text));

  r = await get('/robots.txt');
  check('robots.txt: allows everything and names both sitemaps', r.status === 200 && r.text === `User-agent: *\nDisallow:\n\nSitemap: ${SITE}/sitemap.xml\nSitemap: ${SITE}/news-sitemap.xml\n`, JSON.stringify(r.text));
  r = await get('/sitemaps/1.xml');
  check('a part address is 404 while one file is enough', r.status === 404);

  section('structured data and link previews');
  r = await get('/stories/garden-story/');
  const ld = ldOf(r.text);
  const article = ld.find((d) => d['@type'] === 'NewsArticle');
  check('NewsArticle: the stored headline, nothing broke out', r.status === 200 && article?.headline === HOSTILE && !r.text.replace(/="[^"]*"/g, '=""').includes('<script>alert(1)'));
  check('BreadcrumbList: Home then the section', ld.find((d) => d['@type'] === 'BreadcrumbList')?.itemListElement.map((i) => i.item.replace(SITE, '')).join() === '/,/news/');
  check('link preview: og and twitter title, description, image with alt', meta(r.text, 'og:title') && meta(r.text, 'twitter:title') === meta(r.text, 'og:title') && meta(r.text, 'twitter:image') === meta(r.text, 'og:image') && meta(r.text, 'og:image:alt') === 'A made-up picture' && meta(r.text, 'og:image:width') === '1' && meta(r.text, 'og:image:height') === '1');
  check('no keywords meta', !/name="keywords"/.test(r.text));
  r = await get('/stories/supper-event/');
  const ev = ldOf(r.text);
  const e = ev.find((d) => d['@type'] === 'Event');
  check('Event: stored date and place, and no NewsArticle too', e?.startDate === '2099-03-09' && e.location.name === 'Synthetic Hall' && !ev.some((d) => d['@type'] === 'NewsArticle'), JSON.stringify(ev));
  r = await get('/stories/online-event/');
  check('an online-only event is not called an Event', !ldOf(r.text).some((d) => d['@type'] === 'Event') && ldOf(r.text).some((d) => d['@type'] === 'NewsArticle'));
  for (let i = 0; i < 7; i++) check(`no place is made up from words that are not one (${i})`, !ldOf((await get(`/stories/noplace-${i}/`)).text).some((d) => d['@type'] === 'Event'));
  check('a hall is a place whatever its name', ldOf((await get('/stories/onlineton/')).text).some((d) => d['@type'] === 'Event' && d.location.name === 'Onlineton Community Hall'));
  // An uploaded video at the top of a story, as the editor stores it.
  const clip = `${'b'.repeat(64)}.mp4`;
  story('clip-story', { title: 'Made-up clip' });
  run("UPDATE stories SET story_blocks = ?, rev = rev + 1 WHERE slug = 'clip-story'", JSON.stringify([{ id: 'c', type: 'clip', file: clip, top: true, seconds: 75, label: 'A made-up </script> clip' }, { id: 't', type: 'text', text: 'Words.' }]));
  const holder = draft('clip', 'Synthetic clip holder');
  run('INSERT INTO draft_video (draft_id, file, bytes, created_at) VALUES (?, ?, 10, ?)', holder, clip, Date.UTC(2026, 0, 2));
  const video = ldOf((await get('/stories/clip-story/')).text).find((d) => d['@type'] === 'VideoObject');
  check('VideoObject: the stored picture, file, length and upload day', video?.name === 'A made-up </script> clip' && video.contentUrl === `${SITE}/media/stories/clip-story/${clip}` && video.duration === 'PT75S' && video.uploadDate.startsWith('2026-01-02') && video.thumbnailUrl.includes('/clip-story/'), JSON.stringify(video));
  r = await get('/');
  check('Organization on the home page', ldOf(r.text).some((d) => d['@type'] === 'Organization' && d.name && /^https?:/.test(d.url)));

  section('switched-off types and unpublishing');
  const off = await post('/admin/features', [['version', '0'], ['page_user', String(P.admin.id)], ...(await import('../src/lib/features-rules.ts')).FEATURE_KEYS.filter((k) => k !== 'events' && k !== 'churches' && k !== 'topics').map((k) => ['on', k])]);
  check('events, churches and topics switched off', off.status === 303, `${off.status} ${off.loc}`);
  r = await get('/sitemap.xml');
  check('turned-off things are not listed', !locs(r.text).some((u) => /supper|online-event|^\/churches\/|^\/topics\//.test(u)) && locs(r.text).includes('/stories/garden-story/'), locs(r.text).join(' '));
  await post('/admin/features', [['version', '1'], ['page_user', String(P.admin.id)], ...(await import('../src/lib/features-rules.ts')).FEATURE_KEYS.map((k) => ['on', k])]);
  check('the listing is cached and cleared by a change', locs((await get('/sitemap.xml')).text).includes('/stories/supper-event/'));
  await post('/api/admin/stories/unpublish', { slug: 'old-story' });
  check('unpublishing takes the story out at once', !locs((await get('/sitemap.xml')).text).includes('/stories/old-story/'));
}

// ---------- the three fields through every writer ----------
async function fields() {
  section('editor save, publish and what readers see');
  const id = draft('a', 'Synthetic writer story');
  let r = await save(id, {}, SEARCH);
  check('save stores the three fields', r.data?.ok && kept(draftRow(id)), `${r.status} ${r.text.slice(0, 200)}`);
  r = await save(id, {}, null);
  check('a form without the marker keeps them', r.data?.ok && kept(draftRow(id)));
  r = await save(id, {}, { ...SEARCH, searchTitle: 'x'.repeat(121) });
  check('too long is refused, never cut', !r.data?.ok && /search title is too long/i.test(r.data?.error ?? '') && kept(draftRow(id)), `${r.status} ${r.text.slice(0, 200)}`);
  r = await publish(id);
  const slug = draftRow(id).slug;
  check('publish writes them to the story and the draft follows it', r.status === 303 && kept(storyRow(slug)) && draftRow(id).search_title === null, `${r.status} ${r.loc}`);
  let page = (await get(`/stories/${slug}/`)).text;
  check('the page uses the search title and summary; the headline stays', page.includes(`<title>${SEARCH.searchTitle} | `) && meta(page, 'description') === SEARCH.searchDescription && meta(page, 'og:title')?.startsWith(SEARCH.searchTitle) && /<h1[^>]*>\s*Synthetic writer story/.test(page), `${meta(page, 'description')} ${meta(page, 'og:title')}`);
  for (const url of [`/stories/${slug}/`, '/stories.json', '/rss.xml', '/sitemap.xml', '/news-sitemap.xml', '/api/search?q=zebrafocus', '/', '/news/']) check(`focus words are not in ${url}`, !(await get(url)).text.includes('zebrafocus garden'));
  check('focus words are not in the Studio list', !(await get('/api/stories', null, { headers: { Authorization: `Bearer ${PUBLISH}` } })).text.includes('zebrafocus'));
  check('focus words are not searchable', !((await get('/api/search?q=zebrafocus')).text.includes(slug)));

  const seen = draft('seen', 'Synthetic reviewed story');
  await save(seen, {}, { searchTitle: 'Sneaky <b> search title', searchDescription: 'Sneaky search summary', focusWords: '' });
  const review = (await get(`/admin/review?draft=${seen}`, 'admin')).text;
  check('Review shows what search results and shared links will say', review.includes('Title: Sneaky &#60;b&#62; search title') || review.includes('Title: Sneaky &lt;b&gt; search title'), review.match(/Sneaky[^\n]*/)?.[0]);
  check('...and nothing about it when both are empty', !(await get(`/admin/review?draft=${draft('plain', 'Synthetic plain story')}`, 'admin')).text.includes('In search results and shared links'));

  const lost = draft('lost', 'Synthetic story losing its search title');
  await save(lost, {}, SEARCH);
  await publish(lost);
  await post('/api/admin/stories/edit', { slug: draftRow(lost).slug });
  await save(lost, {}, { ...SEARCH, searchTitle: '' });
  run("UPDATE drafts SET review_state = 'submitted' WHERE id = ?", lost); // sent for review
  check('Review says when a live story’s search title would go', (await get(`/admin/review?draft=${lost}`, 'admin')).text.includes('Publishing removes the separate title this story has there now.'), draftRow(lost).status);

  section('other writers keep them');
  r = await req(null, 'POST', '/api/publish', undefined, { headers: { Authorization: `Bearer ${PUBLISH}` }, json: { newsletter: { name: 'Synthetic', issueDate: storyRow(slug).date }, stories: [{ ref: 'a', title: 'Synthetic writer story', section: 'news', area: 'churches', author: 'Pat Example', body: 'Studio rewrote the body with synthetic words.', photos: [] }] } });
  check('Studio publish over the story keeps them', r.status === 200 && kept(storyRow(slug)) && storyRow(slug).body.includes('Studio rewrote'), `${r.status} ${r.text.slice(0, 200)}`);

  r = await agent('POST', '/api/agent/stories/reopen', { slug, requestId: randomBytes(16).toString('hex'), changes: { dek: 'An agent’s synthetic summary.' } });
  const reopened = r.data?.id;
  check('agent reopen: the draft follows the story', r.status === 201 && reopened && draftRow(reopened).search_title === null, `${r.status} ${r.text.slice(0, 200)}`);
  r = await publish(reopened);
  check('...and publishing it keeps them', r.status === 303 && kept(storyRow(slug)) && storyRow(slug).dek.startsWith('An agent'), `${r.status} ${r.loc}`);
  r = await agent('POST', '/api/agent/stories/reopen', { slug, requestId: randomBytes(16).toString('hex'), changes: { searchTitle: 'Agent title' } });
  check('the agent cannot set them', r.status === 400 && kept(storyRow(slug)), `${r.status} ${r.text.slice(0, 200)}`);

  r = await post('/admin/bulk', [['action', 'editstory'], ['step', 'run'], ['slug', slug], ['tick_date', '1'], ['e_date', day(1)]]);
  check('bulk edit of the live story keeps them', storyRow(slug).date === day(1) && kept(storyRow(slug)), `${r.status} ${storyRow(slug).date}`);

  const dir = path.join(scratch, 'git-stories'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${slug}.md`), `---\ntitle: "Imported synthetic title"\ndek: "A synthetic imported summary."\nsection: news\narea: churches\nauthor: "Pat Example"\ndate: ${day(1)}\n---\nImported synthetic body text.\n`);
  const imp = spawnSync(process.execPath, ['scripts/import-git-stories.mjs', '--dir', dir, '--public', dir, '--apply', '--force'], { cwd: ROOT, env: { ...process.env, DATA_DIR: dataDir }, encoding: 'utf8' });
  check('the import script (forced) keeps them', imp.status === 0 && storyRow(slug).title === 'Imported synthetic title' && kept(storyRow(slug)), `${imp.status} ${imp.stdout} ${imp.stderr}`);

  section('edit a live story, and revisions');
  r = await post('/api/admin/stories/edit', { slug });
  const live = Number(r.loc.match(/drafts\/(\d+)/)?.[1] ?? one('SELECT id FROM drafts WHERE slug = ?', slug).id);
  page = (await get(`/admin/drafts/${live}`, 'admin')).text;
  check('the editor shows the live story’s values', page.includes(`value="${SEARCH.searchTitle}"`) && page.includes('value="zebrafocus garden"'), `${r.status} ${r.loc}`);
  r = await save(live, {}, { searchTitle: '', searchDescription: '', focusWords: '' });
  check('emptying them is stored as empty, not “as the story”', r.data?.ok && draftRow(live).search_title === '' && draftRow(live).focus_words === '', JSON.stringify(r.data));
  const rev = one('SELECT id FROM draft_revisions WHERE draft_id = ? ORDER BY id DESC LIMIT 1', live);
  r = await post(`/api/admin/drafts/${live}/revisions`, { version: String(draftRow(live).updated_at), revisionId: String(rev.id) });
  check('restoring a version brings them back', kept(draftRow(live)), `${r.status} ${r.loc} ${JSON.stringify(draftRow(live).search_title)}`);
  const last = one('SELECT id, payload FROM draft_revisions WHERE draft_id = ? ORDER BY id DESC LIMIT 1', live);
  const old = JSON.parse(last.payload); delete old.searchTitle; delete old.searchDescription; delete old.focusWords;
  run('UPDATE draft_revisions SET payload = ? WHERE id = ?', JSON.stringify(old), last.id);
  r = await post(`/api/admin/drafts/${live}/revisions`, { version: String(draftRow(live).updated_at), revisionId: String(last.id) });
  check('a version from before restores to empty', draftRow(live).search_title === '' && draftRow(live).search_description === '' && draftRow(live).focus_words === '', `${r.status} ${r.loc} ${JSON.stringify(draftRow(live))}`);
  r = await publish(live);
  check('publishing the emptied fields clears them on the story', r.status === 303 && storyRow(slug).search_title === '' && storyRow(slug).focus_words === '', `${r.status} ${r.loc}`);
  check('...and the page is back to the headline', (await get(`/stories/${slug}/`)).text.includes('<title>Imported synthetic title | '));
}

// ---------- the settings screen ----------
// A large site: one build of the list serves the index, the parts and unknown parts, and nothing waits long.
async function large() {
  section('a large site');
  const save = async (skip) => { const v = one('SELECT version FROM feature_settings').version; await post('/admin/features', [['version', String(v)], ['page_user', String(P.admin.id)], ...(await import('../src/lib/features-rules.ts')).FEATURE_KEYS.filter((k) => k !== skip).map((k) => ['on', k])]); };
  const touch = async () => { await save('events'); await save(''); }; // a real change, so everything kept is dropped
  const add = db.prepare("INSERT INTO stories (slug, title, section, area, author, date, body, status, source, published_at, updated_at, draft, author_id, topics) VALUES (?, 'Synthetic bulk story', 'news', 'churches', 'Pat Example', '2020-01-01', 'Words.', 'live', 'editor', 1000, 1000, 0, 1, '[1]')");
  db.exec('BEGIN');
  for (let i = 0; i < 20_000; i++) add.run(`bulk-${i}`);
  db.exec('COMMIT');
  await touch();
  const timed = async (url) => { const t = performance.now(); const r = await get(url); return { ...r, ms: performance.now() - t }; };
  await timed('/news/'); // the list of stories itself is read once for every page
  const first = await timed('/sitemap.xml');
  check(`20,000 stories by one author and topic: listed once each (${first.ms.toFixed(0)} ms)`, first.status === 200 && first.text.split('/stories/bulk-').length === 20_001 && first.ms < 2000, String(first.ms));
  const again = [await timed('/sitemap.xml'), await timed('/sitemaps/9999.xml'), await timed('/sitemaps/1.xml')];
  check(`asked again, nothing is built again (${again.map((r) => r.ms.toFixed(0)).join(', ')} ms)`, again.every((r) => r.ms < 250) && again[0].text === first.text && again[1].status === 404 && again[2].status === 404);
  run("DELETE FROM stories WHERE slug LIKE 'bulk-%'");
  await touch();
  check('a change on the site makes a new list at once', !(await get('/sitemap.xml')).text.includes('/stories/bulk-'));
}

async function settings() {
  section('Google and sharing');
  const version = () => one('SELECT version FROM google_settings WHERE id = 1')?.version ?? 0;
  check('migration 075: no row, only administrators hold the permission', version() === 0 && q("SELECT role_id FROM role_permissions WHERE permission = 'google.manage'").map((r) => r.role_id).join() === 'admin');
  let r = await get('/admin/google', 'admin');
  check('the screen opens, both allowed, says it is a request', r.status === 200 && /name="training"[^>]*checked/.test(r.text) && /name="aiSearch"[^>]*checked/.test(r.text) && r.text.includes('request, not a lock'), `${r.status}`);
  check('an editor is refused', (await get('/admin/google', 'editor')).status === 403 && (await post('/admin/google', { version: '0', page_user: String(P.editor.id) }, 'editor')).status === 403);
  check('another person’s page is refused', (await post('/admin/google', { version: '0', page_user: String(P.editor.id) })).status === 409 && version() === 0);
  r = await post('/admin/google', { version: '0', page_user: String(P.admin.id), aiSearch: 'on' });
  check('saved', r.status === 303 && version() === 1, `${r.status} ${r.loc}`);
  let robots = (await get('/robots.txt')).text;
  check('robots.txt follows at once', TRAINING_CRAWLERS.every((c) => robots.includes(`User-agent: ${c.name}\n`)) && !robots.includes('OAI-SearchBot') && robots.startsWith('User-agent: *\nDisallow:\n'), robots);
  r = await post('/admin/google', { version: '0', page_user: String(P.admin.id), training: 'on' });
  check('an older tab is told and nothing changes', r.status === 409 && version() === 1);
  const audit = one("SELECT detail FROM audit_log WHERE action = 'google.update'").detail;
  check('audited with field names only', JSON.parse(audit).fields?.length === 1, audit);
  await post('/admin/google', { version: '1', page_user: String(P.admin.id), training: 'on', aiSearch: 'on' });
  robots = (await get('/robots.txt')).text;
  check('turning it back on restores the default', !robots.includes('GPTBot'));
  r = await get('/admin/settings', 'admin');
  check('the dashboard menu links to the screen', (await get('/admin', 'admin')).text.includes('href="/admin/google"'));
}

// ---------- browser ----------
async function browserPart() {
  const root = process.env.PLAYWRIGHT_ROOT;
  if (!root) return console.log('SKIPPED: browser checks (set PLAYWRIGHT_ROOT)');
  if (!findPlaywright()) return;
  section('in a browser');
  const { chromium } = createRequire(path.join(root, 'x.js'))('playwright');
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  const id = draft('b', 'Synthetic garden day');
  const slug = 'garden-story';
  const context = async (width, o = {}) => {
    const c = await browser.newContext({ viewport: { width, height: 900 }, ...o });
    await c.addCookies([{ name: '__Host-imc_session', value: P.admin.token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
    return c;
  };
  const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: false }); } };
  const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const errors = [];
  for (const width of [360, 390, 1280]) {
    const c = await context(width);
    const page = await c.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${BASE}/admin/google`);
    check(`${width}: settings screen has no sideways scroll`, (await overflow(page)) <= 0);
    const short = await page.$$eval('.gs-check, .gs-card button, .gs-card summary', (els) => els.filter((e) => e.getBoundingClientRect().height < 43.5).length);
    check(`${width}: its targets are 44px`, short === 0, String(short));
    await shot(page, `settings-${width}`);
    await page.goto(`${BASE}/admin/drafts/${id}`);
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => { const tab = document.querySelector('[data-studio-tab="settings"]'); tab?.click(); });
    const group = page.locator('details[data-group="search"]');
    if (!(await group.evaluate((e) => e.open))) await group.locator('summary').click();
    await group.locator('[name="searchTitle"]').scrollIntoViewIfNeeded();
    await group.locator('[name="focusWords"]').fill('garden');
    await group.locator('[name="searchTitle"]').fill('A synthetic title for the garden day');
    await page.waitForTimeout(600);
    check(`${width}: the preview and checks follow typing`, (await group.locator('[data-search-title]').textContent()).startsWith('A synthetic title') && !(await group.locator('[data-check="focus"]').getAttribute('class')).includes('is-todo') && !(await group.locator('[data-check="headline"]').getAttribute('class')).includes('is-todo'));
    check(`${width}: editor has no sideways scroll`, (await overflow(page)) <= 0);
    await shot(page, `editor-${width}`);
    await group.locator('.adm-search-checks').scrollIntoViewIfNeeded();
    await shot(page, `editor-checks-${width}`);
    // the new editor's panel
    const toggle = page.getByRole('button', { name: 'Try the new editor' });
    if (await toggle.count()) {
      await toggle.first().click();
      await page.waitForTimeout(1200);
      if (width < 1024) await page.getByRole('button', { name: 'Details', exact: true }).first().click();
      else await page.getByRole('tab', { name: 'Details' }).first().click().catch(() => {});
      await page.waitForTimeout(500);
      const moved = page.locator('details[data-group="search"]');
      check(`${width}: the group is in the new editor’s panel`, await moved.isVisible(), 'not visible');
      if (await moved.isVisible()) {
        if (!(await moved.evaluate((e) => e.open))) await moved.locator('summary').click();
        await moved.locator('[name="searchTitle"]').fill('Typed in the new editor');
        await page.waitForTimeout(600);
        check(`${width}: it updates there too`, (await moved.locator('[data-search-title]').textContent()).startsWith('Typed in the new editor'));
        await moved.scrollIntoViewIfNeeded();
        await shot(page, `new-editor-${width}`);
      }
      await page.evaluate(() => localStorage.removeItem('imc.storyEditor.view.v1'));
    } else check(`${width}: the new editor can be opened`, false);
    await page.goto(`${BASE}/stories/${slug}/`);
    check(`${width}: the story page opens`, (await overflow(page)) <= 0);
    await c.close();
  }
  check('no script errors', errors.length === 0, errors.join('; '));
  // Without JavaScript: rendered from the saved draft and saved by the ordinary form.
  await save(id, {}, { searchTitle: 'Saved title', searchDescription: '', focusWords: 'beans' });
  const c = await context(1280, { javaScriptEnabled: false });
  const page = await c.newPage();
  await page.goto(`${BASE}/admin/drafts/${id}`);
  check('without JavaScript the preview and checks show the saved draft', (await page.locator('[data-search-title]').textContent()).startsWith('Saved title'));
  await page.locator('[name="searchTitle"]').fill('Saved without JavaScript');
  await page.locator('#save-btn').click();
  await page.waitForLoadState('load');
  check('...and the ordinary save stores it', draftRow(id).search_title === 'Saved without JavaScript', `${page.url()} ${draftRow(id).search_title}`);
  await c.close();
}

// ---------- the release before ----------
async function upgrade() {
  section('upgrade from and roll back to the release before');
  const old = release(process.env.BASE_REF || '9194404');
  if (!old) { console.log('SKIPPED: the release before could not be exported'); return; }
  const dir = path.join(scratch, 'data-old');
  if (!(await start(old, OLD_PORT, dir))) throw new Error('the older server did not start: ' + logs.join('').slice(-800));
  const d = openDatabase(dir);
  const keep = db; db = d;
  try {
    for (let i = 0; i < 50 && !one("SELECT 1 FROM schema_migrations WHERE name LIKE '0%'"); i++) await sleep(200);
    person('oldadmin', 'admin');
    const id = draft('old', 'Synthetic before the upgrade');
    let r = await publish(id, { base: OLD });
    r = await post(`/api/admin/drafts/${id}/publish`, { version: String(draftRow(id).updated_at) }, 'oldadmin', { base: OLD });
    const slug = draftRow(id).slug;
    check('the older release published a story', !!storyRow(slug), `${r.status} ${r.loc}`);
    check('...and had no sitemap', (await get('/sitemap.xml', null, { base: OLD })).status === 404);
    await stop(OLD_PORT);
    if (!(await start(ROOT, PORT, dir))) throw new Error('did not start on the older database');
    check('upgrade: the story renders, is listed, and has empty fields', (await get(`/stories/${slug}/`)).status === 200 && locs((await get('/sitemap.xml')).text).includes(`/stories/${slug}/`) && storyRow(slug).search_title === '');
    run("UPDATE stories SET search_title = 'Kept title', focus_words = 'kept', rev = rev + 1 WHERE slug = ?", slug);
    await stop(PORT);
    if (!(await start(old, OLD_PORT, dir))) throw new Error('the older server did not start on the newer database');
    check('rollback: the older release shows the story', (await get(`/stories/${slug}/`, null, { base: OLD })).status === 200);
    r = await post('/api/admin/stories/edit', { slug }, 'oldadmin', { base: OLD });
    const live = one('SELECT id FROM drafts WHERE slug = ?', slug).id;
    r = await post(`/api/admin/drafts/${live}/publish`, { version: String(draftRow(live).updated_at) }, 'oldadmin', { base: OLD });
    check('...and its own publishing leaves the stored values alone', storyRow(slug).search_title === 'Kept title' && storyRow(slug).focus_words === 'kept', `${r.status} ${r.loc} ${JSON.stringify(storyRow(slug).search_title)}`);
  } finally {
    await stop(OLD_PORT); await stop(PORT);
    d.close(); db = keep;
  }
}

try {
  unit();
  db = openDatabase(dataDir);
  runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  run('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, 1)', 'git_adopted_at', '1');
  person('admin', 'admin'); person('editor');
  if (!(await start(ROOT, PORT, dataDir))) throw new Error('the server did not start: ' + logs.join(''));
  await advice();
  await listings();
  await fields();
  await settings();
  await large();
  await browserPart();
  await stop(PORT);
  await upgrade();
} catch (err) {
  fails++;
  console.log('FAIL  the run stopped:', err.stack ?? err);
  console.log(logs.join('').slice(-1500));
} finally {
  await browser?.close().catch(() => {});
  for (const port of [...servers.keys()]) await stop(port);
  db?.close();
  if (process.env.LOGS) console.log(logs.join(""));
  if (!process.env.KEEP) fs.rmSync(scratch, { recursive: true, force: true });
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
}
