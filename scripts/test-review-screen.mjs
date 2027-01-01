#!/usr/bin/env node
// The Review screen (issue #252) against the BUILT server: who may open it and what they see, the queue and what comes
// next, a form holding only some fields losing nothing, every action as a plain form post and in a browser, two people on
// one draft, the second press before publishing, and narrow and wide windows. Throwaway DATA_DIR, synthetic data only.
//   npm run build
//   node scripts/test-review-screen.mjs      # from the repo root; PORT (default 16250)
// Browser checks need Playwright: PLAYWRIGHT_ROOT (default /opt/node-tools), CHROMIUM_PATH. SHOTS=<folder> saves screenshots.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 16250);
const BASE = `http://localhost:${PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-review-'));
const dataDir = path.join(scratch, 'data');
let passes = 0, fails = 0, db, server;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const add = (sql, ...a) => Number(run(sql, ...a).lastInsertRowid);
const sha = (v) => createHash('sha256').update(v).digest('hex');
const unescape = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// ---------- people and drafts ----------
const P = {};
const DAY = 86400000;
function session(id) {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', sha(token), id, now, now, now + DAY, now);
  return token;
}
function person(key, { role = 'editor', access = 'contributor', sections = [], extras = [], fresh = true } = {}) {
  const now = Date.now();
  const id = add('INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at, new_dashboard) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', `${key}@synthetic.invalid`, `Synthetic ${key}`, role, access, 'active', now, now, now, fresh ? 1 : 0);
  for (const s of sections) run('INSERT INTO user_sections (user_id, section) VALUES (?, ?)', id, s);
  for (const [permission, effect, scope, ends] of extras) run('INSERT INTO user_permissions (user_id, permission, effect, scope, ends_at, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, permission, effect, scope, ends, now);
  P[key] = { id, token: session(id) };
}
const BODY = 'A made-up sample paragraph, long enough to be read and published by the checks.\n\nA second made-up paragraph.';
let stamp = 1_700_000_000_000;
function draft(title, o = {}) {
  const { by = null, s = 'news', source = 'form', review = 'submitted', status = 'new', body = BODY, author = 'Synthetic Author', date = '2026-03-01', blocks = null, dek = 'A made-up summary.' } = o;
  stamp += 1000;
  return add(`INSERT INTO drafts (status, source, title, dek, section, area, body, author, date, review_state, created_at, created_by, updated_at, story_blocks) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    status, source, title, dek, s, s === 'news' ? 'conference' : s === 'youth' ? 'youth' : '', body, author, date, review, stamp, by, stamp, blocks ? JSON.stringify(blocks) : '[]');
}
const photo = (draftId, position, alt = '', extra = {}) => add('INSERT INTO draft_photos (draft_id, path, url, ext, alt, caption, position, focal_x, focal_y, zoom, fit, fit_fill, media_key, created_at) VALUES (?, NULL, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)',
  draftId, 'https://synthetic.invalid/made-up.jpg', alt, extra.caption ?? '', position, extra.x ?? 50, extra.y ?? 50, extra.zoom ?? 1, extra.fit ?? 'cover', extra.fill ?? 'blur', randomBytes(8).toString('hex'));
const row = (id) => one('SELECT * FROM drafts WHERE id = ?', id);
const photosOf = (id) => JSON.stringify(q('SELECT * FROM draft_photos WHERE draft_id = ? ORDER BY position', id));
const version = (id) => row(id).updated_at;
const snapshot = () => sha(JSON.stringify(q("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('sessions', 'app_state', 'sqlite_sequence', 'audit_log') AND name NOT LIKE 'stories_fts%' ORDER BY name").map((t) => [t.name, q(`SELECT * FROM "${t.name}"`)])));

const D = {};
function seed() {
  db = openDatabase(dataDir);
  runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  run('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, 1)', 'git_adopted_at', '1');
  person('admin', { role: 'admin', access: 'full' });
  person('editor', { access: 'full' });
  person('second', { access: 'full' });
  person('section', { access: 'section', sections: ['youth'] });
  person('writer');
  person('old', { access: 'full', fresh: false });
  person('noreject', { access: 'full', extras: [['stories.reject', 'remove', 'all', null]] });
  person('extra', { extras: [['stories.publish', 'grant', 'all', Date.now() + DAY]] });
  run('INSERT INTO newsletter_issues(number,date,title,created_at,updated_at) VALUES(5,?,?,1,1)', '2026-09-01', 'Synthetic issue');

  D.full = draft('Synthetic everything kept', { by: P.writer.id, source: 'editor' });
  photo(D.full, 0, 'A made-up first picture', { caption: 'Made-up caption', x: 20, y: 70, zoom: 2 });
  photo(D.full, 1, '', { fit: 'contain', fill: 'navy' });
  run(`UPDATE drafts SET featured = 1, author_title = 'Made-up role', church = 'Synthetic Oak Church', photo_credit = 'Synthetic Photographer', photo_layout = 'twoUp', key_points = '["A made-up point"]',
    additional_sections = '["youth"]', newsletter_issue = 5, newsletter_position = 3, story_design = 'feature', drop_cap = 1, topics = '[]', assignee_id = ?, due_date = '2027-01-01' WHERE id = ?`, P.editor.id, D.full);
  // Links, topics, a series and an announcement: a form that doesn't hold them must keep every one.
  const now = Date.now();
  const authorId = add("INSERT INTO authors (slug, name, visible, created_at, updated_at) VALUES ('synthetic-author', 'Synthetic Author', 1, ?, ?)", now, now);
  const churchId = add("INSERT INTO churches (slug, name, visible, created_at, updated_at) VALUES ('synthetic-oak', 'Synthetic Oak Church', 1, ?, ?)", now, now);
  const topicId = add("INSERT INTO topics (slug, name, name_key, created_at, updated_at) VALUES ('synthetic-topic', 'Synthetic topic', 'synthetic topic', ?, ?)", now, now);
  const seriesId = add("INSERT INTO series (slug, name, name_key, created_at, updated_at) VALUES ('synthetic-series', 'Synthetic series', 'synthetic series', ?, ?)", now, now);
  run('UPDATE drafts SET author_id = ?, church_id = ?, topics = ?, series_id = ?, series_part = 4, announcement = ? WHERE id = ?', authorId, churchId, `[${topicId}]`, seriesId, JSON.stringify({ kind: 'announcement', location: 'A made-up hall' }), D.full);
  D.youth = draft('Synthetic youth waiting', { s: 'youth' });
  D.blocks = draft('Synthetic module story', { blocks: [{ id: 'a1', type: 'text', text: 'Made-up module words.' }], body: 'Made-up module words.' });
  D.third = draft('Synthetic third in line');
  D.fourth = draft('Synthetic fourth in line', { author: '' });
  D.fifth = draft('Synthetic fifth in line', { source: 'agent' });
  D.sixth = draft('Synthetic sixth in line');
  D.seventh = draft('Synthetic seventh in line');
  D.unfinished = draft('Synthetic unfinished writer draft', { by: P.writer.id, review: 'draft', source: 'editor' });
}

// ---------- server and requests ----------
async function start() {
  server = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: ROOT,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: dataDir, SITE_URL: BASE, AUTH_SECRET: 'synthetic-review-screen-' + 's'.repeat(40), RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', SCHEDULE_CHECK_MS: '3600000', PRESENCE_BEAT_MS: '500', PHOTO_TWINS_DELAY_MS: '3600000', NO_PROXY: 'localhost,127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => logs.push(String(d)));
  server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { await fetch(`${BASE}/admin/login`); return true; } catch { await sleep(200); } }
  return false;
}
async function req(who, method, url, fields, { jar, json = false } = {}) {
  const cookies = [who ? `__Host-imc_session=${P[who].token}` : '', ...Object.entries(jar ?? {}).map(([k, v]) => `${k}=${v}`)].filter(Boolean).join('; ');
  const h = { ...(cookies ? { Cookie: cookies } : {}), Accept: json ? 'application/json' : 'text/html' };
  if (method !== 'GET') h.Origin = BASE;
  let body;
  if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' });
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(';'); const i = pair.indexOf('=');
    if (jar) { if (/max-age=0/i.test(c) || i === pair.length - 1) delete jar[pair.slice(0, i)]; else jar[pair.slice(0, i)] = pair.slice(i + 1); }
  }
  return { status: res.status, text: await res.text(), loc: res.headers.get('location') ?? '' };
}
const get = (who, url, o) => req(who, 'GET', url, undefined, o);
const mainOf = (html) => html.split('<main')[1]?.split('</main>')[0] ?? '';
const queueOf = (html) => [...html.matchAll(/data-queue="(\d+)"/g)].map((m) => Number(m[1]));
const shownOf = (html) => Number(/data-shown="(\d+)"/.exec(html)?.[1] ?? 0);
/** The Review form as a browser without JavaScript sends it, from the page's own fields. `changes` replaces values. */
function formOf(html, changes = {}) {
  const form = html.split('id="rv-form"')[1]?.split('</form>')[0] ?? '';
  const attr = (tag, name) => { const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag); return m ? unescape(m[1]) : ''; };
  const out = [];
  for (const m of form.matchAll(/<input[^>]*>|<textarea([^>]*)>([\s\S]*?)<\/textarea>/g)) {
    if (m[0].startsWith('<input')) { const n = attr(m[0], 'name'); if (n) out.push([n, attr(m[0], 'value')]); }
    else out.push([attr(`<t${m[1]}>`, 'name'), unescape(m[2])]);
  }
  for (const [name, value] of Object.entries(changes)) {
    const i = out.findIndex(([n]) => n === name);
    if (i < 0) out.push([name, value]); else out[i][1] = value;
  }
  return out;
}
const page = async (who, id) => (await get(who, id ? `/admin/review?draft=${id}` : '/admin/review')).text;
const post = (who, id, action, fields, o) => req(who, 'POST', `/api/admin/drafts/${id}/${action}`, fields, o);

// ---------- checks ----------
async function access() {
  let r = await get(null, '/admin/review');
  check('signed out, Review goes to sign-in', r.status === 302 && r.loc.startsWith('/admin/login'), `${r.status} ${r.loc}`);
  const jar = {};
  await get(null, `/admin/review?draft=${D.youth}`, { jar });
  check('...and is remembered, with the draft, for after it', (await get('admin', '/admin/login', { jar })).loc === `/admin/review?draft=${D.youth}`, (await get('admin', '/admin/login', { jar })).loc);
  check('a writer is refused', (await get('writer', '/admin/review')).status === 403);
  check('an extra that lets someone publish opens it', (await get('extra', '/admin/review')).status === 200);
  const all = await page('editor');
  const listed = [...mainOf((await get('editor', '/admin?kind=all&check=yes&sort=created_asc')).text).matchAll(/href="\/admin\/drafts\/(\d+)[?"]/g)].map((m) => Number(m[1]));
  check('the queue is what the filtered list shows, oldest first', queueOf(all).join() === [D.full, D.youth, D.blocks, D.third, D.fourth, D.fifth, D.sixth, D.seventh].join() && [...queueOf(all)].sort().join() === [...new Set(listed)].sort().join(), queueOf(all).join());
  check('the oldest is shown first', shownOf(all) === D.full && all.includes('1 of 8'));
  const s = await page('section');
  check('a section editor queues only their section', queueOf(s).join() === `${D.youth}`, queueOf(s).join());
  const hidden = await get('section', `/admin/review?draft=${D.third}`);
  const missing = await get('section', '/admin/review?draft=999999');
  const strip = (t) => mainOf(t).replace(/version" value="\d+"/g, '');
  check('a hidden draft answers like a missing one', hidden.status === 404 && missing.status === 404 && strip(hidden.text) === strip(missing.text) && !hidden.text.includes('third in line'), `${hidden.status} ${missing.status}`);
  check('...and so does a nonsense address', (await get('section', '/admin/review?draft=abc')).status === 404);
  check('a hidden finished draft is not spoken of', !(await get('section', `/admin/review?done=${D.third}&n=published`)).text.includes('third in line'));
  check('a made-up result says nothing', !(await get('editor', `/admin/review?done=${D.third}&n=published`)).text.includes('was published'));
  for (const url of ['/admin/home', '/admin']) {
    const t = (await get('editor', url)).text;
    check(`${url}: the new menu's Review leads to the screen`, t.includes('href="/admin/review"'));
    check(`${url}: someone on the current dashboard is not linked to it`, !(await get('old', url)).text.includes('/admin/review'));
  }
  check('Home\'s "Start reviewing" opens the oldest here', (await get('editor', '/admin/home')).text.includes(`href="/admin/review?draft=${D.full}">Start reviewing`));
  check('without the right to reject there is no Reject', !(await page('noreject')).includes('data-confirm="reject"') && all.includes('data-confirm="reject"'));
  run(`UPDATE drafts SET submitter_name = 'Sam Sample', submitter_email = 'sam.sample@synthetic.invalid' WHERE id = ?`, D.youth);
  const mine = await page('editor', D.youth), theirs = await page('extra', D.youth);
  check('submitter details only for those who may see them', mine.includes('sam.sample@synthetic.invalid') && !theirs.includes('sam.sample@') && !theirs.includes('Sam Sample'), `${mine.includes('sam.sample@')} ${theirs.includes('sam.sample@')}`);
  run("UPDATE drafts SET agent_note = 'Made-up agent note', source_url = 'https://synthetic.invalid/post' WHERE id = ?", D.fifth);
  const full = await page('editor', D.fifth), part = await page('extra', D.fifth);
  check('the AI agent’s note only for those who may see it', full.includes('Made-up agent note') && full.includes('synthetic.invalid/post') && shownOf(part) === D.fifth && !part.includes('Made-up agent note') && !part.includes('agent’s note') && !part.includes('synthetic.invalid/post'));
  const before = snapshot();
  await page('editor'); await page('section'); await get('editor', `/admin/review?draft=${D.full}&n=published`);
  check('looking writes nothing', snapshot() === before);
}

async function drawing() {
  const html = await page('editor', D.full);
  check('the second press: Publish is closed until pressed', /<details class="rv-confirm" data-confirm="publish">\s*<summary[^>]*>Publish<\/summary>/.test(html) && !/data-confirm="publish"[^>]*open/.test(html));
  const form = html.split('id="rv-form"')[1].split('</form>')[0];
  const first = /<button[^>]*type="submit"[^>]*>([^<]*)</.exec(form)?.[1];
  check('Enter in a box saves, it never publishes', first === 'Save words', first);
  check('a first publish says that Featured is on', html.includes('marked “Featured”') && !(await page('editor', D.youth)).includes('marked “Featured”'));
  check('a missing photo description has a box, a written one does not', /name="photo_\d+_alt"/.test(html) && (html.match(/name="photo_\d+_alt"/g) ?? []).length === 1);
  check('no public photo address for a draft', !/src="\/(media|images)\//.test(html));
  const m = await page('editor', D.blocks);
  check('modules are shown, with a link to the full editor and no text box', m.includes('Made-up module words.') && !m.includes('name="body"') && m.includes(`href="/admin/drafts/${D.blocks}"`));
  const bad = await page('editor', D.fourth);
  check('a publish problem is said in plain words and leads to where it is fixed', bad.includes('Add an author before publishing.') && bad.includes(`href="/admin/drafts/${D.fourth}#settings"`));
  const x = draft('Synthetic <script>alert(1)</script>', { body: 'A <img src=x onerror=alert(1)> made-up paragraph.' });
  const t = await page('editor', x);
  check('submitted text is never raw HTML', !t.includes('<script>alert') && !t.includes('<img src=x'));
  run('DELETE FROM drafts WHERE id = ?', x);
}

async function kept() {
  // A form holding only the headline and summary leaves everything else exactly as it was.
  for (const json of [false, true]) {
    const before = row(D.full), photos = photosOf(D.full);
    const r = await post('admin', D.full, 'save', { version: String(before.updated_at), back: 'review', partial: '1', title: `Synthetic everything kept ${json}`, dek: 'A new made-up summary.' }, { json });
    check(`partial save (${json ? 'with' : 'without'} JavaScript) works`, json ? r.status === 200 && r.text.includes('"ok":true') : r.status === 303 && r.loc === `/admin/review?draft=${D.full}&n=saved`, `${r.status} ${r.loc} ${r.text.slice(0, 200)}`);
    const after = row(D.full);
    // Any save writes an empty list where `extra_sections` was never set ("as the story": this draft has none).
    const changed = Object.keys(after).filter((k) => after[k] !== before[k] && !(k === 'extra_sections' && before[k] === null && JSON.parse(after[k] || '[]').length === 0));
    check('...only the headline, summary and save stamps changed', changed.every((k) => ['title', 'dek', 'updated_at', 'updated_by', 'status'].includes(k)) && changed.includes('title'), changed.join());
    check('...and the photos, crops and captions are untouched', photosOf(D.full) === photos);
  }
  // The page's whole form, unchanged, changes nothing but the save stamps.
  const before = row(D.full), photos = photosOf(D.full);
  const r = await post('admin', D.full, 'save', formOf(await page('admin', D.full)));
  const after = row(D.full);
  const changed = Object.keys(after).filter((k) => after[k] !== before[k]);
  check('the whole form sent back unchanged changes no content', r.status === 303 && changed.every((k) => ['updated_at', 'updated_by', 'status'].includes(k)) && photosOf(D.full) === photos, `${r.loc} ${changed.join()}`);
  // A missing description.
  const second = q('SELECT id FROM draft_photos WHERE draft_id = ? ORDER BY position', D.full)[1].id;
  await post('admin', D.full, 'save', formOf(await page('admin', D.full), { [`photo_${second}_alt`]: 'A made-up second picture' }));
  check('a photo description typed here is saved', one('SELECT alt FROM draft_photos WHERE id = ?', second).alt === 'A made-up second picture');
  const blocks = row(D.blocks).story_blocks, body = row(D.blocks).body;
  await post('admin', D.blocks, 'save', formOf(await page('admin', D.blocks), { title: 'Synthetic module story, renamed' }));
  check('a module story keeps its modules', row(D.blocks).title === 'Synthetic module story, renamed' && row(D.blocks).story_blocks === blocks && row(D.blocks).body === body);
}

async function twoPeople() {
  const opened = formOf(await page('editor', D.third), { title: 'Editor’s made-up headline', body: `${BODY}\n\nEditor’s made-up words.` });
  await post('second', D.third, 'save', formOf(await page('second', D.third), { title: 'Second’s made-up headline' }));
  for (const action of ['save', 'publish', 'approve', 'reject']) {
    const before = snapshot();
    const r = await post('editor', D.third, action, opened);
    check(`${action} from an old page is refused and changes nothing`, r.status === 303 && r.loc.startsWith(`/admin/review?draft=${D.third}&e=conflict`) && snapshot() === before, `${r.status} ${r.loc}`);
    const t = (await get('editor', r.loc)).text;
    check(`...${action}: says who changed it and keeps the typed words`, t.includes('Synthetic second saved this') && t.includes('What you typed, not saved') && t.includes('Editor’s made-up words.') && t.includes('Editor’s made-up headline'));
    check(`...${action}: nobody else is shown them`, !(await get('second', r.loc)).text.includes('Editor’s made-up words.'));
  }
  // A note or a time typed for a step that is refused comes back too, with the whole form and (as the script posts it) without the words.
  const old = { version: '1', page_user: String(P.editor.id), back: 'review', partial: '1' };
  for (const [action, name, text] of [['changes', 'review_note', 'Made-up note: <b>which</b> hall?'], ['reject', 'note', 'Made-up reason, long enough to miss.'], ['schedule', 'publish_at', new Date(Date.now() + 3 * DAY).toISOString().slice(0, 16)]]) {
    for (const [how, fields] of [['the whole form', [...opened.filter(([n]) => n !== name), [name, text]]], ['no words', { ...old, [name]: text }]]) {
      const before = snapshot();
      const r = await post('editor', D.third, action, fields);
      const t = (await get('editor', r.loc)).text;
      check(`${action} refused, ${how}: what was typed for it is shown`, r.loc.includes('e=conflict') && snapshot() === before && unescape(t).includes(text) && !t.includes('<b>which'), r.loc);
      check(`...${action}, ${how}: back in its own box, open`, new RegExp(`data-confirm="${action}" open`).test(t) && formOf(t).some(([n, v]) => n === name && v === text));
      check(`...${action}, ${how}: the headline only when it was posted`, t.includes('Editor’s made-up headline') === (how === 'the whole form'));
      const other = unescape((await get('second', r.loc)).text);
      check(`...${action}, ${how}: to nobody else`, !other.includes('What you typed') && !other.includes(text));
    }
  }
  const j = await post('editor', D.third, 'save', opened, { json: true });
  check('with JavaScript the refusal names who', j.status === 409 && j.text.includes('Synthetic second'), `${j.status} ${j.text}`);
  // Someone else finishes it.
  await post('second', D.third, 'reject', formOf(await page('second', D.third)));
  const r = await post('editor', D.third, 'save', opened);
  const t = (await get('editor', r.loc)).text;
  check('a draft someone else finished is skipped with a plain sentence, words kept', t.includes('is no longer waiting for a check') && t.includes('Synthetic second rejected this') && t.includes('Editor’s made-up words.') && shownOf(t) !== D.third && shownOf(t) > 0, `${r.loc} ${shownOf(t)}`);
  const before = snapshot();
  const mix = await post('editor', D.fifth, 'publish', formOf(await page('editor', D.fifth), { page_user: String(P.second.id) }));
  check('a page opened by someone else is refused', mix.loc.includes('e=other_user') && snapshot() === before, mix.loc);
}

async function actions() {
  // Publish: saves the typed words, then says so and opens the next one in line.
  let r = await post('admin', D.full, 'publish', formOf(await page('admin', D.full), { title: 'Synthetic published from Review' }));
  check('publish comes back to Review', r.status === 303 && r.loc === `/admin/review?done=${D.full}&n=published`, r.loc);
  check('...with what was typed', one('SELECT title FROM stories WHERE slug = ?', row(D.full).slug)?.title === 'Synthetic published from Review');
  // The same post again (a second press on a slow connection): one publish, and no false "someone else" or "not saved".
  const again = formOf(await page('admin', D.sixth), { title: 'Synthetic pressed twice' });
  const once = await post('admin', D.sixth, 'reject', again), twice = await post('admin', D.sixth, 'reject', again);
  const second = (await get('admin', twice.loc)).text;
  check('a second press changes nothing and is not called a conflict or lost words', once.loc.includes('n=rejected') && twice.loc.includes('e=') && second.includes('is no longer waiting') && !second.includes('Someone else changed') && !second.includes('What you typed'), twice.loc);
  run("UPDATE drafts SET status = 'new', review_state = 'submitted', title = 'Synthetic sixth in line', updated_at = updated_at + 1 WHERE id = ?", D.sixth);
  let t = (await get('admin', r.loc)).text;
  check('...says so with a link to the story', t.includes('“Synthetic published from Review” was published.') && t.includes(`/stories/${row(D.full).slug}/`));
  check('...and opens the next one, with its heading focused', shownOf(t) === D.youth && /<h2 class="rv-title" tabindex="-1" aria-describedby="rv-said-text" autofocus/.test(t), `${shownOf(t)}`);
  // Publishing a module story, and a refusal that stays put.
  r = await post('admin', D.fourth, 'publish', formOf(await page('admin', D.fourth)));
  check('a publish the checks refuse stays on the draft', r.loc === `/admin/review?draft=${D.fourth}&e=author_required` && row(D.fourth).status !== 'published', r.loc);
  // Next after a draft in the middle.
  r = await post('admin', D.blocks, 'publish', formOf(await page('admin', D.blocks)));
  t = (await get('admin', r.loc)).text;
  check('the next one is the one after it in line', shownOf(t) === D.fourth, `${r.loc} ${shownOf(t)}`);
  check('Skip goes to the next and does nothing', t.includes(`href="/admin/review?draft=${D.fifth}">Skip<`));
  // Ask for changes needs a note.
  let fields = formOf(await page('admin', D.youth));
  r = await post('admin', D.youth, 'changes', fields);
  check('asking for changes without a note is refused', r.loc.startsWith(`/admin/review?draft=${D.youth}&e=review_note_required`) && row(D.youth).review_state === 'submitted', r.loc);
  r = await post('admin', D.youth, 'changes', formOf(await page('admin', D.youth), { review_note: 'Made-up note: check the date.' }));
  check('...with one it is sent back', r.loc === `/admin/review?done=${D.youth}&n=review_changes` && row(D.youth).review_state === 'changes', r.loc);
  check('...and said', (await get('admin', r.loc)).text.includes('was sent back with your note'));
  // Schedule, and take the time back off.
  const when = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Chicago', dateStyle: 'short', timeStyle: 'short' }).format(Date.now() + 3 * DAY).replace(' ', 'T');
  r = await post('admin', D.fifth, 'schedule', formOf(await page('admin', D.fifth), { publish_at: when }));
  check('schedule', r.loc === `/admin/review?done=${D.fifth}&n=scheduled` && row(D.fifth).publish_at !== null, r.loc);
  t = (await get('admin', r.loc)).text;
  check('...said, with an undo that removes the time', t.includes('is scheduled for') && t.includes('Undo: remove the publish time'));
  r = await post('admin', D.fifth, 'unschedule', { version: String(version(D.fifth)), back: 'review', page_user: String(P.admin.id) });
  check('...and the undo comes back to that draft', r.loc === `/admin/review?draft=${D.fifth}&n=unscheduled` && row(D.fifth).publish_at === null, r.loc);
  r = await post('admin', D.sixth, 'approve', formOf(await page('admin', D.sixth)));
  check('approve', r.loc === `/admin/review?done=${D.sixth}&n=review_approved` && row(D.sixth).review_state === 'approved' && row(D.sixth).status !== 'published', r.loc);
  r = await post('admin', D.seventh, 'reject', formOf(await page('admin', D.seventh), { note: 'Made-up reason.' }));
  check('reject', r.loc === `/admin/review?done=${D.seventh}&n=rejected` && row(D.seventh).status === 'rejected', r.loc);
  t = (await get('admin', r.loc)).text;
  check('...said, without an undo it can’t keep', t.includes('was rejected') && !t.includes('Undo') && t.includes(`href="/admin/drafts/${D.seventh}"`));
  // The last one in line wraps to the oldest.
  check('after the newest, the oldest still waiting', shownOf(t) === D.fourth, `${shownOf(t)}`);
  // Refusals are the route's own.
  const before = snapshot();
  r = await post('writer', D.fourth, 'publish', formOf(await page('admin', D.fourth)));
  check('a writer cannot publish through it', [403, 404].includes(r.status) && snapshot() === before, `${r.status}`);
  r = await post('section', D.fourth, 'save', formOf(await page('admin', D.fourth), { title: 'x' }), { json: true });
  check('a section editor cannot touch another section', r.status === 404 && snapshot() === before, `${r.status}`);
  // A live story with changes waiting publishes over itself, through the same route.
  run("UPDATE drafts SET status = 'new', review_state = 'submitted', updated_at = updated_at + 1 WHERE id = ?", D.blocks);
  const live = await page('admin', D.blocks);
  check('a live story says publishing overwrites it and offers the note on the full editor', live.includes('Publishing overwrites it') && live.includes(`href="/admin/drafts/${D.blocks}#review"`));
  // Seeing as a role: nothing to press.
  const jar = {};
  await req('admin', 'POST', '/admin/roles', { action: 'view', role: 'editor', page_user: String(P.admin.id) }, { jar });
  const v = await get('admin', '/admin/review', { jar });
  const snap = snapshot();
  check('see-as: the screen is read only', v.status === 200 && v.text.includes('Read only') && !v.text.includes('name="title"') && !/<details[^>]*data-confirm=/.test(v.text) && !v.text.includes('data-presence='), `${v.status}`);
  await get('admin', `/admin/review?draft=${D.fourth}`, { jar });
  check('...and writes nothing', snapshot() === snap);
}

// ---------- browser ----------
async function browser() {
  const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || '/opt/node-tools', 'package.json'));
  const { chromium } = require('playwright');
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  const SHOTS = process.env.SHOTS;
  const open = async (who, width, opts = {}) => {
    const context = await b.newContext({ viewport: { width, height: 900 }, ...opts });
    await context.addCookies([{ name: '__Host-imc_session', value: P[who].token, domain: 'localhost', path: '/', secure: true }]);
    // The made-up photo is drawn here, so no request leaves the machine.
    await context.route('https://synthetic.invalid/**', (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="1600" height="900" fill="#9bb"/></svg>' }));
    return context;
  };
  const shot = async (p, name) => { if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
  const errors = [];
  try {
    for (const key of ['b1', 'b2', 'b3', 'b4', 'b5']) D[key] = draft(`Synthetic browser draft ${key}`, { author: key === 'b2' ? '' : 'Synthetic Author' });
    photo(D.b1, 0, '');
    // Widths: nothing sideways, 44px targets, the queue beside the draft or one press away.
    for (const width of [360, 390, 768, 1024, 1280]) {
      const c = await open('admin', width);
      const p = await c.newPage();
      p.on('pageerror', (e) => errors.push(e.message));
      await p.goto(`${BASE}/admin/review?draft=${D.b1}`);
      check(`${width}: nothing sideways`, await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), String(await p.evaluate(() => document.documentElement.scrollWidth)));
      const small = await p.$$eval('.rv a, .rv button, .rv summary, .rv input:not([type=hidden]), .rv textarea', (els) => els.filter((e) => e.getClientRects().length && !e.closest('.rv-text, .rv-paper p, .rv-checks p, .rv-side section p')).map((e) => [e.textContent.trim().slice(0, 30), e.getBoundingClientRect().height]).filter(([, h]) => h < (document.body.classList.contains('nd') && matchMedia('(min-width: 1024px) and (pointer: fine)').matches ? 31.5 : 43.5)));
      // A mouse on a wide window gets the smaller scale of issue #349 (32px); touch, phones and narrow windows keep 44px.
      check(`${width}: targets are large enough`, !small.length, JSON.stringify(small));
      const queue = p.locator('#rv-queue');
      if (width >= 1024) {
        const [qb, pb] = [await queue.boundingBox(), await p.locator('.rv-paper').boundingBox()];
        check(`${width}: the queue is beside the draft`, qb && pb && qb.x + qb.width <= pb.x && !(await p.locator('.nd-bar').isVisible()));
      } else {
        check(`${width}: the queue waits, and the bar shows`, !(await queue.isVisible()) && await p.locator('.nd-bar').isVisible());
        await p.getByRole('link', { name: /^Queue/ }).press('Enter');
        check(`${width}: one press shows the queue`, await queue.isVisible());
        await p.getByRole('link', { name: 'Close the queue' }).click();
        check(`${width}: and closes it`, !(await queue.isVisible()));
      }
      if (width === 390 || width === 1280) {
        await shot(p, `queue-${width}`);
        await p.goto(`${BASE}/admin/review?draft=${D.b2}`);
        await p.locator('.rv-checks').scrollIntoViewIfNeeded();
        await shot(p, `problem-${width}`);
      }
      await c.close();
    }
    // With JavaScript: save in place, warn on leaving, presence, conflict.
    const c = await open('admin', 1280), c2 = await open('second', 1280);
    const p = await c.newPage();
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(`${BASE}/admin/review?draft=${D.b1}`);
    const other = await c2.newPage();
    await other.goto(`${BASE}/admin/review?draft=${D.b1}`);
    check('presence: the other person is named', await p.locator('#presence-note').filter({ hasText: 'Synthetic second' }).waitFor({ timeout: 10000 }).then(() => true, () => false));
    await p.locator('#rv-title').fill('Synthetic browser draft, fixed');
    let asked = 0;
    p.on('dialog', (d) => { asked++; void d.dismiss(); });
    await p.getByRole('link', { name: 'Skip to the next' }).click();
    await sleep(400);
    check('leaving with unsaved words asks first', asked === 1 && p.url().endsWith(`draft=${D.b1}`), `${asked} ${p.url()}`);
    const url = p.url();
    await p.getByRole('button', { name: 'Save words' }).click();
    await p.locator('#rv-status').filter({ hasText: 'Saved.' }).waitFor();
    check('Save words saves where you are', row(D.b1).title === 'Synthetic browser draft, fixed' && p.url() === url && (await p.locator('.rv-title').textContent()) === 'Synthetic browser draft, fixed');
    // The other page is now old.
    await other.locator('#rv-title').fill('Synthetic other words');
    await other.getByRole('button', { name: 'Save words' }).click();
    await other.locator('#rv-status').filter({ hasText: 'Not saved' }).waitFor();
    check('a conflict keeps the words and says who', (await other.locator('#rv-status').textContent()).includes('Synthetic admin') && (await other.locator('#rv-title').inputValue()) === 'Synthetic other words' && row(D.b1).title === 'Synthetic browser draft, fixed');
    await other.locator('[data-confirm="publish"] summary').click();
    await other.getByRole('button', { name: 'Yes, publish now' }).click();
    await sleep(600);
    check('...and publishing those words is stopped before it is sent', row(D.b1).status !== 'published' && (await other.locator('#rv-title').inputValue()) === 'Synthetic other words');
    await c2.close();
    // After Save words the drawn story and the checks are the saved ones.
    D.b6 = draft('Synthetic browser draft b6', { body: `## ed dock\n\n## rv status\n\n${BODY}` });
    await p.goto(`${BASE}/admin/review?draft=${D.b6}`);
    await p.locator('#rv-words summary').click();
    await p.locator('textarea[name="body"]').fill(`## ed dock\n\n## rv status\n\nA made-up sentence written here. ${BODY}`);
    await p.locator('#rv-title').fill('');
    await p.getByRole('button', { name: 'Save words' }).click();
    check('the drawn story follows a save', await p.locator('.rv-text', { hasText: 'A made-up sentence written here.' }).waitFor({ timeout: 8000 }).then(() => true, () => false));
    check('...and so do the checks', (await p.locator('.rv-checks').textContent()).includes('headline') && await p.locator('.rv-bad').count() === 1, await p.locator('.rv-checks').textContent());
    check('a heading in the draft can’t take the place of the page’s own messages', (await p.locator('.rv-status').textContent()) === 'Saved.' && !(await p.locator('.rv-text').textContent()).includes('Saved.'));
    await p.locator('#rv-title').fill('Synthetic browser draft b6');
    await p.getByRole('button', { name: 'Save words' }).click();
    await p.waitForFunction(() => !document.querySelector('.rv-bad'), undefined, { timeout: 8000 }).catch(() => {});
    // Typed while a save is on its way: never dropped, and nothing goes out that isn't on the screen.
    await p.route('**/save', async (route) => { await sleep(900); await route.continue(); });
    await p.locator('#rv-title').fill('Synthetic first');
    await p.getByRole('button', { name: 'Save words' }).click();
    await p.locator('#rv-title').pressSequentially(' and more');
    await p.locator('.rv-status', { hasText: 'not saved yet' }).waitFor({ timeout: 8000 }).catch(() => {});
    check('words typed during a save are said to be unsaved', (await p.locator('.rv-status').textContent()).includes('not saved yet') && await p.locator('#rv-title').inputValue() === 'Synthetic first and more' && row(D.b6).title === 'Synthetic first', row(D.b6).title);
    await p.locator('[data-confirm="publish"] summary').click();
    await p.getByRole('button', { name: 'Yes, publish now' }).click();
    await p.locator('#rv-title').pressSequentially(' again');
    await p.locator('.rv-status', { hasText: 'Press the button again' }).waitFor({ timeout: 8000 }).catch(() => {});
    check('...and a publish waits until what is on the screen is what goes out', row(D.b6).status !== 'published' && row(D.b6).title === 'Synthetic first and more' && await p.locator('#rv-title').inputValue() === 'Synthetic first and more again', `${row(D.b6).status} ${row(D.b6).title}`);
    await p.unroute('**/save');
    await p.getByRole('button', { name: 'Save words' }).click();
    for (let i = 0; i < 40 && row(D.b6).title !== 'Synthetic first and more again'; i++) await sleep(100);
    await p.locator('.rv-status', { hasText: /^Saved\.$/ }).waitFor();
    // Pressed twice while the page is on its way: one post.
    let posts = 0;
    await p.route('**/reject', async (route) => { posts++; await sleep(1200); await route.continue(); });
    await p.locator('[data-confirm="reject"] summary').click();
    const no = p.getByRole('button', { name: 'Reject draft' });
    await no.click();
    await sleep(500);
    await no.click({ timeout: 1000, noWaitAfter: true }).catch(() => {});
    await p.waitForURL(/done=/, { timeout: 15000 });
    check('a second press on a slow connection sends nothing more', posts === 1 && row(D.b6).status === 'rejected' && p.url().includes('n=rejected'), `${posts} ${p.url()}`);
    await p.unroute('**/reject');
    // With "also editing" (and "sign in again") on screen, nothing that has focus is under it, forwards and back.
    for (const [width, height] of [[320, 640], [390, 780], [768, 900], [1024, 700], [1280, 800], [640, 360], [320, 256]]) {
      const one_ = await open('admin', width), two = await open('second', 1280);
      const a = await one_.newPage(), z = await two.newPage();
      await a.setViewportSize({ width, height });
      await z.goto(`${BASE}/admin/review?draft=${D.b2}`);
      await a.goto(`${BASE}/admin/review?draft=${D.b2}`);
      const shown = await a.locator('#presence-note').waitFor({ timeout: 10000 }).then(() => true, () => false);
      for (const key of ['changes', 'reject', 'schedule']) await a.locator(`[data-confirm="${key}"] summary`).click();
      for (const which of ['also editing', 'sign in again']) {
        if (which === 'sign in again') { run('UPDATE sessions SET mfa_passed = 0 WHERE user_id = ?', P.admin.id); await a.locator('#signed-out').waitFor({ timeout: 10000 }).catch(() => {}); }
        const lost = [];
        for (const key of ['Tab', 'Shift+Tab']) {
          await a.evaluate((back) => { const all = [...document.querySelectorAll('.rv-form a, .rv-form button, .rv-form summary, .rv-form textarea')].filter((e) => e.checkVisibility()); (back ? all.at(-1) : all[0]).focus(); }, key !== 'Tab');
          for (let i = 0; i < 40; i++) {
            await a.keyboard.press(key);
            // Until the page has stopped moving.
            await a.evaluate(async () => { let last = NaN, still = 0; for (let n = 0; n < 60 && still < 3; n++) { await new Promise((r) => requestAnimationFrame(r)); still = scrollY === last ? still + 1 : 0; last = scrollY; } });
            const under = await a.evaluate(() => {
              const e = document.activeElement;
              if (!e || !e.closest('.rv-form')) return '';
              const r = e.getBoundingClientRect();
              // Hidden: not one of these points of it can be seen (off the window, or under a message or the bar).
              const seen = [[.5, .5], [.03, .1], [.97, .1], [.03, .9], [.97, .9]].some(([x, y]) => { const at = document.elementFromPoint(r.left + r.width * x, r.top + r.height * y); return !!at && !at.closest('.rv-dock, .nd-bar'); });
              const hidden = !seen;
              return hidden ? `${e.tagName} ${e.textContent.trim().slice(0, 24)} ${Math.round(r.top)}` : '';
            });
            if (under) lost.push(under);
          }
        }
        check(`${width}x${height}, "${which}" showing: focus is never under it`, shown && !lost.length, `${shown} ${lost.join('; ')}`);
      }
      if (width === 390) check('signed out here: press the button again, nothing about saving by itself', (await a.locator('#signed-out').textContent()).includes('press the button again') && !(await a.locator('#signed-out').textContent()).includes('by itself'));
      run('UPDATE sessions SET mfa_passed = 1 WHERE user_id = ?', P.admin.id);
      await one_.close(); await two.close();
    }
    await p.goto(`${BASE}/admin/review?draft=${D.b1}`);
    // Enter in the schedule box never publishes.
    await p.locator('[data-confirm="schedule"] summary').click();
    await p.locator('input[name="publish_at"]').press('Enter');
    await sleep(500);
    check('Enter in a box does not publish', row(D.b1).status !== 'published' && row(D.b1).publish_at === null);
    // Two presses publish; the next opens with its heading focused.
    await p.reload();
    await p.locator('[data-confirm="publish"] summary').press('Enter');
    check('one press publishes nothing', row(D.b1).status !== 'published');
    const before = row(D.b1);
    await p.getByRole('button', { name: 'Yes, publish now' }).press('Enter');
    await p.waitForURL(/done=/);
    check('the second press publishes', row(D.b1).status === 'published' && row(D.b1).title === before.title);
    check('...and the next heading has focus', await p.evaluate(() => document.activeElement?.classList.contains('rv-title')));
    await shot(p, 'after-publishing-1280');
    // Without JavaScript.
    const n = await open('admin', 390, { javaScriptEnabled: false });
    const np = await n.newPage();
    await np.goto(`${BASE}/admin/review?draft=${D.b3}`);
    await np.locator('#rv-title').fill('Synthetic no-script headline');
    await np.locator('[data-confirm="publish"] summary').click();
    await np.getByRole('button', { name: 'Yes, publish now' }).click();
    await np.waitForURL(/done=/);
    check('without JavaScript: publish, with the typed words', row(D.b3).status === 'published' && row(D.b3).title === 'Synthetic no-script headline');
    await shot(np, 'after-publishing-390');
    await np.goto(`${BASE}/admin/review?draft=${D.b4}`);
    await np.locator('[data-confirm="reject"] summary').click();
    await np.getByRole('button', { name: 'Reject draft' }).click();
    await np.waitForURL(/done=/);
    check('without JavaScript: reject', row(D.b4).status === 'rejected');
    // Every action, pressed with and without JavaScript.
    const when = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Chicago', dateStyle: 'short', timeStyle: 'short' }).format(Date.now() + 3 * DAY).replace(' ', 'T');
    const press = {
      'save words': [async (g) => g.getByRole('button', { name: 'Save words' }).click(), (r) => r.title === 'Synthetic pressed'],
      publish: [async (g) => { await g.locator('[data-confirm="publish"] summary').click(); await g.getByRole('button', { name: 'Yes, publish now' }).click(); }, (r) => r.status === 'published'],
      schedule: [async (g) => { await g.locator('[data-confirm="schedule"] summary').click(); await g.locator('input[name="publish_at"]').fill(when); await g.getByRole('button', { name: 'Schedule it' }).click(); }, (r) => r.publish_at !== null],
      'ask for changes': [async (g) => { await g.locator('[data-confirm="changes"] summary').click(); await g.locator('textarea[name="review_note"]').fill('Made-up note.'); await g.getByRole('button', { name: 'Send it back' }).click(); }, (r) => r.review_state === 'changes'],
      approve: [async (g) => g.getByRole('button', { name: 'Approve' }).click(), (r) => r.review_state === 'approved'],
      reject: [async (g) => { await g.locator('[data-confirm="reject"] summary').click(); await g.getByRole('button', { name: 'Reject draft' }).click(); }, (r) => r.status === 'rejected'],
    };
    for (const js of [true, false]) {
      const ctx = await open('admin', 1280, { javaScriptEnabled: js });
      const pg = await ctx.newPage();
      pg.on('pageerror', (e) => errors.push(e.message));
      for (const [name, [act, done]] of Object.entries(press)) {
        const id = draft(`Synthetic press ${name}`);
        await pg.goto(`${BASE}/admin/review?draft=${id}`);
        await pg.locator('#rv-title').fill('Synthetic pressed');
        await act(pg);
        for (let i = 0; i < 40 && !(done(row(id)) && row(id).title === 'Synthetic pressed'); i++) await sleep(150);
        // The page the button leads to comes first, or the next address would interrupt it (saving words may stay here).
        await pg.waitForURL(/[?&](done|n|e)=/, { timeout: name === 'save words' ? 1500 : 15000 }).catch((e) => { if (name !== 'save words') throw e; });
        check(`${js ? 'with' : 'without'} JavaScript: ${name}, keeping the typed words`, done(row(id)) && row(id).title === 'Synthetic pressed', JSON.stringify([row(id).status, row(id).review_state, row(id).title, pg.url()]));
      }
      await ctx.close();
    }
    // Nothing left.
    run("UPDATE drafts SET review_state = 'draft' WHERE status IN ('new', 'in_review')");
    for (const width of [390, 1280]) {
      const e = await open('admin', width);
      const ep = await e.newPage();
      await ep.goto(`${BASE}/admin/review`);
      check(`${width}: nothing waiting says so`, (await ep.locator('.rv-empty').textContent()).includes('All checked'));
      await shot(ep, `empty-${width}`);
      await e.close();
    }
    check('no script errors', !errors.length, errors.join(' | '));
  } finally {
    await b.close();
  }
}

try {
  seed();
  if (!(await start())) throw new Error('the server did not start: ' + logs.join(''));
  section('access'); await access();
  section('drawing'); await drawing();
  section('nothing lost'); await kept();
  section('two people'); await twoPeople();
  section('actions'); await actions();
  section('browser'); await browser();
} catch (e) {
  fails++;
  console.log('FAIL  the run stopped', e);
} finally {
  server?.kill('SIGKILL');
  if (process.env.VERBOSE || fails) console.log(logs.join('').split('\n').filter((l) => /error/i.test(l)).slice(0, 20).join('\n'));
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
