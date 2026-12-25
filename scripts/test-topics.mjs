#!/usr/bin/env node
// Issue #190: topics and story series. Starts the BUILT server against a throwaway DATA_DIR with invented stories, topics and
// series (no real names, no email sent, no network). With MAIN_DIR=<a built checkout of the release before this one> it also
// proves a story with no topic or series renders the same <main> (related stories included) and the same feeds, and rolls
// back to that release and forward again.
//   npm run build
//   PORT=5650 [MAIN_DIR=<folder>] [SHOTS=<folder>] [PLAYWRIGHT_ROOT=<folder>] [CHROMIUM_PATH=<browser>] [CHROMIUM_NO_SANDBOX=1] [AXE_JS=<axe.min.js>] node scripts/test-topics.mjs
// Without Playwright the browser checks are skipped; without MAIN_DIR the comparison and rollback are skipped (both say so).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import * as P from '../src/lib/permissions.ts';
import { tagNameKey, partNumber, tagIds } from '../src/lib/topic-rules.ts';
import { choiceDroppedText } from '../src/lib/link-choice.ts';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 5650);
const BASE = `http://localhost:${PORT}`;
const MAIN_DIR = process.env.MAIN_DIR ? path.resolve(process.env.MAIN_DIR) : '';
const SHOTS = process.env.SHOTS ? path.resolve(process.env.SHOTS) : '';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-topics-'));
const AGENT_TOKEN = 'synthetic-agent-token-' + 'z'.repeat(32);
const PUBLISH_TOKEN = 'synthetic-publish-' + 'p'.repeat(40);
let fails = 0, passes = 0;
const check = (name, ok, extra = '') => { if (ok) passes++; else fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + String(extra).slice(0, 600)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => createHash('sha256').update(b).digest('hex');

// ================= data: seeded before any server opens it =================
const open = () => openDatabase(scratch);
const q = (sql, ...a) => { const d = open(); try { return d.prepare(sql).all(...a); } finally { d.close(); } };
const one = (sql, ...a) => q(sql, ...a)[0];
const run = (sql, ...a) => { const d = open(); try { return d.prepare(sql).run(...a); } finally { d.close(); } };
const now = Date.now() - 100_000;
const COOKIES = {};
let tick = 0;
const story = (slug, over = {}) => {
  const o = { title: 'Synthetic ' + slug.replace(/-/g, ' '), section: 'news', area: 'churches', date: '2026-09-01', status: 'live', body: 'A made-up paragraph about a made-up picnic.', ...over };
  run("INSERT INTO stories (slug, title, dek, section, area, author, date, body, status, source, published_at, updated_at, draft, featured) VALUES (?, ?, 'A made-up summary.', ?, ?, 'Jordan Avery', ?, ?, ?, 'editor', ?, ?, 0, 0)",
    slug, o.title, o.section, o.area, o.date, o.body, o.status, now + tick, now + tick++);
};
{
  // The database as the release before this one leaves it, so migration 055 meets real rows.
  const d = open();
  runMigrations(d, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')).filter((m) => m.name < '054'));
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
story('2026-09-03-choir', { date: '2026-09-03' });
story('2026-09-04-garden', { date: '2026-09-04' });
story('2026-09-05-walk', { date: '2026-09-05' });
story('2026-08-01-lantern', { date: '2026-08-01', section: 'features', area: null });

// ================= servers =================
const logs = [];
let server;
async function start(dir = ROOT) {
  server = spawn(process.execPath, [path.join(dir, 'dist/server/entry.mjs')], { cwd: dir, env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: scratch, SITE_URL: BASE, AUTH_SECRET: 'synthetic-topics-secret-' + 'x'.repeat(40), TRUST_PROXY: 'true', RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', PUBLISH_TOKEN, AGENT_API_TOKEN: AGENT_TOKEN, TURNSTILE_SECRET_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => logs.push(String(d)));
  server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { if ((await fetch(BASE + '/admin/login')).status === 200) return; } catch { /* starting */ } await sleep(100); }
  throw new Error('the server did not start: ' + logs.join('').slice(-2000));
}
async function stop() { if (!server) return; const done = new Promise((r) => server.once('exit', r)); server.kill(); await done; server = undefined; }
const cookieOf = (who) => (who ? { Cookie: COOKIES[who].cookie } : {});
const get = async (u, who = null) => { const r = await fetch(BASE + u, { redirect: 'manual', headers: cookieOf(who) }); return { status: r.status, text: await r.text(), headers: r.headers, loc: r.headers.get('location') ?? '' }; };
const send = async (u, body, { who = 'admin', accept, headers = {} } = {}) => {
  const r = await fetch(BASE + u, { method: 'POST', redirect: 'manual', headers: { Origin: BASE, ...cookieOf(who), ...(accept ? { Accept: accept } : {}), ...headers }, body });
  return { status: r.status, text: await r.text(), loc: r.headers.get('location') ?? '' };
};
const form = (fields) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) for (const x of [].concat(v)) if (x !== undefined) f.append(k, x); return f; };
const main = (html) => html.match(/<main[\s\S]*<\/main>/)?.[0] ?? '';
const feed = (text) => text.replace(/"generated": "[^"]*"/, '').replace(/<lastBuildDate>[^<]*<\/lastBuildDate>/, '');
const rows = (html) => [...main(html).matchAll(/class="card[^"]*" href="\/stories\/([^"/]+)\/"/g)].map((m) => m[1]);
/** The slugs in the block under a story ("Related stories" or "More in"), in order. */
const relatedOf = async (slug) => { const h = (await get(`/stories/${slug}/`)).text; return [...(main(h).split('</article>')[1] ?? '').matchAll(/href="\/stories\/([^"/]+)\/"/g)].map((m) => m[1]); };
const heading = (html) => (main(html).split('</article>')[1] ?? '').match(/<h2[^>]*>([^<]*)<\/h2>/)?.[1];
const partLine = (html) => main(html).match(/<p class="article-series">([\s\S]*?)<\/p>/)?.[1].replace(/<[^>]+>/g, '').trim() ?? '';
const topicLinks = (html) => [...(main(html).match(/<div class="story-topics">[\s\S]*?<\/div>/)?.[0] ?? '').matchAll(/href="\/topics\/([^"/]+)\/"/g)].map((m) => m[1]);
const storyRow = (slug) => one('SELECT * FROM stories WHERE slug = ?', slug);
const draftRow = (id) => one('SELECT * FROM drafts WHERE id = ?', id);
const topicRow = (id) => one('SELECT * FROM topics WHERE id = ?', id);
const addTag = async (name, kind = 'topic', over = {}, who = 'admin') => {
  const r = await send(`/admin/topics?add=${kind}`, form({ page_user: String(COOKIES[who].id), name, ...over }), { who });
  return Number(/topics\/(?:series\/)?(\d+)/.exec(r.loc)?.[1] ?? 0);
};
const saveTag = (id, fields = {}, { kind = 'topic', who = 'admin' } = {}) => {
  const c = one(`SELECT * FROM ${kind === 'topic' ? 'topics' : 'series'} WHERE id = ?`, id);
  return send(kind === 'topic' ? `/admin/topics/${id}` : `/admin/topics/series/${id}`, form({ page_user: String(COOKIES[who].id), version: String(c.updated_at), action: 'save', name: c.name, description: c.description, ...(c.hidden ? { hidden: '1' } : {}), ...fields }), { who });
};
/** The editor form as the page would post it for a draft: its text fields, plus what the test gives. */
const editorFields = (id, over = {}) => {
  const d = draftRow(id);
  return form({ version: String(d.updated_at), title: d.title, dek: d.dek, section: d.section, area: d.area, author: d.author, authorTitle: d.author_title, church: d.church, date: d.date, photoCredit: d.photo_credit, body: d.body, ...over });
};
const saveDraft = async (id, over, who = 'editor') => { const r = await send(`/api/admin/drafts/${id}/save`, editorFields(id, over), { who, accept: 'application/json' }); try { r.json = JSON.parse(r.text); } catch { r.json = {}; } return r; };
const publish = (id, who = 'editor') => send(`/api/admin/drafts/${id}/publish`, form({ version: String(draftRow(id).updated_at) }), { who });
async function newDraft(title, over = {}, who = 'editor') {
  const r = await send('/api/admin/drafts/new', form({ kind: 'story' }), { who });
  const id = Number(/drafts\/(\d+)/.exec(r.loc)?.[1] ?? 0);
  const saved = await saveDraft(id, { title, author: 'Jordan Avery', section: 'news', area: 'churches', body: 'A made-up paragraph about a made-up picnic.', ...over }, who);
  if (saved.status !== 200) throw new Error(`could not prepare a draft: ${saved.status} ${saved.text}`);
  return id;
}
async function editLive(slug, who = 'editor') {
  const r = await send('/api/admin/stories/edit', form({ slug }), { who });
  const id = Number(/drafts\/(\d+)/.exec(r.loc)?.[1] ?? 0);
  if (!id) throw new Error(`could not open ${slug} for editing: ${r.status} ${r.loc}`);
  return id;
}
/** Put topics / a series on a live story the way an editor does: edit live, save, publish. */
async function tagStory(slug, { topics = [], series = 0, part = '' } = {}) {
  const id = await editLive(slug);
  const s = await saveDraft(id, { topicsWas: '', topic: topics.map(String), seriesWas: '', seriesPartWas: '', series: series ? String(series) : '', seriesPart: String(part) });
  if (s.status !== 200) throw new Error(`save ${slug}: ${s.status} ${s.text}`);
  const p = await publish(id);
  if (!/n=published/.test(p.loc)) throw new Error(`publish ${slug}: ${p.loc}`);
  return id;
}
const ids = (json) => tagIds(json ?? '[]');

let browser;
try {
  // ================= pure rules =================
  {
    check('names: case, spacing and Unicode form make no second entry', tagNameKey('Camp Meeting') === tagNameKey('  camp  MEETING ') && tagNameKey('Café') === tagNameKey('Café') && tagNameKey('ﬁnance') === tagNameKey('Finance') && tagNameKey('Camp Meeting') === tagNameKey('Campmeeting') && tagNameKey('Camp') !== tagNameKey('Camps'));
    check('part numbers: 1 to 99, blank, or refused', partNumber('1') === 1 && partNumber('99') === 99 && partNumber('') === null && [ '0', '100', '-1', '1.5', 'x', '01'].every((v) => partNumber(v) === undefined));
    check('ids: whole positive numbers once each', tagIds('[3,1,3,0,-2,"x"]').join() === '1,3' && tagIds('2,2,5').join() === '2,5' && tagIds('[broken').length === 0);
    const admin = { id: 1, role: 'admin' }, editor = { id: 2, role: 'editor', access: 'full' }, section = { id: 3, role: 'editor', access: 'section', sections: ['news'] }, writer = { id: 4, role: 'editor', access: 'contributor' };
    check('who: administrators and Editors manage topics, nobody else', P.can(admin, 'topic.manage') && P.can(editor, 'topic.manage') && !P.can(section, 'topic.manage') && !P.can(writer, 'topic.manage'));
    for (const p of ['/admin/topics', '/admin/topics/1', '/admin/topics/1/merge', '/admin/topics/series/1']) check(`who: a contributor and a section editor cannot reach ${p}`, !P.mayReachPath(writer, p) && !P.mayReachPath(section, p) && P.mayReachPath(editor, p));
    check('a refused choice reads the same whatever the cause', choiceDroppedText('topics', false) === 'Your choice of topics was not saved. Ask an Editor to set them.');
  }

  // ================= the release before =================
  const COMPARE = ['/stories/2026-09-01-picnic/', '/stories/2026-09-04-garden/', '/stories/2026-08-01-lantern/', '/', '/news/', '/news/churches/'];
  const before = {};
  if (MAIN_DIR) {
    await start(MAIN_DIR);
    for (const u of COMPARE) before[u] = main((await get(u)).text);
    before.json = (await get('/stories.json')).text;
    before.rss = (await get('/rss.xml')).text;
    before.search = (await get('/api/search?q=picnic')).text;
    await stop();
    check('main build: the pages to compare with were read', COMPARE.every((u) => before[u].length > 100));
  } else console.log('SKIP  comparison with and rollback to the release before (set MAIN_DIR to its built checkout)');

  const stored = () => JSON.stringify(q('SELECT slug, title, date, body, updated_at, edited_at, published_at, status, rev FROM stories ORDER BY slug'));
  const untouched = stored();
  await start();
  check('migration 055 applied to a database with stories, and rewrote none of them', q("SELECT name FROM schema_migrations WHERE name LIKE '055%'").length === 1 && q("SELECT COUNT(*) n FROM stories WHERE topics = '[]' AND series_id IS NULL")[0].n === 6 && stored() === untouched);
  check('both lists start empty: nothing is seeded', q('SELECT (SELECT COUNT(*) FROM topics) + (SELECT COUNT(*) FROM series) AS n')[0].n === 0);
  if (MAIN_DIR) {
    for (const u of COMPARE) { const after = main((await get(u)).text); check(`no topics or series: <main> of ${u} (related stories included) is byte for byte the release before`, after === before[u], `${after.length} ${before[u].length}`); }
    check('stories.json, rss.xml and search are byte for byte the release before', feed((await get('/stories.json')).text) === feed(before.json) && feed((await get('/rss.xml')).text) === feed(before.rss) && (await get('/api/search?q=picnic')).text === before.search);
  }

  // ================= managing the lists =================
  let r = await get('/admin/topics', 'editor');
  check('the dashboard page lists nothing yet', r.status === 200 && /Topics \(0\)/.test(r.text) && /Story series \(0\)/.test(r.text));
  for (const who of ['writer', 'section']) {
    check(`${who} cannot open the lists`, (await get('/admin/topics', who)).status === 403);
    const add = await send('/admin/topics?add=topic', form({ name: 'Made up by ' + who }), { who });
    check(`${who} cannot create`, add.status === 403 && q('SELECT COUNT(*) n FROM topics')[0].n === 0, add.status);
  }
  r = await send('/admin/topics?add=topic', form({ page_user: String(COOKIES.admin.id), name: 'Secret typed by another person' }), { who: 'editor' });
  check('page_user: a mix-up saves nothing and does not show the typed text', r.status === 409 && /Someone else is signed in/.test(r.text) && !r.text.includes('Secret typed by another person') && q('SELECT COUNT(*) n FROM topics')[0].n === 0, r.status);
  const service = await addTag('Community Service');
  const prayer = await addTag('Prayer <b>&amp; "study"</b>', 'topic', { description: '<img src=x onerror=alert(1)> Made-up description.' });
  const music = await addTag('Music');
  const outreach = await addTag('Outreach');
  const health = await addTag('Health');
  const gardens = await addTag('Gardens');
  check('topics created, with addresses', service > 0 && topicRow(service).slug === 'community-service' && topicRow(music).slug === 'music');
  for (const dup of ['community service', '  COMMUNITY   SERVICE ', 'CommunityService', 'Ｃｏｍｍｕｎｉｔｙ Service']) {
    r = await send('/admin/topics?add=topic', form({ page_user: String(COOKIES.admin.id), name: dup }));
    check(`duplicate refused: ${JSON.stringify(dup)}`, r.status === 400 && /already a topic with that name/.test(r.text) && q('SELECT COUNT(*) n FROM topics')[0].n === 6, r.status);
  }
  r = await saveTag(music, { name: 'community SERVICE' });
  check('renaming onto another name is refused too', r.status === 400 && topicRow(music).name === 'Music');
  r = await saveTag(music, { name: 'Music and singing' });
  check('a rename keeps the address', r.status === 303 && topicRow(music).name === 'Music and singing' && topicRow(music).slug === 'music');
  const stale = String(topicRow(music).updated_at);
  await saveTag(music, { name: 'Music' });
  r = await saveTag(music, { version: stale, name: 'Typed on an old tab' });
  check('409: the typed text and the old version stay', r.status === 409 && r.text.includes('value="Typed on an old tab"') && r.text.includes(`name="version" value="${stale}"`) && topicRow(music).name === 'Music', r.status);
  const throwaway = await addTag('Throwaway');
  await send(`/admin/topics/${throwaway}`, form({ page_user: String(COOKIES.admin.id), version: String(topicRow(throwaway).updated_at), action: 'delete' }));
  const again = await addTag('Throwaway');
  check('a deleted address is never given out again', !topicRow(throwaway) && topicRow(again).slug === 'throwaway-2', topicRow(again)?.slug);
  run('DELETE FROM topics WHERE id = ?', again);
  const harvest = await addTag('Harvest Journey', 'series', { description: 'A made-up series in a few parts.' });
  const other = await addTag('Other Journey', 'series');
  check('series created', harvest > 0 && one('SELECT slug FROM series WHERE id = ?', harvest).slug === 'harvest-journey' && other > 0);
  check('an entry with no story has no public page, and the 404 is not kept', (await get('/topics/community-service/')).status === 404 && (await get('/series/harvest-journey/')).headers.get('cache-control') === 'no-store');

  // ================= the editor =================
  const d1 = await newDraft('Synthetic tagged story');
  r = await get(`/admin/drafts/${d1}`, 'editor');
  check('the editor lists topics and series', /name="topic" value="\d+"/.test(r.text) && /<select form="draft-form" name="series"/.test(r.text) && !/<b>&amp;/.test(r.text));
  let s = await saveDraft(d1, { topicsWas: '', topic: [service, prayer].map(String), seriesWas: '', seriesPartWas: '', series: String(harvest), seriesPart: '2' });
  check('a save stores up to five topics, one series and its part', s.status === 200 && ids(draftRow(d1).topics).join() === [service, prayer].sort((a, b) => a - b).join() && draftRow(d1).series_id === harvest && draftRow(d1).series_part === 2, s.text);
  s = await saveDraft(d1, { title: 'Synthetic tagged story, edited by an older page' });
  check('a form without the fields keeps them', ids(draftRow(d1).topics).length === 2 && draftRow(d1).series_id === harvest && draftRow(d1).series_part === 2);
  const six = [service, prayer, music, outreach, health, gardens].map(String);
  s = await saveDraft(d1, { topicsWas: `${service},${prayer}`, topic: six });
  check('six topics are refused', s.status === 400 && /up to five/.test(s.json.error) && ids(draftRow(d1).topics).length === 2, s.text);
  for (const bad of ['0', '100', 'two']) {
    s = await saveDraft(d1, { seriesWas: String(harvest), seriesPartWas: '2', series: String(harvest), seriesPart: bad });
    check(`part ${bad} is refused`, s.status === 400 && /1 to 99/.test(s.json.error) && draftRow(d1).series_part === 2, s.text);
  }
  s = await saveDraft(d1, { topicsWas: `${service},${prayer}`, topic: [], seriesWas: String(harvest), seriesPartWas: '2', series: '', seriesPart: '2' });
  check('...and a removed series is not called unsaved, whatever number is still in the part box', s.json.series.refused !== true && s.json.topics.refused !== true, s.text);
  check('explicit empty clears both', s.status === 200 && draftRow(d1).topics === '[]' && draftRow(d1).series_id === 0 && draftRow(d1).series_part === null, s.text);
  s = await saveDraft(d1, { topicsWas: '', topic: [String(music), '999999'], seriesWas: '', seriesPartWas: '', series: String(other), seriesPart: '' });
  check('a blank part takes the next number; a forged id is left out and said', s.status === 200 && ids(draftRow(d1).topics).join() === String(music) && draftRow(d1).series_id === other && draftRow(d1).series_part === 1 && s.json.topics.refused === true && s.json.series.part === '1', s.text);
  s = await saveDraft(d1, { seriesWas: '', seriesPartWas: '', series: '999999', seriesPart: '' });
  check('a forged series is left out and said', s.json.series.refused === true && draftRow(d1).series_id === other);
  s = await saveDraft(d1, { seriesWas: String(other), seriesPartWas: '1', series: '', seriesPart: '' });
  s = await saveDraft(d1, { seriesWas: '', seriesPartWas: '', series: '', seriesPart: '4' });
  check('a part number without a series is not stored, and that is said', s.json.series.refused === true && draftRow(d1).series_id === 0 && draftRow(d1).series_part === null, s.text);
  await saveDraft(d1, { seriesWas: '', seriesPartWas: '', series: String(other), seriesPart: '7' });
  s = await saveDraft(d1, { seriesWas: String(other), seriesPartWas: '7', series: '', seriesPart: '9' });
  check('a new part number typed while removing the series is said to be left out', s.json.series.refused === true && draftRow(d1).series_id === 0, s.text);
  await saveDraft(d1, { seriesWas: '', seriesPartWas: '', series: String(other), seriesPart: '7' });
  r = await send(`/api/admin/drafts/${d1}/save`, editorFields(d1, { seriesWas: String(other), seriesPartWas: '7', series: '', seriesPart: '7' }), { who: 'editor', accept: 'text/html' });
  check('without JavaScript a removed series is simply saved', /n=saved(&|$)/.test(r.loc) && !/dropped/.test(r.loc) && draftRow(d1).series_id === 0, r.loc);
  r = await send(`/api/admin/drafts/${d1}/save`, editorFields(d1, { topicsWas: String(music), topic: [String(music), '999999'] }), { who: 'editor', accept: 'text/html' });
  check('without JavaScript the refusal comes back with the redirect', /n=saved_choice_dropped/.test(r.loc) && /dropped=topics/.test(r.loc) && /data-topics-note[^>]*>Your choice of topics was not saved/.test((await get(r.loc, 'editor')).text), r.loc);

  // ---- hidden entries ----
  const hiddenTopic = await addTag('Quiet Planning');
  await saveTag(hiddenTopic, { hidden: '1' });
  const hiddenSeries = await addTag('Quiet Series', 'series');
  await saveTag(hiddenSeries, { hidden: '1' }, { kind: 'series' });
  const mine = await newDraft('Synthetic writer story', {}, 'writer');
  // An Editor put a hidden topic and series on it earlier.
  run('UPDATE drafts SET topics = ?, series_id = ?, series_part = 3 WHERE id = ?', JSON.stringify([hiddenTopic, music].sort((a, b) => a - b)), hiddenSeries, mine);
  r = await get(`/admin/drafts/${mine}`, 'writer');
  if (process.env.DEBUG) console.log(r.text.match(/.{60}Quiet.{60}/g), r.text.match(/name="(topicsWas|seriesWas|seriesPartWas)"[^>]*>/g));
  check('a Contributor is shown nothing about a hidden topic or series', r.status === 200 && !/Quiet/.test(r.text) && new RegExp(`name="topicsWas" value="${music}"`).test(r.text) && /name="seriesWas" value(="")?>/.test(r.text) && /name="seriesPartWas" value(="")?>/.test(r.text));
  s = await saveDraft(mine, { topicsWas: String(music), topic: [String(music), String(service)], seriesWas: '', seriesPartWas: '', series: '', seriesPart: '' }, 'writer');
  check('their save keeps what they cannot see, and hints at nothing', s.status === 200 && ids(draftRow(mine).topics).join() === [hiddenTopic, music, service].sort((a, b) => a - b).join() && draftRow(mine).series_id === hiddenSeries && draftRow(mine).series_part === 3 && !s.json.topics.refused && !s.json.series.refused && !/Quiet/.test(s.text), s.text);
  s = await saveDraft(mine, { seriesWas: '', seriesPartWas: '', series: String(harvest), seriesPart: '1' }, 'writer');
  check('a series they cannot see is never replaced; the refusal is said', s.json.series.refused === true && draftRow(mine).series_id === hiddenSeries && !/Quiet/.test(s.text), s.text);
  s = await saveDraft(mine, { topicsWas: `${music},${service}`, topic: [music, service, prayer, outreach, health].map(String) }, 'writer');
  check('the limit of five counts the hidden one, and says that a choice was not saved', s.json.topics.refused === true && ids(draftRow(mine).topics).length === 5 && ids(draftRow(mine).topics).includes(hiddenTopic) && !/Quiet/.test(s.text), draftRow(mine).topics);
  s = await saveDraft(mine, { topicsWas: '', topic: [String(hiddenTopic)] }, 'writer');
  check('posting a hidden id reads like any unknown one', s.json.topics.refused === true && s.json.topics.note === choiceDroppedText('topics', false), s.json.topics?.note);

  // ---- revisions ----
  const d2 = await newDraft('Synthetic revision story');
  await saveDraft(d2, { topicsWas: '', topic: [String(service)], seriesWas: '', seriesPartWas: '', series: String(harvest), seriesPart: '5' });
  await saveDraft(d2, { topicsWas: String(service), topic: [], seriesWas: String(harvest), seriesPartWas: '5', series: '', seriesPart: '' });
  const revs = () => q('SELECT id, payload FROM draft_revisions WHERE draft_id = ? ORDER BY id', d2).map((v) => ({ id: v.id, fields: JSON.parse(v.payload).fields, payload: JSON.parse(v.payload) }));
  const restore = (rev) => fetch(`${BASE}/api/admin/drafts/${d2}/revisions`, { method: 'POST', headers: { Origin: BASE, ...cookieOf('editor'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ version: String(draftRow(d2).updated_at), revisionId: String(rev) }) }).then((x) => x.status);
  const tagged = revs().find((v) => v.fields.seriesId === harvest);
  check('a saved version holds the topics and series', !!tagged && tagged.fields.topics.join() === String(service) && tagged.fields.seriesPart === 5);
  await restore(tagged.id);
  check('restoring it brings them back', ids(draftRow(d2).topics).join() === String(service) && draftRow(d2).series_id === harvest && draftRow(d2).series_part === 5);
  const aged = revs().at(-1);
  run('UPDATE draft_revisions SET payload = ? WHERE id = ?', (() => { const p = aged.payload; delete p.fields.topics; delete p.fields.seriesId; delete p.fields.seriesPart; p.fields.title = 'From before topics'; return JSON.stringify(p); })(), aged.id);
  await restore(aged.id);
  check('restoring a version from before topics keeps them', draftRow(d2).title === 'From before topics' && ids(draftRow(d2).topics).join() === String(service) && draftRow(d2).series_id === harvest && draftRow(d2).series_part === 5);

  // ================= public pages =================
  await tagStory('2026-09-01-picnic', { topics: [service, music], series: harvest, part: 1 });
  await tagStory('2026-09-02-bake-sale', { topics: [service], series: harvest, part: 3 });
  await tagStory('2026-09-03-choir', { topics: [music], series: harvest, part: 7 });
  await tagStory('2026-08-01-lantern', { topics: [service, music] });
  await tagStory('2026-09-04-garden', { topics: [prayer, hiddenTopic] });
  check('publishing writes them to the story; the draft follows the story again', ids(storyRow('2026-09-01-picnic').topics).length === 2 && storyRow('2026-09-01-picnic').series_part === 1 && one("SELECT COUNT(*) n FROM drafts WHERE slug = '2026-09-01-picnic' AND topics IS NULL AND series_id IS NULL").n === 1);
  let page = await get('/stories/2026-09-02-bake-sale/');
  check('a story shows “Part 2 of 3” by place, not by the typed number', partLine(page.text) === 'Part 2 of 3 in Harvest Journey', partLine(page.text));
  check('previous and next parts are linked', /class="series-prev" href="\/stories\/2026-09-01-picnic\/"/.test(page.text) && /class="series-next" href="\/stories\/2026-09-03-choir\/"/.test(page.text));
  check('topics are links', topicLinks(page.text).join() === 'community-service');
  check('a hidden topic is not on the story', topicLinks((await get('/stories/2026-09-04-garden/')).text).length === 1 && !(await get('/stories/2026-09-04-garden/')).text.includes('Quiet'));
  r = await get('/topics/community-service/');
  check('a topic page lists live stories newest first', r.status === 200 && rows(r.text).join() === '2026-09-02-bake-sale,2026-09-01-picnic,2026-08-01-lantern', rows(r.text).join());
  check('topic page: canonical, title, description, breadcrumb, cache', /<link rel="canonical" href="[^"]+\/topics\/community-service\/">/.test(r.text) && /<title>Community Service \| /.test(r.text) && /<meta name="description" content="Stories about Community Service\.">/.test(r.text) && /aria-label="Breadcrumb"/.test(main(r.text)) && (await get('/topics/community-service/')).headers.get('x-page-cache') === 'hit');
  r = await get('/series/harvest-journey/');
  check('a series page lists parts in order with their place', rows(r.text).join() === '2026-09-01-picnic,2026-09-02-bake-sale,2026-09-03-choir' && /Part 1 of 3[\s\S]*Part 2 of 3[\s\S]*Part 3 of 3/.test(main(r.text)), rows(r.text).join());
  const prayerSlug = topicRow(prayer).slug;
  r = await get(`/topics/${prayerSlug}/`);
  if (process.env.DEBUG) console.log(r.text.match(/.{60}(<img src=x|<b>&).{40}/g));
  check('names and descriptions are escaped on output', r.status === 200 && !/<img src=x|<b>&/.test(main(r.text)) && main(r.text).includes('&lt;img src=x'), prayerSlug);
  for (const u of ['/topics/nothing/', '/topics/health/', `/topics/${topicRow(hiddenTopic).slug}/`, '/topics/UPPER/', '/topics/community-service/page/9/', '/series/other-journey/', '/series/quiet-series/']) {
    const x = await get(u);
    check(`404 and never kept: ${u}`, x.status === 404 && x.headers.get('cache-control') === 'no-store', `${x.status} ${x.headers.get('cache-control')}`);
  }
  r = await get('/topics/community-service/page/1/');
  check('page 1 lives at the plain address', r.status === 301 && r.loc === '/topics/community-service/', r.loc);

  // ---- related ----
  let rel = await relatedOf('2026-09-02-bake-sale');
  check('related: the same series first (next part, then earlier), then shared topics; no repeats or self', rel.join() === '2026-09-03-choir,2026-09-01-picnic,2026-08-01-lantern', rel.join());
  check('related: the heading does not claim the section then', heading((await get('/stories/2026-09-02-bake-sale/')).text) === 'Related stories');
  rel = await relatedOf('2026-08-01-lantern');
  check('related: more shared topics come first', rel[0] === '2026-09-01-picnic' && !rel.includes('2026-08-01-lantern') && new Set(rel).size === rel.length, rel.join());
  rel = await relatedOf('2026-09-05-walk');
  check('a story with no topics or series keeps the section heading and the newest of its section', rel.join() === '2026-09-04-garden,2026-09-03-choir,2026-09-02-bake-sale' && heading((await get('/stories/2026-09-05-walk/')).text) === 'More in News', rel.join());

  // ---- ties, unpublished parts, the warning, cache ----
  const tie = await editLive('2026-09-03-choir');
  s = await saveDraft(tie, { seriesWas: String(harvest), seriesPartWas: '7', series: String(harvest), seriesPart: '3' });
  check('two live parts with one number: the editor is warned', /Another live story is also part 3/.test(s.json.series.note), s.json.series?.note);
  await publish(tie);
  check('ties are ordered by date, earlier first', rows((await get('/series/harvest-journey/')).text).join() === '2026-09-01-picnic,2026-09-02-bake-sale,2026-09-03-choir' && partLine((await get('/stories/2026-09-03-choir/')).text).startsWith('Part 3 of 3'));
  run("UPDATE stories SET date = '2026-08-15', rev = rev + 1 WHERE slug = '2026-09-03-choir'");
  await saveTag(harvest, { description: 'A made-up series in several parts.' }, { kind: 'series' });
  check('…and a changed date changes that order', rows((await get('/series/harvest-journey/')).text).join() === '2026-09-01-picnic,2026-09-03-choir,2026-09-02-bake-sale');
  const picnicDraft = one("SELECT id FROM drafts WHERE slug = '2026-09-01-picnic'").id;
  await send('/api/admin/stories/unpublish', form({ slug: '2026-09-01-picnic' }), { who: 'editor' });
  check('an unpublished part is not counted: never “Part 3 of 2”', partLine((await get('/stories/2026-09-02-bake-sale/')).text) === 'Part 2 of 2 in Harvest Journey' && partLine((await get('/stories/2026-09-03-choir/')).text) === 'Part 1 of 2 in Harvest Journey' && !rows((await get('/topics/community-service/')).text).includes('2026-09-01-picnic'));
  check('unpublishing keeps what the story had', storyRow('2026-09-01-picnic').series_id === harvest && ids(storyRow('2026-09-01-picnic').topics).length === 2);
  await publish(picnicDraft);
  check('publishing again brings them back', partLine((await get('/stories/2026-09-01-picnic/')).text) === 'Part 1 of 3 in Harvest Journey');

  // ---- paging ----
  const many = await addTag('Paged Topic');
  for (let i = 0; i < 22; i++) { story(`2026-07-${String(i + 1).padStart(2, '0')}-page`, { date: `2026-07-${String(i + 1).padStart(2, '0')}`, section: 'kids', area: null }); }
  run("UPDATE stories SET topics = ?, rev = rev + 1 WHERE slug LIKE '2026-07-%'", JSON.stringify([many]));
  await saveTag(many, { description: 'Made up.' });
  r = await get('/topics/paged-topic/');
  const p2 = await get('/topics/paged-topic/page/2/');
  check('20 a page with rel next and prev', rows(r.text).length === 20 && /rel="next" href="[^"]+\/topics\/paged-topic\/page\/2\/"/.test(r.text) && rows(p2.text).length === 2 && /rel="prev"/.test(p2.text) && /<title>Paged Topic — page 2 /.test(p2.text) && /canonical" href="[^"]+\/topics\/paged-topic\/page\/2\//.test(p2.text));
  run("DELETE FROM stories WHERE slug LIKE '2026-07-%'");
  run('DELETE FROM topics WHERE id = ?', many);

  // ================= feeds, search, other writers =================
  const json = JSON.parse((await get('/stories.json')).text);
  const item = json.stories.find((i) => i.id === '2026-09-02-bake-sale');
  check('stories.json: additive topics and series, same version', json.version === (before.json ? JSON.parse(before.json).version : json.version) && item?.topics?.[0]?.name === 'Community Service' && /\/topics\/community-service\/$/.test(item.topics[0].url) && item.series?.of === 3 && item.series.part >= 1 && item.series.part <= 3 && item.series.name === 'Harvest Journey' && /\/series\/harvest-journey\/$/.test(item.series.url), JSON.stringify(item));
  const studioList = await fetch(BASE + '/api/stories', { headers: { Authorization: `Bearer ${PUBLISH_TOKEN}` } }).then((x) => x.json());
  const listed = studioList.stories.find((i) => i.id === '2026-09-02-bake-sale');
  check('GET /api/stories carries them too', listed?.series?.of === 3 && listed?.topics?.length === 1, JSON.stringify(listed));
  if (MAIN_DIR) check('rss.xml says nothing new about them', !(await get('/rss.xml')).text.includes('harvest-journey') && !(await get('/rss.xml')).text.includes('Community Service'));

  const kept = () => { const x = storyRow('2026-09-02-bake-sale'); return `${x.topics}|${x.series_id}|${x.series_part}`; };
  const keptBefore = kept();
  await send('/admin/bulk', form({ action: 'editstory', step: 'run', slug: '2026-09-02-bake-sale', tick_featured: '1', e_featured: 'on' }));
  check('bulk edit keeps them', storyRow('2026-09-02-bake-sale').featured === 1 && kept() === keptBefore, kept());
  const studio = await fetch(BASE + '/api/publish', { method: 'POST', headers: { Authorization: `Bearer ${PUBLISH_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ newsletter: { name: 'N', issueDate: '2026-10-19' }, stories: [{ ref: 'a', title: 'Synthetic studio story', section: 'news', area: 'conference', author: 'Jordan Avery', body: 'Made-up Studio text, plain.', topics: [service], series: harvest }] }) }).then((x) => x.json());
  const studioSlug = one("SELECT slug FROM stories WHERE title = 'Synthetic studio story'")?.slug;
  check('Studio cannot set them', !!studioSlug && storyRow(studioSlug).topics === '[]' && storyRow(studioSlug).series_id === null, JSON.stringify(studio));
  run('UPDATE stories SET topics = ?, series_id = ?, series_part = 9, rev = rev + 1 WHERE slug = ?', JSON.stringify([service]), other, studioSlug);
  await fetch(BASE + '/api/publish', { method: 'POST', headers: { Authorization: `Bearer ${PUBLISH_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ newsletter: { name: 'N', issueDate: '2026-10-19' }, stories: [{ ref: 'a', title: 'Synthetic studio story', section: 'news', area: 'conference', author: 'Jordan Avery', body: 'Made-up Studio text, changed.' }] }) }).then((x) => x.json());
  check('a Studio republish keeps them', storyRow(studioSlug).body.includes('changed') && ids(storyRow(studioSlug).topics).join() === String(service) && storyRow(studioSlug).series_part === 9);

  const agent = (u, body) => fetch(BASE + u, { method: 'POST', headers: { Authorization: `Bearer ${AGENT_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (x) => ({ status: x.status, json: await x.json() }));
  const agentBody = { title: 'Synthetic agent story', section: 'news', area: 'churches', author: 'Jordan Avery', body: 'A made-up paragraph long enough for the agent, about a made-up picnic.', sourceUrl: 'https://example.test/post/1' };
  let a = await agent('/api/agent/stories', { ...agentBody, topics: [service], series: harvest, seriesPart: 1 });
  if (a.status === 400) a = await agent('/api/agent/stories', agentBody);
  check('the agent cannot set them', a.status === 201 && draftRow(a.json.id).topics === null && draftRow(a.json.id).series_id === null, JSON.stringify(a.json));
  check('the agent’s read-back says nothing about them', !/topic|series/i.test(await fetch(`${BASE}/api/agent/stories/${a.json.id}`, { headers: { Authorization: `Bearer ${AGENT_TOKEN}` } }).then((x) => x.text())));
  a = await agent('/api/agent/stories/reopen', { slug: '2026-09-02-bake-sale', requestId: 'topics-reopen-0001', changes: { title: 'Synthetic bake sale, reopened' } });
  const reopened = one("SELECT * FROM drafts WHERE slug = '2026-09-02-bake-sale'");
  check('an agent reopen leaves the choice to the story', a.status < 300 && reopened.topics === null && reopened.series_id === null, JSON.stringify(a.json));
  await publish(reopened.id);
  check('…and publishing it keeps them', storyRow('2026-09-02-bake-sale').title === 'Synthetic bake sale, reopened' && kept() === keptBefore, kept());

  // ================= merging =================
  const singing = await addTag('Singing');
  const openDraft = await newDraft('Synthetic open draft', { topicsWas: '', topic: [String(music)] });
  await saveDraft(openDraft, { title: 'Synthetic open draft, saved again' }); // keeps a version that points at the topic
  await tagStory('2026-09-05-walk', { topics: [singing] });
  const preview = async (from, into) => { const x = await get(`/admin/topics/${from}/merge?into=${into}`, 'admin'); return { ...x, fp: /name="fingerprint" value="([0-9a-f]+)"/.exec(x.text)?.[1] }; };
  const merge = (from, into, fp, who = 'admin', page_user = who) => send(`/admin/topics/${from}/merge`, form({ page_user: String(COOKIES[page_user].id), into: String(into), fingerprint: fp }), { who });
  let pv = await preview(music, singing);
  const counts = [...pv.text.matchAll(/<li>(\d+) /g)].map((m) => Number(m[1]));
  const liveWith = q("SELECT topics FROM stories WHERE status = 'live'").filter((x) => ids(x.topics).includes(music)).length;
  const draftsWith = q('SELECT topics FROM drafts').filter((x) => ids(x.topics).includes(music)).length;
  check('the preview counts live stories and drafts', !!pv.fp && counts[0] === liveWith && counts[2] === draftsWith && liveWith === 3 && draftsWith >= 1, `${counts} ${liveWith} ${draftsWith}`);
  for (const who of ['writer', 'section']) check(`${who} cannot merge`, (await merge(music, singing, pv.fp, who)).status === 403 && !!topicRow(music));
  r = await merge(music, singing, pv.fp, 'editor', 'admin');
  check('merge: a mix-up of who is signed in does nothing', r.status === 409 && !!topicRow(music));
  // Someone else changes what would be merged after the preview.
  const late = await newDraft('Synthetic late draft', { topicsWas: '', topic: [String(music)] });
  r = await merge(music, singing, pv.fp);
  check('a stale preview is refused and nothing changes', r.status === 409 && /Something changed since you looked/.test(r.text) && !!topicRow(music) && ids(draftRow(late).topics).join() === String(music), r.status);
  pv = await preview(music, singing);
  await saveTag(singing, { description: 'Changed after the preview.' });
  check('…also when the target itself changed', (await merge(music, singing, pv.fp)).status === 409 && !!topicRow(music));
  pv = await preview(music, singing);
  // A "link existing stories" step (issue #184) that is current just before the merge must stay undoable after it.
  run("INSERT INTO profile_link_batches (id, kind, profile_id, created_at) VALUES (900, 'author', 1, 1)");
  run("INSERT INTO profile_link_items (batch_id, slug, rev) SELECT 900, slug, rev FROM stories WHERE slug = '2026-09-01-picnic'");
  const revBefore = storyRow('2026-09-01-picnic'), verBefore = draftRow(openDraft).updated_at;
  r = await merge(music, singing, pv.fp);
  check('merge: one step, the source is gone', r.status === 303 && !topicRow(music), `${r.status} ${r.text.slice(0, 200)}`);
  const revAfter = storyRow('2026-09-01-picnic');
  check('merge: stories hold the target, rev moved, dates did not', ids(revAfter.topics).includes(singing) && !ids(revAfter.topics).includes(music) && revAfter.rev === revBefore.rev + 1 && revAfter.updated_at === revBefore.updated_at && revAfter.edited_at === revBefore.edited_at);
  check('merge: a current “link existing stories” step stays current', one('SELECT rev FROM profile_link_items WHERE batch_id = 900').rev === revAfter.rev);
  check('merge: open drafts hold the target without a new version', ids(draftRow(openDraft).topics).join() === String(singing) && draftRow(openDraft).updated_at === verBefore);
  const auditRow = one("SELECT * FROM audit_log WHERE action = 'topic.merge' ORDER BY id DESC");
  check('merge: audited with ids and counts only', !!auditRow && !/Music|Singing/.test(auditRow.detail) && JSON.parse(auditRow.detail).from === music && JSON.parse(auditRow.detail).into === singing, auditRow?.detail);
  // The editor whose tab still has the old id.
  s = await send(`/api/admin/drafts/${openDraft}/save`, form({ version: String(verBefore), title: 'Synthetic open draft, typed after the merge', section: 'news', area: 'churches', author: 'Jordan Avery', body: 'A made-up paragraph.', topicsWas: String(music), topic: [String(music)] }), { who: 'editor', accept: 'application/json' });
  check('a later save from the old tab: no conflict, and the merge is not undone', s.status === 200 && ids(draftRow(openDraft).topics).join() === String(singing) && !JSON.parse(s.text).topics.refused, s.text);
  s = await saveDraft(openDraft, { topicsWas: String(music), topic: [String(music), String(health)] });
  check('adding a topic on the old tab adds it beside the target', ids(draftRow(openDraft).topics).join() === [singing, health].sort((x, y) => x - y).join() && !s.json.topics.refused, draftRow(openDraft).topics);
  const oldRevision = q('SELECT id, payload FROM draft_revisions WHERE draft_id = ? ORDER BY id', openDraft).find((v) => JSON.parse(v.payload).fields.topics?.join() === String(music));
  if (oldRevision) r = await fetch(`${BASE}/api/admin/drafts/${openDraft}/revisions`, { method: 'POST', headers: { Origin: BASE, ...cookieOf('editor'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ version: String(draftRow(openDraft).updated_at), revisionId: String(oldRevision.id) }) }).then(async (x) => ({ status: x.status, text: await x.text() }));
  if (process.env.DEBUG) console.log(r, oldRevision.payload);
  check('a saved version pointing at the merged topic restores as the target', !!oldRevision && ids(draftRow(openDraft).topics).join() === String(singing), draftRow(openDraft).topics);
  r = await get('/topics/music/');
  check('the old address redirects', r.status === 301 && r.loc === '/topics/singing/', `${r.status} ${r.loc}`);
  check('…its pages too', (await get('/topics/music/page/2/')).loc === '/topics/singing/page/2/');
  check('the target lists the merged stories', rows((await get('/topics/singing/')).text).includes('2026-09-01-picnic'));
  const songs = await addTag('Songs');
  pv = await preview(singing, songs);
  await merge(singing, songs, pv.fp);
  check('a second merge leaves no chain: both old addresses go straight to the last', (await get('/topics/music/')).loc === '/topics/songs/' && (await get('/topics/singing/')).loc === '/topics/songs/' && q('SELECT COUNT(*) n FROM topic_merges WHERE into_id <> ?', songs)[0].n === 0);
  check('a merged name can be typed again, with a new address', await (async () => { const back = await addTag('Music'); const ok = topicRow(back).slug === 'music-2'; return ok && (await get('/topics/music/')).loc === '/topics/songs/'; })());
  r = await send(`/admin/topics/${songs}`, form({ page_user: String(COOKIES.admin.id), version: String(topicRow(songs).updated_at), action: 'delete' }));
  check('a topic in use cannot be deleted', r.status === 409 && !!topicRow(songs));
  r = await send(`/admin/topics/series/${harvest}`, form({ page_user: String(COOKIES.admin.id), version: String(one('SELECT updated_at FROM series WHERE id = ?', harvest).updated_at), action: 'delete' }));
  check('a series in use cannot be deleted', r.status === 409 && !!one('SELECT 1 FROM series WHERE id = ?', harvest));
  await saveTag(songs, { hidden: '1' });
  check('hiding removes the page, the redirect and the links', (await get('/topics/songs/')).status === 404 && (await get('/topics/music/')).status === 404 && !topicLinks((await get('/stories/2026-09-01-picnic/')).text).includes('songs'));
  await saveTag(songs, { hidden: undefined });
  await saveTag(songs, { name: 'Songs <i>new</i>' });
  check('a rename shows at once', (await get('/topics/songs/')).text.includes('Songs &lt;i&gt;new'));
  await saveTag(songs, { name: 'Songs' });

  // ================= browser =================
  let chromium = null;
  try { chromium = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || ROOT, 'node_modules', 'x.js'))('playwright').chromium; } catch { /* not here */ }
  if (!chromium) console.log('SKIP  browser checks (Playwright not found; set PLAYWRIGHT_ROOT)');
  else {
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
    const context = async (who, options = {}) => {
      const c = await browser.newContext({ baseURL: BASE, reducedMotion: 'reduce', viewport: { width: 1280, height: 900 }, ...options });
      if (who) { const [name, value] = COOKIES[who].cookie.split('='); await c.addCookies([{ name, value, domain: 'localhost', path: '/', secure: true, httpOnly: true }]); }
      return c;
    };
    const axePath = process.env.AXE_JS;
    const axe = async (page, what, include) => {
      if (!axePath) return;
      await page.addScriptTag({ path: axePath });
      const found = await page.evaluate(async (sel) => (await window.axe.run(sel ? { include: [[sel]] } : document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`), include ?? null);
      check(`axe: ${what}`, found.length === 0, found.join(' | '));
    };
    const PUBLIC = [['topic page', '/topics/community-service/'], ['series page', '/series/harvest-journey/'], ['story with topics and a series', '/stories/2026-09-02-bake-sale/']];
    for (const [what, url] of PUBLIC) {
      for (const width of [360, 390, 768, 1024, 1280]) {
        const c = await context(null, { viewport: { width, height: 900 } }), p = await c.newPage();
        await p.goto(url);
        const state = await p.evaluate(() => ({
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          small: [...document.querySelectorAll('.series-nav a, .story-topics a, .article-series a, .pager a, .tag-head a')].filter((e) => e.getBoundingClientRect().height < 44 && e.getClientRects().length).map((e) => e.textContent.trim()),
        }));
        check(`${what} at ${width}px: no sideways scroll, targets at least 44px`, state.overflow <= 0 && state.small.length === 0, JSON.stringify(state));
        const edges = await p.evaluate(() => ['.article .prose', '.article .series-nav', '.article .story-topics'].map((q) => document.querySelector(q)).filter(Boolean).map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.right]; }));
        if (edges.length > 1) check(`${what} at ${width}px: part links and topics line up with the text`, edges.every((e) => Math.abs(e[0] - edges[0][0]) <= 1 && Math.abs(e[1] - edges[0][1]) <= 1), JSON.stringify(edges));
        if (width === 390 || width === 1280) {
          await axe(p, `${what} at ${width}px`);
          if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `after-${what.replace(/ /g, '-')}-${width}.png`), fullPage: true });
        }
        await c.close();
      }
    }
    for (const theme of ['wheat', 'cedar', 'brick']) {
      run('DELETE FROM site_appearance');
      await send('/admin/appearance', form({ version: '0', theme, page_user: String(COOKIES.admin.id) }));
      const c = await context(null), p = await c.newPage();
      for (const [what, url] of PUBLIC) { await p.goto(url); check(`${what} is under the ${theme} theme`, (await p.getAttribute('html', 'data-theme')) === theme); await axe(p, `${what}, ${theme} theme`); }
      await c.close();
    }
    run('DELETE FROM site_appearance');

    // ---- the editor, with JavaScript ----
    const ed = await newDraft('Synthetic browser story');
    const c = await context('editor'), p = await c.newPage();
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(`/admin/drafts/${ed}`);
    await p.click('#tab-settings, [role="tab"]:has-text("Settings")');
    const group = p.locator('details[data-group="topics"]');
    if (!(await group.getAttribute('open') !== null)) await group.locator('summary').first().click();
    const boxes = group.locator('input[name="topic"]');
    check('the group offers the topics', (await boxes.count()) >= 6);
    for (let i = 0; i < 5; i++) await boxes.nth(i).check();
    check('a sixth box cannot be ticked', await boxes.nth(5).isDisabled());
    await boxes.nth(4).uncheck();
    check('…until one is unticked', !(await boxes.nth(5).isDisabled()));
    await group.locator('select[name="series"]').selectOption(String(other));
    await p.waitForFunction(() => document.querySelector('input[name="seriesPart"]').value !== '', null, { timeout: 20000 });
    check('autosave stores the ticks and fills the part number in', ids(draftRow(ed).topics).length === 4 && draftRow(ed).series_id === other && (await group.locator('input[name="seriesPart"]').inputValue()) === String(draftRow(ed).series_part), `${draftRow(ed).topics} ${draftRow(ed).series_part}`);
    await group.locator('select[name="series"]').selectOption('');
    check('choosing "No series" empties the part number', (await group.locator('input[name="seriesPart"]').inputValue()) === '');
    await p.waitForFunction(() => document.querySelector('input[name="seriesWas"]').value === '', null, { timeout: 20000 });
    check('...and the removal is stored without a warning', draftRow(ed).series_id === 0 && !/not saved/.test(await group.innerText()));
    await boxes.nth(0).uncheck();
    await p.waitForFunction(() => document.querySelector('input[name="topicsWas"]').value.split(',').length === 3, null, { timeout: 20000 });
    check('the next change is measured from what was stored', ids(draftRow(ed).topics).length === 3, draftRow(ed).topics);
    await boxes.nth(0).focus();
    await p.keyboard.press('Space');
    check('the boxes work by keyboard', await boxes.nth(0).isChecked());
    const short = await group.locator('.ed-topic-list label, select[name="series"], input[name="seriesPart"]').evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().height < 44).length);
    check('editor targets are at least 44px', short === 0, short);
    await axe(p, 'editor group at 1280px', 'details[data-group="topics"]');
    if (SHOTS) { await group.scrollIntoViewIfNeeded(); await p.screenshot({ path: path.join(SHOTS, 'after-editor-1280.png') }); }
    await p.setViewportSize({ width: 390, height: 900 });
    check('the editor at 390px has no sideways scroll', await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth <= 0));
    await axe(p, 'editor group at 390px', 'details[data-group="topics"]');
    if (SHOTS) { await group.scrollIntoViewIfNeeded(); await p.screenshot({ path: path.join(SHOTS, 'after-editor-390.png') }); }
    check('no script errors in the editor', errors.length === 0, errors.join());
    await c.close();

    // ---- without JavaScript ----
    const nojs = await context('admin', { javaScriptEnabled: false }), n = await nojs.newPage();
    const plain = await newDraft('Synthetic plain story', {}, 'admin');
    await n.goto(`/admin/drafts/${plain}`);
    await n.locator(`input[name="topic"][value="${service}"]`).check();
    await n.locator('select[name="series"]').selectOption(String(harvest));
    await n.locator('input[name="seriesPart"]').fill('8');
    await n.locator('button[form="draft-form"]:has-text("Save"), #draft-form button:has-text("Save")').first().click();
    await n.waitForURL(/n=saved/);
    check('the editor saves them without JavaScript', ids(draftRow(plain).topics).join() === String(service) && draftRow(plain).series_part === 8);
    const made = one('SELECT COUNT(*) n FROM topics').n;
    await n.goto('/admin/topics');
    await n.locator('form[action="/admin/topics?add=topic"] input[name="name"]').fill('Made without scripts');
    await n.locator('form[action="/admin/topics?add=topic"] button').click();
    await n.waitForURL(/\/admin\/topics\/\d+/);
    const scripted = Number(/topics\/(\d+)/.exec(n.url())[1]);
    await n.goto(`/admin/topics/${scripted}/merge`);
    await n.locator('select[name="into"]').selectOption(String(service));
    await n.click('button:has-text("Preview merge")');
    await n.locator('input[type="checkbox"][required]').check();
    await n.click('button:has-text("Merge topics")');
    await n.waitForURL(new RegExp(`/admin/topics/${service}`));
    check('create and merge work without JavaScript', one('SELECT COUNT(*) n FROM topics').n === made);
    await nojs.close();
    for (const width of [390, 1280]) {
      const a2 = await context('admin', { viewport: { width, height: 900 } }), ap = await a2.newPage();
      for (const [what, url] of [['lists', '/admin/topics'], ['topic', `/admin/topics/${service}`], ['series', `/admin/topics/series/${harvest}`], ['merge', `/admin/topics/${service}/merge?into=${songs}`]]) {
        await ap.goto(url);
        const state = await ap.evaluate(() => ({ overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, small: [...document.querySelectorAll('main a.au-link, main button, main input:not([type="hidden"]):not([type="checkbox"]), main select, main .au-check')].filter((e) => e.getClientRects().length && e.getBoundingClientRect().height < 43.5).map((e) => e.outerHTML.slice(0, 80)) }));
        check(`dashboard ${what} at ${width}px: no sideways scroll, 44px targets`, state.overflow <= 0 && state.small.length === 0, JSON.stringify(state));
        await axe(ap, `dashboard ${what} at ${width}px`);
        if (SHOTS) await ap.screenshot({ path: path.join(SHOTS, `after-admin-${what}-${width}.png`), fullPage: true });
      }
      await a2.close();
    }
  }

  // ================= back to the release before, and forward =================
  if (MAIN_DIR) {
    const tags = () => JSON.stringify([q('SELECT slug, topics, series_id, series_part FROM stories ORDER BY slug'), q('SELECT id, name, slug FROM topics ORDER BY id')]);
    const was = tags();
    await stop();
    await start(MAIN_DIR);
    r = await get('/stories/2026-09-02-bake-sale/');
    check('rollback: the release before serves the stories, without topics', r.status === 200 && !r.text.includes('story-topics') && (await get('/stories.json')).status === 200);
    check('rollback: it has no topic pages', (await get('/topics/community-service/')).status === 404);
    const old = await editLive('2026-09-02-bake-sale');
    await saveDraft(old, { title: 'Synthetic bake sale, edited by the older release' });
    await publish(old);
    await send('/admin/bulk', form({ action: 'editstory', step: 'run', slug: '2026-09-03-choir', tick_featured: '1', e_featured: 'on' }));
    check('rollback: its saves, publishes and bulk edits keep every value', storyRow('2026-09-02-bake-sale').title === 'Synthetic bake sale, edited by the older release' && storyRow('2026-09-03-choir').featured === 1 && tags() === was);
    await stop();
    await start(ROOT);
    check('forward again: they are all still there', tags() === was && topicLinks((await get('/stories/2026-09-02-bake-sale/')).text).includes('community-service') && partLine((await get('/stories/2026-09-02-bake-sale/')).text).endsWith('Harvest Journey'));
  }
  const bad = logs.join('').split('\n').filter((l) => /TypeError|ReferenceError|SQLITE|SqliteError|Error:/.test(l));
  check('the server logged no errors', bad.length === 0, bad.slice(0, 3).join(' | '));
} catch (err) {
  fails++;
  console.log('FAIL  the test stopped: ' + (err.stack ?? err));
  console.log(logs.join('').slice(-2000));
} finally {
  await browser?.close();
  await stop();
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
