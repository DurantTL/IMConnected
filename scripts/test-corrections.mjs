#!/usr/bin/env node
// Public "Updated" and "Correction" notes (issue #191). Real requests and real browsers against the BUILT server on a
// throwaway data folder; synthetic data only (made-up corrections about made-up things), no email, made-up tokens.
//   npm run build
//   BASE_DIST=<a checkout of origin/main with npm run build done> [PORT=5900] [SHOTS=<folder>] [PLAYWRIGHT_ROOT=/opt/node-tools]
//     [CHROMIUM_PATH=...] [CHROMIUM_NO_SANDBOX=1] [AXE_JS=<axe.min.js>] node scripts/test-corrections.mjs
// BASE_DIST proves that a story with no note renders exactly as before, that an existing database is safe, and that
// rolling back and forward keeps the notes. Without it those checks are reported as SKIPPED.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { eraseCorrection } from '../src/lib/db/erase-correction.mjs';
import * as P from '../src/lib/permissions.ts';
import { distSnapshot } from './dist-snapshot.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 5900);
const BASE = `http://localhost:${PORT}`;
const BASE_DIST = process.env.BASE_DIST ? path.resolve(process.env.BASE_DIST) : '';
const SHOTS = process.env.SHOTS ? path.resolve(process.env.SHOTS) : '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const AGENT = 'synthetic-notes-agent-' + 'a'.repeat(40);
const PUBLISH = 'synthetic-notes-publish-' + 'p'.repeat(40);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-notes-'));
const HOOK = path.join(scratch, 'delete-files-now');
let passed = 0, fails = 0, server, browser, clock = 0;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) passed++; else fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + String(extra).slice(0, 700)}`); };
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (v) => createHash('sha256').update(v).digest('hex');
const chicago = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
const long = (ymd) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });

// ---- server. `at` starts the server's clock at that moment (test-clock-preload.cjs); 0 is the real clock. ----
const env = (at) => ({ ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: scratch, SITE_URL: BASE, AUTH_SECRET: 'synthetic-notes-auth-' + 'x'.repeat(40),
  RESEND_API_KEY: '', EMAIL_API_URL: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', TURNSTILE_SECRET_KEY: '', AGENT_API_TOKEN: AGENT, PUBLISH_TOKEN: PUBLISH,
  SCHEDULE_CHECK_MS: '200', SCHEDULE_START_DELAY_MS: '0', STORY_SYNC_TEST: '1', PUBLISH_TEST_DELETE_FILE: HOOK,
  ...(at ? { TEST_NOW: new Date(at).toISOString(), NODE_OPTIONS: '--require ' + path.join(ROOT, 'scripts/test-clock-preload.cjs') } : {}) });
const entries = new Map();
const entry = (root) => { if (!entries.has(root)) entries.set(root, root === ROOT ? distSnapshot(ROOT) : path.join(root, 'dist/server/entry.mjs')); return entries.get(root); };
async function start(root = ROOT, at = clock) {
  server = spawn(process.execPath, [entry(root)], { cwd: root, env: env(at), stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => logs.push(String(d))); server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { if ((await fetch(BASE + '/admin/login')).status === 200) return; } catch { /* starting */ } await delay(100); }
  throw new Error('server did not start: ' + logs.join('').slice(-2000));
}
const stop = async () => { if (server && server.exitCode === null && server.signalCode === null) { server.kill(); await new Promise((r) => server.once('exit', r)); } };

const db = () => { const d = openDatabase(scratch); d.exec('PRAGMA busy_timeout = 5000'); return d; };
const q = (sql, ...a) => { const d = db(); try { return d.prepare(sql).all(...a); } finally { d.close(); } };
const one = (sql, ...a) => q(sql, ...a)[0];
const run = (sql, ...a) => { const d = db(); try { return d.prepare(sql).run(...a); } finally { d.close(); } };

// ---- people: signed in by inserting a session (the sign-in flows have their own tests) ----
const people = {};
function person(key, access, sections = []) {
  const now = Date.now();
  const id = Number(run('INSERT INTO users(email,name,role,access,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)', `notes-${key}@example.invalid`, `Synthetic ${key}`, access === 'admin' ? 'admin' : 'editor', access === 'admin' ? 'full' : access, 'active', now, now).lastInsertRowid);
  for (const s of sections) run('INSERT INTO user_sections(user_id, section) VALUES (?, ?)', id, s);
  people[key] = { id, key };
  session(people[key], now);
}
/** A fresh session as of `now`, so a server with a moved clock still sees a signed-in person. */
function session(p, now = Date.now()) {
  p.token = randomBytes(32).toString('base64url');
  p.cookie = `__Host-imc_session=${p.token}`;
  run('INSERT INTO sessions(id,user_id,created_at,last_seen_at,expires_at,mfa_passed) VALUES(?,?,?,?,?,1)', sha(p.token), p.id, now, now, now + 6 * 3600_000);
}
async function restart(at = 0, root = ROOT) {
  await stop();
  clock = at;
  for (const p of Object.values(people)) session(p, at || Date.now());
  await start(root);
}

const get = async (url, as) => { const r = await fetch(BASE + url, { redirect: 'manual', headers: as ? { Cookie: as.cookie } : {} }); return { status: r.status, text: await r.text(), headers: r.headers, location: r.headers.get('location') ?? '' }; };
async function post(url, form, as, headers = {}) {
  let body = form;
  if (!(form instanceof FormData)) { body = new FormData(); for (const [k, v] of Object.entries(form)) for (const x of Array.isArray(v) ? v : [v]) body.append(k, x instanceof Blob ? x : String(x)); }
  const r = await fetch(BASE + url, { method: 'POST', redirect: 'manual', headers: { Origin: BASE, ...(as ? { Cookie: as.cookie } : {}), ...headers }, body });
  return { status: r.status, text: await r.text(), location: r.headers.get('location') ?? '' };
}
const unescapeHtml = (v) => v.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
// The page as readers get it, without the build's file names.
const main = (html) => (html.match(/<main[\s\S]*<\/main>/)?.[0] ?? '').replace(/\/_astro\/[\w.-]+/g, '/_astro/x');
const ld = (html) => html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1] ?? '';
const article = (html) => html.match(/<article[\s\S]*?<\/article>/)?.[0] ?? '';
const feed = async () => JSON.parse((await get('/stories.json')).text);
const feedStory = async (slug) => (await feed()).stories.find((s) => s.id === slug);
const rss = async () => (await get('/rss.xml')).text;

// ---- stories, made through the dashboard as a person would ----
const draftRow = (id) => one('SELECT * FROM drafts WHERE id = ?', id);
const storyRow = (slug) => one('SELECT * FROM stories WHERE slug = ?', slug);
const corrections = (slug) => q('SELECT c.* FROM story_corrections c JOIN stories s ON s.id = c.story_id WHERE s.slug = ? ORDER BY c.id', slug);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5XcAAAAASUVORK5CYII=', 'base64');
const BODY = 'Members of a made-up congregation met for a made-up afternoon of service, sorting boxes, sharing a meal and singing together.\n\n## A synthetic heading\n\nA second invented paragraph keeps the story going, long enough to show how the column reads on a phone and on a wide screen alike.';
const fieldsOf = (id, over = {}) => {
  const d = draftRow(id);
  return { version: d.updated_at, title: d.title, dek: d.dek, author: d.author || 'Synthetic Author', section: d.section || 'news', area: d.area ?? '', date: d.date, body: d.body, photoLayout: 'one', ...over };
};
async function save(id, over, as = people.admin) {
  const r = await post(`/api/admin/drafts/${id}/save`, fieldsOf(id, over), as);
  if (r.status !== 200) throw new Error(`save ${id}: ${r.status} ${r.text.slice(0, 200)}`);
}
async function newDraft(title, over = {}, as = people.admin) {
  const id = Number((await post('/api/admin/drafts/new', {}, as)).location.split('/').pop());
  await save(id, { title, dek: 'Neighbors spent an afternoon together.', section: 'news', area: 'conference', date: '2026-06-01', body: BODY, ...over }, as);
  return id;
}
async function addPhoto(id) {
  const form = new FormData();
  form.set('version', String(draftRow(id).updated_at)); form.set('op', 'upload');
  form.append('photos', new Blob([Buffer.concat([PNG, randomBytes(4)])], { type: 'image/png' }), 'synthetic.png');
  const r = await post(`/api/admin/drafts/${id}/photos`, form, people.admin);
  if (r.status !== 303) throw new Error(`photo ${id}: ${r.status}`);
}
const apiPublish = (id, extra = {}, as = people.admin) => post(`/api/admin/drafts/${id}/publish`, { version: draftRow(id).updated_at, ...extra }, as);
async function live(title, over = {}, { photo = false } = {}) {
  const id = await newDraft(title, over);
  if (photo) await addPhoto(id);
  const r = await apiPublish(id);
  if (!r.location.includes('n=published')) throw new Error(`publish ${title}: ${r.status} ${r.location}`);
  return { id, slug: draftRow(id).slug, title };
}
/** "Edit this story": the live story's draft, open again. */
async function reopen(s, as = people.admin) {
  const r = await post('/api/admin/stories/edit', { slug: s.slug }, as);
  s.id = Number(/\/admin\/drafts\/(\d+)/.exec(r.location)?.[1]);
  if (!s.id) throw new Error(`reopen ${s.slug}: ${r.status} ${r.location}`);
  return s.id;
}
const screen = (id, fields, as = people.admin, headers) => post(`/admin/drafts/${id}/publish`, { version: draftRow(id).updated_at, ...fields }, as, headers);
const shownText = (html) => { const m = /name="shownText" value="([^"]*)"/.exec(html); return m ? unescapeHtml(m[1]) : null; };
/** The whole way a person adds a note: the screen that shows it, then the button under what was shown. */
async function addNote(id, kind, text = '', as = people.admin) {
  const shown = await screen(id, { publishNote: kind, correction: text, step: 'preview' }, as);
  if (!shown.text.includes('name="shownKind"')) return shown;
  return screen(id, { publishNote: kind, correction: text, step: 'publish', shownKind: kind, ...(kind === 'correction' ? { shownText: shownText(shown.text) } : {}) }, as);
}
/** What a browser would send from the rendered form: every named input of it, the checked radio, and the textarea. */
function formFields(html, formId) {
  const form = new RegExp(`<form[^>]*id="${formId}"[\\s\\S]*?</form>`).exec(html)?.[0] ?? new RegExp('<form method="post"[^>]*class="note-actions"[\\s\\S]*?</form>').exec(html)?.[0] ?? '';
  const out = {};
  for (const [tag] of form.matchAll(/<input\b[^>]*>/g)) {
    const name = /\bname="([^"]*)"/.exec(tag)?.[1];
    if (!name || (/type="radio"/.test(tag) && !/\bchecked\b/.test(tag))) continue;
    out[name] = unescapeHtml(/\bvalue="([^"]*)"/.exec(tag)?.[1] ?? '');
  }
  const area = /<textarea name="([^"]+)"[^>]*>([\s\S]*?)<\/textarea>/.exec(form);
  if (area) out[area[1]] = unescapeHtml(area[2]);
  return out;
}
const noteState = (slug) => JSON.stringify([storyRow(slug)?.public_updated_on ?? null, corrections(slug)]);
const textOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file) : Buffer.alloc(0));
const inDatabaseFiles = (needle) => ['imconnected.db', 'imconnected.db-wal'].some((f) => textOf(path.join(scratch, f)).includes(Buffer.from(needle)));

// ==================================================================================================================
try {
  // ---- permissions, decided in one place ----
  const actor = (access, role = 'editor', sections) => ({ id: 1, role, access, sections, status: 'active' });
  check('who may add a note: Editor and administrator anywhere, a section editor in their sections, never a Contributor',
    P.can(actor('full'), 'story.note', { section: 'news' }) && P.can(actor('full', 'admin'), 'story.note', { section: 'news' })
    && P.can(actor('section', 'editor', ['news']), 'story.note', { section: 'news' }) && !P.can(actor('section', 'editor', ['youth']), 'story.note', { section: 'news' })
    && !P.can(actor('contributor'), 'story.note', { section: 'news' }) && !P.can(null, 'story.note', { section: 'news' }));
  check('only an administrator may remove a correction', P.can(actor('full', 'admin'), 'correction.remove') && !P.can(actor('full'), 'correction.remove') && !P.can(actor('section', 'editor', ['news']), 'correction.remove') && !P.can(actor('contributor'), 'correction.remove'));

  // ---- an existing database, made by the release before this one ----
  const BEFORE_ROOT = BASE_DIST || ROOT;
  if (!BASE_DIST) console.log('SKIP  comparisons and rollback with the previous release (set BASE_DIST)');
  // A database that has adopted its stories already, set up BEFORE the first start: the server must never import the built
  // archive (real stories and photos) into it, so no test and no screenshot can show anything real.
  const seed = openDatabase(scratch);
  runMigrations(seed, readMigrationsFromDir(path.join(BEFORE_ROOT, 'src/lib/db/migrations')));
  seed.prepare('INSERT INTO app_state(key,value,updated_at) VALUES(?,?,?)').run('git_adopted_at', new Date().toISOString(), Date.now());
  seed.close();
  person('admin', 'admin'); person('admin2', 'admin'); person('editor', 'full'); person('writer', 'contributor'); person('mine', 'section', ['news']); person('other', 'section', ['youth']);
  await start(BEFORE_ROOT);
  check('the database starts with no stories: nothing from the built archive', q('SELECT COUNT(*) n FROM stories')[0].n === 0 && (await get('/')).status === 200 && q('SELECT COUNT(*) n FROM stories')[0].n === 0);
  const plain = await live('Neighbors share a harvest supper in the church hall');
  const photo = await live('Pathfinders spend a rainy Saturday mending pantry shelves', {}, { photo: true });
  const edited = await live('A borrowed piano brings Friday evenings back to life');
  await reopen(edited);
  await save(edited.id, { dek: 'The dek was changed after it was first published.' });
  await apiPublish(edited.id);
  const notice = await live('Winter coat drive opens at the community room', { announcementKind: 'announcement' });
  const pages = [plain, photo, edited, notice].map((s) => `/stories/${s.slug}/`);
  const snapshot = async () => ({ pages: await Promise.all(pages.map(async (u) => { const t = (await get(u)).text; return [main(t), ld(t)]; })), feed: JSON.stringify((await feed()).stories), rss: await rss(), home: main((await get('/')).text), section: main((await get('/news/')).text) });
  const before = await snapshot();

  await restart();
  check('migration 053 adds the column and the table, and no story starts with a note', q("SELECT name FROM sqlite_master WHERE name = 'story_corrections'").length === 1 && q('SELECT COUNT(*) n FROM stories WHERE public_updated_on IS NOT NULL')[0].n === 0);
  if (BASE_DIST) {
    const after = await snapshot();
    check('stories with no note render exactly as before: <main> of four story pages', after.pages.every((p, i) => p[0] === before.pages[i][0] && p[0].length > 500), after.pages.map((p, i) => p[0] === before.pages[i][0]));
    check('... and their structured data is byte for byte the same', after.pages.every((p, i) => p[1] === before.pages[i][1] && p[1].includes('datePublished') && !p[1].includes('dateModified')));
    check('... and /stories.json stories, /rss.xml, the home page and a section page are the same', after.feed === before.feed && after.rss === before.rss && after.home === before.home && after.section === before.section);
  }
  check('a story edited before this release shows no "Updated" line and no corrections', !/byline-updated|story-corrections/.test((await get(`/stories/${edited.slug}/`)).text));

  // ---- where the choice is offered ----
  const tab = async (id, as = people.admin) => (await get(`/admin/drafts/${id}`, as)).text;
  const publishForm = (html) => /<form id="publish-form"[^>]*>[\s\S]*?<\/form>/.exec(html)?.[0] ?? '';
  const fresh = await newDraft('Children plant a pocket garden beside the school steps');
  let html = publishForm(await tab(fresh));
  check('a first publish offers no note', html.includes(`/api/admin/drafts/${fresh}/publish`) && !html.includes('publishNote'), html.slice(0, 300));
  for (const [kind, text] of [['update', ''], ['correction', 'A made-up note.']]) {
    const r = await screen(fresh, { publishNote: kind, correction: text, step: 'publish', shownKind: kind, shownText: text });
    check(`a forged ${kind} on a first publish is refused and nothing is published`, r.status === 400 && r.text.includes('isn’t live') && !storyRow(draftRow(fresh).slug ?? '') && draftRow(fresh).status !== 'published', `${r.status}`);
  }
  await reopen(plain);
  html = publishForm(await tab(plain.id));
  check('publishing changes to a live story offers three choices, "No public note" preselected', html.includes(`action="/admin/drafts/${plain.id}/publish"`) && /value="none" checked/.test(html) && /value="update"/.test(html) && /value="correction"/.test(html) && !/value="(update|correction)" checked/.test(html), html.slice(0, 500));
  check('the schedule section says a scheduled publish adds no note', (await tab(plain.id)).includes('id="schedule-no-note"'));

  // ---- the default, on every path ----
  await save(plain.id, { dek: 'A quiet change, posted by an older open tab.' });
  let r = await apiPublish(plain.id);
  check('an older open tab (no note fields) publishes with no note', r.location.includes('n=published') && noteState(plain.slug) === '[null,[]]', r.location);
  await reopen(plain);
  await save(plain.id, { dek: 'A quiet change through the publish screen.' });
  r = await screen(plain.id, { publishNote: 'none' });
  check('"No public note" publishes at once with no note', r.status === 303 && r.location.includes('n=published') && !r.location.includes('note=') && noteState(plain.slug) === '[null,[]]' && storyRow(plain.slug).dek === 'A quiet change through the publish screen.', `${r.status} ${r.location}`);
  await reopen(plain);
  r = await apiPublish(plain.id, { publishNote: 'correction', correction: 'Forged onto the old address.' });
  check('a note posted to the old publish address is refused, not silently dropped', r.location.includes('e=note_confirm') && draftRow(plain.id).status !== 'published' && noteState(plain.slug) === '[null,[]]', r.location);
  r = await screen(plain.id, { publishNote: 'banner' });
  check('an unknown choice is refused', r.status === 400 && draftRow(plain.id).status !== 'published', `${r.status}`);
  r = await get(`/admin/drafts/${plain.id}/publish`, people.admin);
  check('opening the publish screen by address changes nothing', r.status === 303 && r.location === `/admin/drafts/${plain.id}`);

  // Save and autosave never keep the choice.
  await save(plain.id, { publishNote: 'correction', correction: 'Should never be stored zzsaveonly.' });
  check('Save and autosave do not keep a note or its text', noteState(plain.slug) === '[null,[]]' && !JSON.stringify(q('SELECT * FROM drafts')).includes('zzsaveonly') && !JSON.stringify(q('SELECT * FROM draft_revisions')).includes('zzsaveonly'));
  check('... and a reload of the editor preselects "No public note" again', /value="none" checked/.test(publishForm(await tab(plain.id))));

  // ---- "Updated" ----
  const DAY1 = Date.parse('2027-03-02T05:30:00Z'); // 11:30 pm on March 1 in Chicago
  await restart(DAY1);
  check('(the test clock gives a day that differs between UTC and Chicago)', chicago(DAY1) === '2027-03-01');
  const published = storyRow(plain.slug).published_at;
  const order = (await feed()).stories.map((s) => s.id).join();
  const rssBefore = await rss();
  let story = storyRow(plain.slug);
  r = await screen(plain.id, { publishNote: 'update' });
  check('choosing "Updated" shows what readers will see and publishes nothing yet', r.status === 200 && r.text.includes('data-preview-updated>Updated March 1, 2027<') && r.text.includes('show “Updated”') && storyRow(plain.slug).rev === story.rev && draftRow(plain.id).status !== 'published', `${r.status}`);
  r = await screen(plain.id, { publishNote: 'update', step: 'publish' });
  check('... a publish without having seen it shows it again instead', r.status === 200 && draftRow(plain.id).status !== 'published');
  await get(`/stories/${plain.slug}/`); // fill the page cache
  r = await screen(plain.id, { publishNote: 'update', step: 'publish', shownKind: 'update' });
  check('... then publishes, saying so', r.status === 303 && r.location.includes('note=update') && storyRow(plain.slug).public_updated_on === '2027-03-01' && corrections(plain.slug).length === 0, `${r.status} ${r.location}`);
  check('the success message says what readers now see', (await get(r.location, people.admin)).text.includes('Readers now see “Updated March 1, 2027”'));
  html = (await get(`/stories/${plain.slug}/`)).text;
  check('the story shows "Updated <Chicago day of the publish>" in the byline, on the next request', /<span class="byline-updated">Updated <time datetime="2027-03-01">March 1, 2027<\/time>/.test(html) && !html.includes('story-corrections'));
  check('the original date does not change', html.includes('<time datetime="2026-06-01T00:00:00.000Z">June 1, 2026</time>') && storyRow(plain.slug).date === '2026-06-01');
  check('the place in lists does not change', storyRow(plain.slug).published_at === published && (await feed()).stories.map((s) => s.id).join() === order);
  let data = JSON.parse(ld(html));
  check('structured data gets dateModified, datePublished unchanged', data.dateModified === '2027-03-01' && data.datePublished === '2026-06-01T00:00:00.000Z', ld(html));
  let item = await feedStory(plain.slug);
  check('/stories.json gains "updated" (version still 1, date unchanged)', item.updated === '2027-03-01' && item.date === '2026-06-01' && !('corrections' in item) && (await feed()).version === 1, JSON.stringify(item));
  check('/rss.xml is not changed by an update, so no subscriber sees it again', (await rss()) === rssBefore);
  check('cards, the home page and section pages say nothing', !/byline-updated|>Updated /.test((await get('/')).text + (await get('/news/')).text));

  // ---- correction: what is refused, shown back and never cut ----
  await reopen(plain);
  story = storyRow(plain.slug);
  const refused = async (label, text, words) => {
    const x = await screen(plain.id, { publishNote: 'correction', correction: text, step: 'preview' });
    const y = await screen(plain.id, { publishNote: 'correction', correction: text, step: 'publish', shownKind: 'correction', shownText: text });
    check(`${label} is refused, publishes nothing and is explained`, x.status === 400 && y.status === 400 && y.text.includes(words) && !y.text.includes('name="shownKind"') && draftRow(plain.id).status !== 'published' && storyRow(plain.slug).rev === story.rev && corrections(plain.slug).length === 0, `${x.status} ${y.status}`);
    return y.text;
  };
  await refused('an empty correction', '', 'Write the correction first');
  await refused('only spaces and line breaks', '  \r\n \n ', 'Write the correction first');
  await refused('only invisible characters', '\u200B\u200E\u202E\uFEFF\u0000\u00AD', 'Write the correction first');
  const tooLong = 'The made-up count was wrong. '.repeat(18).slice(0, 501);
  html = await refused('501 characters', tooLong, 'longer than 500 characters');
  check('refused text is shown back whole, with no browser limit that would cut a paste', unescapeHtml(/<textarea name="correction"[^>]*>([\s\S]*?)<\/textarea>/.exec(html)?.[1] ?? '') === tooLong && !/<textarea name="correction"[^>]*maxlength/.test(html) && /aria-invalid="true"/.test(html));
  r = await screen(plain.id, { publishNote: 'update', correction: 'Typed, then Updated chosen.', step: 'publish', shownKind: 'update' });
  check('a typed correction with another choice is never dropped silently', r.text.includes('id="note-unused"') && r.text.includes('Typed, then Updated chosen.') && draftRow(plain.id).status !== 'published');
  r = await screen(plain.id, { publishNote: 'correction', correction: 'What was shown.', step: 'publish', shownKind: 'correction', shownText: 'Something else was shown.' });
  check('text changed after it was shown is shown again, not published', r.status === 200 && r.text.includes('after it was shown') && draftRow(plain.id).status !== 'published');

  // ---- correction: cleaned, escaped, never HTML or Markdown ----
  const HOSTILE = '  The made-up supper raised 40 boxes, not 14. zzfirstword\r\n\r\n\r\n\r\n<script>window.__pwned=1</script> <b>bold</b> **stars** [link](javascript:alert(1)) {{photo 1}} & "quotes"\u200B\u202E\u0000  ';
  const CLEAN = 'The made-up supper raised 40 boxes, not 14. zzfirstword\n\n<script>window.__pwned=1</script> <b>bold</b> **stars** [link](javascript:alert(1)) {{photo 1}} & "quotes"';
  r = await addNote(plain.id, 'correction', HOSTILE);
  check('a correction publishes after it was shown', r.status === 303 && r.location.includes('note=correction'), `${r.status} ${r.text.slice(0, 300)}`);
  check('the address holds no correction text', !/zzfirstword/.test(r.location));
  check('invisible characters are removed and blank lines collapsed; nothing else is changed', corrections(plain.slug)[0].text === CLEAN && corrections(plain.slug)[0].date === '2027-03-01', JSON.stringify(corrections(plain.slug)[0]));
  html = (await get(`/stories/${plain.slug}/`)).text;
  const block = /<section class="story-corrections"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';
  check('the story ends with the correction and its date, escaped, never as HTML or Markdown', block.includes('<h2 id="corrections-title">Correction</h2>') && block.includes('March 1, 2027') && block.includes('&lt;script&gt;') && !/<script|<b>|<strong>|<a /.test(block) && block.includes('**stars**') && block.includes('{{photo 1}}'), block.slice(0, 500));
  check('the corrections come after the story text and before the share buttons', html.indexOf('id="article-body"') < html.indexOf('story-corrections') && html.indexOf('story-corrections') < html.indexOf('class="share"'));
  item = await feedStory(plain.slug);
  check('/stories.json gains "corrections" (date and plain text)', item.corrections.length === 1 && item.corrections[0].date === '2027-03-01' && item.corrections[0].text === CLEAN && Object.keys(item.corrections[0]).join() === 'date,text', JSON.stringify(item.corrections));
  check('a correction text is not in structured data, /rss.xml, the home or a section page', !ld(html).includes('zzfirstword') && !(await rss()).includes('zzfirstword') && !(await get('/')).text.includes('zzfirstword') && !(await get('/news/')).text.includes('zzfirstword'));
  let search = JSON.parse((await get('/api/search?q=zzfirstword')).text);
  for (let i = 0; i < 30 && search.ok === false; i++) { await delay(100); search = JSON.parse((await get('/api/search?q=zzfirstword')).text); }
  check('a correction is not searchable', search.ok === true && !JSON.stringify(search.results ?? search.hits ?? []).includes(plain.slug), JSON.stringify(search).slice(0, 300));
  let audits = q("SELECT * FROM audit_log WHERE action = 'draft.publish' ORDER BY id DESC LIMIT 1")[0];
  check('the publish audit names the note and the correction id, never the text', JSON.parse(audits.detail).note === 'correction' && JSON.parse(audits.detail).correctionId === corrections(plain.slug)[0].id && !JSON.stringify(q('SELECT * FROM audit_log')).includes('zzfirstword'), audits.detail);

  // ---- a second correction, on a later day: conflicts and repeats add nothing ----
  const DAY2 = Date.parse('2027-04-10T17:00:00Z');
  await restart(DAY2);
  await reopen(plain);
  const staleVersion = draftRow(plain.id).updated_at;
  const SECOND = 'The made-up choir sang on Friday, not Sunday. zzsecondword';
  await save(plain.id, { dek: 'Changed by a colleague while the screen was open.' }, people.editor);
  const state = noteState(plain.slug);
  r = await screen(plain.id, { version: staleVersion, publishNote: 'correction', correction: SECOND, step: 'publish', shownKind: 'correction', shownText: SECOND });
  check('a version conflict publishes nothing, keeps the typed text and keeps the old version', r.status === 409 && r.text.includes('zzsecondword') && r.text.includes('name="version" value="' + staleVersion + '"') && r.text.includes('name="latest"') && noteState(plain.slug) === state && draftRow(plain.id).status !== 'published', `${r.status}`);
  r = await screen(plain.id, { version: staleVersion, latest: draftRow(plain.id).updated_at, publishNote: 'correction', correction: SECOND });
  check('"I have checked the latest version" shows the preview again and publishes nothing', r.status === 200 && r.text.includes('name="shownKind"') && noteState(plain.slug) === state);
  const exact = { version: draftRow(plain.id).updated_at, publishNote: 'correction', correction: SECOND, step: 'publish', shownKind: 'correction', shownText: SECOND };
  const both = await Promise.all([post(`/admin/drafts/${plain.id}/publish`, exact, people.admin), post(`/admin/drafts/${plain.id}/publish`, exact, people.admin)]);
  check('two presses at once add one correction', corrections(plain.slug).length === 2 && both.filter((x) => x.status === 303).length === 1, both.map((x) => x.status).join());
  r = await post(`/admin/drafts/${plain.id}/publish`, exact, people.admin);
  check('sending the same form again adds nothing', r.status >= 400 && corrections(plain.slug).length === 2, `${r.status}`);
  html = (await get(`/stories/${plain.slug}/`)).text;
  check('both are listed, oldest first, under "Corrections"; "Updated" shows only the latest day', html.includes('<h2 id="corrections-title">Corrections</h2>') && html.indexOf('zzfirstword') < html.indexOf('zzsecondword') && html.indexOf('zzfirstword') > 0 && (html.match(/class="byline-updated"/g) ?? []).length === 1 && html.includes('Updated <time datetime="2027-04-10">April 10, 2027'));
  check('structured data and the feed follow the latest day', JSON.parse(ld(html)).dateModified === '2027-04-10' && (await feedStory(plain.slug)).updated === '2027-04-10');

  // 500 characters is allowed, and a long paste is never cut.
  await reopen(photo);
  const FIVE = 'ö'.repeat(499) + '.';
  r = await addNote(photo.id, 'correction', FIVE);
  check('exactly 500 characters is accepted whole', r.status === 303 && corrections(photo.slug)[0]?.text === FIVE, `${r.status}`);

  // ---- a failure after the note is written rolls everything back ----
  await reopen(photo);
  const failing = noteState(photo.slug), rev = storyRow(photo.slug).rev;
  fs.writeFileSync(HOOK, '1');
  await addPhoto(photo.id);
  r = await addNote(photo.id, 'correction', 'A made-up correction that must not survive zzrolledback.');
  fs.rmSync(HOOK);
  check('a publish that fails inside its transaction adds no note', r.status >= 400 && noteState(photo.slug) === failing && storyRow(photo.slug).rev === rev && !q('SELECT * FROM story_corrections').some((c) => c.text.includes('zzrolledback')), `${r.status} ${r.text.slice(0, 200)}`);

  // ---- who may ----
  await restart();
  await reopen(edited);
  const untouched = noteState(edited.slug);
  const forged = { version: draftRow(edited.id).updated_at, publishNote: 'correction', correction: 'Forged.', step: 'publish', shownKind: 'correction', shownText: 'Forged.' };
  for (const [who, expect] of [['writer', [403, 404]], ['other', [403, 404]]]) {
    const a = await post(`/admin/drafts/${edited.id}/publish`, forged, people[who]);
    const b = await post(`/api/admin/drafts/${edited.id}/publish`, forged, people[who]);
    check(`a forged note from ${who === 'writer' ? 'a Contributor' : 'a section editor of another section'} is refused`, expect.includes(a.status) && expect.includes(b.status) && noteState(edited.slug) === untouched && draftRow(edited.id).status !== 'published', `${a.status} ${b.status}`);
  }
  r = await post(`/admin/drafts/${edited.id}/publish`, forged, people.admin, { Origin: 'http://elsewhere.invalid' });
  check('a cross-origin post is refused', r.status === 403 && noteState(edited.slug) === untouched);
  r = await post(`/admin/drafts/${edited.id}/publish`, { ...forged, page_user: people.editor.id }, people.admin);
  check('a page opened by someone else is refused', r.status === 409 && r.text.includes('Someone else is signed in') && noteState(edited.slug) === untouched);
  r = await addNote(edited.id, 'update', '', people.mine);
  check('a section editor adds a note in their own section', r.status === 303 && storyRow(edited.slug).public_updated_on === chicago(Date.now()), `${r.status} ${r.text.slice(0, 300)}`);

  // ---- every other publishing path ----
  await reopen(edited);
  const kept = noteState(plain.slug);
  // Scheduled: the note is not carried, even when forged into the schedule post.
  await save(edited.id, { dek: 'Published by the clock.' });
  const editedNote = noteState(edited.slug);
  r = await post(`/api/admin/drafts/${edited.id}/schedule`, { version: draftRow(edited.id).updated_at, publish_at: `${chicago(Date.now() + 30 * 86400_000)}T09:00`, publishNote: 'correction', correction: 'Carried by a schedule zzsched.' }, people.admin);
  run('UPDATE drafts SET publish_at = ? WHERE id = ?', Date.now() + 200, edited.id);
  for (let i = 0; i < 60 && draftRow(edited.id).status !== 'published'; i++) await delay(150);
  check('a scheduled publish adds no note (and keeps the earlier one)', draftRow(edited.id).status === 'published' && storyRow(edited.slug).dek === 'Published by the clock.' && noteState(edited.slug) === editedNote && !inDatabaseFiles('zzsched'), `${r.location} ${draftRow(edited.id).status}`);
  // Bulk publish.
  await reopen(edited);
  await save(edited.id, { dek: 'Published in bulk.' });
  r = await post('/admin/bulk', { action: 'publish', step: 'run', id: edited.id, [`v_${edited.id}`]: draftRow(edited.id).updated_at, publishNote: 'correction', correction: 'Bulk zzbulk.', back: '/admin' }, people.admin);
  check('bulk publish adds no note', storyRow(edited.slug).dek === 'Published in bulk.' && noteState(edited.slug) === editedNote && !inDatabaseFiles('zzbulk'), `${r.status} ${r.text.slice(r.text.indexOf('<h1'), r.text.indexOf('<h1') + 200)}`);
  check('... and its confirmation says so', (await post('/admin/bulk', { action: 'publish', step: 'confirm', id: fresh, [`v_${fresh}`]: draftRow(fresh).updated_at, back: '/admin' }, people.admin)).text.includes('without an “Updated” or “Correction” note'));
  // Bulk edit.
  r = await post('/admin/bulk', { action: 'editstory', step: 'run', slug: plain.slug, tick_featured: 'on', e_featured: 'on', publishNote: 'update' }, people.admin);
  check('bulk edit adds no note and keeps the notes', storyRow(plain.slug).featured === 1 && noteState(plain.slug) === kept, `${r.status}`);
  // Studio: publishes over a live story.
  const studio = (title, extra = {}) => fetch(BASE + '/api/publish', { method: 'POST', headers: { Authorization: `Bearer ${PUBLISH}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ newsletter: { name: 'Synthetic', issueDate: '2026-06-01' }, stories: [{ ref: 'z', title, section: 'news', area: 'conference', author: 'Studio Author', body: 'Studio replacement text, plain and synthetic, long enough.', ...extra }] }) });
  const forgedNotes = { publishNote: 'correction', correction: 'Studio zzstudio.', corrections: [{ date: '2027-01-01', text: 'Studio zzstudio.' }], updated: '2027-01-01' };
  let res = await studio('Synthetic Studio story', forgedNotes);
  let made = (await res.json()).stories?.[0]?.slug;
  res = await studio('Synthetic Studio story', forgedNotes);
  check('Studio adds no note, on a new story or over a live one', res.status === 200 && noteState(made) === '[null,[]]' && !inDatabaseFiles('zzstudio'), `${res.status}`);
  // The AI agent.
  const agent = (url, body) => fetch(BASE + url, { method: 'POST', headers: { Authorization: `Bearer ${AGENT}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  res = await agent('/api/agent/stories/reopen', { slug: plain.slug, requestId: 'notes-reopen-1', changes: { dek: 'Proposed by the agent.' }, ...forgedNotes, correction: 'Agent zzagent.' });
  await agent('/api/agent/stories', { title: 'Synthetic agent story', section: 'news', area: 'conference', author: 'Agent', body: BODY, sourceUrl: 'https://example.invalid/a', ...forgedNotes, correction: 'Agent zzagent.' });
  check('the AI agent cannot add, change or remove a note', noteState(plain.slug) === kept && !inDatabaseFiles('zzagent') && !inDatabaseFiles('zzstudio'), `${res.status}`);
  check('only the dashboard publish writes notes, and only removal deletes them', (() => {
    const files = fs.readdirSync(path.join(ROOT, 'src'), { recursive: true }).filter((f) => /\.(ts|astro)$/.test(f)).map((f) => [f, fs.readFileSync(path.join(ROOT, 'src', f), 'utf8')]);
    const who = (re) => files.filter(([, t]) => re.test(t)).map(([f]) => f).sort().join();
    return who(/recordNote\(/) === 'lib/story-notes.ts,lib/story-publish.ts' && who(/(INSERT INTO|DELETE FROM|UPDATE) story_corrections|SET public_updated_on/) === 'lib/story-notes.ts';
  })());
  // The import script, over a story that has notes. --dir and --public point at a made-up folder: its default is the
  // real archive in the repository, which must never reach this database (or a screenshot).
  const imported = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-notes-import-'));
  const content = path.join(imported, 'src/content/stories');
  fs.mkdirSync(content, { recursive: true });
  fs.writeFileSync(path.join(content, `${plain.slug}.md`), `---\ntitle: "Imported synthetic title"\nsection: news\narea: conference\nauthor: Importer\ndate: 2026-06-01\nupdated: 2027-01-01\ncorrections: [{ date: 2027-01-01, text: "Import zzimport." }]\n---\n\nImported synthetic text.\n`);
  const run2 = spawnSync(process.execPath, [path.join(ROOT, 'scripts/import-git-stories.mjs'), '--dir', content, '--public', path.join(imported, 'public'), '--apply', '--force'], { cwd: imported, env: { ...env(0), DATA_DIR: scratch }, encoding: 'utf8' });
  check('the import script, even with --force, rewrites the story but adds and removes no note', storyRow(plain.slug).title === 'Imported synthetic title' && noteState(plain.slug) === kept && !inDatabaseFiles('zzimport'), `${run2.status} ${run2.stdout?.slice(-300)} ${run2.stderr?.slice(-300)}`);
  fs.rmSync(imported, { recursive: true, force: true });

  check('only the stories this test made are in the database: nothing from the repository’s archive', q("SELECT COUNT(*) n FROM stories WHERE source = 'git'")[0].n <= 1 && !q('SELECT title FROM stories').some((s) => /baptism/i.test(s.title)));

  // ---- unpublish and publish again ----
  r = await post('/api/admin/stories/unpublish', { slug: plain.slug }, people.admin);
  check('an unpublished story shows nothing', (await get(`/stories/${plain.slug}/`)).status === 404 && !(await feed()).stories.some((s) => s.id === plain.slug) && noteState(plain.slug) === kept, `${r.status}`);
  const again = one("SELECT id FROM drafts WHERE slug = ? AND status <> 'rejected'", plain.slug).id;
  html = publishForm(await tab(again));
  check('publishing again after an unpublish offers no note', html.includes(`/api/admin/drafts/${again}/publish`) && !html.includes('publishNote'), html.slice(0, 200));
  r = await addNote(again, 'update');
  check('... and a forged one is refused', r.status === 400 && draftRow(again).status !== 'published' && noteState(plain.slug) === kept, `${r.status}`);
  r = await apiPublish(again);
  html = (await get(`/stories/${plain.slug}/`)).text;
  check('published again, its past corrections and "Updated" date are back', r.location.includes('n=published') && html.includes('zzfirstword') && html.includes('zzsecondword') && html.includes('datetime="2027-04-10"'), r.location);

  await reviewRoundChecks();

  // ---- rolling back to the previous release and forward again ----
  if (BASE_DIST) {
    const saved = noteState(plain.slug);
    await restart(0, BASE_DIST);
    html = (await get(`/stories/${plain.slug}/`)).text;
    check('rolled back: the older release serves the story, without the notes it does not know', html.includes('id="article-body"') && !html.includes('zzfirstword') && (await get('/stories.json')).status === 200);
    await reopen(plain);
    await save(plain.id, { dek: 'Changed by the older release.' });
    r = await apiPublish(plain.id);
    check('... and can publish a change over it, leaving the notes alone', r.location.includes('n=published') && noteState(plain.slug) === saved, r.location);
    await restart();
    html = (await get(`/stories/${plain.slug}/`)).text;
    check('rolled forward: every note is back', html.includes('zzfirstword') && html.includes('zzsecondword') && html.includes('Changed by the older release.'));
  }

  // ---- the browser: keyboard, with and without JavaScript, print, Listen, sizes, axe, screenshots ----
  await browserChecks(plain, edited);

  // ---- removing a correction ----
  await restart();
  await removalChecks();
  const [first, second] = corrections(plain.slug);
  const storyId = storyRow(plain.slug).id;
  const place = `/admin/corrections/${storyId}`;
  for (const who of ['writer', 'mine', 'editor']) {
    const a = await get(place, people[who]);
    const b = await post(place, { correction_id: first.id }, people[who]);
    check(`${who === 'mine' ? 'a section editor' : who === 'writer' ? 'a Contributor' : 'an Editor'} cannot see or remove corrections`, a.status === 403 && b.status === 403 && corrections(plain.slug).length === 2, `${a.status} ${b.status}`);
  }
  r = await post(place, { correction_id: first.id }, people.admin, { Origin: 'http://elsewhere.invalid' });
  check('a cross-origin removal is refused', r.status === 403 && corrections(plain.slug).length === 2);
  html = (await get(`${place}?remove=${first.id}`, people.admin)).text;
  check('the administrator is asked to confirm, and told what backups and caches keep', html.includes('id="confirm-remove"') && html.includes('zzfirstword') && html.includes('about five weeks') && corrections(plain.slug).length === 2);
  check('a link to the corrections is on the editor page and the Published list, for administrators only', (await get(`/admin/drafts/${plain.id}`, people.admin)).text.includes(`href="${place}"`) && (await get('/admin/published', people.admin)).text.includes(`href="${place}"`) && !(await get('/admin/published', people.editor)).text.includes('/admin/corrections/'));
  check('(the text is in the database files before removal)', inDatabaseFiles('zzfirstword'));
  await get(`/stories/${plain.slug}/`); await get('/stories.json');
  const updated = storyRow(plain.slug).public_updated_on;
  r = await post(place, { correction_id: first.id }, people.admin);
  check('removal answers with a redirect', r.status === 303 && r.location.includes('n=removed'), `${r.status} ${r.location}`);
  html = (await get(`/stories/${plain.slug}/`)).text;
  check('the page and the feed change on the next request', !html.includes('zzfirstword') && html.includes('zzsecondword') && !(await get('/stories.json')).text.includes('zzfirstword') && html.includes('<h2 id="corrections-title">Correction</h2>') && storyRow(plain.slug).public_updated_on === updated);
  check('the text is gone from the database and its write-ahead log', !inDatabaseFiles('zzfirstword') && corrections(plain.slug).map((c) => c.id).join() === String(second.id));
  audits = q("SELECT * FROM audit_log WHERE action = 'story.correction_remove' AND target = ?", `story:${storyId}`);
  check('one audit entry, ids only', audits.length === 1 && audits[0].user_id === people.admin.id && audits[0].target === `story:${storyId}` && audits[0].detail === JSON.stringify({ correctionId: first.id }), JSON.stringify(audits));
  r = await post(place, { correction_id: first.id }, people.admin);
  check('removing it again changes and records nothing', r.location.includes('n=gone') && q("SELECT COUNT(*) n FROM audit_log WHERE action = 'story.correction_remove' AND target = ?", `story:${storyId}`)[0].n === 1);
  check('a correction of another story cannot be removed from this address', (await post(place, { correction_id: corrections(photo.slug)[0].id }, people.admin)).location.includes('n=gone') && corrections(photo.slug).length === 1);
  r = await post(place, { correction_id: second.id }, people.admin);
  html = (await get(`/stories/${plain.slug}/`)).text;
  check('with the last one removed there is no corrections block; "Updated" stays', !html.includes('story-corrections') && html.includes('class="byline-updated"') && !('corrections' in (await feedStory(plain.slug))));
  check('no correction text ever reached the server log', !/zzfirstword|zzsecondword|zzrolledback/.test(logs.join('')));
} catch (err) {
  fails++;
  console.log('FAIL  the suite stopped', err.stack, logs.join('').slice(-1500));
} finally {
  if (browser) await browser.close().catch(() => {});
  await stop();
  fs.rmSync(scratch, { recursive: true, force: true });
}

/** The review round: signed-in mix-ups, the screen following the choice, refusals, and the guard inside the transaction. */
async function reviewRoundChecks() {
  const s = await live('A made-up quilting group finishes its winter blankets');
  await reopen(s);
  // Someone else signs in on the computer between the screen and the press: the rendered form, another session.
  const TYPED = 'A made-up count was wrong. zztypedbyfirst';
  const shown = await screen(s.id, { publishNote: 'correction', correction: TYPED, step: 'preview' });
  const fields = { ...formFields(shown.text, 'note-form'), step: 'publish' };
  check('the publish screen sends who it was opened by', fields.page_user === String(people.admin.id) && fields.correction === TYPED, JSON.stringify(fields));
  let r = await post(`/admin/drafts/${s.id}/publish`, fields, people.admin2);
  check('pressed under another sign-in, it is refused on the same screen and publishes nothing', r.status === 409 && r.text.includes('Someone else is signed in') && draftRow(s.id).status !== 'published' && noteState(s.slug) === '[null,[]]', `${r.status} ${r.location}`);
  check('... and the other person is not shown what was typed', !r.text.includes('zztypedbyfirst') && !r.text.includes('name="shownText"'));

  // The screen follows the choice.
  const updated = await screen(s.id, { publishNote: 'update' });
  check('the "Updated" screen already holds the correction box, and offers "Check how it looks"', updated.text.includes('name="correction"') && updated.text.includes('value="preview">Check how it looks'));
  r = await post(`/admin/drafts/${s.id}/publish`, { ...formFields(updated.text, 'note-form'), publishNote: 'correction', step: 'preview' }, people.admin);
  check('switching to "Correction" there is not greeted with an error', r.status === 200 && !r.text.includes('id="note-error"') && r.text.includes('name="correction"'), `${r.status}`);
  r = await post(`/admin/drafts/${s.id}/publish`, { ...formFields(updated.text, 'note-form'), publishNote: 'correction', step: 'publish' }, people.admin);
  check('... nor is pressing the old "Updated" button after switching, and nothing is published', r.status === 200 && !r.text.includes('id="note-error"') && !r.text.includes('after it was shown') && draftRow(s.id).status !== 'published', `${r.status}`);

  // The date warning.
  await save(s.id, { date: '2026-06-09' });
  r = await screen(s.id, { publishNote: 'update' });
  check('a changed story date is pointed out before publishing', /id="note-date-changes">You also changed the story’s date: readers will see June 9, 2026 instead of June 1, 2026\./.test(r.text));
  await save(s.id, { date: '2026-06-01' });
  check('... and only when it changed', !(await screen(s.id, { publishNote: 'update' })).text.includes('note-date-changes'));

  // A quiet publish that conflicts goes back to the editor.
  r = await screen(s.id, { publishNote: 'none', version: draftRow(s.id).updated_at - 1 });
  check('"No public note" that conflicts goes back to the editor, as before', r.status === 303 && r.location === `/admin/drafts/${s.id}?e=conflict`, `${r.status} ${r.location}`);

  // The guard inside the transaction: the story goes off the site after the screen has read it, before the publish writes.
  const sent = { version: draftRow(s.id).updated_at, publishNote: 'update', step: 'publish', shownKind: 'update' };
  const holder = db();
  holder.exec('BEGIN IMMEDIATE');
  const pending = post(`/admin/drafts/${s.id}/publish`, sent, people.admin);
  await delay(700);
  holder.prepare("UPDATE stories SET status = 'unpublished', rev = rev + 1 WHERE slug = ?").run(s.slug);
  holder.exec('COMMIT'); holder.close();
  r = await pending;
  check('a story taken off the site while the note waits to be written gets nothing (checked inside the transaction)', r.status === 400 && r.text.includes('isn’t live') && storyRow(s.slug).status === 'unpublished' && noteState(s.slug) === '[null,[]]' && draftRow(s.id).status !== 'published', `${r.status} ${r.location} ${noteState(s.slug)}`);

  // A repeated post.
  const twice = await live('A made-up bicycle repair morning behind the fellowship hall');
  await reopen(twice);
  const version = draftRow(twice.id).updated_at;
  const press = { version, publishNote: 'update', step: 'publish', shownKind: 'update' };
  await post(`/admin/drafts/${twice.id}/publish`, press, people.admin);
  r = await post(`/admin/drafts/${twice.id}/publish`, press, people.admin);
  check('a repeated post says it may already be published and links to the story', r.status === 400 && r.text.includes('may already be published') && r.text.includes(`/stories/${twice.slug}/`), `${r.status}`);

  // The line about earlier corrections is only for a correction.
  await reopen(twice);
  await addNote(twice.id, 'correction', 'A made-up time was wrong.');
  await reopen(twice);
  const earlier = async (kind) => (await screen(twice.id, { publishNote: kind, correction: kind === 'correction' ? 'Another made-up fix.' : '', step: 'preview' })).text.includes('id="note-earlier"');
  check('"the earlier correction stays listed" shows for a correction only', await earlier('correction') && !(await earlier('update')) && !(await earlier('none')));
}

/** Many random additions and removals, searching the file after each removal: a plain DELETE leaves about 1 copy in 400. */
function churnChecks() {
  const dir = path.join(scratch, 'churn');
  const db = openDatabase(dir);
  runMigrations(db, readMigrationsFromDir(new URL('../src/lib/db/migrations', import.meta.url).pathname));
  db.exec('PRAGMA foreign_keys = OFF');
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const live = new Map(), left = [];
  let n = 0, removed = 0;
  for (let i = 0; i < 3000; i++) {
    if (rnd() < 0.55 || !live.size) {
      const mark = `zz${String(++n).padStart(6, '0')}qq`, story = 1 + (i % 40), text = mark + ' '.repeat(Math.floor(rnd() * 480));
      live.set(Number(db.prepare("INSERT INTO story_corrections (story_id, date, text, created_at, created_by) VALUES (?, '2026-01-01', ?, ?, 3)").run(story, text, i).lastInsertRowid), { story, text, at: i });
    } else {
      const id = [...live.keys()][Math.floor(rnd() * live.size)], row = live.get(id);
      db.exec('BEGIN IMMEDIATE'); eraseCorrection(db, id, row.story); db.exec('COMMIT');
      live.delete(id); removed++;
      db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
      if (fs.readFileSync(path.join(dir, 'imconnected.db')).includes(row.text.trim())) left.push(id);
    }
  }
  const rows = db.prepare('SELECT * FROM story_corrections ORDER BY id').all();
  check('after 1,000 and more random removals, no removed text was ever left in the file', removed > 1000 && left.length === 0, `${removed} removed, ${left.length} left`);
  check('... every other correction keeps its id, story, date, text, time and author', rows.length === live.size && rows.every((r) => { const l = live.get(r.id); return l && r.story_id === l.story && r.text === l.text && r.created_at === l.at && r.date === '2026-01-01' && r.created_by === 3; }));
  const next = Number(db.prepare("INSERT INTO story_corrections (story_id, date, text, created_at) VALUES (1, '2026-01-01', 'x', 1)").run().lastInsertRowid);
  check('... an id is never used again, and a wrong story removes nothing', next === n + 1 && eraseCorrection(db, next, 2) === false && db.prepare('SELECT COUNT(*) c FROM story_corrections').get().c === rows.length + 1);
  db.close();
}

/** Removing long corrections one by one: none may stay anywhere in the database file or its write-ahead log. */
async function removalChecks() {
  churnChecks();
  const s = await live('A made-up seed library opens in the church basement');
  const COUNT = 14;
  const mark = (i) => `zzlong${String(i).padStart(2, '0')}q`;
  for (let i = 0; i < COUNT; i++) {
    await reopen(s);
    await addNote(s.id, 'correction', `${mark(i)} ${'A made-up figure in the story was wrong and is now right. '.repeat(7)}`.slice(0, 430));
  }
  const rows = corrections(s.slug);
  const id = storyRow(s.slug).id, place = `/admin/corrections/${id}`;
  check('fourteen long corrections are in the database', rows.length === COUNT && rows.every((c) => c.text.length >= 400) && inDatabaseFiles(mark(0)));
  const found = [];
  for (let i = 0; i < COUNT; i++) {
    const r = await post(place, { correction_id: rows[i].id }, people.admin);
    if (!r.location.includes('n=removed')) found.push(`remove ${i}: ${r.status} ${r.location}`);
    for (let j = 0; j <= i; j++) if (inDatabaseFiles(mark(j))) found.push(`${mark(j)} after removing ${i}`);
  }
  check('after each removal, no removed text is anywhere in the database file or the write-ahead log', found.length === 0, `${found.length} sightings: ${found.slice(0, 6).join(', ')}`);

  // The removal screen's own mix-up guard, with the rendered form.
  await reopen(s);
  await addNote(s.id, 'correction', 'zzguard A made-up day was wrong.');
  const only = corrections(s.slug)[0];
  const page = (await get(`${place}?remove=${only.id}`, people.admin)).text;
  const fields = formFields(page, 'confirm');
  let r = await post(place, fields, people.admin2);
  check('a confirmation pressed under another sign-in removes nothing', fields.page_user === String(people.admin.id) && r.location.includes('e=other_user') && corrections(s.slug).length === 1, `${JSON.stringify(fields)} ${r.location}`);

  // Something is reading the database (as the nightly backup does): the removal must not stall or claim too much.
  const reader = db();
  reader.exec('BEGIN');
  reader.prepare('SELECT COUNT(*) FROM story_corrections').get();
  const started = Date.now();
  r = await post(place, { correction_id: only.id }, people.admin);
  const took = Date.now() - started;
  check('with a reader open, removal answers quickly and the page is off the site', r.location.includes('n=removed') && took < 2000 && !(await get(`/stories/${s.slug}/`)).text.includes('zzguard'), `${took}ms ${r.location}`);
  const at = Date.now();
  let shown = (await get(r.location, people.admin)).text;
  check('... the screen says a copy is still in the database files', shown.includes('id="scrub-pending"') && inDatabaseFiles('zzguard') && q("SELECT COUNT(*) n FROM app_state WHERE key = 'corrections_scrub_pending'")[0].n === 1 && Date.now() - at < 2000);
  reader.exec('COMMIT'); reader.close();
  for (let i = 0; i < 100 && q("SELECT COUNT(*) n FROM app_state WHERE key = 'corrections_scrub_pending'")[0].n; i++) await delay(200);
  check('... and clears it by itself once the reader is gone', q("SELECT COUNT(*) n FROM app_state WHERE key = 'corrections_scrub_pending'")[0].n === 0 && !inDatabaseFiles('zzguard'));
  shown = (await get(place, people.admin)).text;
  check('... then the screen says nothing is left', !shown.includes('id="scrub-pending"'));

  // Still waiting when the server restarts: finished at the next start.
  await reopen(s);
  await addNote(s.id, 'correction', 'zzrestart A made-up room was wrong.');
  const last = corrections(s.slug)[0];
  const held = db();
  held.exec('BEGIN');
  held.prepare('SELECT COUNT(*) FROM story_corrections').get();
  await post(place, { correction_id: last.id }, people.admin);
  await stop();
  held.exec('COMMIT'); held.close();
  await restart();
  await get('/admin', people.admin); // the first admin request runs the daily cleanup
  check('a clearing still waiting is finished after a restart', q("SELECT COUNT(*) n FROM app_state WHERE key = 'corrections_scrub_pending'")[0].n === 0 && !inDatabaseFiles('zzrestart'));
}

async function browserChecks(plain, edited) {
  let chromium;
  try {
    ({ chromium } = createRequire((process.env.PLAYWRIGHT_ROOT || '/opt/node-tools') + '/package.json')('playwright'));
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium', headless: true, args: ['--no-sandbox'] });
  } catch (err) { console.log('SKIP  browser checks (Playwright/Chromium not available):', err.message.slice(0, 100)); return; }
  const axePath = process.env.AXE_JS && fs.existsSync(process.env.AXE_JS) ? process.env.AXE_JS : '';
  if (!axePath) console.log('SKIP  axe checks (set AXE_JS to an axe.min.js)');
  const context = async (width, { js = true, who = 'admin' } = {}) => {
    const c = await browser.newContext({ viewport: { width, height: 900 }, javaScriptEnabled: js, baseURL: BASE });
    if (who) await c.addCookies([{ name: '__Host-imc_session', value: people[who].token, domain: 'localhost', path: '/', secure: true, httpOnly: true }]);
    return c;
  };
  const shot = async (page, name, full = true) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: full }); };
  const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  const small = (page, sel) => page.evaluate((s) => [...document.querySelectorAll(s)].filter((e) => e.getClientRects().length).map((e) => { const r = (e.closest('label') ?? e).getBoundingClientRect(); return [e.textContent.trim().slice(0, 30) || e.value, Math.round(r.width), Math.round(r.height)]; }).filter(([, w, h]) => w < 44 || h < 44), sel);
  const axe = async (page, label, include) => {
    if (!axePath) return;
    await page.addScriptTag({ path: axePath });
    const found = await page.evaluate(async (inc) => (await window.axe.run(inc ? { include: inc } : document)).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`), include);
    check(`axe: ${label}`, found.length === 0, found.join(' | '));
  };

  await restart();
  await reopen(edited);
  // A story with one correction and one with an update only, for the pictures.
  const garden = await live('Volunteers sort winter coats before the first hard frost', {}, { photo: true });
  await reopen(garden);
  await addNote(garden.id, 'update');
  const coats = await live('Youth choir learns its first anthem in three weeks', {}, { photo: true });
  await reopen(coats);
  await addNote(coats.id, 'correction', 'An earlier version gave the wrong day for the made-up rehearsal. It was Thursday.');
  const many = await live('Summer camp kitchen gets a new roof with many hands');
  for (const t of ['An earlier version said 12 made-up volunteers took part. There were 21.', 'The made-up roof was finished in July, not June.', 'A name in this story has been corrected.']) {
    await reopen(many);
    await addNote(many.id, 'correction', t);
  }
  const TEXT = 'An earlier version said the made-up supper was on Sunday.\nIt was held on Saturday.';

  for (const js of [true, false]) {
    for (const width of js ? [390, 1280] : [390]) {
      const tag = `${js ? 'js' : 'nojs'} ${width}px`;
      const ctx = await context(width, { js });
      const page = await ctx.newPage();
      const flow = await live(`Small country congregation opens its doors, ${tag}`);
      await reopen(flow);
      await page.goto(`/admin/drafts/${flow.id}`);
      if (js) await page.locator('[data-open-panel="review"]:visible').first().click();
      const radios = page.locator('#publish-form input[name="publishNote"]');
      check(`the choice is three radios with "No public note" chosen (${tag})`, await radios.count() === 3 && await radios.nth(0).isChecked());
      // Keyboard only: arrows move the choice, Tab reaches the button, Enter presses it.
      await radios.nth(0).focus();
      await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
      check(`arrow keys reach "Correction" (${tag})`, await radios.nth(2).isChecked());
      check(`choices are 44px targets and nothing scrolls sideways (${tag})`, (await small(page, '#publish-form input[name="publishNote"], #publish-form button')).length === 0 && await sideways(page) <= 0, JSON.stringify(await small(page, '#publish-form input[name="publishNote"], #publish-form button')));
      if (js) { await page.locator('#publish-note').scrollIntoViewIfNeeded(); await shot(page, `publish-choice-${width}`, false); await axe(page, `the Publish tab (${tag})`, ['#publish-note']); }
      await page.keyboard.press('Tab');
      await Promise.all([page.waitForURL(/\/publish$/), page.keyboard.press('Enter')]);
      check(`the next screen asks for the correction and has published nothing (${tag})`, await page.locator('textarea[name="correction"]').count() === 1 && draftRow(flow.id).status !== 'published');
      // Refused: nothing typed.
      await page.locator('button[value="preview"]').focus();
      await Promise.all([page.waitForLoadState('load'), page.keyboard.press('Enter')]);
      await page.locator('#note-error').waitFor();
      check(`an empty correction is refused on the screen, with the error focused (${tag})`, await page.evaluate(() => document.activeElement?.id) === 'note-error');
      if (js) { await shot(page, `publish-refused-${width}`); await axe(page, `a refused correction (${tag})`); }
      await page.locator('textarea[name="correction"]').fill(TEXT);
      await page.locator('button[value="preview"]').click();
      await page.locator('#note-preview').waitFor();
      check(`the screen shows exactly what readers will see (${tag})`, (await page.locator('[data-preview-correction]').innerText()) === TEXT && (await page.locator('[data-preview-updated]').innerText()).startsWith('Updated '));
      check(`the publish screen fits, with 44px targets (${tag})`, await sideways(page) <= 0 && (await small(page, '.note-page button, .note-page a, .note-page input[type="radio"]')).length === 0, JSON.stringify(await small(page, '.note-page button, .note-page a, .note-page input[type="radio"]')));
      if (js) { await shot(page, `publish-preview-${width}`); await axe(page, `the confirmation screen (${tag})`); }
      await Promise.all([page.waitForURL(/n=published/), page.locator('button[value="publish"]').click()]);
      check(`a multi-line correction publishes from a real browser (${tag})`, corrections(flow.slug).length === 1 && corrections(flow.slug)[0].text === TEXT, JSON.stringify(corrections(flow.slug)));
      check(`the message says what is now public (${tag})`, (await page.locator('p.admin-ok').first().innerText()).includes('your correction at the end'));
      await ctx.close();
    }
  }

  // With JavaScript, scheduling after choosing a note asks first.
  {
    const ctx = await context(1280);
    const page = await ctx.newPage();
    const flow = await live('A made-up reading circle meets in the library corner');
    await reopen(flow);
    await page.goto(`/admin/drafts/${flow.id}`);
    await page.locator('[data-open-panel="review"]:visible').first().click();
    await page.locator('#publish-form input[value="update"]').check();
    await page.locator('#studio-schedule > summary').click();
    await page.locator('#schedule-form input[name="publish_at"]').fill(`${chicago(Date.now() + 30 * 86400_000)}T09:00`);
    let asked = '';
    page.once('dialog', (d) => { asked = d.message(); void d.dismiss(); });
    await page.locator('#schedule-form button[type="submit"]').click();
    await delay(600);
    check('scheduling with a note chosen says the note is not carried, and can be cancelled', /does not add/.test(asked) && draftRow(flow.id).publish_at === null, asked);
    await ctx.close();
  }

  await typedTextChecks(context, shot);

  // The reading side.
  for (const [name, s] of [['updated', garden], ['one-correction', coats], ['several-corrections', many]]) {
    for (const width of [360, 390, 768, 1024, 1280]) {
      const ctx = await context(width, { who: null });
      const page = await ctx.newPage();
      await page.goto(`/stories/${s.slug}/`);
      check(`story ${name} does not scroll sideways at ${width}px`, await sideways(page) <= 0);
      if (width === 390 || width === 1280) { await shot(page, `story-${name}-${width}`); await axe(page, `story ${name} at ${width}px`, ['article']); }
      await ctx.close();
    }
  }
  for (const [name, s] of [['before-one', coats]]) if (BASE_DIST && SHOTS) {
    await restart(0, BASE_DIST);
    for (const width of [390, 1280]) { const ctx = await context(width, { who: null }); const page = await ctx.newPage(); await page.goto(`/stories/${s.slug}/`); await shot(page, `story-${name}-${width}`); await ctx.close(); }
    const ctx = await context(1280); const page = await ctx.newPage();
    await reopen(s); await page.goto(`/admin/drafts/${s.id}`); await page.locator('[data-open-panel="review"]:visible').first().click(); await page.locator('#publish-form').scrollIntoViewIfNeeded(); await shot(page, 'publish-choice-before-1280', false); await ctx.close();
    await restart();
  }
  {
    const ctx = await context(1280, { who: null });
    const page = await ctx.newPage();
    await page.addInitScript(() => {
      window.__spoken = [];
      window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
      const synth = { getVoices: () => [], addEventListener() {}, resume() {}, pause() {}, cancel() {}, speak(u) { window.__spoken.push(u.text); setTimeout(() => u.onend?.(), 5); } };
      Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
    });
    await page.goto(`/stories/${coats.slug}/`);
    await page.locator('[data-listen-start]').click();
    await page.waitForFunction(() => document.querySelector('[data-listen-status]').textContent === 'Finished.');
    const spoken = (await page.evaluate(() => window.__spoken)).join(' | ');
    check('Listen reads the correction after the story text', spoken.includes('It was Thursday.') && spoken.indexOf('It was Thursday.') > spoken.indexOf('second invented paragraph'), spoken.slice(-300));
    await page.emulateMedia({ media: 'print' });
    check('print shows "Updated" and the correction', await page.locator('.byline-updated').isVisible() && await page.locator('.story-corrections').isVisible());
    await ctx.close();
  }
  // Removal screens.
  const id = storyRow(many.slug).id;
  for (const width of [390, 1280]) {
    const ctx = await context(width, { js: width === 1280 });
    const page = await ctx.newPage();
    await page.goto(`/admin/corrections/${id}`);
    check(`the corrections screen fits with 44px targets (${width}px)`, await sideways(page) <= 0 && (await small(page, '.note-page a, .note-page button')).length === 0, JSON.stringify(await small(page, '.note-page a, .note-page button')));
    await shot(page, `corrections-list-${width}`);
    if (width === 1280) await axe(page, 'the corrections screen');
    await page.locator('.note-list a').last().focus();
    await Promise.all([page.waitForURL(/remove=/), page.keyboard.press('Enter')]);
    check(`removal is confirmed on its own screen (${width}px)`, await page.locator('#confirm-remove').count() === 1 && await sideways(page) <= 0);
    await shot(page, `corrections-confirm-${width}`);
    if (width === 1280) await axe(page, 'the removal confirmation');
    if (width === 390) { await Promise.all([page.waitForURL(/n=removed/), page.locator('#confirm-remove button').click()]); check('removal works without JavaScript', corrections(many.slug).length === 2); await shot(page, `corrections-removed-${width}`); }
    await ctx.close();
  }
}

/** A typed correction is warned about, checked before it is posted, kept for its writer only, and forgotten when done. */
async function typedTextChecks(context, shot) {
  const s = await live('A made-up lantern walk ends with cocoa in the gym');
  await reopen(s);
  const ctx = await context(390);
  const page = await ctx.newPage();
  const dialogs = [];
  let leave = false;
  page.on('dialog', (d) => { dialogs.push(d.type()); void (leave ? d.accept() : d.dismiss()); });
  const key = `imc.correction.${people.admin.id}.${s.id}`;
  const kept = () => page.evaluate((k) => sessionStorage.getItem(k), key);
  const open = async (kind) => {
    await page.goto(`/admin/drafts/${s.id}`);
    await page.locator('[data-open-panel="review"]:visible').first().click();
    await page.locator(`#publish-form input[value="${kind}"]`).check();
    await Promise.all([page.waitForURL(/\/publish$/), page.locator('#publish-form button[type="submit"]').click()]);
    await page.waitForLoadState('load');
  };
  const box = page.locator('textarea[name="correction"]');

  // Updated, then Correction on the screen itself.
  await open('update');
  check('on the "Updated" screen the correction box is hidden', !(await box.isVisible()) && await page.locator('button[value="publish"]').isVisible());
  await page.locator('#note-form input[type="radio"][value="correction"]').check();
  check('... switching to "Correction" shows it, hides the "Updated" button and preview, and keeps "Check how it looks"', await box.isVisible() && !(await page.locator('button[value="publish"]').isVisible()) && !(await page.locator('#note-preview').isVisible()) && await page.locator('button[value="preview"]').isVisible());
  await shot(page, 'publish-switched-390');

  const TEXT = 'zzkept A made-up lantern colour was wrong.';
  await box.fill(TEXT);
  check('what is typed is kept in this tab for this person and draft', await kept() === TEXT);
  await page.locator('.note-back').first().click();
  await delay(500);
  check('"Back to the editor" warns first, and staying keeps the text', dialogs.join() === 'beforeunload' && /\/publish$/.test(page.url()) && await box.inputValue() === TEXT, `${dialogs} ${page.url()}`);
  leave = true; dialogs.length = 0;
  await page.goBack();
  check('the browser’s Back warns too', dialogs.includes('beforeunload'), dialogs.join());
  await open('correction');
  check('coming back to the screen puts the text back and says so', await box.inputValue() === TEXT && /is back/.test(await page.locator('#note-restored').innerText()));

  // Nothing answers: "Checking…", then words and no sign-in link.
  await page.route('**/presence', () => { /* never answered */ });
  await page.locator('button[value="preview"]').click();
  check('"Checking…" shows while the question is out', await page.locator('[data-checking]').innerText() === 'Checking…');
  await page.locator('#note-lost').waitFor({ state: 'visible', timeout: 14_000 }).catch(() => {});
  check('no answer within about ten seconds: nothing posted, and no sign-in link', /could not be reached/.test(await page.locator('#note-lost').innerText()) && !(await page.locator('#note-lost a').isVisible()) && /\/publish$/.test(page.url()) && await box.inputValue() === TEXT);
  await page.unroute('**/presence');

  // The sign-in ends.
  run('DELETE FROM sessions WHERE user_id = ?', people.admin.id);
  await page.locator('button[value="preview"]').click();
  await page.locator('#note-lost').waitFor({ state: 'visible' });
  check('when the sign-in has ended nothing is posted, the text stays, and the page says what to do', /signed out/.test(await page.locator('#note-lost').innerText()) && await box.inputValue() === TEXT && /\/publish$/.test(page.url()));
  check('... with a link to sign in again', await page.locator('#note-lost a').isVisible());
  await shot(page, 'publish-signed-out-390');
  // Someone else signs in on this computer.
  await ctx.addCookies([{ name: '__Host-imc_session', value: (session(people.admin2), people.admin2.token), domain: 'localhost', path: '/', secure: true, httpOnly: true }]);
  await page.locator('button[value="preview"]').click();
  await page.waitForFunction(() => /Someone else/.test(document.querySelector('#note-lost').textContent));
  check('under another person’s sign-in nothing is posted', await box.inputValue() === TEXT && draftRow(s.id).status !== 'published');
  await open('correction');
  check('... who is not given the first person’s text on their own screen', await box.inputValue() === '' && await kept() === TEXT);
  await page.locator('#note-form input[type="radio"][value="correction"]').check();
  await box.fill('zzsecondperson');
  // They sign out: theirs is forgotten, the first person's stays.
  await page.goto('/admin/account');
  await Promise.all([page.waitForURL(/\/admin\/login/), page.evaluate(() => document.querySelector('form[action="/api/admin/logout"]').requestSubmit())]);
  check('signing out forgets that person’s unsent correction and nobody else’s', await page.evaluate((k) => sessionStorage.getItem(k), `imc.correction.${people.admin2.id}.${s.id}`) === null && await kept() === TEXT);
  session(people.admin);
  await ctx.addCookies([{ name: '__Host-imc_session', value: people.admin.token, domain: 'localhost', path: '/', secure: true, httpOnly: true }]);
  await open('correction');
  check('the first person gets their text back', await box.inputValue() === TEXT);
  await page.locator('button[value="preview"]').click();
  await page.locator('#note-preview').waitFor();
  dialogs.length = 0;
  await Promise.all([page.waitForURL(/n=published/), page.locator('button[value="publish"]').click()]);
  await delay(300);
  check('publishing sends it without a warning, and then forgets it', dialogs.length === 0 && corrections(s.slug)[0]?.text === TEXT && await kept() === null, `${dialogs} ${await kept()}`);
  // Signing out forgets the writer's own.
  await reopen(s);
  await open('correction');
  await box.fill('zzforgotten');
  leave = true;
  await page.goto('/admin/account');
  await Promise.all([page.waitForURL(/\/admin\/login/), page.evaluate(() => document.querySelector('form[action="/api/admin/logout"]').requestSubmit())]);
  check('signing out forgets your own unsent correction', await kept() === null);
  await ctx.close();
  session(people.admin);

  // Without JavaScript the screen says what it can't protect.
  const plainCtx = await context(390, { js: false });
  const p2 = await plainCtx.newPage();
  await p2.goto(`/admin/drafts/${s.id}`);
  await p2.locator('#publish-form input[value="update"]').check();
  await Promise.all([p2.waitForURL(/\/publish$/), p2.locator('#publish-form button[type="submit"]').click()]);
  check('without JavaScript the box still follows the choice', !(await p2.locator('textarea[name="correction"]').isVisible()));
  await p2.locator('#note-form input[type="radio"][value="correction"]').check();
  check('... and says what it cannot protect', await p2.locator('textarea[name="correction"]').isVisible() && /can’t keep what you type/.test(await p2.locator('.note-field').innerText()));
  await plainCtx.close();
}

console.log(`\n${passed} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
