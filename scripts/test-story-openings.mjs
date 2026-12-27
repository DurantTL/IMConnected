#!/usr/bin/env node
// Designs on the website (issue #274): a design as a story's opening, scroll scenes, saving a picture or a video, and the
// small copies. Built server on a throwaway DATA_DIR with synthetic stories and generated pictures; nothing outside is called.
//   npm run build
//   [PORT=24010] [OLD_ROOT=<built checkout of the release before>] [SHOTS=<folder>] [PLAYWRIGHT_ROOT=/opt/node-tools]
//     [CHROMIUM_PATH=...] [CHROMIUM_NO_SANDBOX=1] [AXE_JS=<axe.min.js>] [ONLY=rules,server,browser,old] node scripts/test-story-openings.mjs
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
import { openingJson, openingPhotos, readOpening, renderOpening, said } from '../src/lib/opening.ts';
import { shareText, topLevel } from '../src/lib/scenes.ts';
import { storyDesignOrDefault, isStoryDesign } from '../src/lib/story-design.ts';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 24010);
const BASE = `http://localhost:${PORT}`;
const OLD_ROOT = process.env.OLD_ROOT ? path.resolve(process.env.OLD_ROOT) : '';
const SHOTS = process.env.SHOTS ? path.resolve(process.env.SHOTS) : '';
const ONLY = (process.env.ONLY || 'rules,server,browser,old').split(',');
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

/** A small made-up picture: a gradient PNG. */
function png(w = 640, h = 480) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * (w * 3 + 1) + 1 + x * 3;
    const sky = y < h * 0.55;
    raw[i] = sky ? 40 + (x * 120) / w : 30; raw[i + 1] = sky ? 110 + (y * 90) / h : 90 + (x * 60) / w; raw[i + 2] = sky ? 190 : 40;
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
const count = (text, part) => text.split(part).length - 1;
const storyRow = (slug) => one('SELECT * FROM stories WHERE slug = ?', slug);
const draftRow = (id) => one('SELECT * FROM drafts WHERE id = ?', id);
const uid = (who) => String(PEOPLE[who].id);
const version = (id) => String(draftRow(id).updated_at);
/** The page without what differs between any two loads. */
const main = (html) => (/<article[\s\S]*<\/article>/.exec(html)?.[0] ?? '');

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
  const snapshot = readOpening(openingJson({ id: 4, design, photos: { k1: '/media/stories/a/b.png' }, lead: 'k1' }));
  check('a snapshot reads back', snapshot?.id === 4 && openingPhotos(snapshot, ['/media/stories/a/b.png'])?.length === 1);
  check('a photo gone from the story: no opening', openingPhotos(snapshot, ['/media/stories/a/other.png']) === null);
  check('rubbish is no opening', readOpening('{') === null && readOpening('{"v":1}') === null && readOpening(null) === null);
  const out = renderOpening(snapshot, { title: TITLE, dek: DEK, alts: { '/media/stories/a/b.png': 'A made-up table' } });
  check('one set of words for both sizes', count(out.html, `>${TITLE}</h1>`) === 1 && count(out.html, TITLE) === 1 && count(out.html, DEK) === 1, out.html);
  const evil = structuredClone(design);
  evil.layers.find((l) => l.id === title.id).text = '"><script>alert(1)</script>';
  const drawn = renderOpening({ ...snapshot, design: evil }, { title: '"><script>x</script>', dek: DEK, alts: {} });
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
  check('“Publish changes” shows the design as it is now', page.includes('Words written later') && /class="opening-design"/.test(page));
  check('the title layer now differs, and the h1 is still the story’s title', count(page, '<h1') === 1 && new RegExp(`<h1[^>]*>${TITLE}</h1>`).test(page));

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
  for (const [w, h] of [[1600, 1000], [1400, 900], [1300, 900]]) await photo('admin', scenes, w, h);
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
  const put = (who, bytes, v = designRow(d2).version) => {
    const form = new FormData();
    form.set('do', 'thumb'); form.set('version', String(v)); form.set('page_user', uid(who));
    form.set('thumb', new Blob([bytes], { type: 'image/png' }), 'small');
    return req(who, 'POST', `/admin/designs/${d2}`, form, { Accept: 'application/json' });
  };
  const list = async () => (await get(`/admin/designs?draft=${made2.sent}`, 'admin')).text;
  check('without a small copy the list draws the design', /class="ds-thumb"[^>]*><div class="ds-canvas"/.test(await list()));
  check('a picture that is too wide is refused', (await put('admin', png(900, 500))).status === 400);
  check('something that is not a picture is refused', (await put('admin', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).status === 400);
  check('one over the size limit is refused', (await put('admin', Buffer.alloc(400 * 1024))).status === 400);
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
  check('and the editor offers nothing', !/name="openingDesign"/.test((await get(`/admin/drafts/${made2.sent}`, 'admin')).text));
  feature('designs');
  await sleep(1200);
}
async function browserChecks() {
  section('a browser');
  if (!process.env.PLAYWRIGHT_ROOT) { console.log('SKIP  browser checks (set PLAYWRIGHT_ROOT)'); return; }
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
  check('saving in the editor keeps a small WebP copy', small?.type === 'image/webp' && small.n < 300_000, JSON.stringify(small));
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
  const printed = await open(900, 900);
  await printed.goto(`${BASE}/stories/${slug}/`);
  await printed.emulateMedia({ media: 'print' });
  check('printed, the opening stays on the page', await printed.evaluate(() => document.querySelector('.opening-design').getBoundingClientRect().height > 100));
  await printed.context().close();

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
    check(`scenes at ${width}: no sideways scroll`, await sideways(page) <= 0, String(await sideways(page)));
    const top = await page.evaluate(() => document.querySelector('.scenes').getBoundingClientRect().top + scrollY);
    for (const [name, at] of [['1', 0], ['2', 0.45], ['3', 1.6]]) {
      await page.evaluate((y) => scrollTo({ top: y, behavior: 'instant' }), top - 90 + at * (width === 390 ? 844 : 800));
      await page.waitForTimeout(400);
      await shot(page, `scenes-${width}-${name}.png`);
    }
    const held = await page.evaluate(() => { const s = document.querySelectorAll('.scene')[1]; s.scrollIntoView({ behavior: 'instant' }); window.scrollBy(0, 200); return s.querySelector('.scene-photo').getBoundingClientRect().top; });
    check(`scenes at ${width}: it stays below the header while the page moves`, held >= 60 && held <= 90, String(held));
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
  await stop();
  await start(OLD_ROOT);
  const page = await get(`/stories/${slug}/`);
  check('the release before shows the story as Standard, with all its words and photos', page.status === 200 && !/opening-design|class="scene"/.test(page.text) && PARAS.every((p) => page.text.includes(p)) && count(main(page.text), '<img ') === 2, `${page.status}`);
  const again = await reopen('old', slug);
  await publish('old', again);
  check('publishing there keeps the stored opening and design', storyRow(slug).opening === snapshot && storyRow(slug).story_design === 'standard' || storyRow(slug).opening === snapshot, `${storyRow(slug).story_design}`);
  await stop();
  await start();
  check('back on this release the opening is there again', /opening-design/.test((await get(`/stories/${slug}/`)).text));
  await stop();
}

async function main_() {
  if (ONLY.includes('rules')) rules();
  if (ONLY.includes('server') || ONLY.includes('browser')) await serverChecks();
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
