#!/usr/bin/env node
// Content types (issue #259): video, podcast or audio, photo gallery and live stream, end to end against the built server
// with a throwaway DATA_DIR and made-up data. npm run build first.
// [PORT=36100] [MAIN_DIR=<built previous release>] [PLAYWRIGHT_ROOT=<folder>] [SHOTS=<folder>] node scripts/test-content-types.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { crc32, deflateSync } from 'node:zlib';
import { openDatabase } from '../src/lib/db/db-core.mjs';
import { distSnapshot } from './dist-snapshot.mjs';
import { normalizeLive, readLiveDetails, typeProblem, settleType } from '../src/lib/content-types.ts';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 36100);
const BASE = `http://localhost:${PORT}`;
const MAIN_DIR = process.env.MAIN_DIR ? path.resolve(process.env.MAIN_DIR) : '';
const SHOTS = process.env.SHOTS ? path.resolve(process.env.SHOTS) : '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const AGENT = 'synthetic-types-agent-' + 'a'.repeat(40);
const PUBLISH = 'synthetic-types-publish-' + 'p'.repeat(40);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-types-'));
let passed = 0, fails = 0, server, browser;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) passed++; else fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + String(extra).slice(0, 600)}`); };
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (v) => createHash('sha256').update(v).digest('hex');

const env = () => ({ ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: scratch, SITE_URL: BASE, AUTH_SECRET: 'synthetic-types-auth-' + 'x'.repeat(40),
  RESEND_API_KEY: '', EMAIL_API_URL: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', TURNSTILE_SECRET_KEY: '', AGENT_API_TOKEN: AGENT, PUBLISH_TOKEN: PUBLISH });
const entries = new Map();
const entry = (root) => { if (!entries.has(root)) entries.set(root, root === ROOT ? distSnapshot(ROOT) : path.join(root, 'dist/server/entry.mjs')); return entries.get(root); };
async function start(root = ROOT) {
  server = spawn(process.execPath, [entry(root)], { cwd: root, env: env(), stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => logs.push(String(d))); server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { if ((await fetch(BASE + '/admin/login')).status === 200) return; } catch { /* starting */ } await delay(100); }
  throw new Error('server did not start: ' + logs.join('').slice(-2000));
}
const stop = async () => { if (server && server.exitCode === null && server.signalCode === null) { server.kill(); await new Promise((r) => server.once('exit', r)); } };

const db = () => { const d = openDatabase(scratch); d.exec('PRAGMA busy_timeout = 5000'); return d; };
const q = (sql, ...a) => { const d = db(); try { return d.prepare(sql).all(...a); } finally { d.close(); } };
const one = (sql, ...a) => q(sql, ...a)[0];
const run = (sql, ...a) => { const d = db(); try { return d.prepare(sql).run(...a); } finally { d.close(); } };

const people = {};
function person(key, access) {
  const now = Date.now();
  const id = Number(run('INSERT INTO users(email,name,role,access,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)', `types-${key}@example.invalid`, `Synthetic ${key}`, access === 'admin' ? 'admin' : 'editor', 'full', 'active', now, now).lastInsertRowid);
  const token = randomBytes(32).toString('base64url');
  run('INSERT INTO sessions(id,user_id,created_at,last_seen_at,expires_at,mfa_passed) VALUES(?,?,?,?,?,1)', sha(token), id, now, now, now + 6 * 3600_000);
  people[key] = { id, cookie: `__Host-imc_session=${token}` };
}
const get = async (url, as, headers = {}) => { const r = await fetch(BASE + url, { redirect: 'manual', headers: { ...(as ? { Cookie: as.cookie } : {}), ...headers } }); return { status: r.status, text: await r.text(), headers: r.headers, location: r.headers.get('location') ?? '' }; };
async function post(url, form, as, headers = {}) {
  let body = form;
  if (!(form instanceof FormData)) { body = new FormData(); for (const [k, v] of Object.entries(form)) for (const x of Array.isArray(v) ? v : [v]) body.append(k, x instanceof Blob ? x : String(x)); }
  const r = await fetch(BASE + url, { method: 'POST', redirect: 'manual', headers: { Origin: BASE, ...(as ? { Cookie: as.cookie } : {}), ...headers }, body });
  return { status: r.status, text: await r.text(), location: r.headers.get('location') ?? '' };
}
const agent = async (url, body) => {
  const r = await fetch(BASE + url, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${AGENT}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { status: r.status, text, json: (() => { try { return JSON.parse(text); } catch { return {}; } })() };
};
const feed = async () => JSON.parse((await get('/stories.json')).text);
const feedStory = async (slug) => (await feed()).stories.find((s) => s.id === slug);
const draftRow = (id) => one('SELECT * FROM drafts WHERE id = ?', id);
const storyRow = (slug) => one('SELECT * FROM stories WHERE slug = ?', slug);
const main = (html) => (html.match(/<main[\s\S]*<\/main>/)?.[0] ?? '').replace(/\/_astro\/[\w.-]+/g, '/_astro/x').replace(/\s+data-astro-cid-\w+/g, '');
const count = (text, needle) => text.split(needle).length - 1;

// A made-up picture, a different shade each time (bytes after a picture are removed on upload, so they can't tell two apart).
let shade = 30;
function png(width = 1200, height = 800) {
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]); const out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body) >>> 0, body.length + 4); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  shade += 37;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, shade % 200 + 30)]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array(height).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}
const WORDS = 'Members of a made-up congregation met for a made-up afternoon of service, sorting boxes, sharing a meal and singing together. A second invented sentence keeps the story going.';
const text = (id = 't1') => ({ id, type: 'text', text: WORDS });
const VIDEO = { id: 'v1', type: 'video', url: 'https://www.youtube.com/watch?v=abcdefghijk', label: 'A made-up service' };
const AUDIO = { id: 'a1', type: 'audio', url: 'https://example.org/made-up-episode.mp3', label: 'A made-up episode' };

const save = (id, fields, as = people.admin) => {
  const d = draftRow(id);
  const base = { version: d.updated_at, title: d.title, dek: d.dek, author: d.author || 'Synthetic Author', section: d.section || 'news', area: d.area || 'conference', date: d.date, photoLayout: 'one' };
  const all = { ...base, ...fields };
  if (all.storyBlocks === undefined && all.body === undefined) all.body = d.body;
  return post(`/api/admin/drafts/${id}/save`, all, as);
};
async function newDraft(kind, title, fields = {}) {
  const r = await post('/api/admin/drafts/new', { kind }, people.admin);
  const id = Number(r.location.split('/').pop());
  assert.ok(id, `new ${kind}: ${r.status} ${r.location}`);
  const s = await save(id, { title, dek: 'A made-up summary.', section: 'news', area: 'conference', date: '2026-06-01', ...fields });
  assert.equal(s.status, 200, `save ${title}: ${s.text}`);
  return id;
}
async function addPhoto(id) {
  const form = new FormData();
  form.set('version', String(draftRow(id).updated_at)); form.set('op', 'upload');
  form.append('photos', new Blob([png()], { type: 'image/png' }), 'synthetic.png');
  const r = await post(`/api/admin/drafts/${id}/photos`, form, people.admin);
  assert.equal(r.status, 303);
}
const publish = (id) => post(`/api/admin/drafts/${id}/publish`, { version: draftRow(id).updated_at }, people.admin);
const published = (r) => r.location.includes('n=published');
async function setFeatures(want) {
  const page = (await get('/admin/features', people.admin)).text;
  const version = /name="version" value="(\d+)"/.exec(page)[1];
  const pageUser = /name="page_user" value="(\d+)"/.exec(page)[1];
  const on = [...page.matchAll(/<input[^>]*name="on"[^>]*>/g)].map((m) => m[0]).filter((t) => /\bchecked\b/.test(t)).map((t) => /value="(\w+)"/.exec(t)[1]);
  const next = new Set(on);
  for (const [key, yes] of Object.entries(want)) yes ? next.add(key) : next.delete(key);
  const r = await post('/admin/features', { version, page_user: pageUser, on: [...next] }, people.admin);
  assert.equal(r.status, 303, `features: ${r.status}`);
}
const ALL = { videos: true, podcasts: true, galleries: true, livestreams: true };

async function units() {
  const watch = (v) => (v.startsWith('https://youtu') || v.startsWith('https://www.youtube.com/') ? v : null);
  check('live times and link are read strictly', normalizeLive({ start: '2027-03-05T18:30', url: VIDEO.url }, watch).start === '2027-03-05T18:30'
    && ['2027-02-30T10:00', 'soon'].every((start) => { try { normalizeLive({ start }, watch); return false; } catch (e) { return e.problem === 'start'; } })
    && (() => { try { normalizeLive({ start: '2027-03-05T18:30', end: '2027-03-05T18:00' }, watch); return false; } catch (e) { return e.problem === 'order'; } })()
    && (() => { try { normalizeLive({ url: 'https://example.org/x' }, watch); return false; } catch (e) { return e.problem === 'url'; } })());
  check('stored details are read leniently', readLiveDetails('not json') === null && readLiveDetails('{"start":"bad","url":"http://x"}') === null);
  check('completeness: a gallery needs two photos, live needs a start and a link', typeProblem('gallery', { blocks: [], photos: 1, live: null }) === 'gallery_type_missing' && typeProblem('gallery', { blocks: [], photos: 2, live: null }) === null && typeProblem('live', { blocks: [], photos: 0, live: { start: '2027-03-05T18:30' } }) === 'live_type_missing' && typeProblem('', { blocks: [], photos: 0, live: null }) === null);
  check('one type per item', settleType({ contentType: 'video', announcement: { kind: 'event' } }).announcement === null && settleType({ announcement: { kind: 'event' } }).contentType === '' && settleType({}).contentType === undefined);
}

async function main_() {
  await units();
  await start();
  person('admin', 'admin');
  person('editor', 'full');
  // A new database adopts the built stories on the first public request; wait, so the two snapshots below compare like with like.
  await get('/');
  for (let i = 0; i < 300 && !one("SELECT 1 AS x FROM app_state WHERE key = 'git_adopted_at'"); i++) await delay(200);

  // ---- off by default ----
  run('UPDATE users SET new_dashboard = 1 WHERE id = ?', people.admin.id);
  const offHome = (await get('/admin', people.admin)).text;
  check('the four types start off: none is offered as a new item', offHome.includes('name="kind" value="story"') && !/name="kind" value="(video|audio|gallery|live)"/.test(offHome));
  check('a new video is refused while it is off', (await post('/api/admin/drafts/new', { kind: 'video' }, people.admin)).location.includes('e=feature_off'));
  const offAgent = await agent('/api/agent/stories', { title: 'A made-up stream', author: 'Synthetic Author', section: 'news', area: 'conference', body: WORDS, contentType: 'video' });
  check('the agent cannot use a type that is off', offAgent.status >= 400 && offAgent.status < 500, offAgent.text);
  const sectionsOff = (await agent('/api/agent/sections')).text;
  check('the agent description says nothing about types while off', !sectionsOff.includes('contentType'));

  const plain = await newDraft('story', 'A made-up plain story', { storyBlocks: JSON.stringify([text()]) });
  check('a plain story publishes', published(await publish(plain)));
  const plainSlug = draftRow(plain).slug;
  const before = { story: main((await get(`/stories/${plainSlug}/`)).text), home: main((await get('/')).text), feed: JSON.stringify((await feed()).stories), search: (await get('/api/search?q=congregation')).text };

  await setFeatures(ALL);
  const after = { story: main((await get(`/stories/${plainSlug}/`)).text), home: main((await get('/')).text), feed: JSON.stringify((await feed()).stories), search: (await get('/api/search?q=congregation')).text };
  check('a site with no typed items renders the same with the types on', JSON.stringify(before) === JSON.stringify(after), Object.keys(before).filter((k) => before[k] !== after[k]).map((k) => { let i = 0; while (before[k][i] === after[k][i]) i++; return `${k}: ${before[k].slice(i - 80, i + 160)} <=> ${after[k].slice(i - 80, i + 160)}`; }).join(' | '));
  run('UPDATE users SET new_dashboard = 1 WHERE id = ?', people.editor.id);
  const contentPage = (await get('/admin/content', people.editor)).text;
  check('Content has a tab for each type', ['video', 'audio', 'gallery', 'live'].every((t) => contentPage.includes(`data-type="${t}"`)), contentPage.slice(0, 300));
  const homePage = (await get('/admin', people.editor)).text;
  check('the New list on Home offers the four types', ['video', 'audio', 'gallery', 'live'].every((t) => homePage.includes(`name="kind" value="${t}"`)), homePage.includes('name="kind"'));

  const help = (await get('/admin/help', people.admin)).text;
  check('Help has a guide for each type once on', ['video', 'audio', 'gallery', 'live'].every((t) => help.includes(`id="g-type-${t}"`)));

  // ---- video ----
  const video = await newDraft('video', 'A made-up video item', { storyBlocks: JSON.stringify([text()]) });
  check('a new video item is stored as one', draftRow(video).content_type === 'video' && draftRow(video).announcement === null);
  const refused = await publish(video);
  check('a video item without a video is refused', refused.location.includes('e=video_type_missing'), refused.location);
  const editorPage = (await get(`/admin/drafts/${video}`, people.admin)).text;
  check('the editor links the problem to the story words', editorPage.includes('data-problem="video_type_missing"') && editorPage.includes('Add the video with the Video module'));
  check('the editor offers the Type control with Video chosen', /value="video" checked/.test(editorPage));
  await agent('/api/agent/stories', { title: 'A made-up video to check', author: 'Synthetic Author', section: 'news', area: 'conference', body: WORDS, contentType: 'video' });
  const review = await get(`/admin/review?draft=${one("SELECT id FROM drafts WHERE title = 'A made-up video to check'").id}`, people.admin);
  check('Review says the same', review.text.includes('A video item needs its video'), main(review.text).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 500));
  await save(video, { announcementKind: 'video', storyBlocks: JSON.stringify([text(), VIDEO]) });
  check('with a video it publishes', published(await publish(video)));
  const vSlug = draftRow(video).slug;
  const vPage = (await get(`/stories/${vSlug}/`)).text;
  const vArticle = main(vPage);
  check('the video is shown once, under the headline and before the words', count(vArticle, 'data-video-embed') === 1 && vArticle.indexOf('data-video-embed') < vArticle.indexOf('id="article-body"'));
  check('nothing loads from the video site before a press', !/<iframe/i.test(vArticle) && !/<script[^>]+src="https:\/\/(www\.)?youtube/i.test(vPage));
  check('the page says Video', vArticle.includes('type-label">Video<'));
  const vFeed = await feedStory(vSlug);
  check('the feed adds contentType only for typed items', vFeed.contentType === 'video' && (await feedStory(plainSlug)).contentType === undefined);
  const home = (await get('/news/')).text;
  check('its card carries a text mark', home.includes('Video'));
  const published_ = (await get('/admin/published?kind=video', people.admin)).text;
  check('Published filters by type', published_.includes('A made-up video item') && !published_.includes('A made-up plain story'));
  const drafts = (await get('/admin?kind=video&status=published', people.admin)).text;
  check('the drafts list filters by type', drafts.includes('A made-up video item'));

  // ---- audio ----
  const audio = await newDraft('audio', 'A made-up episode', { storyBlocks: JSON.stringify([text()]) });
  check('audio without a recording is refused', (await publish(audio)).location.includes('e=audio_type_missing'));
  await save(audio, { storyBlocks: JSON.stringify([text(), AUDIO]) });
  check('with a recording it publishes', published(await publish(audio)));
  const aArticle = main((await get(`/stories/${draftRow(audio).slug}/`)).text);
  check('the recording is shown once, before the words', count(aArticle, 'made-up-episode.mp3') >= 1 && count(aArticle, '<audio') === 1 && aArticle.indexOf('<audio') < aArticle.indexOf('id="article-body"'));

  // ---- gallery ----
  const gallery = await newDraft('gallery', 'A made-up gallery', { storyBlocks: JSON.stringify([text()]) });
  await addPhoto(gallery);
  check('one photo is not a gallery', (await publish(gallery)).location.includes('e=gallery_type_missing'));
  await addPhoto(gallery);
  check('two photos publish', published(await publish(gallery)));
  const gArticle = main((await get(`/stories/${draftRow(gallery).slug}/`)).text);
  const gSection = gArticle.match(/<section class="type-gallery"[\s\S]*?<\/section>/)?.[0] ?? '';
  const gAll = (await get(`/stories/${draftRow(gallery).slug}/`)).text.match(/<article[\s\S]*?<\/article>/)?.[0] ?? '';
  const gSrcs = [...gSection.matchAll(/<img src="([^"]+)"/g)].map((m) => m[1]);
  check('the gallery shows each photo once, large, with the viewer', gSrcs.length === 2 && count(gSection, 'data-photo') === 2 && gSrcs.every((src) => count(gAll, `<img src="${src}"`) === 1) && count(gAll, '<img') === 2, `${gSrcs} ${count(gAll, '<img')}`);

  // ---- live ----
  const live = await newDraft('live', 'A made-up stream', { storyBlocks: JSON.stringify([text()]) });
  check('live without a time and link is refused', (await publish(live)).location.includes('e=live_type_missing'));
  const bad = await save(live, { announcementKind: 'live', livePresent: '1', liveStart: '2030-05-05T18:30', liveUrl: 'https://example.org/watch' });
  check('a link that is not YouTube or Vimeo is refused', bad.status === 400 && /YouTube or Vimeo/.test(bad.text), bad.text);
  await save(live, { announcementKind: 'live', livePresent: '1', liveStart: '2030-05-05T18:30', liveEnd: '', liveUrl: VIDEO.url });
  check('a complete stream publishes', published(await publish(live)));
  const lSlug = draftRow(live).slug;
  const upcoming = await get(`/stories/${lSlug}/`);
  check('before the start it says when it begins and offers no player', /This live stream begins/.test(upcoming.text) && !upcoming.text.includes('data-load-video') && upcoming.headers.get('cache-control') === 'no-store', upcoming.headers.get('cache-control'));
  check('the feed carries the stream details', (await feedStory(lSlug)).liveStream?.start === '2030-05-05T18:30');
  const cal = (await get('/admin/calendar?month=2030-05', people.admin)).text;
  check('the calendar shows the stream on its start day', cal.includes('A made-up stream') && cal.includes('Live stream at 6:30 PM'));
  await save(live, {}); // closed draft: nothing to change
  const reopened = await post('/api/admin/stories/edit', { slug: lSlug }, people.admin);
  const liveId = Number(/drafts\/(\d+)/.exec(reopened.location)[1]);
  check('editing the live item keeps the type and details', draftRow(liveId).content_type === 'live' && JSON.parse(draftRow(liveId).content_details).start === '2030-05-05T18:30');
  await save(liveId, { announcementKind: 'live', livePresent: '1', liveStart: '2020-01-05T10:00', liveEnd: '2020-01-05T11:00', liveUrl: VIDEO.url });
  check('a form without the Type control keeps the type', (await save(liveId, { dek: 'Another made-up summary.' })).status === 200 && draftRow(liveId).content_type === 'live' && draftRow(liveId).content_details.includes('2020-01-05T10:00'));
  check('published changes', published(await publish(liveId)));
  const past = (await get(`/stories/${lSlug}/`)).text;
  check('afterwards it is the recording, played only on a press', /was held/.test(past) && count(main(past), 'data-load-video') === 1 && !/<iframe/i.test(main(past)));

  await post('/api/admin/stories/edit', { slug: lSlug }, people.admin);
  const wall = (minutes) => { const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(Date.now() + minutes * 60_000).map((x) => [x.type, x.value])); return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`; };
  await save(liveId, { announcementKind: 'live', livePresent: '1', liveStart: wall(-3), liveEnd: '', liveUrl: VIDEO.url });
  check('published with no end time', published(await publish(liveId)));
  const begun = await get(`/stories/${lSlug}/`);
  check('just begun with no end time: it does not say it is over, and has the player', /This live stream began/.test(begun.text) && !/was held|Watch the recording/.test(begun.text) && count(main(begun.text), 'data-load-video') === 1);
  await post('/api/admin/stories/edit', { slug: lSlug }, people.admin);
  await save(liveId, { announcementKind: 'live', livePresent: '1', liveStart: wall(-3), liveEnd: wall(60), liveUrl: VIDEO.url });
  await publish(liveId);
  const now = await get(`/stories/${lSlug}/`);
  check('until the end time it is live now and not cached', /Live now/.test(now.text) && now.headers.get('cache-control') === 'no-store');
  check('the feed says which zone the times are in', (await feedStory(lSlug)).liveStream?.timeZone === 'America/Chicago');

  // ---- waiting, scheduling and bulk publishing ----
  const lone = await newDraft('video', 'A made-up waiting video', { storyBlocks: JSON.stringify([text()]) });
  const inbox = (await get("/admin", people.admin)).text;
  check('the stories page names other types that are waiting', /id="other-types"[\s\S]*?\/admin\?kind=video[\s\S]*?Videos \(\d+\)/.test(inbox));
  const sched = await post(`/api/admin/drafts/${lone}/schedule`, { version: draftRow(lone).updated_at, publish_at: '2027-03-05T09:00' }, people.admin);
  check('a video without its video cannot be scheduled', sched.location.includes('e=video_type_missing') && draftRow(lone).publish_at === null, sched.location);
  const bulk = await post('/admin/bulk', { action: 'publish', id: String(lone), [`v_${lone}`]: String(draftRow(lone).updated_at) }, people.admin);
  check('the bulk confirmation says what is missing', /data-held[^>]*>Won’t be published: A video item needs its video/.test(bulk.text), bulk.text.match(/<main[\s\S]{0,700}/)?.[0]);

  // ---- a video beside text in a section ----
  const beside = await newDraft('video', 'A made-up video beside text', { storyBlocks: JSON.stringify([{ id: 's1', type: 'section', content: [[text('t9')], [{ ...VIDEO, id: 'v9' }]] }]) });
  check('it publishes', published(await publish(beside)));
  const bArticle = main((await get(`/stories/${draftRow(beside).slug}/`)).text);
  check('the video leaves no empty column behind', count(bArticle, 'data-load-video') === 1 && bArticle.includes('data-columns="1"') && !bArticle.includes('data-columns="2"'));

  // ---- what other releases store ----
  const event = JSON.stringify({ kind: 'event', eventDate: '2031-04-04', links: [] });
  run('UPDATE drafts SET announcement = ? WHERE id = ?', event, lone);
  const both = (await get(`/admin/drafts/${lone}`, people.admin)).text;
  check('an event an earlier release put on a video wins in the editor', /<input[^>]*value="event"[^>]*checked|<input[^>]*checked[^>]*value="event"/.test(both.match(/data-type-control[\s\S]*?<\/fieldset>/)?.[0] ?? ''));
  check('and in the lists', (await get('/admin/events', people.admin)).text.includes('A made-up waiting video') && !(await get('/admin?kind=video', people.admin)).text.includes('A made-up waiting video'));
  await save(lone, { announcementKind: 'event', eventDate: '2031-04-04' });
  check('an ordinary save keeps the event and drops the type', draftRow(lone).announcement?.includes('2031-04-04') && draftRow(lone).content_type === '');
  run("UPDATE drafts SET announcement = NULL, content_type = 'hologram', content_details = '{\"later\":1}' WHERE id = ?", lone);
  await save(lone, { announcementKind: 'story', dek: 'Changed while an unknown type is stored.' });
  check('a type from a later release survives an ordinary save', draftRow(lone).content_type === 'hologram' && draftRow(lone).content_details === '{"later":1}' && draftRow(lone).dek.startsWith('Changed'));
  await publish(lone);
  check('and its first publish', storyRow(draftRow(lone).slug)?.content_type === 'hologram' && storyRow(draftRow(lone).slug).content_details === '{"later":1}');
  const bSlug = draftRow(beside).slug;
  run("UPDATE stories SET content_type = 'hologram', content_details = '{\"later\":2}', rev = rev + 1 WHERE slug = ?", bSlug);
  await post('/api/admin/stories/edit', { slug: bSlug }, people.admin);
  check('and opening its live story to edit', draftRow(beside).content_type === 'hologram' && draftRow(beside).content_details === '{"later":2}', JSON.stringify([draftRow(beside).content_type, draftRow(beside).content_details]));
  await save(beside, { announcementKind: 'story' });
  await publish(beside);
  check('and publishing it', storyRow(bSlug).content_type === 'hologram' && storyRow(bSlug).content_details === '{"later":2}');

  // ---- Studio ----
  const send = () => fetch(BASE + '/api/publish', { method: 'POST', headers: { Authorization: `Bearer ${PUBLISH}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ newsletter: { name: 'Synthetic Issue', issueDate: '2027-02-22' }, stories: [{ ref: 'a', title: 'A made-up Studio item', section: 'news', area: 'conference', summary: 'A made-up summary.', body: WORDS, author: 'Synthetic Author', photos: [] }] }) }).then(async (x) => ({ status: x.status, text: await x.text() }));
  const sent = await send();
  const sSlug = one("SELECT slug FROM stories WHERE title = 'A made-up Studio item'")?.slug;
  check('Studio publishes an ordinary story', sent.status === 200 && !!sSlug, sent.text);
  const sId = Number(/drafts\/(\d+)/.exec((await post('/api/admin/stories/edit', { slug: sSlug }, people.admin)).location)[1]);
  await save(sId, { announcementKind: 'video', storyBlocks: JSON.stringify([text(), { ...VIDEO, id: 'v8' }]) });
  check('it becomes a video in the dashboard', published(await publish(sId)) && storyRow(sSlug).content_type === 'video');
  const row = JSON.stringify(storyRow(sSlug));
  const again = await send();
  check('Studio cannot take the video out of it', again.status >= 400 && again.text.includes('needs its video') && JSON.stringify(storyRow(sSlug)) === row, again.text);
  await setFeatures({ videos: false });
  const offSend = await send();
  check('nor rewrite it while videos are off', offSend.status >= 400 && JSON.stringify(storyRow(sSlug)) === row && !offSend.text.includes('needs its video'), offSend.text);
  const offEdit = await post('/api/admin/stories/edit', { slug: sSlug }, people.admin);
  check('Edit from an old tab says the type is off', offEdit.status === 303 && offEdit.location.includes('e=feature_off'), `${offEdit.status} ${offEdit.location}`);
  await setFeatures({ videos: true });

  // ---- one type ----
  const swap = await newDraft('event', 'A made-up change of type', { storyBlocks: JSON.stringify([text()]), announcementKind: 'event', eventDate: '2030-02-02' });
  await save(swap, { announcementKind: 'video' });
  check('choosing a type clears the event', draftRow(swap).content_type === 'video' && draftRow(swap).announcement === null);
  await save(swap, { announcementKind: 'event', eventDate: '2030-02-02' });
  check('choosing an event clears the type', draftRow(swap).content_type === '' && draftRow(swap).announcement.includes('event'));
  await save(swap, { announcementKind: 'gallery' });
  await save(swap, { announcementKind: 'story' });
  check('choosing Story clears the type', draftRow(swap).content_type === '' && draftRow(swap).announcement === null);

  // ---- agent ----
  const made = await agent('/api/agent/stories', { title: 'A made-up agent stream', author: 'Synthetic Author', section: 'news', area: 'conference', body: WORDS, sourceUrl: 'https://example.invalid/stream', contentType: 'live', liveStream: { start: '2030-06-06T09:00', url: VIDEO.url } });
  check('the agent can make a typed draft', made.status < 300, made.text);
  const agentRow = one("SELECT * FROM drafts WHERE title = 'A made-up agent stream'");
  check('it is a draft only, with the details', agentRow.content_type === 'live' && agentRow.status === 'new' && JSON.parse(agentRow.content_details).start === '2030-06-06T09:00' && !storyRow(agentRow.slug ?? 'none'));
  const readBack = await agent(`/api/agent/stories/${agentRow.id}`);
  check('read-back returns the type', readBack.json.draft?.contentType === 'live' && readBack.json.draft?.liveStream?.start === '2030-06-06T09:00', readBack.text);
  const badType = await agent('/api/agent/stories', { title: 'A made-up bad type', author: 'Synthetic Author', section: 'news', area: 'conference', body: WORDS, contentType: 'poll' });
  check('an unknown type has its own error', badType.status === 400 && badType.text.includes('bad_content_type'), badType.text);
  const badLive = await agent('/api/agent/stories', { title: 'A made-up bad stream', author: 'Synthetic Author', section: 'news', area: 'conference', body: WORDS, contentType: 'live', liveStream: { start: 'tomorrow' } });
  check('a bad live time has its own error', badLive.status === 400 && badLive.text.includes('bad_live_stream'), badLive.text);
  const sectionsOn = (await agent('/api/agent/sections')).text;
  check('the agent description lists the types when on', sectionsOn.includes('contentType') && sectionsOn.includes('liveStream'));
  const studio = await fetch(BASE + '/api/stories', { headers: { Authorization: `Bearer ${PUBLISH}` } });
  const studioText = await studio.text();
  check('the Studio list includes the type', studio.status !== 200 || studioText.includes('"contentType":"video"'), studio.status);

  // ---- off again, and back ----
  await setFeatures({ videos: false });
  check('off: the page is gone', (await get(`/stories/${vSlug}/`)).status === 404);
  check('off: not in the feed, search or home', !(await feedStory(vSlug)) && !(await get('/api/search?q=video')).text.includes(vSlug) && !(await get('/')).text.includes('A made-up video item'));
  check('off: the list says so and nothing is deleted', (await get('/admin/published', people.admin)).text.includes('A made-up video item') && storyRow(vSlug).status === 'live');
  await setFeatures({ videos: true });
  check('on again: it is back', (await get(`/stories/${vSlug}/`)).status === 200 && !!(await feedStory(vSlug)));

  if (process.env.SHOTS) await screenshots({ vSlug, gSlug: draftRow(gallery).slug, aSlug: draftRow(audio).slug, lSlug, video, live: liveId, swap });

  // ---- an earlier release ----
  if (MAIN_DIR) {
    await stop();
    fs.rmSync(scratch, { recursive: true, force: true }); fs.mkdirSync(scratch, { recursive: true });
    await start(MAIN_DIR);
    person('old', 'admin');
    const r = await post('/api/admin/drafts/new', {}, people.old);
    const oid = Number(r.location.split('/').pop());
    await save(oid, { title: 'A made-up older story', dek: 'Older.', section: 'news', area: 'conference', date: '2026-06-01', storyBlocks: JSON.stringify([text()]) }, people.old);
    const op = await post(`/api/admin/drafts/${oid}/publish`, { version: draftRow(oid).updated_at }, people.old);
    check('the previous release made a database', published(op), op.location);
    const oldSlug = draftRow(oid).slug;
    await stop();
    await start();
    person('admin2', 'admin'); people.admin = people.admin2;
    check('after the upgrade the old story is an ordinary story', storyRow(oldSlug).content_type === '' && (await get(`/stories/${oldSlug}/`)).status === 200 && (await feedStory(oldSlug)).contentType === undefined);
    await setFeatures(ALL);
    const nv = await newDraft('video', 'A made-up newer video', { storyBlocks: JSON.stringify([text(), VIDEO]) });
    check('publish on the new release', published(await publish(nv)));
    const nvSlug = draftRow(nv).slug;
    await stop();
    await start(MAIN_DIR);
    person('old2', 'admin');
    const page = await get(`/stories/${nvSlug}/`);
    check('the previous release shows the typed item as a readable story', page.status === 200 && page.text.includes('A made-up newer video') && page.text.includes('made-up congregation') && page.text.includes('data-video-embed'), page.status);
    const re = await post('/api/admin/stories/edit', { slug: nvSlug }, people.old2);
    check('the previous release can open it to edit', /drafts\/\d+/.test(re.location), re.location);
    const reId = Number(/drafts\/(\d+)/.exec(re.location)?.[1]);
    await post(`/api/admin/drafts/${reId}/publish`, { version: draftRow(reId).updated_at }, people.old2);
    check('and publishing there keeps the stored type', storyRow(nvSlug).content_type === 'video');
  } else console.log('SKIP  the previous release (set MAIN_DIR)');
}

async function screenshots({ vSlug, gSlug, aSlug, lSlug, video, live, swap }) {
  const require_ = process.env.PLAYWRIGHT_ROOT ? createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'package.json')) : createRequire(import.meta.url);
  const { chromium } = require_('playwright');
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  const open = await newDraft('video', 'A made-up unfinished video', { storyBlocks: JSON.stringify([text()]) });
  for (const [width, height] of [[1280, 900], [390, 844]]) {
    const context = await browser.newContext({ viewport: { width, height } });
    const [name, value] = people.admin.cookie.split('=');
    await context.addCookies([{ name, value, url: BASE.replace('http:', 'https:'), secure: true }]).catch(() => {});
    await context.setExtraHTTPHeaders({ Cookie: people.admin.cookie });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const pages = { video: `/stories/${vSlug}/`, gallery: `/stories/${gSlug}/`, audio: `/stories/${aSlug}/`, live: `/stories/${lSlug}/`, news: '/news/', editor: `/admin/drafts/${open}`, content: '/admin/content', published: '/admin/published?kind=video', drafts: '/admin?kind=video', calendar: '/admin/calendar?month=2030-05', features: '/admin/features', new: '/admin' };
    for (const [key, url] of Object.entries(pages)) {
      await page.goto(BASE + url, { waitUntil: 'load' });
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(`${key} at ${width}px has no sideways scroll`, wide <= 1, wide);
      for (let y = 0; y < await page.evaluate(() => document.body.scrollHeight); y += 600) { await page.evaluate((to) => window.scrollTo(0, to), y); await delay(40); }
      await page.evaluate(() => Promise.all([...document.images].map((i) => i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; }))));
      await page.evaluate(() => window.scrollTo(0, 0));
      await delay(300);
      await page.screenshot({ path: path.join(SHOTS, `${key}-${width}.png`), fullPage: key !== 'calendar' });
    }
    // The editor: choosing Live stream opens its fields; leaving an event asks first.
    await page.goto(`${BASE}/admin/drafts/${open}`, { waitUntil: 'load' });
    await page.locator('[data-type-control] label', { hasText: 'Live stream' }).click();
    check(`choosing Live stream shows its fields at ${width}px`, await page.locator('#f-live-start').isVisible());
    await page.screenshot({ path: path.join(SHOTS, `editor-live-${width}.png`) });
    const size = await page.locator('[data-type-control] .ed-seg-opt').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
    check(`type choices are at least 44px tall at ${width}px`, size.every((h) => h >= 44), size);
    let asked = '';
    const second = await context.newPage();
    second.on('pageerror', (e) => errors.push(e.message));
    await page.close();
    await second.goto(`${BASE}/admin/drafts/${swap}`, { waitUntil: 'load' });
    second.once('dialog', (d) => { asked = d.message(); d.dismiss(); });
    await second.locator('[data-type-control] label', { hasText: 'Event' }).click();
    await second.locator('#f-event-date').fill('2030-02-02');
    await second.locator('[data-type-control] label', { hasText: 'Video' }).click();
    check(`leaving an event for a type asks first at ${width}px`, asked.includes('will be cleared'), asked);
    // By keyboard: every choice can be passed through, and nothing is asked while nothing was typed.
    let questions = 0;
    second.on('dialog', (d) => { questions++; d.accept(); });
    const plain = await newDraft('story', `A made-up keyboard check ${width}`, { storyBlocks: JSON.stringify([text()]) });
    await second.goto(`${BASE}/admin/drafts/${plain}`, { waitUntil: 'load' }).catch(() => {});
    questions = 0; // leaving the last page may have asked
    await second.locator('input[name="announcementKind"][value="story"]').focus();
    const passed_ = [];
    for (let i = 0; i < 7; i++) { await second.keyboard.press('ArrowRight'); passed_.push(await second.evaluate(() => document.activeElement?.name === 'announcementKind' ? document.activeElement.value : 'elsewhere')); }
    check(`the arrow keys go through every type at ${width}px`, passed_.join() === 'announcement,event,video,audio,gallery,live,story' && questions === 0, `${passed_} ${questions}`);
    await second.locator('[data-type-control] label', { hasText: 'Event' }).click();
    check(`a click on Event still goes to its date at ${width}px`, await second.evaluate(() => document.activeElement?.id === 'f-event-date'));
    check(`no page errors at ${width}px`, errors.length === 0, errors.join(' | '));
    await context.close();
  }
  await browser.close(); browser = undefined;
}

try {
  await main_();
} catch (err) {
  fails++;
  console.log('FAIL  the suite stopped', err.stack);
  console.log(logs.join('').slice(-1500));
} finally {
  if (browser) await browser.close().catch(() => {});
  await stop();
  fs.rmSync(scratch, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
}
