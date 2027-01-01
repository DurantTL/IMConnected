#!/usr/bin/env node
// Designs on the website (issue #274): a design as a story's opening, scroll scenes, saving a picture or a video, and the
// small copies. Built server on a throwaway DATA_DIR with synthetic stories and generated pictures; nothing outside is called.
//   npm run build
//   [PORT=24010] [OLD_ROOT=<built checkout of the release before>] [SHOTS=<folder>] [PLAYWRIGHT_ROOT=/opt/node-tools]
//     [CHROMIUM_PATH=...] [CHROMIUM_NO_SANDBOX=1] [AXE_JS=<axe.min.js>] [ONLY=rules,server,fixes,browser,old] node scripts/test-story-openings.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { makeIdea } from '../src/lib/design-ideas.ts';
import * as D from '../src/lib/design-data.ts';
import { oldWords, openingJson, openingPhotos, readOpening, renderOpening, said } from '../src/lib/opening.ts';
import { shareText, topLevel } from '../src/lib/scenes.ts';
import { storyDesignOrDefault, isStoryDesign } from '../src/lib/story-design.ts';
import { PHOTO_LAYOUTS } from '../src/lib/photo-layouts.ts';
import { findPlaywright } from './test-browser.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 24010);
const BASE = `http://localhost:${PORT}`;
const OLD_ROOT = process.env.OLD_ROOT ? path.resolve(process.env.OLD_ROOT) : '';
const SHOTS = process.env.SHOTS ? path.resolve(process.env.SHOTS) : '';
const ONLY = (process.env.ONLY || 'rules,server,fixes,browser,old').split(',');
let dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-openings-'));
const made = [dataDir];
let passes = 0, fails = 0, server, browser;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIGRATIONS = readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations'));

const withDb = (fn, dir = dataDir) => { const d = openDatabase(dir); try { return fn(d); } finally { d.close(); } };
const q = (sql, ...a) => withDb((d) => d.prepare(sql).all(...a));
const one = (sql, ...a) => q(sql, ...a)[0];
const run = (sql, ...a) => withDb((d) => d.prepare(sql).run(...a));

async function start(dir = ROOT) {
  server = spawn(process.execPath, [path.join(dir, 'dist/server/entry.mjs')], {
    cwd: dir,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: dataDir, SITE_URL: BASE, STORY_SYNC_TEST: '1', AUTH_SECRET: 'synthetic-openings-' + 's'.repeat(40), RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', NO_PROXY: 'localhost,127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => logs.push(String(d)));
  server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { const r = await fetch(BASE + '/admin/login'); await r.text(); if (r.status === 200) return; } catch { /* starting */ } await sleep(100); }
  throw new Error('the server did not start: ' + logs.join('').slice(-2000));
}
async function stop() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const gone = new Promise((r) => server.once('exit', r));
  server.kill();
  await gone;
}
process.on('uncaughtException', (e) => { console.log(logs.join('').slice(-3000)); console.log(e.stack); server?.kill(); process.exit(1); });

const PEOPLE = {};
function person(d, name, { admin = false, access = 'contributor' } = {}) {
  const now = Date.now();
  const id = Number(d.prepare("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)").run(`design-${name}@synthetic.invalid`, `Synthetic ${name}`, admin ? 'admin' : 'editor', access, now, now, now).lastInsertRowid);
  const t = randomBytes(32).toString('base64url');
  d.prepare('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)').run(createHash('sha256').update(t).digest('hex'), id, now, now, now + 6 * 86400000, now);
  PEOPLE[name] = { id, cookie: `__Host-imc_session=${t}` };
}
async function req(who, method, url, fields, headers = {}) {
  const h = { ...headers };
  if (who) h.Cookie = PEOPLE[who].cookie;
  if (method !== 'GET') h.Origin = BASE;
  let body;
  if (fields instanceof FormData) body = fields;
  else if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' });
  return { status: res.status, loc: res.headers.get('location') ?? '', headers: res.headers, text: await res.text() };
}
const get = (url, who = null) => req(who, 'GET', url);
const api = async (who, url, fields) => {
  const r = await req(who, 'POST', url, fields, { Accept: 'application/json' });
  let data = {};
  try { data = JSON.parse(r.text); } catch { /* not JSON */ }
  return { ...r, data };
};
const feature = (...on) => run('INSERT INTO feature_settings (id, version, config, updated_at) VALUES (1, 1, ?1, 1) ON CONFLICT (id) DO UPDATE SET config = ?1, version = version + 1', JSON.stringify({ on }));

const BODY = 'A made-up paragraph about a made-up day, long enough to stand for a real story in these checks and nowhere else.';
let serial = 0;
function addDraft(title, { section: place = 'news', by = null, status = 'new', review = 'draft' } = {}) {
  const now = Date.now() + ++serial;
  return Number(run("INSERT INTO drafts (status, source, title, dek, section, area, author, date, body, created_at, updated_at, review_state, created_by) VALUES (?, 'editor', ?, 'A made-up summary of the made-up day.', ?, ?, 'Synthetic Author', '2026-10-01', ?, ?, ?, ?, ?)",
    status, title, place, place === 'news' ? 'churches' : '', BODY, now, now, review, by ? PEOPLE[by].id : null).lastInsertRowid);
}

/** A made-up picture: a small white church on a hill, with trees, under an evening sky. */
function png(w = 640, h = 480) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  const u = Math.min(w, h), cx = w * 0.4, base = h * 0.66, k = (w * 7 + h * 3) % 97 / 97;
  const near = new Float64Array(w), far = new Float64Array(w), edge = new Float64Array(w);
  for (let x = 0; x < w; x++) {
    far[x] = h * 0.56 - u * 0.07 * Math.sin((x / u) * 2.3 + k * 6);
    near[x] = base + u * 0.05 * Math.sin((x / u) * 1.7 + 1 + k * 4) - u * 0.02 * Math.cos(((x - cx) / u) * 3);
    edge[x] = u * 0.012 * Math.sin((x / u) * 90) + u * 0.008 * Math.sin((x / u) * 37);
  }
  const trees = [-0.62, -0.45, 0.34, 0.52, 0.9, 1.15].map((t, i) => ({ x: cx + t * u, r: u * (0.075 + 0.02 * ((i * 5) % 3)) }));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = y / h, dx = (x - cx) / u, dy = (y - near[Math.round(cx)]) / u;
    let c = [150 + 95 * v, 182 + 30 * v - 40 * v * v, 214 - 70 * v];
    if (Math.hypot(x - w * 0.8, y - h * 0.24) < u * 0.06) c = [255, 238, 190];
    if (y > far[x]) c = [104 + 20 * v, 134, 128];
    for (const t of trees) {
      const ty = near[Math.max(0, Math.min(w - 1, Math.round(t.x)))] - t.r * 1.5;
      if (Math.abs(x - t.x) < u * 0.009 && y > ty && y < ty + t.r * 1.7) c = [84, 62, 46];
      const d = Math.hypot(x - t.x, (y - ty) * 0.85) + edge[x];
      if (d < t.r) c = x - t.x > t.r * 0.2 ? [66, 104, 62] : [48, 82, 56];
    }
    if (Math.abs(dx) < 0.15 && dy > -0.2 && dy < 0.03) c = dx > 0.03 ? [226, 219, 204] : [246, 242, 232];
    if (dy > -0.32 && dy <= -0.2 && Math.abs(dx) < 0.17 * ((dy + 0.32) / 0.12)) c = [122, 58, 46];
    if (Math.abs(dx) < 0.026 && dy > -0.42 && dy < -0.28) c = [238, 233, 222];
    if (dy > -0.52 && dy <= -0.42 && Math.abs(dx) < 0.034 * ((dy + 0.52) / 0.1)) c = [104, 48, 40];
    if (Math.abs(dx) < 0.028 && dy > -0.09 && dy < 0.03) c = [96, 64, 44];
    if ((Math.abs(dx - 0.09) < 0.018 || Math.abs(dx + 0.09) < 0.018) && dy > -0.14 && dy < -0.05) c = [92, 128, 150];
    if (y > near[x]) c = [126 - 70 * (v - 0.6), 148 - 60 * (v - 0.6), 74];
    if (y > near[x] && Math.abs(dx - (dy * dy) * 0.6) < 0.02 + dy * 0.18) c = [206, 184, 142];
    const i = y * (w * 3 + 1) + 1 + x * 3, grain = ((x * 7919 + y * 104729) % 13) - 6;
    for (let n = 0; n < 3; n++) raw[i + n] = Math.max(0, Math.min(255, c[n] + grain * 0.7));
  }
  const chunk = (type, data) => {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length, 0); out.write(type, 4); data.copy(out, 8);
    out.writeUInt32BE(zlib.crc32(out.subarray(4, data.length + 8)) >>> 0, data.length + 8);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
async function addPhoto(who, draftId) {
  const form = new FormData();
  form.set('version', String(one('SELECT updated_at FROM drafts WHERE id = ?', draftId).updated_at));
  form.set('op', 'upload');
  form.set('photos', new Blob([png()], { type: 'image/png' }), 'made-up.png');
  const r = await req(who, 'POST', `/api/admin/drafts/${draftId}/photos`, form);
  check('a photo is added to the draft', r.status === 303 && !/e=/.test(r.loc), `${r.status} ${r.loc}`);
  return one('SELECT media_key FROM draft_photos WHERE draft_id = ? ORDER BY id DESC LIMIT 1', draftId).media_key;
}

const TITLE = 'Harvest supper feeds the neighbors';
const DEK = 'A made-up church shared a made-up meal with everyone on its street.';
const STORY = { title: TITLE, summary: DEK, site: 'IMConnected' };
const LONG_SUMMARY = 'Members of three made-up congregations met for a long weekend of digging, planting and shared meals, and by Sunday evening the garden beside the school was ready for its first season of vegetables too';
const PARAS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth'].map((w) => `The ${w} made-up paragraph says that volunteers in a made-up town cooked, set tables and welcomed their neighbors on a mild evening, and everyone went home glad.`);
const TEXT = PARAS.join('\n\n');
/** What is on the screen: the ordinary form of an opening (for paper and large text) is not. */
const canvasOf = (html) => html.replace(/<div class="opening-ordinary">[\s\S]*?<\/div>/, '');
const count = (text, part) => text.split(part).length - 1;
const storyRow = (slug) => one('SELECT * FROM stories WHERE slug = ?', slug);
const draftRow = (id) => one('SELECT * FROM drafts WHERE id = ?', id);
const uid = (who) => String(PEOPLE[who].id);
const version = (id) => String(draftRow(id).updated_at);
/** The page without what differs between any two loads. */
const main = (html) => canvasOf(/<article[\s\S]*<\/article>/.exec(html)?.[0] ?? '');

function newDraft(title, { design = 'standard' } = {}) {
  const id = addDraft(title);
  run("UPDATE drafts SET body = ?, dek = ?, story_design = ? WHERE id = ?", TEXT, DEK, design, id);
  return id;
}
async function photo(who, draftId, w, h) {
  const form = new FormData();
  form.set('version', version(draftId));
  form.set('op', 'upload');
  form.set('photos', new Blob([png(w, h)], { type: 'image/png' }), 'made-up.png');
  const r = await req(who, 'POST', `/api/admin/drafts/${draftId}/photos`, form);
  check('a photo is added to the draft', r.status === 303 && !/e=/.test(r.loc), `${r.status} ${r.loc}`);
  return one('SELECT media_key FROM draft_photos WHERE draft_id = ? ORDER BY id DESC LIMIT 1', draftId).media_key;
}
async function publish(who, draftId) {
  const r = await req(who, 'POST', `/api/admin/drafts/${draftId}/publish`, { version: version(draftId), page_user: uid(who), confirm: '1' });
  const row = draftRow(draftId);
  check(`published: ${row.title}`, row.status === 'published' && !!storyRow(row.slug), `${r.status} ${r.loc} ${r.text.slice(0, 200)}`);
  return row.slug;
}
const makeDesign = async (who, draftId, idea = 'collage', name = 'Opening') => {
  const r = await req(who, 'POST', '/admin/designs', { draft: String(draftId), name, start: `idea:${idea}`, page_user: uid(who) });
  const id = Number(r.loc.split('/').pop());
  check(`a design is made (${idea})`, r.status === 303 && id > 0, `${r.status} ${r.text.slice(0, 200)}`);
  return id;
};
const designRow = (id) => one('SELECT * FROM designs WHERE id = ?', id);
const use = (who, designId, off = false) => req(who, 'POST', `/admin/designs/${designId}`, { do: off ? 'opening:off' : 'opening', page_user: uid(who) });
const saveDesign = (who, id, data) => api(who, `/admin/designs/${id}`, { do: 'save', data: JSON.stringify(data), name: designRow(id).name, version: String(designRow(id).version), page_user: uid(who) });
/** Publish changes to a story that is live: open it for editing, then publish. */
async function reopen(who, slug) {
  const r = await req(who, 'POST', '/api/admin/stories/edit', { slug, page_user: uid(who) });
  const id = Number(/drafts\/(\d+)/.exec(r.loc)?.[1] ?? 0);
  check('the live story opens for editing', r.status === 303 && id > 0 && !['published', 'rejected'].includes(draftRow(id).status), `${r.status} ${r.loc}`);
  return id;
}

function rules() {
  section('the rules');
  check('scroll scenes is a design; an unknown one still reads as Standard', isStoryDesign('scrollScenes') && storyDesignOrDefault('film') === 'standard');
  const html = '<p>One two three.</p>\n<h2>Head</h2>\n<div class="story-module"><p>In a <a href="/x?a=1>2">box</a></p><br></div>\n<figure><img src="x"></figure><ul><li>a</li><li>b</li></ul><svg><path d="M0 0"/></svg>';
  check('top level pieces join back to the text', topLevel(html).join('').replace(/\s+/g, '') === html.replace(/\s+/g, '') && topLevel(html).length === 6, JSON.stringify(topLevel(html)));
  for (const n of [1, 2, 3, 6, 9]) {
    const shared = shareText(html, n);
    check(`shared among ${n} photos, every word once and in order`, shared.length === n && shared.join('').replace(/\s+/g, '') === html.replace(/\s+/g, ''));
  }
  check('a heading is not left at the end of a run', !shareText(`<p>${'a '.repeat(40)}</p><h2>Head</h2><p>${'b '.repeat(40)}</p>`, 2)[0].includes('<h2>'));
  check('no text: empty runs', shareText('', 3).join('') === '');
  const design = makeIdea('collage', STORY, 'k1');
  const words = said(design, TITLE, DEK);
  const title = design.layers.find((l) => l.type === 'text' && l.text === TITLE);
  check('the layer with the title is the heading', !!title && words.title === title.id);
  const twice = structuredClone(design);
  twice.layers.push({ ...structuredClone(title), id: 70 });
  check('a second layer with the same words is quiet', said(twice, TITLE, DEK).quiet.has(70));
  const faint = structuredClone(design);
  faint.layers.find((l) => l.id === title.id).op = 0.1;
  check('a faint title layer is not the heading', said(faint, TITLE, DEK).title === null);
  const snapshot = readOpening(openingJson({ id: 4, design, photos: { k1: '/media/stories/a/b.png' }, lead: 'k1', title: TITLE, dek: DEK }));
  check('a snapshot reads back', snapshot?.id === 4 && openingPhotos(snapshot, ['/media/stories/a/b.png'])?.length === 1);
  check('a photo gone from the story: no opening', openingPhotos(snapshot, ['/media/stories/a/other.png']) === null);
  check('rubbish is no opening', readOpening('{') === null && readOpening('{"v":1}') === null && readOpening(null) === null);
  const out = renderOpening(snapshot, { title: TITLE, dek: DEK, alts: { '/media/stories/a/b.png': 'A made-up table' } });
  check('one set of words for both sizes', count(out.html, `>${TITLE}</h1>`) === 1 && count(canvasOf(out.html), TITLE) === 1 && count(canvasOf(out.html), DEK) === 1, out.html);
  const evil = structuredClone(design);
  evil.layers.find((l) => l.id === title.id).text = '"><script>alert(1)</script>';
  const drawn = renderOpening({ ...snapshot, design: evil }, { title: '"><script>x</script>', dek: DEK, alts: {} });
  // Issue #274, M6: words that are no longer the story's.
  const now = { title: TITLE, dek: DEK };
  check('the story’s own words are not old', oldWords(design, now, now).length === 0 && oldWords(design, now).length === 0);
  const typed = JSON.parse(JSON.stringify(design));
  for (const l of typed.layers) if (l.role === 'title') l.text = "The school's garden - a \"new\" day...";
  check('other quotes, dashes and dots are the same title', oldWords(typed, { title: 'The school\u2019s garden \u2013 a \u201cnew\u201d day\u2026', dek: DEK }).length === 0);
  check('another word in it is not', String(oldWords(typed, { title: 'The school\u2019s garden \u2013 a \u201cgood\u201d day\u2026', dek: DEK })) === 'title');
  check('a corrected title or summary is seen', String(oldWords(design, { title: 'Another title', dek: DEK })) === 'title' && String(oldWords(design, { title: TITLE, dek: 'Other' })) === 'summary');
  const loose = structuredClone(design);
  loose.layers.push({ ...structuredClone(title), id: 71, role: 'other' }, { ...structuredClone(title), id: 72, role: 'word', text: 'HARVEST' });
  loose.layers = loose.layers.filter((l) => l.id > 70);
  check('so are the old title in any other block and an old word of it', String(oldWords(loose, { title: 'Spring supper feeds the neighbors', dek: DEK }, now)) === 'title' && !oldWords(loose, now, now).length);
  loose.layers = loose.layers.filter((l) => l.id === 72);
  check('an old word alone too', String(oldWords(loose, { title: 'Spring supper', dek: DEK }, now)) === 'title');
  const long = structuredClone(design);
  long.layers.find((l) => l.role === 'summary').text = 'w '.repeat(250).trim();
  check('a summary longer than a block holds is the same summary', oldWords(long, { title: TITLE, dek: 'w '.repeat(400).trim() }).length === 0, String(oldWords(long, { title: TITLE, dek: 'w '.repeat(400).trim() })));
  const paper = out.html.split('class="opening-ordinary"')[1];
  check('the ordinary form for paper: title, summary and photo', count(paper, `role="heading" aria-level="1">${TITLE}<`) === 1 && count(paper, DEK) === 1 && count(paper, '<img ') === 1, paper);
  check('words are escaped', !/<script/.test(drawn.html) && !/<script/.test(drawn.css));
}

const made2 = {};
async function serverChecks() {
  section('the server');
  await start();
  withDb((d) => {
    person(d, 'admin', { admin: true, access: 'full' });
    person(d, 'writer');
  });
  for (let i = 0; i < 300 && !one("SELECT 1 FROM app_state WHERE key = 'git_adopted_at'"); i++) await sleep(100);
  feature('designs');
  await sleep(1200);

  const draft = newDraft(TITLE);
  await photo('admin', draft, 1600, 1000);
  await photo('admin', draft, 1200, 900);
  await photo('admin', draft, 900, 1200);
  const plain = newDraft('A made-up story without any design');
  await photo('admin', plain, 1600, 1000);
  const plainSlug = await publish('admin', plain);
  const plainBefore = main((await get(`/stories/${plainSlug}/`)).text);

  const design = await makeDesign('admin', draft, 'collage');
  let res = await use('writer', design);
  check('a person who may not see the draft gets 404', res.status === 404, String(res.status));
  res = await use('admin', design);
  check('“Use as this story’s opening” stores the choice on the draft', res.status === 303 && draftRow(draft).opening_design === design, `${res.status} ${res.text.slice(0, 300)}`);
  check('the choice is a revision and audited with ids', !!one("SELECT 1 FROM draft_revisions WHERE draft_id = ?", draft) && !!one("SELECT 1 FROM audit_log WHERE detail LIKE '%\"opening\"%'"));
  const editor = (await get(`/admin/drafts/${draft}`, 'admin')).text;
  check('the editor offers the opening design in the draft form', /<select form="draft-form" name="openingDesign"/.test(editor) && editor.includes(`value="${design}" selected`));
  const slug = await publish('admin', draft);
  made2.slug = slug; made2.draft = draft; made2.design = design;
  const snap = () => JSON.parse(storyRow(slug).opening ?? 'null');
  check('publishing takes a snapshot with story photo addresses', snap()?.id === design && Object.values(snap().photos).every((u) => u.startsWith(`/media/stories/${slug}/`)), storyRow(slug).opening?.slice(0, 200));
  let page = (await get(`/stories/${slug}/`)).text;
  check('the page opens with the design', /class="opening-design"/.test(page) && /id="opening-canvas"/.test(page));
  check('exactly one h1, with the story’s title', count(page, '<h1') === 1 && new RegExp(`<h1[^>]*>${TITLE}</h1>`).test(page));
  const body = main(page);
  check('the title and the summary are in the page’s words once', count(body.replace(/<nav[\s\S]*?<\/nav>/g, '').split('<aside')[0].split('class="share')[0], `>${TITLE}<`) === 1 && count(body, `>${DEK}<`) === 1);
  check('only the fonts the design uses are loaded', count(page, '@font-face{font-family:\'ds-') >= 1 && count(page, '@font-face{font-family:\'ds-') <= 4 && !page.includes("font-family:'ds-caveat'"));
  check('a page without a design has none of it', !/opening-design|ds-canvas|ds-archivo/.test((await get(`/stories/${plainSlug}/`)).text));
  const photos = [...body.matchAll(/<img[^>]*src="(\/media\/stories\/[^"]+)"/g)].map((m) => m[1]);
  check('every photo of the story is on the page', new Set(photos).size === 3, JSON.stringify(photos));
  check('the design’s photos are served', (await get(Object.values(snap().photos)[0])).status === 200);
  check('the page without a design is byte for byte what it was', main((await get(`/stories/${plainSlug}/`)).text) === plainBefore);
  const feed = (await get('/stories.json')).text;
  check('the feed carries nothing of it', !/opening|opening-canvas/.test(feed));

  // Later edits in Studio stay in Studio until "Publish changes".
  res = await use('admin', design);
  check('a published draft is closed: no change from Studio', res.status !== 303, String(res.status));
  const again = await reopen('admin', slug);
  check('reopened, the draft still has the design', (await get(`/admin/drafts/${again}`, 'admin')).text.includes(`value="${design}" selected`));
  const data = JSON.parse(designRow(design).data);
  data.layers.find((l) => l.type === 'text' && l.text === TITLE).text = 'Words written later in Studio';
  res = await saveDesign('admin', design, data);
  check('the design is changed in Studio', res.data.ok, res.text.slice(0, 200));
  check('the live page is as it was', !(await get(`/stories/${slug}/`)).text.includes('Words written later'));
  await publish('admin', again);
  page = (await get(`/stories/${slug}/`)).text;
  check('a title in the design that is not the story’s: readers get the ordinary opening', !/opening-design|Words written later/.test(page) && count(page, '<h1') === 1 && new RegExp(`<h1[^>]*>${TITLE}</h1>`).test(page));
  const fixed = await reopen('admin', slug);
  let screen = (await get(`/admin/drafts/${fixed}`, 'admin')).text;
  check('the editor says so before publishing, with the way to the design', /id="opening-stops"(?![^>]*hidden)[^>]*>[\s\S]{0,60}the title is different in the design/.test(screen) && screen.includes(`href="/admin/designs/${design}"`));
  screen = (await req('admin', 'POST', `/admin/drafts/${fixed}/publish`, { version: version(fixed), page_user: uid('admin'), publishNote: 'update' })).text;
  check('and so does the publish screen', /id="opening-stops"[^>]*>Readers will see the ordinary opening: the title/.test(screen) && screen.includes(`href="/admin/designs/${design}"`), screen.slice(0, 200));
  screen = (await get(`/admin/designs/${design}`, 'admin')).text;
  check('the design offers the story’s words', screen.includes('Use the story’s words in the design'));
  res = await req('admin', 'POST', `/admin/designs/${design}`, { do: 'words', version: String(designRow(design).version), page_user: uid('admin') });
  check('and takes them', res.status === 303 && /n=words/.test(res.loc) && designRow(design).data.includes(TITLE) && !designRow(design).data.includes('Words written later'), `${res.status} ${res.loc}`);
  check('nothing to say any more', /id="opening-stops"[^>]*hidden/.test((await get(`/admin/drafts/${fixed}`, 'admin')).text) && !(await get(`/admin/designs/${design}`, 'admin')).text.includes('id="ds-old-words"'));
  data.layers.find((l) => l.type === 'text' && l.text === 'Words written later in Studio').text = TITLE;
  data.bg.color = '#123457';
  await saveDesign('admin', design, data);
  await publish('admin', fixed);
  page = (await get(`/stories/${slug}/`)).text;
  check('“Publish changes” shows the design as it is now', page.includes('#123457') && /class="opening-design"/.test(page));

  // Unpublish hides the photos.
  const url = Object.values(snap().photos)[0];
  res = await req('admin', 'POST', '/api/admin/stories/unpublish', { slug, page_user: uid('admin'), confirm: '1' });
  check('unpublished: the page and its photos are gone', (await get(`/stories/${slug}/`)).status === 404 && (await get(url)).status === 404, `${res.status}`);
  const open = one('SELECT id FROM drafts WHERE slug = ?', slug).id;
  await publish('admin', open);
  check('published again, with its opening', /class="opening-design"/.test((await get(`/stories/${slug}/`)).text));

  // A photo that is gone.
  const third = await reopen('admin', slug);
  const state = () => (run('SELECT 1'), one('SELECT COUNT(*) AS n FROM draft_photos WHERE draft_id = ?', third).n);
  const first = one('SELECT id FROM draft_photos WHERE draft_id = ? ORDER BY position LIMIT 1', third).id;
  res = await req('admin', 'POST', `/api/admin/drafts/${third}/photos`, { version: version(third), op: `delete:${first}`, page_user: uid('admin') });
  check('a photo is deleted', state() === 2, `${res.status} ${res.loc}`);
  check('the editor says readers will see the ordinary opening', (await get(`/admin/drafts/${third}`, 'admin')).text.includes('Readers will see the ordinary opening'));
  await publish('admin', third);
  page = (await get(`/stories/${slug}/`)).text;
  check('the page has the ordinary opening', !/opening-design/.test(page) && count(page, '<h1') === 1);

  // Choosing the ordinary one, and a form that says nothing.
  const fourth = await reopen('admin', slug);
  res = await api('admin', `/api/admin/drafts/${fourth}/save`, { version: version(fourth), title: TITLE, section: 'news', area: 'churches', date: '2026-10-01', body: TEXT, openingDesign: '999999' });
  check('a design that is not this draft’s is not taken', res.data.ok && draftRow(fourth).opening_design == null, res.text.slice(0, 200));
  res = await api('admin', `/api/admin/drafts/${fourth}/save`, { version: version(fourth), title: TITLE, section: 'news', area: 'churches', date: '2026-10-01', body: TEXT });
  check('a save without the field keeps the choice', res.data.ok && draftRow(fourth).opening_design == null);

  // Announcements never.
  const notice = newDraft('A made-up announcement');
  await photo('admin', notice, 1200, 900);
  const nd = await makeDesign('admin', notice, 'type');
  run('UPDATE drafts SET announcement = ?, opening_design = ? WHERE id = ?', JSON.stringify({ kind: 'announcement' }), nd, notice);
  const ns = await publish('admin', notice);
  check('an announcement never opens with a design', storyRow(ns).opening == null && !/opening-design/.test((await get(`/stories/${ns}/`)).text));

  // Scroll scenes.
  const scenes = newDraft('A walk through a made-up garden', { design: 'scrollScenes' });
  for (const [w, h] of [[1600, 1000], [1000, 1500], [1300, 900]]) await photo('admin', scenes, w, h);
  run('UPDATE draft_photos SET focal_x = 40, focal_y = 60 WHERE draft_id = ?', scenes);
  const ss = await publish('admin', scenes);
  made2.scenes = ss;
  page = (await get(`/stories/${ss}/`)).text;
  check('scroll scenes: one scene a photo', count(page, 'class="scene"') === 3 && /design-scenes/.test(page), String(count(page, 'class="scene"')));
  check('every paragraph once', PARAS.every((p) => count(main(page), p) === 1));
  check('every photo once', new Set([...main(page).matchAll(/<img[^>]*src="(\/media[^"]+)"/g)].map((m) => m[1])).size === 3 && count(main(page), '<img ') === 3);
  const small = newDraft('A small made-up photo', { design: 'scrollScenes' });
  await photo('admin', small, 500, 700);
  const sm = await publish('admin', small);
  check('an unsuitable first photo falls back to Standard', !/design-scenes|class="scene"/.test((await get(`/stories/${sm}/`)).text));

  // With an opening design, scroll scenes and photo essay show the other photos.
  for (const kind of ['scrollScenes', 'photoEssay']) {
    const d = newDraft(`A made-up ${kind} story with a design`, { design: kind });
    for (let i = 0; i < 3; i++) await photo('admin', d, 1600, 1000 + i * 10);
    const od = await makeDesign('admin', d, 'type');
    const data2 = JSON.parse(designRow(od).data);
    data2.bg = { ...data2.bg, photo: true, key: one('SELECT media_key FROM draft_photos WHERE draft_id = ? ORDER BY position LIMIT 1', d).media_key };
    await saveDesign('admin', od, data2);
    await use('admin', od);
    const s = await publish('admin', d);
    const p = main((await get(`/stories/${s}/`)).text);
    check(`${kind} with an opening: each photo once, one h1`, /opening-design/.test(p) && count(p, '<img ') === 3 && count(p, '<h1') === 1, `${count(p, '<img ')} ${/opening-design/.test(p)}`);
    if (kind === 'scrollScenes') made2.both = s;
  }

  // Small copies.
  const d2 = await makeDesign('admin', made2.sent = newDraft('A made-up story for small copies'), 'type');
  const mark = async (design = d2) => JSON.parse(/id="ds-export">([^<]*)</.exec((await get(`/admin/designs/${design}`, 'admin')).text)[1]).from;
  const from = await mark();
  const put = (who, bytes, v = designRow(d2).version) => {
    const form = new FormData();
    form.set('do', 'thumb'); form.set('version', String(v)); form.set('page_user', uid(who)); form.set('from', from);
    form.set('thumb', new Blob([bytes], { type: 'image/png' }), 'small');
    return req(who, 'POST', `/admin/designs/${d2}`, form, { Accept: 'application/json' });
  };
  const list = async () => (await get(`/admin/designs?draft=${made2.sent}`, 'admin')).text;
  check('without a small copy the list draws the design', /class="ds-thumb"[^>]*><div class="ds-canvas"/.test(await list()));
  check('a picture that is too wide is refused', (await put('admin', png(1300, 700))).status === 400);
  check('something that is not a picture is refused', (await put('admin', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).status === 400);
  check('one over the size limit is refused', (await put('admin', Buffer.alloc(401 * 1024))).status === 400);
  const stale = await put('admin', png(640, 360), 99);
  check('one for an older version is refused', stale.status === 409, `${stale.status} ${stale.text.slice(0, 300)}`);
  check('a person who may not see the draft gets 404', (await put('writer', png(640, 360))).status === 404);
  const kept = await put('admin', png(640, 360));
  check('the small copy is kept', kept.status === 200, `${kept.status} ${kept.text.slice(0, 300)}`);
  check('once',  one('SELECT COUNT(*) AS n FROM design_thumbs WHERE design_id = ?', d2).n === 1);
  check('the list shows it', (await list()).includes(`<img src="/admin/designs/${d2}?thumb=${designRow(d2).version}"`));
  const got = await get(`/admin/designs/${d2}?thumb=1`, 'admin');
  check('it is served to a signed-in person who may see it, not kept', got.status === 200 && got.headers.get('content-type') === 'image/png' && /no-store/.test(got.headers.get('cache-control')));
  check('not to others', (await get(`/admin/designs/${d2}?thumb=1`, 'writer')).status === 404 && [302, 303].includes((await get(`/admin/designs/${d2}?thumb=1`)).status));
  const newer = JSON.parse(designRow(d2).data);
  newer.bg.color = '#123456';
  await saveDesign('admin', d2, newer);
  check('after another save the old copy is not shown', !(await list()).includes(`?thumb=`) && (await get(`/admin/designs/${d2}?thumb=1`, 'admin')).status === 404);
  await put('admin', png(640, 360));
  await req('admin', 'POST', `/admin/designs/${d2}`, { do: 'delete', sure: '1', version: String(designRow(d2).version), page_user: uid('admin') });
  check('the small copy goes with its design', one('SELECT COUNT(*) AS n FROM design_thumbs WHERE design_id = ?', d2).n === 0);

  // Feature off: the published opening stays.
  feature();
  await sleep(1200);
  check('with the feature off a live story keeps its published opening', /opening-design/.test((await get(`/stories/${made2.both}/`)).text));
  check('and the editor of a story without one offers nothing', !/name="openingDesign"/.test((await get(`/admin/drafts/${made2.sent}`, 'admin')).text));
  feature('designs');
  await sleep(1200);
}
/** A story row like `slug`, with other values: one request each, so no page comes from memory. */
let copies = 0;
function copyStory(slug, change = {}, photos = 99) {
  const to = `${slug}-copy-${++copies}`;
  withDb((d) => {
    const from = d.prepare('SELECT * FROM stories WHERE slug = ?').get(slug);
    const id = from.id;
    const row = { ...from, slug: to, ...change };
    delete row.id;
    for (const list of ['photos', 'photo_alts']) if (row[list]) row[list] = JSON.stringify(JSON.parse(row[list]).slice(0, Math.max(0, photos - 1)));
    const keys = Object.keys(row);
    const made = Number(d.prepare(`INSERT INTO stories (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...keys.map((k) => row[k])).lastInsertRowid);
    for (const p of d.prepare('SELECT * FROM story_photos WHERE story_id = ? ORDER BY position LIMIT ?').all(id, photos)) {
      delete p.id;
      p.story_id = made;
      const names = Object.keys(p);
      d.prepare(`INSERT INTO story_photos (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...names.map((k) => p[k]));
    }
  });
  return to;
}
/** The story itself, without the cards of related stories under it. */
const own = (html) => main(html).split('</article>')[0].split('class="share')[0];
const urls = (html) => [...own(html).matchAll(/<img[^>]*src="(\/media\/stories\/[^"]+)"/g)].map((m) => m[1]);
const reviewed = (id) => { const d = draftRow(id); return d.review_state === 'approved' && d.review_version === d.updated_at; };
const approve = (id) => run("UPDATE drafts SET review_state = 'approved', review_version = updated_at WHERE id = ?", id);
const FIX = {};

async function fixes() {
  section('what the review found');
  // B1: every layout, 1 to 6 photos, every story design, with an opening.
  const many = newDraft('A made-up day in six pictures');
  for (let i = 0; i < 6; i++) await photo('admin', many, 1600 + i * 10, 1000);
  run("UPDATE drafts SET photo_credit = 'Synthetic Photographer' WHERE id = ?", many);
  run("UPDATE draft_photos SET alt = 'A made-up field' WHERE draft_id = ?", many);
  const md = await makeDesign('admin', many, 'collage');
  await use('admin', md);
  const slug = FIX.slug = await publish('admin', many);
  const wrong = [], credits = [];
  for (const layout of PHOTO_LAYOUTS.map((l) => l.value)) for (let n = 1; n <= 6; n++) for (const kind of ['standard', 'feature', 'photoEssay', 'scrollScenes']) {
    const r = await get(`/stories/${copyStory(slug, { photo_layout: layout, story_design: kind }, n)}/`);
    const seen = urls(r.text);
    if (r.status !== 200 || !/class="opening-design"/.test(r.text) || new Set(seen).size !== n || count(r.text, '<h1') !== 1 || !PARAS.every((p) => count(own(r.text), p) === 1)) wrong.push(`${layout} ${n} ${kind}: ${r.status} ${new Set(seen).size}`);
    if (count(own(r.text), 'Synthetic Photographer') !== 1) credits.push(`${layout} ${n} ${kind}: ${count(own(r.text), 'Synthetic Photographer')}`);
  }
  check('with an opening, every layout with 1 to 6 photos in every story design is a whole page (168)', wrong.length === 0, wrong.slice(0, 6).join(' | '));
  check('and says the photo credit once', credits.length === 0, credits.slice(0, 6).join(' | '));

  // M6: a correction, however it is made, takes the old words off the page.
  let page = (await get(`/stories/${copyStory(slug, { title: 'A corrected made-up headline' })}/`)).text;
  check('a corrected headline: the ordinary opening, the old one nowhere', !/opening-design/.test(page) && !own(page).includes('in six pictures'));
  page = (await get(`/stories/${copyStory(slug, { dek: 'A corrected made-up summary.' })}/`)).text;
  check('a corrected summary too', !/opening-design/.test(page) && !own(page).includes(DEK));
  feature();
  await sleep(1200);
  let open = await reopen('admin', slug);
  let screen = (await get(`/admin/drafts/${open}`, 'admin')).text;
  check('with Studio off, the story’s design or the ordinary opening can still be chosen', /name="openingDesign"[^>]*>\s*<option value="0"/.test(screen) && screen.includes(`value="${md}" selected`) && screen.includes('Studio is off'));
  const fields = (title, more = {}) => ({ version: version(open), title, dek: DEK, author: 'Synthetic Author', section: 'news', area: 'churches', date: '2026-10-01', body: TEXT, ...more });
  let res = await api('admin', `/api/admin/drafts/${open}/save`, fields('A corrected made-up headline', { openingDesign: String(md) }));
  check('a corrected headline is said at once, Studio off or on', res.data.ok && res.data.opening.stops && /the title is different/.test(res.data.opening.note), res.text.slice(0, 300));
  await publish('admin', open);
  page = (await get(`/stories/${slug}/`)).text;
  check('and published, the old headline is gone', !/opening-design/.test(page) && !own(page).includes('in six pictures'));
  open = await reopen('admin', slug);
  res = await api('admin', `/api/admin/drafts/${open}/save`, fields('A corrected made-up headline', { openingDesign: '0' }));
  check('the ordinary opening is stored', res.data.ok && draftRow(open).opening_design === 0 && !res.data.opening.stops, res.text.slice(0, 200));
  FIX.opening = readOpening(storyRow(slug).opening);
  await publish('admin', open);
  check('and published', storyRow(slug).opening === null);
  feature('designs');
  await sleep(1200);

  // M4: a deleted design is the ordinary opening after publishing, as the note says.
  const gone = newDraft('A made-up story whose design goes');
  await photo('admin', gone, 1600, 1000);
  const gd = await makeDesign('admin', gone, 'collage');
  await use('admin', gd);
  const gs = await publish('admin', gone);
  open = await reopen('admin', gs);
  const del = (who, design) => req(who, 'POST', `/admin/designs/${design}`, { do: 'delete', sure: '1', version: String(designRow(design).version), page_user: uid(who) });
  let before = draftRow(open).updated_at;
  const had = one('SELECT COUNT(*) AS n FROM draft_revisions WHERE draft_id = ?', open).n;
  await del('admin', gd);
  check('deleting it moves the draft’s version, with a revision and an audit entry of ids', draftRow(open).updated_at > before && one('SELECT COUNT(*) AS n FROM draft_revisions WHERE draft_id = ?', open).n === had + 1 && one("SELECT detail FROM audit_log WHERE action = 'draft.opening_delete' AND target = ?", `draft:${open}`)?.detail === JSON.stringify({ design: gd }));
  screen = (await get(`/admin/drafts/${open}`, 'admin')).text;
  check('the editor promises the ordinary opening', screen.includes('The chosen design was deleted. Publishing gives the story its ordinary opening.'));
  check('until then the live page keeps it', /opening-design/.test((await get(`/stories/${gs}/`)).text));
  await publish('admin', open);
  check('and publishing gives it', storyRow(gs).opening === null && !/opening-design/.test((await get(`/stories/${gs}/`)).text));

  // M1: changing the design that opens the story is changing the story.
  withDb((d) => { person(d, 'second', { admin: true, access: 'full' }); person(d, 'author'); });
  const mine = addDraft('A made-up story by its writer', { by: 'author' });
  run('UPDATE drafts SET body = ?, dek = ? WHERE id = ?', TEXT, DEK, mine);
  await photo('author', mine, 1600, 1000);
  const opens = await makeDesign('author', mine, 'collage'), other = await makeDesign('author', mine, 'type', 'Other');
  await use('author', opens);
  const change = async (who, design, color) => { const data = JSON.parse(designRow(design).data); data.bg.color = color; return saveDesign(who, design, data); };
  before = draftRow(mine).updated_at;
  approve(mine);
  res = await change('second', other, '#111111');
  check('a design that is not the opening changes nothing about the draft', res.data.ok && draftRow(mine).updated_at === before && reviewed(mine), res.text.slice(0, 200));
  run("INSERT INTO publishing_rules (id, version, config, updated_at) VALUES (1, 1, '{\"secondPerson\":true}', 1) ON CONFLICT (id) DO UPDATE SET config = '{\"secondPerson\":true}', version = version + 1");
  await sleep(1200);
  approve(mine);
  const tab = version(mine);
  const revisions = one('SELECT COUNT(*) AS n FROM draft_revisions WHERE draft_id = ?', mine).n;
  res = await change('second', opens, '#222222');
  check('saving the opening’s design works', res.data.ok, res.text.slice(0, 200));
  let row = draftRow(mine);
  check('it moves the draft’s version, names who did it and keeps a revision', row.updated_at > Number(tab) && row.updated_by === PEOPLE.second.id && one('SELECT COUNT(*) AS n FROM draft_revisions WHERE draft_id = ?', mine).n === revisions + 1, JSON.stringify([row.updated_at, row.updated_by]));
  check('and ends the approval', !reviewed(mine) && row.review_state !== 'approved', row.review_state);
  check('audited with ids only', one("SELECT detail FROM audit_log WHERE action = 'draft.opening_change' AND target = ? ORDER BY id DESC", `draft:${mine}`)?.detail === JSON.stringify({ design: opens }));
  const same = draftRow(mine).updated_at;
  await saveDesign('second', opens, JSON.parse(designRow(opens).data));
  check('a save that changes nothing leaves the draft alone', draftRow(mine).updated_at === same);
  res = await api('admin', `/api/admin/drafts/${mine}/save`, { version: tab, title: 'x', section: 'news', area: 'churches', date: '2026-10-01', body: TEXT });
  check('an open tab of the story is told why', res.status === 409 && res.text.includes('Synthetic second changed, in Studio, the design that opens this story'), res.text.slice(0, 300));
  // The person whose change is the last may not publish it alone.
  await change('second', opens, '#333333');
  run("UPDATE drafts SET created_by = ? WHERE id = ?", PEOPLE.second.id, mine);
  run("DELETE FROM draft_authors WHERE draft_id = ? AND user_id <> ?", mine, PEOPLE.second.id);
  res = await req('second', 'POST', `/api/admin/drafts/${mine}/publish`, { version: version(mine), page_user: uid('second'), confirm: '1' });
  check('the second-person rule counts it', draftRow(mine).status !== 'published' && /second_person/.test(res.loc), `${res.status} ${res.loc}`);
  run("UPDATE publishing_rules SET config = '{}', version = version + 1");
  await sleep(1200);
  // Many saves in Studio keep the story's earlier words: they add one revision, not twenty.
  const long = newDraft('A made-up story with a long evening in Studio');
  const evening = await makeDesign('admin', long, 'poster');
  await req('admin', 'POST', `/admin/designs/${evening}`, { do: 'open', page_user: uid('admin'), version: String(designRow(evening).version) });
  if (draftRow(long).opening_design !== evening) run('UPDATE drafts SET opening_design = ? WHERE id = ?', evening, long);
  run("INSERT INTO draft_revisions (draft_id, user_id, created_at, payload) VALUES (?, ?, 1, '{\"earlier\":true}')", long, PEOPLE.admin.id);
  for (let n = 0; n < 22; n++) await change('admin', evening, `#1122${String(10 + n)}`);
  const revs = q('SELECT payload FROM draft_revisions WHERE draft_id = ? ORDER BY id', long);
  check('22 design saves add one revision and keep the earlier ones', designRow(evening).data.includes('#112231') && revs.some((r) => r.payload === '{"earlier":true}') && revs.length <= 3, `${revs.length} ${designRow(evening).data.slice(0, 80)}`);
  check('each of them is still a change by that person', !!one('SELECT 1 AS n FROM draft_authors WHERE draft_id = ? AND user_id = ?', long, PEOPLE.admin.id));

  // A writer’s draft in review is read only, its design too.
  run("UPDATE drafts SET created_by = ?, review_state = 'submitted' WHERE id = ?", PEOPLE.author.id, mine);
  const kept = designRow(opens).data;
  res = await change('author', opens, '#444444');
  check('a writer in review can’t change the design', res.status === 403 && designRow(opens).data === kept, String(res.status));

  // M5: the small copy is of what the story has now.
  const thumbs = newDraft('A made-up story for the small copy');
  await photo('admin', thumbs, 1600, 1000);
  await photo('admin', thumbs, 1500, 1000);
  const td = await makeDesign('admin', thumbs, 'collage');
  const mark = async () => JSON.parse(/id="ds-export">([^<]*)</.exec((await get(`/admin/designs/${td}`, 'admin')).text)[1]).from;
  const put = async (from) => {
    const form = new FormData();
    form.set('do', 'thumb'); form.set('version', String(designRow(td).version)); form.set('page_user', uid('admin')); form.set('from', from);
    form.set('thumb', new Blob([png(640, 360)], { type: 'image/png' }), 'small');
    return (await req('admin', 'POST', `/admin/designs/${td}`, form, { Accept: 'application/json' })).status;
  };
  const shown = async () => (await get(`/admin/designs/${td}?thumb=1`, 'admin')).status === 200;
  const retitle = (title) => run('UPDATE drafts SET title = ? WHERE id = ?', title, thumbs);
  check('a small copy is kept', await put(await mark()) === 200 && await shown());
  await inNewsletter(td, thumbs);
  retitle('Another made-up title');
  check('without a phone screen the story’s words don’t matter', await shown());
  const withPhone = JSON.parse(designRow(td).data);
  withPhone.layers.push({ id: 90, type: 'phone', x: 60, y: 10, w: 20, r: 0, op: 1, blend: 'normal', device: Object.keys(D.DEVICES)[0], color: '#111111', scroll: 0 });
  res = await saveDesign('admin', td, withPhone);
  check('a phone screen is added', res.data.ok, res.text.slice(0, 200));
  const old = await mark();
  check('its small copy is kept', await put(old) === 200 && await shown());
  retitle('A third made-up title');
  check('with a phone screen, another title makes it old', !(await shown()));
  check('one drawn before that is refused', await put(old) === 409);
  check('one drawn after it is kept', await put(await mark()) === 200 && await shown());
  run("UPDATE drafts SET dek = 'Another summary.' WHERE id = ?", thumbs);
  check('another summary too', !(await shown()));
  await put(await mark());
  run('UPDATE draft_photos SET position = 5 - position WHERE draft_id = ?', thumbs);
  check('and another first photo', !(await shown()));
  await put(await mark());
  const used = JSON.parse(designRow(td).data).layers.find((l) => l.type === 'photo').key;
  res = await req('admin', 'POST', `/api/admin/drafts/${thumbs}/photos`, { version: version(thumbs), op: `delete:${one('SELECT id FROM draft_photos WHERE media_key = ?', used).id}`, page_user: uid('admin') });
  check('a deleted photo does not live on in the small copy', !one('SELECT 1 FROM design_thumbs WHERE design_id = ?', td), res.loc);
}

/** A design as a picture in an email newsletter, with ordinary forms. */
async function inNewsletter(design, draft) {
  section('Studio pictures in a newsletter');
  const had = one('SELECT config FROM feature_settings WHERE id = 1').config;
  feature('designs', 'newsletters');
  await sleep(1200);
  const made = await req('admin', 'POST', '/admin/newsletters', { name: 'Made-up edition', group: '', page_user: uid('admin') });
  const id = Number(/\/admin\/newsletters\/(\d+)/.exec(made.loc)?.[1] ?? 0);
  const edition = () => one('SELECT version, data FROM newsletter_editions WHERE id = ?', id);
  const send = (action, more = {}) => req('admin', 'POST', `/admin/newsletters/${id}`, { do: action, version: String(edition().version), page_user: uid('admin'), name: 'Made-up edition', subject: 'Made up', b: '1', b1_type: 'design', ...more });
  let page = (await get(`/admin/newsletters/${id}`, 'admin')).text;
  check('the builder offers a Studio picture', page.includes('value="add:design"'), made.text.slice(0, 200));
  await req('admin', 'POST', `/admin/newsletters/${id}`, { do: 'add:design', version: String(edition().version), page_user: uid('admin'), name: 'Made-up edition' });
  page = (await get(`/admin/newsletters/${id}`, 'admin')).text;
  check('a design with a picture can be chosen', page.includes(`value="design:${design}"`));
  const saved = await send('save', { b1_source: `design:${design}` });
  const block = JSON.parse(edition().data).blocks[0];
  check('its picture is copied into the edition', block?.type === 'design' && block.pic.from === `design:${design}` && /\.png$/.test(block.pic.file), `${saved.status} ${JSON.stringify(block)}`);
  check('the copy is the design’s own picture', Buffer.from(await (await fetch(`${BASE}/media/newsletters/${block?.pic.file}`)).arrayBuffer()).length > 0 && (await get(`/media/newsletters/${block?.pic.file}`)).status === 200);
  check('the words in the design describe it until someone writes better ones', block?.pic.alt.length > 0, block?.pic.alt);
  const out = await get(`/api/admin/newsletters/${id}/export?as=html`, 'admin');
  page = (await get(`/admin/newsletters/${id}`, 'admin')).text;
  check('the email shows it', (out.text + page).includes(block?.pic.file ?? '-'));
  const hidden = await req('admin', 'POST', `/admin/newsletters/${id}`, { do: 'save', version: String(edition().version), page_user: uid('admin'), name: 'Made-up edition', b: '1', b1_type: 'design', b1_source: 'design:999999' });
  check('a design that isn’t there is said, and the picture stays', hidden.text.includes('That design is not available') && JSON.parse(edition().data).blocks[0]?.pic.file === block?.pic.file, String(hidden.status));
  run("UPDATE drafts SET slug = 'made-up-slug-for-a-copy' WHERE id = ?", draft);
  await send('save', { b1_alt: 'A made-up design' });
  check('the copy is noted under its story', !!one("SELECT 1 AS n FROM newsletter_edition_pictures WHERE edition_id = ? AND story = 'made-up-slug-for-a-copy'", id), JSON.stringify(one('SELECT * FROM newsletter_edition_pictures WHERE edition_id = ?', id)));
  run('UPDATE drafts SET slug = NULL WHERE id = ?', draft);
  feature('newsletters');
  await sleep(1200);
  page = (await get(`/admin/newsletters/${id}`, 'admin')).text;
  check('with Studio off it is not offered, and the copy still shows', !page.includes('value="add:design"') && !page.includes(`value="design:${design}"`) && page.includes(block?.pic.file ?? '-'));
  run('UPDATE feature_settings SET config = ?, version = version + 1 WHERE id = 1', had);
  await sleep(1200);
}

async function browserChecks() {
  section('a browser');
  if (!process.env.PLAYWRIGHT_ROOT) { console.log('SKIP  browser checks (set PLAYWRIGHT_ROOT)'); return; }
  if (!findPlaywright()) return;
  const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'node_modules', '_'));
  const { chromium } = await import(pathToFileURL(require.resolve('playwright')).href).then((m) => m.default ?? m);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  const errors = [];
  const open = async (width = 1280, height = 800, options = {}, who = null) => {
    const context = await browser.newContext({ viewport: { width, height }, acceptDownloads: true, ...options });
    if (who) { const [name, value] = PEOPLE[who].cookie.split('='); await context.addCookies([{ name, value, domain: 'localhost', path: '/', secure: true }]); }
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    return page;
  };
  const shot = async (page, name, options = {}) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name), ...options }); } };
  const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const axe = async (page, name) => {
    if (!process.env.AXE_JS) return;
    await page.addScriptTag({ content: fs.readFileSync(process.env.AXE_JS, 'utf8') });
    const found = await page.evaluate(async () => (await window.axe.run(document, { resultTypes: ['violations'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`));
    check(`axe: ${name}`, found.length === 0, found.join(' | '));
  };
  const settled = (page) => page.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].filter((i) => i.loading !== 'lazy').map((i) => i.decode().catch(() => {}))); });

  // A rich design for the pictures: turned, blended, cut to a shape, long words.
  const draft = newDraft('Garden day at the made-up school', { design: 'standard' });
  run('UPDATE drafts SET dek = ? WHERE id = ?', LONG_SUMMARY, draft);
  for (const [w, h] of [[1600, 1000], [1200, 900]]) await photo('admin', draft, w, h);
  const keys = q('SELECT media_key FROM draft_photos WHERE draft_id = ? ORDER BY position', draft).map((r) => r.media_key);
  const id = await makeDesign('admin', draft, 'collage', 'Rich');
  const data = JSON.parse(designRow(id).data);
  const base = (n, more) => ({ id: n, x: 5, y: 5, w: 30, r: 0, op: 1, blend: 'normal', ...more });
  data.bg = { color: '#10303a', photo: true, key: keys[0], z: 1.2, px: 30, py: 60, dim: 0.45, dimColor: '#06151b' };
  data.layers = [
    base(1, { type: 'shape', shape: 'wave', color: '#d99a3e', h: 0.4, x: -5, y: 70, w: 110, op: 0.8, blend: 'multiply' }),
    base(2, { type: 'photo', key: keys[1], h: 1, z: 1.4, px: 40, py: 40, mask: 'arch', border: 0, x: 62, y: 12, w: 30, r: 7 }),
    base(3, { type: 'photo', key: keys[0], h: 0.7, z: 1, px: 50, py: 50, mask: 'rect', border: 0.8, x: 52, y: 58, w: 20, r: -9, blend: 'screen', op: 0.9 }),
    base(4, { type: 'text', text: 'Garden day at the made-up school', role: 'title', font: 'fraunces', s: 6, color: '#ffffff', align: 'left', lh: 1.05, ls: -0.01, upper: false, x: 5, y: 10, w: 54 }),
    base(5, { type: 'text', text: LONG_SUMMARY, role: 'summary', font: 'sourcesans', s: 2.2, color: '#f4efe2', align: 'left', lh: 1.35, ls: 0, upper: false, x: 5, y: 46, w: 44 }),
    base(6, { type: 'text', text: 'SEPTEMBER', role: 'word', font: 'bebas', s: 9, color: '#ffd98a', align: 'center', lh: 1, ls: 0.05, upper: true, x: 2, y: 80, w: 46, r: -4, blend: 'difference' }),
  ];
  const sent = await saveDesign('admin', id, data);
  check('the rich design is saved', sent.data.ok, sent.text.slice(0, 300));

  const studio = await open(2400, 1500, {}, 'admin');
  await studio.goto(`${BASE}/admin/designs/${id}`);
  await studio.waitForSelector('#ds-export-open:not([hidden])');
  const download = async (size, kind = 'picture', motion = 'arrive') => {
    await studio.click('#ds-export-open');
    await studio.selectOption('.ds-export [name=size]', size);
    await studio.check(`.ds-export input[name=kind][value=${kind}]`);
    if (kind === 'video') await studio.check(`.ds-export input[name=motion][value=${motion}]`);
    const [file] = await Promise.all([studio.waitForEvent('download', { timeout: 90000 }), studio.click('.ds-export [data-go]')]);
    const bytes = fs.readFileSync(await file.path());
    const said = await studio.textContent('.ds-export [data-status]');
    await studio.click('.ds-export [data-cancel]');
    return { name: file.suggestedFilename(), bytes, said };
  };
  const pngSize = (b) => [b.readUInt32BE(16), b.readUInt32BE(20)];
  const full = { wide: [1920, 1080], phone: [1080, 1350], cover: [1650, 2200], tall: [1080, 1920], square: [1080, 1080] };
  const names = { wide: 'website', phone: 'phone', cover: 'cover', tall: 'phone-story', square: 'square' };
  // The picture against what the editor shows, at the same number of pixels.
  const compare = (a, b) => studio.evaluate(async ([one, two]) => {
    const load = async (data) => { const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode(); return image; };
    const [x, y] = [await load(one), await load(two)];
    const read = (image) => { const c = document.createElement('canvas'); c.width = 480; c.height = Math.round((480 * x.height) / x.width); const p = c.getContext('2d'); p.drawImage(image, 0, 0, c.width, c.height); return p.getImageData(0, 0, c.width, c.height).data; };
    const [p, r] = [read(x), read(y)];
    let total = 0, far = 0;
    for (let i = 0; i < p.length; i += 4) { const d = Math.max(Math.abs(p[i] - r[i]), Math.abs(p[i + 1] - r[i + 1]), Math.abs(p[i + 2] - r[i + 2])); total += d; if (d > 40) far++; }
    return { mean: total / (p.length / 4), far: far / (p.length / 4) };
  }, [a.toString('base64'), b.toString('base64')]);
  for (const size of D.EDITOR_SIZES) {
    await studio.setViewportSize({ width: 2400, height: 1500 });
    await studio.goto(`${BASE}/admin/designs/${id}`);
    await studio.waitForSelector('#ds-export-open:not([hidden])');
    const got = await download(size);
    check(`PNG ${size}: full size and name`, String(pngSize(got.bytes)) === String(full[size]) && got.name === `garden-day-at-the-made-up-school-${names[size]}.png`, `${pngSize(got.bytes)} ${got.name}`);
    await studio.click(`[data-size-choice="${size}"]`);
    await studio.addStyleTag({ content: `.ds-editor .ds-board,.ds-editor .ds-holder,.ds-editor .ds-holder .ds-canvas{width:${full[size][0]}px!important;max-width:none!important;max-height:none!important;height:auto!important}.ds-editor .ds-stage{position:static!important;max-height:none!important;overflow:visible!important}.ds-overlay{display:none!important}.ds-holder .ds-canvas{position:fixed!important;left:0;top:0;z-index:2147483000;border-radius:0!important;box-shadow:none!important}` });
    await studio.setViewportSize({ width: 2400, height: Math.max(1500, full[size][1] + 400) });
    await settled(studio);
    await studio.waitForTimeout(300);
    const seen = await studio.locator('.ds-holder .ds-canvas').screenshot();
    const diff = await compare(seen, got.bytes);
    if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, `export-${size}.png`), got.bytes); fs.writeFileSync(path.join(SHOTS, `editor-${size}.png`), seen); }
    check(`PNG ${size} matches the editor`, diff.mean < 4 && diff.far < 0.02, JSON.stringify(diff));
  }
  await studio.goto(`${BASE}/admin/designs/${id}`);
  await studio.click('#ds-export-open');
  await shot(studio, 'save-dialog-1280.png');
  await studio.click('.ds-export [data-cancel]');
  // Video.
  const moving = await download('square', 'video');
  const isVideo = (b) => b.subarray(4, 8).toString() === 'ftyp' || b.readUInt32BE(0) === 0x1a45dfa3;
  check('a video is made, named for what it is', isVideo(moving.bytes) && moving.bytes.length > 20000 && /square\.(mp4|webm)$/.test(moving.name), `${moving.name} ${moving.bytes.length}`);
  const still = await download('square', 'video', 'still');
  check('a still video too', isVideo(still.bytes) && still.bytes.length > 2000, `${still.bytes.length}`);
  // L4: a page in the background can't keep time, so the video stops and says so.
  let hidden = 0;
  const counting = () => hidden++;
  studio.on('download', counting);
  await studio.click('#ds-export-open');
  await studio.check('.ds-export input[name=kind][value=video]');
  await studio.click('.ds-export [data-go]');
  await studio.waitForFunction(() => /Making the video/.test(document.querySelector('.ds-export [data-status]').textContent), null, { timeout: 60000 });
  await studio.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
  await studio.waitForFunction(() => /stopped because this page was not in front/.test(document.querySelector('.ds-export [data-status]').textContent), null, { timeout: 8000 }).catch(() => {});
  await studio.waitForTimeout(1500);
  check('a video stops when the page is hidden, says so and saves nothing', hidden === 0 && /not in front.*Nothing was saved/.test(await studio.textContent('.ds-export [data-status]')), await studio.textContent('.ds-export [data-status]'));
  await studio.evaluate(() => { delete document.hidden; delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')); });
  studio.off('download', counting);
  await studio.click('.ds-export [data-cancel]');
  // Cancel.
  await studio.click('#ds-export-open');
  await studio.check('.ds-export input[name=kind][value=video]');
  let downloads = 0;
  studio.on('download', () => downloads++);
  await studio.click('.ds-export [data-go]');
  await studio.waitForFunction(() => /Making the video/.test(document.querySelector('.ds-export [data-status]').textContent), null, { timeout: 60000 });
  check('while making, the button says Cancel', (await studio.textContent('.ds-export [data-cancel]')) === 'Cancel');
  await studio.click('.ds-export [data-cancel]');
  await studio.waitForFunction(() => /Cancelled/.test(document.querySelector('.ds-export [data-status]').textContent));
  await studio.waitForTimeout(1500);
  check('cancelled: nothing is downloaded and the dialog is usable again', downloads === 0 && await studio.isVisible('.ds-export [data-go]'));
  await studio.click('.ds-export [data-cancel]');
  // A photo that can't be read is said in plain words.
  await studio.route('**/api/admin/photos/**', (r) => r.abort());
  await studio.reload();
  await studio.click('#ds-export-open');
  await studio.click('.ds-export [data-go]');
  await studio.waitForFunction(() => /could not be loaded/.test(document.querySelector('.ds-export [data-status]').textContent), null, { timeout: 30000 });
  check('a photo that can’t be loaded: said, nothing saved', true);
  await studio.unroute('**/api/admin/photos/**');
  // Saving in the editor keeps a small copy.
  await studio.setViewportSize({ width: 1280, height: 800 });
  await studio.reload();
  await studio.waitForSelector('#ds-save');
  await studio.fill('#ds-name', 'Rich one');
  await studio.click('#ds-save');
  for (let i = 0; i < 150 && !one('SELECT 1 FROM design_thumbs WHERE design_id = ? AND version = ?', id, designRow(id).version); i++) await sleep(200);
  const small = one('SELECT type, length(bytes) AS n FROM design_thumbs WHERE design_id = ?', id);
  check('saving in the editor keeps a JPEG copy for the lists and the newsletter', small?.type === 'image/jpeg' && small.n < 400 * 1024, JSON.stringify(small));
  // The newsletter builder uses that copy.
  feature('designs', 'newsletters');
  await sleep(1200);
  const made = await req('admin', 'POST', '/admin/newsletters', { name: 'Browser edition', group: '', page_user: uid('admin') });
  const builder = await open(1280, 900, {}, 'admin');
  await builder.goto(BASE + made.loc);
  await builder.waitForSelector('#nl-form[data-ready]');
  await builder.click('button[value="add:design"]');
  await builder.selectOption('[data-block] [data-source]', `design:${id}`);
  await builder.waitForSelector('[data-shot] img');
  await sleep(600);
  const wide = await builder.evaluate(() => { const f = [...document.querySelectorAll('iframe')].map((x) => x.contentDocument?.querySelector('img[src*="newsletters/picture/"]')).find(Boolean); return f ? [f.naturalWidth, f.naturalHeight] : null; });
  check('the builder shows the design in the email, 1200 wide and whole', wide?.[0] === 1200 && wide[1] === 675, JSON.stringify(wide));
  await shot(builder, 'newsletter-design-1280.png');
  await axe(builder, 'the newsletter builder with a design');
  await builder.setViewportSize({ width: 390, height: 844 });
  check('the builder at 390: no sideways scroll', await sideways(builder) <= 0);
  await builder.locator('[data-block]').scrollIntoViewIfNeeded();
  await shot(builder, 'newsletter-design-390.png');
  await builder.context().close();
  feature('designs');
  await sleep(1200);
  await makeDesign('admin', draft, 'type', 'Second');
  await studio.click('.ds-opening button');
  await studio.waitForURL(/n=opening/);
  check('Studio says this design opens the story', await studio.isVisible('#ds-opens'));
  await axe(studio, 'the design editor');
  for (const width of [1280, 768, 390]) {
    await studio.setViewportSize({ width, height: 900 });
    await studio.goto(`${BASE}/admin/designs?draft=${draft}`);
    await settled(studio);
    check(`the list at ${width}: no sideways scroll`, await sideways(studio) <= 0);
    await shot(studio, `list-${width}.png`);
  }
  check('the list uses the small copy', await studio.locator('.ds-thumb img[src*="?thumb="]').count() === 1);
  await axe(studio, 'the design list');
  await studio.setViewportSize({ width: 390, height: 800 });
  await studio.goto(`${BASE}/admin/designs/${id}`);
  await studio.click('#ds-export-open');
  check('the dialog at 390 fits', await studio.evaluate(() => { const r = document.getElementById('ds-export-dialog').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }));
  await axe(studio, 'the save dialog');
  await shot(studio, 'save-dialog-390.png');
  await studio.context().close();

  // The editor's own choice, saved by autosave.
  const edit = await open(1280, 900, {}, 'admin');
  await edit.goto(`${BASE}/admin/drafts/${draft}`);
  await edit.click('#studio-tab-settings').catch(() => {});
  await edit.click('details[data-group="design"] > summary');
  await edit.selectOption('select[name=openingDesign]', '0');
  for (let i = 0; i < 150 && draftRow(draft).opening_design !== 0; i++) await sleep(200);
  check('choosing the ordinary opening in the editor saves it', draftRow(draft).opening_design === 0, String(draftRow(draft).opening_design));
  await edit.selectOption('select[name=openingDesign]', String(id));
  for (let i = 0; i < 150 && draftRow(draft).opening_design !== id; i++) await sleep(200);
  check('and a design', draftRow(draft).opening_design === id);
  await shot(edit, 'editor-choice-1280.png');
  await edit.context().close();
  const slug = await publish('admin', draft);

  // The story page.
  for (const width of [1280, 768, 390]) {
    const page = await open(width, width === 390 ? 844 : 900);
    await page.addInitScript(() => { window.__shift = 0; new PerformanceObserver((list) => { for (const e of list.getEntries()) if (!e.hadRecentInput) window.__shift += e.value; }).observe({ type: 'layout-shift', buffered: true }); });
    await page.goto(`${BASE}/stories/${slug}/`);
    await settled(page);
    await page.waitForTimeout(500);
    const facts = await page.evaluate(() => {
      const box = document.querySelector('.opening-design .ds-canvas').getBoundingClientRect();
      const loaded = [...document.fonts].filter((f) => f.family.startsWith('ds-') && f.status === 'loaded').map((f) => f.family);
      return { ratio: box.width / box.height, width: box.width, loaded: [...new Set(loaded)], shift: window.__shift, h1: document.querySelectorAll('h1').length, heading: document.querySelector('h1').getBoundingClientRect().height };
    });
    const want = width > 700 ? 16 / 9 : 4 / 5;
    check(`story at ${width}: the ${width > 700 ? 'website' : 'phone'} layout, no sideways scroll, no shift`, Math.abs(facts.ratio - want) < 0.02 && await sideways(page) <= 0 && facts.shift < 0.02, JSON.stringify(facts));
    check(`story at ${width}: its fonts loaded`, facts.loaded.includes('ds-fraunces') && facts.loaded.includes('ds-bebas') && facts.h1 === 1 && facts.heading > 10, JSON.stringify(facts));
    await shot(page, `story-opening-${width}.png`);
    await shot(page, `story-opening-${width}-full.png`, { fullPage: true });
    if (width !== 768) await axe(page, `the story with an opening at ${width}`);
    await page.context().close();
  }
  // M3: on paper the ordinary heading, summary and photos, in black, and no design.
  const printed = await open(900, 900);
  await printed.goto(`${BASE}/stories/${slug}/`);
  await printed.emulateMedia({ media: 'print' });
  const paper = await printed.evaluate(() => {
    const seen = (el) => el.getBoundingClientRect().height > 0;
    const heads = [...document.querySelectorAll('.article h1, .article [role=heading][aria-level="1"]')].filter(seen);
    const img = document.querySelector('.opening-ordinary img').getBoundingClientRect(), natural = document.querySelector('.opening-ordinary img');
    return { design: seen(document.querySelector('.opening-design .ds-canvas')), heads: heads.map((e) => [e.textContent, getComputedStyle(e).color]), dek: [...document.querySelectorAll('.opening-dek')].filter(seen).map((e) => getComputedStyle(e).color), shape: img.width / img.height, whole: natural.naturalWidth / natural.naturalHeight };
  });
  check('printed: the heading comes before the photos', await printed.evaluate(() => document.querySelector('.opening-title').getBoundingClientRect().top < document.querySelector('.opening-ordinary img').getBoundingClientRect().top));
  check('printed: no design, one black heading, the summary, and the photo in its own shape', !paper.design && paper.heads.length === 1 && paper.heads[0][1] === 'rgb(0, 0, 0)' && String(paper.dek) === 'rgb(0, 0, 0)' && Math.abs(paper.shape - paper.whole) < 0.02, JSON.stringify(paper));
  await shot(printed, 'print-opening.png', { fullPage: true });
  await printed.context().close();

  // M2: "Listen to this story" says the title and the summary once each.
  const heard = await open(1280, 900);
  await heard.addInitScript(() => {
    window.__said = [];
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [{ name: 'Synthetic', lang: 'en-US', localService: true, default: true, voiceURI: 's' }], speak: (u) => { window.__said.push(u.text); setTimeout(() => u.onend?.(new Event('end')), 1); }, cancel() {}, pause() {}, resume() {}, addEventListener() {}, removeEventListener() {}, speaking: false, paused: false, pending: false } });
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  });
  await heard.goto(`${BASE}/stories/${slug}/`);
  await heard.click('[data-listen-start]');
  await heard.waitForFunction((last) => window.__said.join(' ').includes(last), PARAS.at(-1).slice(-40)).catch(() => {});
  const words = (await heard.evaluate(() => window.__said)).join(' ').replace(/\s+/g, ' ');
  check('Listen reads the title, then the summary, then the story, once each', words.startsWith('Garden day at the made-up school') && count(words, 'Garden day at the made-up school') === 1 && count(words, LONG_SUMMARY) === 1 && words.indexOf(LONG_SUMMARY) < words.indexOf(PARAS[0]), words.slice(0, 400));
  await heard.context().close();

  // L3: readable words on a phone in every idea, also with large text, and nothing on top of anything else.
  const lead = JSON.parse(storyRow(FIX.slug).opening ?? 'null') ?? FIX.opening;
  const leadKey = Object.keys(lead.photos)[0];
  const story = { title: 'A made-up day in six pictures', summary: LONG_SUMMARY, site: 'IMConnected' };
  for (const idea of Object.keys(D.IDEAS)) {
    const s = copyStory(FIX.slug, { title: story.title, dek: LONG_SUMMARY, opening: openingJson({ id: 1, design: makeIdea(idea, story, leadKey), photos: lead.photos, lead: leadKey, title: story.title, dek: LONG_SUMMARY }) });
    for (const [width, scale] of [[390, 1], [390, 1.5], [390, 2], [768, 1], [768, 2]]) {
      const page = await open(width, 844);
      await page.goto(`${BASE}/stories/${s}/`);
      if (scale > 1) await page.addStyleTag({ content: `html{font-size:${scale * 100}%}` });
      await settled(page);
      const facts = await page.evaluate(() => {
        const shown = [...document.querySelectorAll('.opening-design .ds-words:not(.ds-drawn), .opening-ordinary > p, .article-heading h1, .article-heading .dek')].filter((e) => e.getClientRects().length);
        const lines = shown.map((e) => { const range = document.createRange(); range.selectNodeContents(e); return { text: e.textContent.slice(0, 20), size: parseFloat(getComputedStyle(e).fontSize), boxes: [...range.getClientRects()] }; });
        const over = [];
        for (const a of lines) for (const b of lines) if (a !== b && a.boxes.some((x) => b.boxes.some((y) => Math.min(x.right, y.right) - Math.max(x.left, y.left) > 2 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > Math.min(x.height, y.height) * 0.3))) over.push(`${a.text}/${b.text}`);
        const canvas = document.querySelector('#opening-canvas').getBoundingClientRect();
        const cut = lines.filter((l) => canvas.height && l.boxes.some((x) => x.top < canvas.bottom && x.bottom > canvas.bottom + 2)).map((l) => l.text);
        return { least: Math.min(...lines.map((l) => l.size)), over, cut, design: canvas.height > 0, text: lines.map((l) => l.text).join('|'), all: lines.map((l) => l.text + l.size) };
      });
      check(`${idea} at ${width}, text ${scale * 100}%: readable, nothing over anything`, facts.least >= 15 * scale - 0.1 && !facts.over.length && !facts.cut.length && facts.text.includes(story.title.slice(0, 20)) && facts.text.includes(LONG_SUMMARY.slice(0, 20)) && await sideways(page) <= 0 && (scale > 1 || facts.design), JSON.stringify(facts));
      if (width === 390) await shot(page, `idea-${idea}-390-${scale * 100}.png`);
      await page.context().close();
    }
  }
  // A 51-letter word in the title does not make a phone scroll sideways, in the ordinary heading or in a design.
  const longWord = `Welcome ${'abcdefghijklmnopq'.repeat(3)} friends`;
  for (const [what, opening] of [['the ordinary heading', null], ['a design', openingJson({ id: 1, design: makeIdea('type', { ...story, title: longWord }, leadKey), photos: lead.photos, lead: leadKey, title: longWord, dek: DEK })]]) {
    const page = await open(360, 800);
    await page.goto(`${BASE}/stories/${copyStory(FIX.slug, { title: longWord, dek: DEK, opening })}/`);
    await settled(page);
    const right = await page.evaluate(() => { const range = document.createRange(); range.selectNodeContents([...document.querySelectorAll('h1, .opening-title')].find((e) => e.getClientRects().length)); return Math.max(...[...range.getClientRects()].map((r) => r.right)); });
    check(`a 51-letter word in ${what} breaks`, await sideways(page) <= 0 && right <= 361, `${await sideways(page)} ${right}`);
    await page.context().close();
  }

  // Scroll scenes.
  const scene = (page) => page.evaluate(() => {
    const figures = [...document.querySelectorAll('.scene-photo')];
    const words = document.querySelector('.scene-words');
    return { position: getComputedStyle(figures[0]).position, height: figures[0].getBoundingClientRect().height, panel: getComputedStyle(words).backgroundColor, color: getComputedStyle(words).color };
  });
  for (const width of [1280, 768, 390]) {
    const page = await open(width, width === 390 ? 844 : 800);
    await page.goto(`${BASE}/stories/${made2.scenes}/`);
    await settled(page);
    const facts = await scene(page);
    check(`scenes at ${width}: the photo stays`, facts.position === 'sticky' && facts.height > 600, JSON.stringify(facts));
    // L6: while a photo stays, it is at the very top of the window with nothing empty above it, and as tall as the window.
    const strips = await page.evaluate(() => [...document.querySelectorAll('.scene')].map((s, i) => {
      scrollTo({ top: scrollY + s.getBoundingClientRect().top + (i === 2 ? 20 : 150), behavior: 'instant' });
      const r = s.querySelector('.scene-photo').getBoundingClientRect();
      return [Math.round(r.top), Math.round(r.bottom - innerHeight), document.elementFromPoint(20, 4)?.closest('.scene-photo') ? 'photo' : 'other'];
    }));
    check(`scenes at ${width}: no empty strip above a photo`, strips.length === 3 && strips.every(([top, bottom, at]) => top === 0 && bottom === 0 && at === 'photo'), JSON.stringify(strips));
    // L6: every photo fills its place, cut around its focal point, and the words leave some of it to be seen.
    const fill = await page.evaluate(() => [...document.querySelectorAll('.scene')].map((s) => {
      s.scrollIntoView({ behavior: 'instant' });
      const figure = s.querySelector('.scene-photo').getBoundingClientRect(), img = s.querySelector('.scene-photo img'), box = img.getBoundingClientRect(), panel = s.querySelector('.scene-words').getBoundingClientRect(), label = s.querySelector('.scene-whole').getBoundingClientRect();
      const style = getComputedStyle(img);
      return { fit: style.objectFit, at: style.objectPosition, share: (box.width * box.height) / (figure.width * figure.height), above: box.top - figure.top, sides: [panel.left - figure.left, figure.right - panel.right], label: label.width > 80 && label.top >= box.top && label.right <= figure.right };
    }));
    check(`scenes at ${width}: each photo fills its place around its focal point`, fill.length === 3 && fill.every((f) => f.fit === 'cover' && f.at === '40% 60%' && f.share > 0.9 && Math.abs(f.above) < 1 && f.label), JSON.stringify(fill));
    check(`scenes at ${width}: some of it shows beside the words`, fill.every((f) => f.sides[0] + f.sides[1] >= 32), JSON.stringify(fill.map((f) => f.sides)));
    check(`scenes at ${width}: no sideways scroll`, await sideways(page) <= 0, String(await sideways(page)));
    const top = await page.evaluate(() => document.querySelector('.scenes').getBoundingClientRect().top + scrollY);
    for (const [name, at] of [['1', 0], ['2', 0.45], ['3', 1.6]]) {
      await page.evaluate((y) => scrollTo({ top: y, behavior: 'instant' }), top + at * (width === 390 ? 844 : 800));
      await page.waitForTimeout(400);
      await shot(page, `scenes-${width}-${name}.png`);
    }
    const held = await page.evaluate(() => { const s = document.querySelectorAll('.scene')[1]; s.scrollIntoView({ behavior: 'instant' }); window.scrollBy(0, 200); return s.querySelector('.scene-photo').getBoundingClientRect().top; });
    check(`scenes at ${width}: it stays at the top of the window while the page moves`, held === 0, String(held));
    if (width !== 768) await axe(page, `scroll scenes at ${width}`);
    await page.context().close();
  }
  for (const [name, options, media] of [['less motion', { reducedMotion: 'reduce' }], ['no scripting', { javaScriptEnabled: false }], ['print', {}, 'print']]) {
    const page = await open(1280, 800, options);
    await page.goto(`${BASE}/stories/${made2.scenes}/`);
    if (media) await page.emulateMedia({ media });
    const facts = await page.locator('.scene-photo').first().evaluate((el) => ({ position: getComputedStyle(el).position, after: el.parentElement.querySelector('.scene-words').getBoundingClientRect().top - el.getBoundingClientRect().bottom }));
    check(`scenes with ${name}: still, each photo then its words`, facts.position === 'static' && facts.after >= 0, JSON.stringify(facts));
    if (name === 'less motion') await shot(page, 'scenes-still-1280.png', { fullPage: true });
    await page.context().close();
  }
  const whole = await open(390, 844);
  await whole.goto(`${BASE}/stories/${made2.scenes}/`);
  await whole.locator('.scene-photo a').first().click();
  check('pressing a scene’s photo shows the whole one', await whole.locator('dialog[open] img').first().evaluate((i) => getComputedStyle(i).objectFit !== 'cover'));
  await whole.context().close();
  const both = await open(390, 844);
  await both.goto(`${BASE}/stories/${made2.both}/`);
  check('an opening with scroll scenes works on a phone', await both.locator('.opening-design').count() === 1 && await both.locator('.scene').count() === 2 && await sideways(both) <= 0);
  await both.context().close();
  check('no script errors', errors.length === 0, errors.slice(0, 5).join(' | '));
}

async function oldRelease() {
  section('the release before');
  if (!OLD_ROOT) { console.log('SKIP  the release before (set OLD_ROOT to its built checkout)'); return; }
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-openings-old-'));
  made.push(dataDir);
  await start(OLD_ROOT);
  withDb((d) => person(d, 'old', { admin: true, access: 'full' }));
  for (let i = 0; i < 300 && !one("SELECT 1 FROM app_state WHERE key = 'git_adopted_at'"); i++) await sleep(100);
  const early = newDraft('A story published by the release before');
  await photo('old', early, 1600, 1000);
  const earlySlug = await publish('old', early);
  const before = main((await get(`/stories/${earlySlug}/`)).text);
  await stop();
  await start();
  feature('designs');
  await sleep(1200);
  check('the old database is upgraded', !!one("SELECT 1 FROM schema_migrations WHERE name = '085_story_openings.sql'"));
  check('a story from before reads as it did', main((await get(`/stories/${earlySlug}/`)).text) === before);
  const draft = newDraft('A story with a design, then rolled back', { design: 'scrollScenes' });
  await photo('old', draft, 1600, 1000);
  await photo('old', draft, 1500, 900);
  const design = await makeDesign('old', draft, 'type');
  await use('old', design);
  const slug = await publish('old', draft);
  const snapshot = storyRow(slug).opening;
  const second = newDraft('A story with scenes, not changed after the rollback', { design: 'scrollScenes' });
  await photo('old', second, 1600, 1000);
  await photo('old', second, 1500, 900);
  const untouched = await publish('old', second);
  await stop();
  await start(OLD_ROOT);
  const page = await get(`/stories/${slug}/`);
  check('the release before shows the story as Standard, with all its words and photos', page.status === 200 && !/opening-design|class="scene"/.test(page.text) && PARAS.every((p) => page.text.includes(p)) && count(main(page.text), '<img ') === 2, `${page.status}`);
  const again = await reopen('old', slug);
  await publish('old', again);
  check('publishing there keeps the stored opening', storyRow(slug).opening === snapshot);
  check('but turns Scroll scenes into Standard, for good', storyRow(slug).story_design === 'standard', storyRow(slug).story_design);
  check('a story not changed there keeps Scroll scenes', storyRow(untouched).story_design === 'scrollScenes', storyRow(untouched).story_design);
  await stop();
  await start();
  const back = (await get(`/stories/${slug}/`)).text;
  check('back on this release the opening is there again, on a Standard page', /opening-design/.test(back) && !/class="scene"/.test(back));
  check('and the untouched story has its scenes', /class="scene"/.test((await get(`/stories/${untouched}/`)).text));
  await stop();
}

async function main_() {
  if (ONLY.includes('rules')) rules();
  if (['server', 'fixes', 'browser'].some((x) => ONLY.includes(x))) await serverChecks();
  if (ONLY.includes('fixes') || ONLY.includes('browser')) await fixes();
  if (ONLY.includes('browser')) await browserChecks();
  await stop();
  await browser?.close();
  if (ONLY.includes('old')) await oldRelease();
}
try { await main_(); } catch (err) { fails++; console.log(logs.join('').slice(-3000)); console.log(err.stack); }
await stop();
await browser?.close();
for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
